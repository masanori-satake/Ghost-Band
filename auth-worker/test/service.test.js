import { test } from "node:test";
import assert from "node:assert/strict";
import { RegistryCore } from "../src/registry.js";
import { MeetingCore } from "../src/meeting.js";
import { AuthService } from "../src/service.js";
import { LIMITS } from "../src/limits.js";

// テスト用ダミー値（実値ではない）。
const ENV = {
  pusherKey: "test-app-key",
  pusherSecret: "test-pusher-secret-value",
  pepper: "test-pepper-value",
};

function makeService(limits = LIMITS) {
  let now = 1_700_000_000_000;
  const registry = new RegistryCore(undefined, limits);
  const meetings = new Map();
  const ports = {
    registry: async (method, args) => registry[method](args),
    meeting: async (meetingId, method, args) => {
      if (!meetings.has(meetingId)) meetings.set(meetingId, new MeetingCore(null, limits));
      return meetings.get(meetingId)[method](args);
    },
  };
  const logs = [];
  const service = new AuthService({
    ports,
    env: ENV,
    now: () => now,
    log: (entry) => logs.push(entry),
    limits,
  });
  return {
    service,
    registry,
    meetings,
    logs,
    advance: (ms) => {
      now += ms;
    },
  };
}

const IP = "203.0.113.10";

test("会議登録から参加・Pusher認証まで通る", async () => {
  const { service } = makeService();
  const created = await service.createMeeting(IP);
  assert.equal(created.status, 201);
  const { meetingId, code, hostToken, channel } = created.body;
  assert.match(meetingId, /^[A-Za-z0-9_-]{22}$/);
  assert.match(code, /^\d{6}$/);
  assert.equal(channel, `private-ghost-band-${meetingId}`);

  // ホストの Pusher 認証
  const hostAuth = await service.pusherAuth(
    { socketId: "123.456", channelName: channel },
    hostToken,
    IP,
  );
  assert.equal(hostAuth.status, 200);
  assert.match(hostAuth.body.auth, /^test-app-key:[0-9a-f]{64}$/);

  // 招待リンク形式（meetingId + code）で参加
  const joined = await service.join({ code, meetingId }, "198.51.100.20");
  assert.equal(joined.status, 200);
  assert.equal(joined.body.channel, channel);

  const guestAuth = await service.pusherAuth(
    { socketId: "789.012", channelName: channel },
    joined.body.participantToken,
    "198.51.100.20",
  );
  assert.equal(guestAuth.status, 200);
});

test("コードだけの手入力でも索引で参加できる", async () => {
  const { service } = makeService();
  const created = await service.createMeeting(IP);
  const joined = await service.join({ code: created.body.code }, "198.51.100.21");
  assert.equal(joined.status, 200);
  assert.equal(joined.body.meetingId, created.body.meetingId);
});

test("参加失敗は理由を区別しない", async () => {
  const { service, advance } = makeService();
  const created = await service.createMeeting(IP);
  const wrongCode = created.body.code === "000000" ? "000001" : "000000";

  const wrong = await service.join(
    { code: wrongCode, meetingId: created.body.meetingId },
    "198.51.100.22",
  );
  const noMeeting = await service.join(
    { code: "123456", meetingId: "AAAAAAAAAAAAAAAAAAAAAA" },
    "198.51.100.23",
  );
  const malformed = await service.join({ code: "abc" }, "198.51.100.24");
  advance(LIMITS.codeTtlMs + 1000);
  const expired = await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    "198.51.100.25",
  );
  for (const result of [wrong, noMeeting, malformed, expired]) {
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { error: "join_failed" });
  }
});

test("IP単位: 10分間に5回失敗でロックし、繰り返すと倍化する", async () => {
  const { service, advance } = makeService();
  const created = await service.createMeeting(IP);
  const attacker = "198.51.100.30";
  const wrongCode = created.body.code === "000000" ? "000001" : "000000";
  const attempt = () =>
    service.join({ code: wrongCode, meetingId: created.body.meetingId }, attacker);

  for (let i = 0; i < 5; i += 1) assert.equal((await attempt()).status, 403);
  const locked = await attempt();
  assert.equal(locked.status, 429);
  assert.equal(locked.headers["Retry-After"], "900"); // 15分

  advance(15 * 60 * 1000 + 1000);
  // 会議側の累計失敗（20回）でコードが失効する前に確認するため、
  // ここでは正しいコードでもロック解除後は参加できることを見る。
  const joined = await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    attacker,
  );
  // コード期限（10分）は過ぎているので失敗するが、429 ではない。
  assert.equal(joined.status, 403);
});

test("ロック時間は繰り返しで倍化する（登録DO単体）", async () => {
  const registry = new RegistryCore();
  const ipKey = "ip-key";
  let now = 1_700_000_000_000;
  const failFive = () => {
    let result;
    for (let i = 0; i < 5; i += 1) {
      result = registry.recordJoinFailure({ ipKey, now });
    }
    return result;
  };
  assert.equal(failFive().retryAfterMs, 15 * 60 * 1000);
  now += 15 * 60 * 1000 + 1000;
  assert.equal(failFive().retryAfterMs, 30 * 60 * 1000);
  now += 30 * 60 * 1000 + 1000;
  assert.equal(failFive().retryAfterMs, 60 * 60 * 1000);
});

test("会議単位: 累計20回失敗でコード失効、再発行で回復", async () => {
  const { service } = makeService();
  const created = await service.createMeeting(IP);
  const { meetingId, code, hostToken } = created.body;
  const wrongCode = code === "000000" ? "000001" : "000000";
  // IPを変えながら20回失敗させる（IPロックを避ける）。
  for (let i = 0; i < 20; i += 1) {
    const result = await service.join(
      { code: wrongCode, meetingId },
      `198.51.100.${100 + i}`,
    );
    assert.equal(result.status, 403);
  }
  const correct = await service.join({ code, meetingId }, "198.51.100.200");
  assert.equal(correct.status, 403); // 正しいコードでも失効済み

  const reissued = await service.reissue(meetingId, hostToken, IP);
  assert.equal(reissued.status, 200);
  const joined = await service.join(
    { code: reissued.body.code, meetingId },
    "198.51.100.201",
  );
  assert.equal(joined.status, 200);
  // 旧コードは使えない
  if (reissued.body.code !== code) {
    const old = await service.join({ code, meetingId }, "198.51.100.202");
    assert.equal(old.status, 403);
  }
});

test("参加者上限32人/コード", async () => {
  const limits = { ...LIMITS, maxParticipantsPerCode: 2, joinSuccessPerIpPerHour: 100 };
  const { service } = makeService(limits);
  const created = await service.createMeeting(IP);
  for (let i = 0; i < 2; i += 1) {
    const joined = await service.join(
      { code: created.body.code, meetingId: created.body.meetingId },
      `198.51.100.${50 + i}`,
    );
    assert.equal(joined.status, 200);
  }
  const third = await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    "198.51.100.60",
  );
  assert.equal(third.status, 403);
});

test("同時会議上限と会議作成レート制限", async () => {
  const limits = { ...LIMITS, maxActiveMeetings: 2 };
  const { service } = makeService(limits);
  assert.equal((await service.createMeeting("203.0.113.1")).status, 201);
  assert.equal((await service.createMeeting("203.0.113.2")).status, 201);
  assert.equal((await service.createMeeting("203.0.113.3")).status, 429);

  const limited = makeService();
  for (let i = 0; i < LIMITS.creationsPerIpPerHour; i += 1) {
    assert.equal((await limited.service.createMeeting(IP)).status, 201);
  }
  const over = await limited.service.createMeeting(IP);
  assert.equal(over.status, 429);
  assert.ok(over.headers["Retry-After"]);
});

test("トークン束縛: 他会議のチャネル・他人のトークンでは署名しない", async () => {
  const { service } = makeService();
  const a = await service.createMeeting("203.0.113.1");
  const b = await service.createMeeting("203.0.113.2");
  const joinedA = await service.join(
    { code: a.body.code, meetingId: a.body.meetingId },
    "198.51.100.70",
  );

  // Aの参加者トークンでBのチャネル
  const cross = await service.pusherAuth(
    { socketId: "1.2", channelName: b.body.channel },
    joinedA.body.participantToken,
    "198.51.100.70",
  );
  assert.equal(cross.status, 403);
  // AのホストトークンでBのチャネル
  const crossHost = await service.pusherAuth(
    { socketId: "1.2", channelName: b.body.channel },
    a.body.hostToken,
    IP,
  );
  assert.equal(crossHost.status, 403);
  // でたらめなトークン
  const bogus = await service.pusherAuth(
    { socketId: "1.2", channelName: a.body.channel },
    "bogus-token",
    IP,
  );
  assert.equal(bogus.status, 403);
  // 参加者トークンで再発行・終了はできない
  assert.equal(
    (await service.reissue(a.body.meetingId, joinedA.body.participantToken, IP)).status,
    403,
  );
  assert.equal(
    (await service.close(a.body.meetingId, joinedA.body.participantToken, IP)).status,
    403,
  );
});

test("受付終了後は参加も再認証もできない", async () => {
  const { service } = makeService();
  const created = await service.createMeeting(IP);
  const { meetingId, code, hostToken, channel } = created.body;
  const joined = await service.join({ code, meetingId }, "198.51.100.80");

  assert.equal((await service.close(meetingId, hostToken, IP)).status, 204);
  // 冪等
  assert.equal((await service.close(meetingId, hostToken, IP)).status, 204);

  assert.equal(
    (await service.join({ code, meetingId }, "198.51.100.81")).status,
    403,
  );
  assert.equal((await service.join({ code }, "198.51.100.82")).status, 403);
  assert.equal(
    (
      await service.pusherAuth(
        { socketId: "1.2", channelName: channel },
        joined.body.participantToken,
        "198.51.100.80",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await service.pusherAuth(
        { socketId: "1.2", channelName: channel },
        hostToken,
        IP,
      )
    ).status,
    403,
  );
});

test("参加者トークンは10分で失効する", async () => {
  const { service, advance } = makeService();
  const created = await service.createMeeting(IP);
  const joined = await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    "198.51.100.90",
  );
  advance(LIMITS.participantTokenTtlMs + 1000);
  const auth = await service.pusherAuth(
    { socketId: "1.2", channelName: created.body.channel },
    joined.body.participantToken,
    "198.51.100.90",
  );
  assert.equal(auth.status, 403);
});

test("コード衝突時は引き直して一意に保つ（登録DO単体）", () => {
  const registry = new RegistryCore();
  const now = 1_700_000_000_000;
  const base = {
    slotExpiresAt: now + LIMITS.codeTtlMs,
    hostExpiresAt: now + LIMITS.hostTokenTtlMs,
    now,
  };
  assert.equal(
    registry.claimMeeting({
      ...base,
      ipKey: "a",
      meetingId: "m1",
      codeIndexHash: "same",
      hostTokenHash: "h1",
    }).ok,
    true,
  );
  const clash = registry.claimMeeting({
    ...base,
    ipKey: "b",
    meetingId: "m2",
    codeIndexHash: "same",
    hostTokenHash: "h2",
  });
  assert.deepEqual(clash, { ok: false, reason: "code_taken" });
});

test("ログにコード・トークンが残らない", async () => {
  const { service, logs } = makeService();
  const created = await service.createMeeting(IP);
  await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    "198.51.100.95",
  );
  const text = JSON.stringify(logs);
  assert.ok(!text.includes(created.body.code));
  assert.ok(!text.includes(created.body.hostToken));
  assert.ok(!text.includes(created.body.meetingId));
  assert.ok(!text.includes(IP));
});

test("招待コード持続期間の指定（5/10/30/60分、既定10分）", async () => {
  const { service, advance } = makeService();
  const t0 = Date.parse("2023-11-14T22:13:20.000Z");
  // 30分指定で登録すると期限は30分後。
  const created = await service.createMeeting(IP, 30);
  assert.equal(created.status, 201);
  assert.equal(
    Date.parse(created.body.expiresAt) - t0, 30 * 60 * 1000);
  // 25分後でもまだ参加できる（従来の10分では切れていた）。
  advance(25 * 60 * 1000);
  const joined = await service.join(
    { code: created.body.code, meetingId: created.body.meetingId },
    "198.51.100.96",
  );
  assert.equal(joined.status, 200);
  // 再発行で60分に替えられる。
  const reissued = await service.reissue(
    created.body.meetingId, created.body.hostToken, IP, 60);
  assert.equal(reissued.status, 200);
  assert.equal(
    Date.parse(reissued.body.expiresAt) - (t0 + 25 * 60 * 1000),
    60 * 60 * 1000);
  // 5分指定も効く。
  const short = await service.createMeeting("198.51.100.97", 5);
  assert.equal(
    Date.parse(short.body.expiresAt) - (t0 + 25 * 60 * 1000),
    5 * 60 * 1000);
  // 指定なし・範囲外は従来どおり10分（旧クライアント互換）。
  const plain = await service.createMeeting("198.51.100.98");
  assert.equal(
    Date.parse(plain.body.expiresAt) - (t0 + 25 * 60 * 1000),
    10 * 60 * 1000);
  const bogus = await service.createMeeting("198.51.100.99", 999);
  const unconvertible = await service.createMeeting(
    "198.51.100.100", { toString: null });
  assert.equal(unconvertible.status, 201);
  assert.equal(
    Date.parse(unconvertible.body.expiresAt) - (t0 + 25 * 60 * 1000),
    10 * 60 * 1000);
  assert.equal(
    Date.parse(bogus.body.expiresAt) - (t0 + 25 * 60 * 1000),
    10 * 60 * 1000);
});
