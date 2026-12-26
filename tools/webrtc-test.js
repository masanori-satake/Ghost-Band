// Node unit tests for webrtc.js connection codes (GB1. / v3 only).
// Run: node tools/webrtc-test.js
'use strict';
const assert = require('assert');

global.window = globalThis;
require('../src/lib/webrtc.js');
const { encodeCode, decodeCode } = globalThis.MPWebRTC;

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log('ok -', name);
}

const SDP = [
  'v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=-', 't=0 0',
  'a=fingerprint:sha-256 AA:BB',
  'a=candidate:1 1 udp 2113937151 192.168.0.2 5000 typ host',
  '',
].join('\r\n');

async function main() {
  await check('GB1. code round-trips offer and answer', async () => {
    for (const type of ['offer', 'answer']) {
      const code = await encodeCode({ type, sdp: SDP });
      assert.ok(code.startsWith('GB1.'), code.slice(0, 8));
      const desc = await decodeCode(code);
      assert.strictEqual(desc.type, type);
      assert.strictEqual(desc.sdp, SDP);
    }
  });
  await check('old MP1. codes are rejected', async () => {
    const code = await encodeCode({ type: 'offer', sdp: SDP });
    await assert.rejects(
      decodeCode('MP1.' + code.slice('GB1.'.length)),
      /GB1\. で始まる/);
  });
  await check('code without candidates is refused at encode', async () => {
    await assert.rejects(
      encodeCode({ type: 'offer', sdp: 'v=0\r\na=fingerprint:sha-256 AA\r\n' }),
      /接続候補を取得できませんでした/);
  });
  console.log(passed + ' passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
