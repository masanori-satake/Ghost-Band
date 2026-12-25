// 認証エンドポイントのHTTP層E2E。実Worker入口＋フェイクDOで、
// ルーティング・CORS・本文上限・境界値・上限・競合・再起動永続化を検証する。
// ケース一覧と実機確認20-1〜20-8との対応は docs/auth-e2e-test-cases.md。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  makeWorker,
  callApi,
  installClock,
  captureConsoleLog,
  TEST_ENV_VALUES,
} from "./harness.js";
import { LIMITS } from "../src/limits.js";

console.log = () => {}; // Workerの構造化ログでテスト出力を汚さない

const HOST_IP = "203.0.113.1";
let ipSeq = 10;
const nextIp = () => `198.51.100.${ipSeq++ % 250}`;
const wrongCodeOf = (code) => (code === "000000" ? "000001" : "000000");

async function createMeeting(env, ip = HOST_IP) {
  const created = await callApi(env, "/v1/meetings", { ip });
  assert.equal(created.status, 201);
  return created.body;
}
async function join(env, body, ip = nextIp()) {
  return callApi(env, "/v1/join", { body, ip });
}
async function pusherAuth(env, token, channel, ip = nextIp()) {
  return callApi(env, "/v1/pusher/auth", {
    body: { socket_id: "123.456", channel_name: channel },
    token,
    ip,
  });
}

test("HTTP全体の流れ: 登録→参加→署名検証→再発行→終了", async () => {
  const { env } = makeWorker();
  const logs = captureConsoleLog();
  try {
    const created = await callApi(env, "/v1/meetings", { ip: HOST_IP });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("access-control-allow-origin"), "*");
    const { meetingId, code, hostToken, channel } = created.body;
    assert.equal(channel, `private-ghost-band-${meetingId}`);

    const joined = await join(env, { code, meetingId });
    assert.equal(joined.status, 200);

    // 署名が Pusher 形式（key:HMAC-SHA256(socket:channel)）と一致する
    const auth = await pusherAuth(env, joined.body.participantToken, channel);
    assert.equal(auth.status, 200);
    const expected =
      TEST_ENV_VALUES.PUSHER_KEY +
      ":" +
      createHmac("sha256", TEST_ENV_VALUES.PUSHER_SECRET)
        .update(`123.456:${channel}`)
        .digest("hex");
    assert.equal(auth.body.auth, expected);

    // 再発行: 旧コードは両形式で拒否、既参加者トークンは継続、新コードは参加可
    const reissued = await callApi(env, `/v1/meetings/${meetingId}/reissue`, {
      token: hostToken,
      ip: HOST_IP,
    });
    assert.equal(reissued.status, 200);
    if (reissued.body.code !== code) {
      assert.equal((await join(env, { code, meetingId })).status, 403);
      assert.equal((await join(env, { code })).status, 403);
    }
    assert.equal(
      (await pusherAuth(env, joined.body.participantToken, channel)).status,
      200,
    );
    assert.equal((await join(env, { code: reissued.body.code })).status, 200);

    // 終了: 参加・再認証・再発行すべて拒否、終了自体は冪等
    const closed = await callApi(env, `/v1/meetings/${meetingId}/close`, {
      token: hostToken,
      ip: HOST_IP,
    });
    assert.equal(closed.status, 204);
    assert.equal(closed.body, null);
    assert.equal(
      (await callApi(env, `/v1/meetings/${meetingId}/close`, {
        token: hostToken,
        ip: HOST_IP,
      })).status,
      204,
    );
    assert.equal((await join(env, { code: reissued.body.code, meetingId })).status, 403);
    assert.equal((await join(env, { code: reissued.body.code })).status, 403);
    assert.equal(
      (await pusherAuth(env, joined.body.participantToken, channel)).status,
      403,
    );
    assert.equal((await pusherAuth(env, hostToken, channel)).status, 403);
    assert.equal(
      (await callApi(env, `/v1/meetings/${meetingId}/reissue`, {
        token: hostToken,
        ip: HOST_IP,
      })).status,
      403,
    );
    // ログにコード・トークン・IP平文が残らない
    const logText = logs.lines.join("\n");
    for (const secret of [code, hostToken, joined.body.participantToken, HOST_IP, meetingId]) {
      assert.ok(!logText.includes(secret), "log must not contain secrets");
    }
  } finally {
    logs.restore();
  }
});

test("HTTP層: OPTIONS・未知パス・不正本文・本文サイズ境界・未設定", async () => {
  const { env } = makeWorker();
  const preflight = await callApi(env, "/v1/join", { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.equal((await callApi(env, "/v1/meetings", { method: "GET" })).status, 404);
  assert.equal((await callApi(env, "/v1/unknown")).status, 404);
  assert.equal(
    (await callApi(env, "/v1/join", { rawBody: "{broken" })).status,
    400,
  );
  assert.equal(
    (await callApi(env, "/v1/join", { rawBody: '"just-a-string"' })).status,
    400,
  );
  // 本文ちょうど4KBは受理（参加失敗403）、4KB+1は400
  const base = JSON.stringify({ code: "123456", pad: "" });
  const exact = JSON.stringify({
    code: "123456",
    pad: "x".repeat(LIMITS.maxBodyBytes - base.length),
  });
  assert.equal(new TextEncoder().encode(exact).length, LIMITS.maxBodyBytes);
  assert.equal((await callApi(env, "/v1/join", { rawBody: exact, ip: nextIp() })).status, 403);
  assert.equal(
    (await callApi(env, "/v1/join", { rawBody: exact + " ", ip: nextIp() })).status,
    400,
  );
  const unconfigured = { ...env, PUSHER_SECRET: "" };
  const res = await callApi(unconfigured, "/v1/meetings", { ip: HOST_IP });
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: "not_configured" });
});

test("失敗応答の一律化: 満員・終了済み・形式不正も同じ403", async () => {
  const { env } = makeWorker();
  const m = await createMeeting(env);
  const results = [];
  results.push(await join(env, { code: wrongCodeOf(m.code), meetingId: m.meetingId }));
  results.push(await join(env, { code: 123456, meetingId: m.meetingId }));
  results.push(await join(env, { code: m.code, meetingId: "!!bad-id!!" }));
  results.push(await join(env, { code: m.code, meetingId: "AAAAAAAAAAAAAAAAAAAAAA" }));
  results.push(await join(env, {}));
  await callApi(env, `/v1/meetings/${m.meetingId}/close`, {
    token: m.hostToken,
    ip: HOST_IP,
  });
  results.push(await join(env, { code: m.code, meetingId: m.meetingId }));
  for (const r of results) {
    assert.equal(r.status, 403);
    assert.deepEqual(r.body, { error: "join_failed" });
  }
});

test("期限境界: コード・参加者トークン・ホストトークン", async () => {
  const clock = installClock();
  try {
    const { env } = makeWorker();
    const m = await createMeeting(env);
    const joined = await join(env, { code: m.code, meetingId: m.meetingId });
    assert.equal(joined.status, 200);
    // コード期限の直前は参加可、期限ちょうどは不可
    clock.advance(LIMITS.codeTtlMs - 1000);
    assert.equal((await join(env, { code: m.code, meetingId: m.meetingId })).status, 200);
    clock.advance(1000);
    assert.equal((await join(env, { code: m.code, meetingId: m.meetingId })).status, 403);
    assert.equal((await join(env, { code: m.code })).status, 403);
    // 参加者トークンも期限ちょうどで失効（発行から10分）
    assert.equal(
      (await pusherAuth(env, joined.body.participantToken, m.channel)).status,
      403,
    );
    // ホストトークン期限（12時間）後は再発行・終了・署名すべて不可
    clock.advance(LIMITS.hostTokenTtlMs);
    assert.equal(
      (await callApi(env, `/v1/meetings/${m.meetingId}/reissue`, {
        token: m.hostToken,
        ip: HOST_IP,
      })).status,
      403,
    );
    assert.equal(
      (await callApi(env, `/v1/meetings/${m.meetingId}/close`, {
        token: m.hostToken,
        ip: HOST_IP,
      })).status,
      403,
    );
    assert.equal((await pusherAuth(env, m.hostToken, m.channel)).status, 403);
  } finally {
    clock.restore();
  }
});

test("上限の実数値境界: 参加者32人・同時会議50件・作成5件/時間", async () => {
  {
    const { env } = makeWorker();
    const m = await createMeeting(env);
    for (let i = 0; i < LIMITS.maxParticipantsPerCode; i += 1) {
      assert.equal((await join(env, { code: m.code, meetingId: m.meetingId })).status, 200);
    }
    const over = await join(env, { code: m.code, meetingId: m.meetingId });
    assert.equal(over.status, 403);
    assert.deepEqual(over.body, { error: "join_failed" }); // 満員も理由を漏らさない
  }
  {
    const { env } = makeWorker();
    const codes = new Set();
    for (let i = 0; i < LIMITS.maxActiveMeetings; i += 1) {
      const m = await createMeeting(env, `203.0.114.${i}`);
      assert.ok(!codes.has(m.code), "active codes must be unique");
      codes.add(m.code);
    }
    const over = await callApi(env, "/v1/meetings", { ip: "203.0.115.1" });
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get("retry-after")) > 0);
  }
  {
    const { env } = makeWorker();
    for (let i = 0; i < LIMITS.creationsPerIpPerHour; i += 1) {
      await createMeeting(env);
    }
    const over = await callApi(env, "/v1/meetings", { ip: HOST_IP });
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get("retry-after")) > 0);
  }
});

test("上限: 参加成功10回/時間・会議作成20件/日", async () => {
  const clock = installClock();
  try {
    const { env } = makeWorker();
    const m = await createMeeting(env);
    const ip = "198.51.101.99";
    for (let i = 0; i < LIMITS.joinSuccessPerIpPerHour; i += 1) {
      assert.equal((await join(env, { code: m.code, meetingId: m.meetingId }, ip)).status, 200);
    }
    const over = await join(env, { code: m.code, meetingId: m.meetingId }, ip);
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get("retry-after")) > 0);
    // 1時間過ぎれば再び参加できる（コードは再発行して期限を延ばす）
    clock.advance(60 * 60 * 1000 + 1000);
    const reissued = await callApi(env, `/v1/meetings/${m.meetingId}/reissue`, {
      token: m.hostToken,
      ip: HOST_IP,
    });
    assert.equal(reissued.status, 200);
    assert.equal(
      (await join(env, { code: reissued.body.code, meetingId: m.meetingId }, ip)).status,
      200,
    );
  } finally {
    clock.restore();
  }
  const clock2 = installClock();
  try {
    const { env } = makeWorker();
    // 5件/時間の制限を避けながら1日で20件作る
    for (let batch = 0; batch < 4; batch += 1) {
      for (let i = 0; i < LIMITS.creationsPerIpPerHour; i += 1) {
        await createMeeting(env);
      }
      clock2.advance(60 * 60 * 1000 + 1000);
    }
    const over = await callApi(env, "/v1/meetings", { ip: HOST_IP });
    assert.equal(over.status, 429); // 20件/日の上限
  } finally {
    clock2.restore();
  }
});

test("IPロック: 正しいコードでも429、解除後は参加可、繰り返しで倍化", async () => {
  const clock = installClock();
  try {
    const { env } = makeWorker();
    const m = await createMeeting(env);
    const attacker = "198.51.102.7";
    for (let i = 0; i < LIMITS.joinFailuresPerIpWindow; i += 1) {
      assert.equal(
        (await join(env, { code: wrongCodeOf(m.code), meetingId: m.meetingId }, attacker)).status,
        403,
      );
    }
    const locked = await join(env, { code: m.code, meetingId: m.meetingId }, attacker);
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get("retry-after"), "900");
    // ロック解除直後（コード期限は切れているので再発行してから参加）
    clock.advance(LIMITS.lockBaseMs + 1000);
    const reissued = await callApi(env, `/v1/meetings/${m.meetingId}/reissue`, {
      token: m.hostToken,
      ip: HOST_IP,
    });
    assert.equal(
      (await join(env, { code: reissued.body.code, meetingId: m.meetingId }, attacker)).status,
      200,
    );
    // 再び5回失敗するとロックは30分に倍化する
    for (let i = 0; i < LIMITS.joinFailuresPerIpWindow; i += 1) {
      await join(
        env,
        { code: wrongCodeOf(reissued.body.code), meetingId: m.meetingId },
        attacker,
      );
    }
    const locked2 = await join(
      env,
      { code: reissued.body.code, meetingId: m.meetingId },
      attacker,
    );
    assert.equal(locked2.status, 429);
    assert.equal(locked2.headers.get("retry-after"), "1800");
  } finally {
    clock.restore();
  }
});

test("トークン束縛: 改ざん・他会議・参加者権限・不正な署名要求", async () => {
  const { env } = makeWorker();
  const a = await createMeeting(env, "203.0.113.21");
  const b = await createMeeting(env, "203.0.113.22");
  const joinedA = await join(env, { code: a.code, meetingId: a.meetingId });
  const token = joinedA.body.participantToken;
  const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  assert.equal((await pusherAuth(env, tampered, a.channel)).status, 403);
  assert.equal((await pusherAuth(env, token, b.channel)).status, 403);
  assert.equal((await pusherAuth(env, a.hostToken, b.channel)).status, 403);
  assert.equal(
    (await callApi(env, `/v1/meetings/${a.meetingId}/reissue`, { token, ip: HOST_IP })).status,
    403,
  );
  assert.equal(
    (await callApi(env, `/v1/meetings/${a.meetingId}/close`, { token, ip: HOST_IP })).status,
    403,
  );
  // トークンなし・不正socket_id・公開チャネル名は署名しない
  assert.equal(
    (await callApi(env, "/v1/pusher/auth", {
      body: { socket_id: "1.2", channel_name: a.channel },
      ip: nextIp(),
    })).status,
    403,
  );
  assert.equal(
    (await callApi(env, "/v1/pusher/auth", {
      body: { socket_id: "bogus", channel_name: a.channel },
      token,
      ip: nextIp(),
    })).status,
    403,
  );
  assert.equal(
    (await pusherAuth(env, token, a.channel.replace("private-", ""))).status,
    403,
  );
  // 失敗応答は一律 auth_failed
  const failed = await pusherAuth(env, tampered, a.channel);
  assert.deepEqual(failed.body, { error: "auth_failed" });
});

test("競合: 同時参加40件でも参加者は32人まで", async () => {
  const { env } = makeWorker();
  const m = await createMeeting(env);
  const results = await Promise.all(
    Array.from({ length: 40 }, () => join(env, { code: m.code, meetingId: m.meetingId })),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 32);
  assert.equal(results.filter((r) => r.status === 403).length, 8);
  const tokens = new Set(
    results.filter((r) => r.status === 200).map((r) => r.body.participantToken),
  );
  assert.equal(tokens.size, 32);
});

test("競合: 同時作成60件でも同時会議は50件まで・コード一意", async () => {
  const { env } = makeWorker();
  const results = await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      callApi(env, "/v1/meetings", { ip: `203.0.116.${i}` }),
    ),
  );
  const ok = results.filter((r) => r.status === 201);
  assert.equal(ok.length, 50);
  assert.equal(results.filter((r) => r.status === 429).length, 10);
  assert.equal(new Set(ok.map((r) => r.body.code)).size, 50);
  assert.equal(new Set(ok.map((r) => r.body.meetingId)).size, 50);
});

test("競合: 同時再発行でも有効コードは1つで両形式一致", async () => {
  const { env } = makeWorker();
  const m = await createMeeting(env);
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      callApi(env, `/v1/meetings/${m.meetingId}/reissue`, {
        token: m.hostToken,
        ip: HOST_IP,
      }),
    ),
  );
  assert.ok(results.every((r) => r.status === 200));
  const codes = [...new Set(results.map((r) => r.body.code))];
  let validBoth = 0;
  for (const code of codes) {
    const withId = await join(env, { code, meetingId: m.meetingId });
    const codeOnly = await join(env, { code });
    assert.equal(
      withId.status === 200,
      codeOnly.status === 200,
      "meetingId形式とコードのみ形式で有効性が一致すること",
    );
    if (withId.status === 200) validBoth += 1;
  }
  assert.equal(validBoth, 1);
});

test("競合: 終了と参加が競合しても終了後にトークンは使えない", async () => {
  for (let trial = 0; trial < 20; trial += 1) {
    const { env } = makeWorker();
    const m = await createMeeting(env);
    const [joined] = await Promise.all([
      join(env, { code: m.code, meetingId: m.meetingId }),
      callApi(env, `/v1/meetings/${m.meetingId}/close`, {
        token: m.hostToken,
        ip: HOST_IP,
      }),
    ]);
    if (joined.status === 200) {
      assert.equal(
        (await pusherAuth(env, joined.body.participantToken, m.channel)).status,
        403,
      );
    }
    assert.equal((await join(env, { code: m.code, meetingId: m.meetingId })).status, 403);
  }
});

test("競合: 同時誤入力25件でコード失効し正しいコードも拒否", async () => {
  const { env } = makeWorker();
  const m = await createMeeting(env);
  await Promise.all(
    Array.from({ length: 25 }, () =>
      join(env, { code: wrongCodeOf(m.code), meetingId: m.meetingId }),
    ),
  );
  assert.equal((await join(env, { code: m.code, meetingId: m.meetingId })).status, 403);
  const reissued = await callApi(env, `/v1/meetings/${m.meetingId}/reissue`, {
    token: m.hostToken,
    ip: HOST_IP,
  });
  assert.equal((await join(env, { code: reissued.body.code, meetingId: m.meetingId })).status, 200);
});

test("複数会議の並行: コードのみ参加が正しい会議へ振り分けられる", async () => {
  const { env } = makeWorker();
  const meetings = [];
  for (let i = 0; i < 10; i += 1) {
    meetings.push(await createMeeting(env, `203.0.117.${i}`));
  }
  const results = await Promise.all(
    meetings.map((m) => join(env, { code: m.code })),
  );
  results.forEach((r, i) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.meetingId, meetings[i].meetingId);
    assert.equal(r.body.channel, meetings[i].channel);
  });
  // 他会議のコードを別会議IDと組み合わせても参加できない
  const crossed = await join(env, {
    code: meetings[0].code,
    meetingId: meetings[1].meetingId,
  });
  assert.equal(crossed.status, 403);
});

test("DO再起動後も状態が残り、storageに平文が無い", async () => {
  const worker = makeWorker();
  const { env } = worker;
  const m = await createMeeting(env);
  const joined = await join(env, { code: m.code, meetingId: m.meetingId });
  assert.equal(joined.status, 200);
  worker.restartDurableObjects();
  assert.equal((await join(env, { code: m.code })).status, 200);
  assert.equal(
    (await pusherAuth(env, joined.body.participantToken, m.channel)).status,
    200,
  );
  const stored = worker.storedStateText();
  for (const secret of [m.code, m.hostToken, joined.body.participantToken, HOST_IP]) {
    assert.ok(!stored.includes(secret), "storage must not contain plaintext secrets");
  }
});
