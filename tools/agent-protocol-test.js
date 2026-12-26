// Agent (signal-only) participation: protocol validation, target
// page picking, and an encrypted signaling round-trip between an
// agent client and a host substitute over the mock transport.
'use strict';
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

global.window = globalThis;
const Protocol = require('../agent-protocol.js');
require('../ghost-band-config.js');
require('../pusher-signaling.js');
const Signaling = globalThis.MPPusherSignaling;

let passed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed++;
    console.log('ok - ' + name);
  });
}

async function main() {
  const identity = {
    ownerId: 'agent-1', name: '佐竹のエージェント', color: '#e53935',
  };

  await check('sanitize stamps ownership, ignores wire owner', () => {
    const obj = Protocol.sanitizeAgentObject({
      id: 'o-1', pageId: 'pg-1', type: 'symbol', symbol: 'heart',
      x: 0.4, y: 0.3, w: 0.08, h: 0.08,
      ownerId: 'someone-else', ownerName: '別人', color: '#000000',
    }, identity);
    assert.equal(obj.ownerId, 'agent-1');
    assert.equal(obj.ownerName, '佐竹のエージェント');
    assert.equal(obj.color, '#e53935');
    assert.equal(obj.symbol, 'heart');
  });

  await check('sanitize rejects unknown type and bad id', () => {
    assert.equal(Protocol.sanitizeAgentObject(
      { id: 'o-1', pageId: 'pg-1', type: 'script', x: 0, y: 0 },
      identity), null);
    assert.equal(Protocol.sanitizeAgentObject(
      { id: '../x', pageId: 'pg-1', type: 'rect', x: 0, y: 0 },
      identity), null);
    assert.equal(Protocol.sanitizeAgentObject(
      { id: 'o-1', type: 'rect', x: 0, y: 0 }, identity), null);
  });

  await check('sanitize clamps coords and caps sticky text', () => {
    const obj = Protocol.sanitizeAgentObject({
      id: 'o-2', pageId: 'pg-1', type: 'sticky',
      text: 'あ'.repeat(5000), x: 0.9, y: -1, w: 0.5, h: 0.5,
    }, identity);
    assert.equal(obj.x, 0.9);
    assert.equal(obj.y, 0);
    assert.ok(obj.x + obj.w <= 1);
    assert.equal(obj.text.length, Protocol.MAX_TEXT_LENGTH);
    assert.equal(Protocol.sanitizeAgentObject({
      id: 'o-3', pageId: 'pg-1', type: 'sticky', text: '',
      x: 0, y: 0,
    }, identity), null);
  });

  await check('batch cap', () => {
    const list = Array.from({ length: 80 }, (_, i) => ({
      id: 'o-' + i, pageId: 'pg-1', type: 'marker',
      x: 0.1, y: 0.1, w: 0.1, h: 0.05,
    }));
    assert.equal(
      Protocol.sanitizeAgentObjects(list, identity).length,
      Protocol.MAX_OBJECTS_PER_BATCH);
  });

  await check('pickTargetPage prefers pageId over url', () => {
    const pages = [
      { pageId: 'pg-a', url: 'https://example.com/a', title: 'A' },
      { pageId: 'pg-b', url: 'https://example.com/b', title: 'B' },
    ];
    assert.equal(Protocol.pickTargetPage(
      pages, 'pg-b', 'https://example.com/a').page.pageId, 'pg-b');
    assert.equal(Protocol.pickTargetPage(
      pages, 'pg-gone', 'https://example.com/a').via, 'url');
    assert.equal(Protocol.pickTargetPage(
      pages, 'pg-gone', 'https://example.com/c').page, null);
  });

  await check('summarizePages drops internals', () => {
    const [page] = Protocol.summarizePages([{
      pageId: 'pg-a', title: 'A', url: 'https://example.com/a',
      shared: true, commentsEnabled: true, isCurrent: false,
      tabId: 123, lastScreenshot: 'data:...',
    }]);
    assert.deepEqual(Object.keys(page).sort(), [
      'commentsEnabled', 'isCurrent', 'pageId', 'shared',
      'title', 'url',
    ]);
  });

  await check('encrypted agent round-trip over mock transport', async () => {
    // BroadcastChannel mock is selected by ?pusherMock=1 in a
    // browser; in Node, inject the same shape directly.
    const transport = () => {
      const bus = new BroadcastChannel('mp-pusher-mock-test');
      return {
      subscribe(channel, onEvent, onStatus) {
        const handler = (event) => {
          if (event.data && event.data.channel === channel) {
            onEvent(event.data.data);
          }
        };
        bus.addEventListener('message', handler);
        if (onStatus) {
          setTimeout(() => onStatus({ type: 'subscribed' }), 0);
        }
        return () => bus.removeEventListener('message', handler);
      },
      async trigger(channel, dataString) {
        bus.postMessage({ channel, data: JSON.parse(dataString) });
      },
      _close() { bus.close(); },
      };
    };
    const meetingId = 'test-meeting';
    const code = '123456';
    const hostSeen = [];
    const host = await Signaling.createClient({
      meetingId, code, transport: transport(),
      selfId: 'host-1',
      onMessage(payload, matchedCode) {
        hostSeen.push({ payload, matchedCode });
        if (payload.kind === 'join-request') {
          host.send({
            kind: 'join-accepted', to: payload.participantId,
            attemptId: payload.attemptId,
            identityAssignment: { color: '#e53935' },
            pages: [{ pageId: 'pg-1', title: 'T', url: 'u',
              shared: true, commentsEnabled: true, isCurrent: true }],
          }, matchedCode);
        }
        if (payload.kind === 'agent-annotations') {
          for (const obj of payload.objects) {
            host.send({
              kind: 'agent-event', to: payload.participantId,
              attemptId: payload.attemptId,
              event: 'object-accepted', id: obj.id,
            }, matchedCode);
          }
        }
      },
    });
    const agentSeen = [];
    const agent = await Signaling.createClient({
      meetingId, code, transport: transport(),
      selfId: 'agent-self',
      onMessage(payload) { agentSeen.push(payload); },
    });
    await agent.send({
      kind: 'join-request', participantId: 'agent-1',
      attemptId: 'attempt-1', name: '佐竹のエージェント',
      participantKind: 'agent', transport: 'signal',
    });
    await new Promise((r) => setTimeout(r, 300));
    const accepted = agentSeen.find((p) => p.kind === 'join-accepted');
    assert.ok(accepted, 'join-accepted received');
    assert.equal(accepted.pages[0].pageId, 'pg-1');
    await agent.send({
      kind: 'agent-annotations', participantId: 'agent-1',
      attemptId: 'attempt-1',
      objects: [{ id: 'o-1', pageId: 'pg-1', type: 'symbol',
        symbol: 'heart', x: 0.4, y: 0.3, w: 0.08, h: 0.08 }],
    });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(agentSeen.some((p) =>
      p.kind === 'agent-event' && p.event === 'object-accepted'));
    assert.ok(hostSeen.every((entry) =>
      entry.matchedCode === code));
    agent.close();
    host.close();
  });

  await check('agent script rejects a bad code without network', () => {
    const script = path.join(__dirname, '..', 'skills',
      'ghost-band-agent', 'scripts', 'agent-join.mjs');
    assert.throws(() => execFileSync(process.execPath,
      [script, '--code', 'abc', '--name', 'x', '--symbol', 'heart'],
      { stdio: 'pipe' }));
  });

  console.log(passed + ' passed');
  // BroadcastChannel handles would keep the process alive.
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
