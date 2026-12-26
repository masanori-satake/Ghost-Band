// クライアント統合E2E。pusher-signaling.js（拡張・参加者ページ共用）を
// ローカルHTTPサーバー越しに実Worker入口へつなぎ、
// 登録→参加→署名→暗号化→再発行→終了を通しで検証する。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import worker from "../src/index.js";
import { makeWorker } from "./harness.js";

console.log = () => {}; // Workerの構造化ログでテスト出力を汚さない

let sig;
before(async () => {
  globalThis.window = globalThis;
  globalThis.GHOST_BAND_CONFIG = {
    pusherKey: "test-app-key",
    pusherCluster: "ap3",
    authEndpoint: "http://127.0.0.1:9",
    participantPageUrl: "https://example.test/participant/",
  };
  await import("../../src/lib/pusher-signaling.js");
  sig = globalThis.MPPusherSignaling;
  assert.ok(sig, "MPPusherSignaling must be exposed");
});
after(() => {});

// Worker入口をローカルHTTPで公開する。IPはテストごとに固定できる。
async function startEndpoint(ip = "203.0.113.50") {
  const { env } = makeWorker();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await worker.fetch(
      new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: { ...req.headers, "CF-Connecting-IP": ip },
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      }),
      env,
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const config = {
    pusherKey: "test-app-key",
    pusherCluster: "ap3",
    authEndpoint: `http://127.0.0.1:${server.address().port}`,
    participantPageUrl: "https://example.test/participant/",
  };
  return { config, close: () => new Promise((r) => server.close(r)) };
}

test("クライアント通し: 登録→参加→署名→暗号化→再発行→終了", async () => {
  const endpoint = await startEndpoint();
  const opts = { config: endpoint.config };
  try {
    const meeting = await sig.createMeeting(opts);
    assert.match(meeting.code, /^\d{6}$/);
    assert.equal(meeting.channel, `private-ghost-band-${meeting.meetingId}`);

    // 招待リンク形式とコードのみ形式の両方で参加できる
    const joined = await sig.joinMeeting(meeting.code, meeting.meetingId, opts);
    const joinedCodeOnly = await sig.joinMeeting(meeting.code, null, opts);
    assert.equal(joinedCodeOnly.meetingId, meeting.meetingId);

    const auth = await sig.authorizePusher(
      joined.participantToken,
      "123.456",
      meeting.channel,
      opts,
    );
    assert.match(auth, /^test-app-key:[0-9a-f]{64}$/);

    // 発行された meetingId+code で暗号化信号が通り、別会議では復号できない
    const envelope = await sig.encryptPayload(
      { kind: "join-request" },
      meeting.meetingId,
      meeting.code,
    );
    const payload = await sig.decryptPayload(
      envelope,
      meeting.meetingId,
      meeting.code,
    );
    assert.equal(payload.kind, "join-request");
    await assert.rejects(
      sig.decryptPayload(envelope, "AAAAAAAAAAAAAAAAAAAAAA", meeting.code),
    );

    // 再発行: 旧コードは join_failed、新コードで参加可、既参加者は署名継続
    const reissued = await sig.reissueMeetingCode(
      meeting.meetingId,
      meeting.hostToken,
      opts,
    );
    if (reissued.code !== meeting.code) {
      await assert.rejects(
        sig.joinMeeting(meeting.code, meeting.meetingId, opts),
        (e) => e.code === "join_failed",
      );
      await assert.rejects(
        sig.joinMeeting(meeting.code, null, opts),
        (e) => e.code === "join_failed",
      );
    }
    // 再発行後も、コードのみ手入力と招待リンク形式は同じ会議へ
    // 解決される（2026-12-26実機で会議IDが食い違って見えた件の固定）
    const rejoinedCodeOnly = await sig.joinMeeting(reissued.code, null, opts);
    const rejoinedLink = await sig.joinMeeting(
      reissued.code, meeting.meetingId, opts);
    assert.equal(rejoinedCodeOnly.meetingId, meeting.meetingId);
    assert.equal(rejoinedLink.meetingId, meeting.meetingId);
    assert.equal(rejoinedCodeOnly.channel, meeting.channel);
    await sig.authorizePusher(
      joined.participantToken,
      "123.456",
      meeting.channel,
      opts,
    );

    // 終了後は参加も署名もできない
    await sig.closeMeeting(meeting.meetingId, meeting.hostToken, opts);
    await assert.rejects(
      sig.joinMeeting(reissued.code, meeting.meetingId, opts),
      (e) => e.code === "join_failed",
    );
    await assert.rejects(
      sig.authorizePusher(
        joined.participantToken,
        "123.456",
        meeting.channel,
        opts,
      ),
      (e) => e.code === "auth_failed",
    );
  } finally {
    await endpoint.close();
  }
});

test("クライアント: 誤コードは join_failed、作成上限は rate_limited", async () => {
  const endpoint = await startEndpoint("203.0.113.51");
  const opts = { config: endpoint.config };
  try {
    const meeting = await sig.createMeeting(opts);
    const wrong = meeting.code === "000000" ? "000001" : "000000";
    await assert.rejects(
      sig.joinMeeting(wrong, meeting.meetingId, opts),
      (e) => e.code === "join_failed",
    );
    for (let i = 0; i < 4; i += 1) await sig.createMeeting(opts);
    await assert.rejects(
      sig.createMeeting(opts),
      (e) => e.code === "rate_limited" && e.retryAfter > 0,
    );
  } finally {
    await endpoint.close();
  }
});

test("クライアント: エンドポイント不達は endpoint_unreachable", async () => {
  const endpoint = await startEndpoint();
  const config = endpoint.config;
  await endpoint.close(); // 閉じたポートへ接続する
  await assert.rejects(
    sig.joinMeeting("123456", null, { config }),
    (e) => e.code === "endpoint_unreachable",
  );
  await assert.rejects(
    sig.createMeeting({ config }),
    (e) => e.code === "endpoint_unreachable",
  );
});
