// Node unit tests for the auth-endpoint client side of
// pusher-signaling.js: public config, API calls with a mock fetch,
// error mapping, meetingId+code encryption, and code rotation.
// Run: node tools/auth-client-test.js
'use strict';
const assert = require('assert');

globalThis.window = globalThis;
globalThis.GHOST_BAND_CONFIG = {
  pusherKey: 'public-key',
  pusherCluster: 'ap3',
  authEndpoint: 'https://auth.example.test',
  participantPageUrl: 'https://example.test/participant/',
};
require('../src/lib/pusher-signaling.js');
const sig = globalThis.MPPusherSignaling;

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log('ok -', name);
}

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}
function jsonResponse(status, body, headers) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => (headers || {})[name.toLowerCase()] || null,
    },
    json: async () => body,
  };
}

(async () => {
  await check('public config is complete without any secret', () => {
    assert.strictEqual(sig.isConfigComplete(), true);
    assert.strictEqual(sig.isConfigComplete({}), false);
    assert.strictEqual(sig.isConfigComplete({
      pusherKey: 'k', pusherCluster: 'ap3',
      authEndpoint: 'http://evil.example.test',
    }), false);
    const fp = sig.configFingerprint(null, 'private-ghost-band-abcdef123456');
    assert.ok(fp.includes('auth=auth.example.test'), fp);
    assert.ok(fp.includes('meeting=abcdef12'), fp);
  });

  await check('createMeeting posts to /v1/meetings', async () => {
    const fetchImpl = mockFetch(async () => jsonResponse(201, {
      meetingId: 'm1', code: '123456', hostToken: 'ht',
      channel: 'private-ghost-band-m1', expiresAt: 'x',
    }));
    const meeting = await sig.createMeeting(
      { fetchImpl, codeTtlMinutes: 30 });
    assert.strictEqual(meeting.meetingId, 'm1');
    assert.strictEqual(fetchImpl.calls[0].url,
      'https://auth.example.test/v1/meetings');
    assert.strictEqual(fetchImpl.calls[0].init.method, 'POST');
    assert.deepStrictEqual(
      JSON.parse(fetchImpl.calls[0].init.body),
      { codeTtlMinutes: 30 });
  });

  await check('joinMeeting sends code and meetingId', async () => {
    const fetchImpl = mockFetch(async () => jsonResponse(200, {
      meetingId: 'm1', channel: 'private-ghost-band-m1',
      participantToken: 'pt', expiresAt: 'x',
    }));
    const joined = await sig.joinMeeting('123456', 'm1', { fetchImpl });
    assert.strictEqual(joined.participantToken, 'pt');
    assert.deepStrictEqual(
      JSON.parse(fetchImpl.calls[0].init.body),
      { code: '123456', meetingId: 'm1' });
  });

  await check('join failure is indistinguishable join_failed', async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse(403, { error: 'join_failed' }));
    await assert.rejects(
      sig.joinMeeting('000000', null, { fetchImpl }),
      (e) => e.code === 'join_failed');
  });

  await check('429 maps to rate_limited with retryAfter', async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse(429, { error: 'rate_limited' },
        { 'retry-after': '60' }));
    await assert.rejects(
      sig.createMeeting({ fetchImpl }),
      (e) => e.code === 'rate_limited' && e.retryAfter === 60);
  });

  await check('network failure maps to endpoint_unreachable', async () => {
    const fetchImpl = mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    await assert.rejects(
      sig.joinMeeting('123456', null, { fetchImpl }),
      (e) => e.code === 'endpoint_unreachable');
  });

  await check('authorizePusher sends bearer token and socket/channel',
    async () => {
      const fetchImpl = mockFetch(async () =>
        jsonResponse(200, { auth: 'public-key:sig' }));
      const auth = await sig.authorizePusher(
        'tok', 'sock.1', 'private-ghost-band-m1', { fetchImpl });
      assert.strictEqual(auth, 'public-key:sig');
      const call = fetchImpl.calls[0];
      assert.strictEqual(call.url,
        'https://auth.example.test/v1/pusher/auth');
      assert.strictEqual(call.init.headers.authorization, 'Bearer tok');
      assert.deepStrictEqual(JSON.parse(call.init.body), {
        socket_id: 'sock.1', channel_name: 'private-ghost-band-m1',
      });
    });

  await check('reissue and close carry the host token', async () => {
    const fetchImpl = mockFetch(async (url) => url.endsWith('/reissue')
      ? jsonResponse(200, { code: '654321', expiresAt: 'y' })
      : jsonResponse(204, null));
    const reissued = await sig.reissueMeetingCode(
      'm1', 'ht', { fetchImpl, codeTtlMinutes: 60 });
    assert.strictEqual(reissued.code, '654321');
    await sig.closeMeeting('m1', 'ht', { fetchImpl });
    assert.strictEqual(fetchImpl.calls[0].url,
      'https://auth.example.test/v1/meetings/m1/reissue');
    assert.strictEqual(fetchImpl.calls[1].url,
      'https://auth.example.test/v1/meetings/m1/close');
    assert.strictEqual(
      fetchImpl.calls[1].init.headers.authorization, 'Bearer ht');
  });

  await check('encryption is bound to meetingId + code', async () => {
    const envelope = await sig.encryptPayload(
      { kind: 'join-request' }, 'meeting-A', '123456');
    const payload = await sig.decryptPayload(
      envelope, 'meeting-A', '123456');
    assert.strictEqual(payload.kind, 'join-request');
    await assert.rejects(
      sig.decryptPayload(envelope, 'meeting-B', '123456'));
    await assert.rejects(
      sig.decryptPayload(envelope, 'meeting-A', '654321'));
  });

  await check('client decrypts old and new codes after rotation',
    async () => {
      const received = [];
      let handler = null;
      const transport = {
        subscribe(channel, onEvent) {
          handler = onEvent;
          return () => {};
        },
        trigger: async () => {},
      };
      const client = await sig.createClient({
        meetingId: 'm1', code: '111111', token: 'ht', transport,
        onMessage: (payload, matchedCode) =>
          received.push([payload.kind, matchedCode]),
      });
      client.addCode('222222', true);
      const oldEnvelope = await sig.encryptPayload(
        { kind: 'offer', from: 'p1' }, 'm1', '111111');
      const newEnvelope = await sig.encryptPayload(
        { kind: 'join-request', from: 'p2' }, 'm1', '222222');
      await handler(oldEnvelope);
      await handler(newEnvelope);
      assert.deepStrictEqual(received,
        [['offer', '111111'], ['join-request', '222222']]);
      client.close();
    });

  await check('standalone injection swaps only public settings', () => {
    const html = '<script>window.GHOST_BAND_CONFIG = {\n' +
      '  "pusherKey": "old"\n};</script>';
    const filled = sig.injectConfigIntoStandalone(html, {
      pusherKey: 'k2', pusherCluster: 'ap3',
      authEndpoint: 'https://auth.example.test',
      participantPageUrl: 'https://example.test/',
    });
    assert.ok(filled.includes('"pusherKey": "k2"'), filled);
    assert.ok(!filled.includes('secret'), filled);
    const untouched = sig.injectConfigIntoStandalone(html, {});
    assert.strictEqual(untouched, html);
  });

  console.log(passed + '/' + passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
