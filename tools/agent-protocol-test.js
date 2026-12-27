// Agent participation (no shared image): protocol validation, target
// page picking, and an encrypted signaling round-trip between an
// agent client and a host substitute over the mock transport.
'use strict';
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

global.window = globalThis;
const Protocol = require('../src/lib/agent-protocol.js');
const MPShapes = require('../src/lib/shapes.js');
require('../src/lib/ghost-band-config.js');
require('../src/lib/pusher-signaling.js');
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
      shared: true, annotationsEnabled: true, isCurrent: false,
      tabId: 123, lastScreenshot: 'data:...',
    }]);
    assert.deepEqual(Object.keys(page).sort(), [
      'annotationsEnabled', 'isCurrent', 'pageId', 'shared',
      'title', 'url',
    ]);
    // A page hidden from participants is hidden from agents
    // too: no title/URL to aim at.
    const visible = Protocol.summarizePages([
      { pageId: 'pg-a', title: 'A', url: 'https://example.com/a' },
      { pageId: 'pg-b', title: 'B', url: 'https://example.com/b',
        hiddenFromParticipants: true },
    ]);
    assert.deepEqual(visible.map((p) => p.pageId), ['pg-a']);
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
              shared: true, annotationsEnabled: true, isCurrent: true }],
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

  await check('quote occurrences: one, many, none, context', () => {
    const page = '文字は当時のMacの書体Genevaで、' +
      'スリコモニターの画素と1対1で描くことで、' +
      '小さい画面でもにじみにくくしています。' +
      'スリコの筐体は小さい。';
    assert.equal(Protocol.findQuoteOccurrences(
      page, 'スリコモニターの画素').length, 1);
    assert.equal(Protocol.findQuoteOccurrences(
      page, 'スリコ').length, 2);
    assert.equal(Protocol.findQuoteOccurrences(
      page, '存在しない文字列').length, 0);
    // Longer context disambiguates.
    assert.equal(Protocol.findQuoteOccurrences(
      page, 'にじみにくくしています。スリコの筐体').length, 1);
    // Whitespace differences do not defeat the quote.
    assert.equal(Protocol.findQuoteOccurrences(
      'a  b\nc', 'a b c').length, 1);
    // Overlong quotes are refused.
    assert.equal(Protocol.findQuoteOccurrences(
      page, 'あ'.repeat(301)).length, 0);
  });

  await check('quote request validation and rect anchoring', () => {
    const req = Protocol.sanitizeQuoteRequest({
      id: 'o-q', pageId: 'pg-1', type: 'line',
      quote: ' 前後を含む引用 ', occurrence: 2,
    }, identity);
    assert.equal(req.quote, '前後を含む引用');
    assert.equal(req.occurrence, 2);
    assert.equal(Protocol.sanitizeQuoteRequest({
      id: 'o-q', pageId: 'pg-1', type: 'line', quote: 'x',
    }, identity), null);
    const line = Protocol.quoteObjectFromRect(req,
      { x: 0.2, y: 0.3, w: 0.4, h: 0.02 }, identity);
    assert.equal(line.type, 'line');
    assert.equal(line.x, 0.2);
    assert.ok(Math.abs(line.y - 0.32) < 1e-9);
    assert.equal(line.ownerId, 'agent-1');
    const pin = Protocol.quoteObjectFromRect(
      Protocol.sanitizeQuoteRequest({
        id: 'o-p', pageId: 'pg-1', type: 'symbol',
        symbol: 'pin', quote: '引用文です',
      }, identity),
      { x: 0.5, y: 0.5, w: 0.1, h: 0.02 }, identity);
    assert.equal(pin.symbol, 'pin');
    assert.ok(Math.abs(pin.x - 0.475) < 1e-9);
  });

  await check('quote target: word position, several picks', () => {
    const quote = 'スリコの筐体とスリコモニターと' +
      '低解像度のスリコの自撮りモニター';
    const req = Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'symbol', symbol: 'pin',
      quote, target: 'スリコ', targetOccurrences: [1, 3],
    }, identity);
    assert.deepEqual(req.targetOccurrences, [1, 3]);
    // Default pick is the first occurrence; duplicates collapse.
    assert.deepEqual(Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'symbol',
      quote, target: 'スリコ',
    }, identity).targetOccurrences, [1]);
    assert.deepEqual(Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'symbol',
      quote, target: 'スリコ', targetOccurrences: [2, 2],
    }, identity).targetOccurrences, [2]);
    const match = {
      x: 0.1, y: 0.2, w: 0.8, h: 0.02, inView: true,
      rects: [{ x: 0.1, y: 0.2, w: 0.8, h: 0.02 }],
      targets: [
        { x: 0.1, y: 0.2, w: 0.03, h: 0.02, inView: true },
        { x: 0.4, y: 0.2, w: 0.03, h: 0.02, inView: true },
        { x: 0.7, y: 0.2, w: 0.03, h: 0.02, inView: true },
      ],
    };
    const anchored = Protocol.quoteObjectsFromMatch(
      req, match, identity);
    assert.equal(anchored.error, null);
    assert.equal(anchored.objects.length, 2);
    // 1st and 3rd occurrence, centred on the word, not the quote
    // start; ids are derived per object.
    assert.equal(anchored.objects[0].id, 'o-t-x1');
    assert.ok(Math.abs(
      anchored.objects[0].x + anchored.objects[0].w / 2 -
      0.115) < 1e-9);
    assert.equal(anchored.objects[1].id, 'o-t-x2');
    assert.ok(Math.abs(
      anchored.objects[1].x + anchored.objects[1].w / 2 -
      0.715) < 1e-9);
    assert.equal(anchored.targetCount, 3);
  });

  await check('quote target: missing word and bad picks', () => {
    const quote = '文字は当時のMacの書体Genevaで、' +
      'スリコモニターの画素と1対1で描くことで';
    // Target not inside the quote: refused at validation.
    assert.equal(Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'symbol',
      quote, target: '存在しない語',
    }, identity), null);
    // Target with line/marker is a contradiction: refused.
    assert.equal(Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'line',
      quote, target: 'スリコ',
    }, identity), null);
    // Out-of-range and non-integer picks are refused.
    for (const picks of [[0], [21], [1.5], ['1']]) {
      assert.equal(Protocol.sanitizeQuoteRequest({
        id: 'o-t', pageId: 'pg-1', type: 'symbol',
        quote, target: 'スリコ', targetOccurrences: picks,
      }, identity), null);
    }
    // Picked occurrence does not exist in the matched passage.
    const req = Protocol.sanitizeQuoteRequest({
      id: 'o-t', pageId: 'pg-1', type: 'symbol',
      quote, target: 'スリコ', targetOccurrences: [2],
    }, identity);
    const missing = Protocol.quoteObjectsFromMatch(req, {
      x: 0.1, y: 0.2, w: 0.8, h: 0.02, inView: true,
      targets: [{ x: 0.4, y: 0.2, w: 0.03, h: 0.02,
        inView: true }],
    }, identity);
    assert.equal(missing.error, 'target-not-found');
    assert.equal(missing.targetCount, 1);
    assert.equal(missing.targetOccurrence, 2);
    assert.equal(missing.objects.length, 0);
    // Target word off-screen: not anchored off-view.
    const offView = Protocol.quoteObjectsFromMatch(
      Protocol.sanitizeQuoteRequest({
        id: 'o-t', pageId: 'pg-1', type: 'symbol',
        quote, target: 'スリコ',
      }, identity), {
        x: 0.1, y: 4.5, w: 0.8, h: 0.02, inView: false,
        targets: [{ x: 0.4, y: 4.5, w: 0.03, h: 0.02,
          inView: false }],
      }, identity);
    assert.equal(offView.error, 'not-in-view');
  });

  await check('quote line/marker span wrapped range per line',
    () => {
      const match = {
        x: 0.1, y: 0.2, w: 0.8, h: 0.06, inView: true,
        rects: [
          { x: 0.1, y: 0.2, w: 0.8, h: 0.02 },
          { x: 0.1, y: 0.24, w: 0.5, h: 0.02 },
        ],
      };
      const line = Protocol.quoteObjectsFromMatch(
        Protocol.sanitizeQuoteRequest({
          id: 'o-l', pageId: 'pg-1', type: 'line',
          quote: '複数行にまたがる引用文です',
        }, identity), match, identity);
      assert.equal(line.objects.length, 2);
      assert.equal(line.objects[0].id, 'o-l-x1');
      assert.ok(Math.abs(line.objects[0].y - 0.22) < 1e-9);
      assert.equal(line.objects[0].w, 0.8);
      assert.equal(line.objects[1].id, 'o-l-x2');
      assert.ok(Math.abs(line.objects[1].y - 0.26) < 1e-9);
      assert.equal(line.objects[1].w, 0.5);
      assert.ok(!line.partial);
      // Wrapped lines share a groupId so screens label the group
      // once; a single visible line needs no group.
      assert.equal(line.objects[0].groupId, 'o-l');
      assert.equal(line.objects[1].groupId, 'o-l');
      const marker = Protocol.quoteObjectsFromMatch(
        Protocol.sanitizeQuoteRequest({
          id: 'o-m', pageId: 'pg-1', type: 'marker',
          quote: '複数行にまたがる引用文です',
        }, identity), match, identity);
      assert.equal(marker.objects.length, 2);
      assert.equal(marker.objects[1].h, 0.02);
      // Off-screen lines are skipped, not clamped into view.
      const partial = Protocol.quoteObjectsFromMatch(
        Protocol.sanitizeQuoteRequest({
          id: 'o-l', pageId: 'pg-1', type: 'line',
          quote: '複数行にまたがる引用文です',
        }, identity), {
          ...match,
          rects: [match.rects[0],
            { x: 0.1, y: 1.2, w: 0.5, h: 0.02 }],
        }, identity);
      assert.equal(partial.objects.length, 1);
      assert.equal(partial.objects[0].id, 'o-l');
      assert.equal(partial.objects[0].groupId, undefined);
      assert.equal(partial.partial, true);
      // Nothing on screen: reported, not anchored.
      const none = Protocol.quoteObjectsFromMatch(
        Protocol.sanitizeQuoteRequest({
          id: 'o-l', pageId: 'pg-1', type: 'line',
          quote: '複数行にまたがる引用文です',
        }, identity), {
          x: 0.1, y: 4.5, w: 0.8, h: 0.02, inView: false,
          rects: [{ x: 0.1, y: 4.5, w: 0.8, h: 0.02 }],
        }, identity);
      assert.equal(none.error, 'not-in-view');
    });

  await check('derived ids avoid other request ids in batch',
    () => {
      const req = Protocol.sanitizeQuoteRequest({
        id: 'q', pageId: 'pg-1', type: 'symbol',
        quote: 'スリコとスリコ', target: 'スリコ',
        targetOccurrences: [1, 2],
      }, identity);
      const anchored = Protocol.quoteObjectsFromMatch(req, {
        x: 0.1, y: 0.2, w: 0.5, h: 0.02, inView: true,
        targets: [
          { x: 0.1, y: 0.2, w: 0.03, h: 0.02, inView: true },
          { x: 0.3, y: 0.2, w: 0.03, h: 0.02, inView: true },
        ],
      }, identity, { reservedIds: ['q', 'q-x1', 'q-x2'] });
      const ids = anchored.objects.map((o) => o.id);
      assert.ok(!ids.includes('q-x1') && !ids.includes('q-x2'));
      assert.equal(new Set(ids).size, 2);
    });

  await check('same-line rects merge, columns stay apart', () => {
    // Element box + its text fragments on one line overlap.
    const merged = Protocol.mergeRectsByLine([
      { x: 0.1, y: 0.2, w: 0.8, h: 0.02 },
      { x: 0.3, y: 0.2, w: 0.1, h: 0.02 },
      { x: 0.41, y: 0.2, w: 0.49, h: 0.02 },
      { x: 0.1, y: 0.24, w: 0.5, h: 0.02 },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].w, 0.8);
    // A containing rect arriving after an unrelated rect still
    // merges with the fragment it contains.
    assert.equal(Protocol.mergeRectsByLine([
      { x: 0.1, y: 0.2, w: 0.2, h: 0.02 },
      { x: 0.7, y: 0.2, w: 0.2, h: 0.02 },
      { x: 0.05, y: 0.2, w: 0.4, h: 0.02 },
    ]).length, 2);
    // Same height, far apart horizontally: two columns.
    assert.equal(Protocol.mergeRectsByLine([
      { x: 0.05, y: 0.2, w: 0.2, h: 0.02 },
      { x: 0.7, y: 0.2, w: 0.2, h: 0.02 },
    ]).length, 2);
  });

  await check('existing peer: agent rejoin replaces, human rejects',
    () => {
      const agentPeer = {
        attemptId: 'a1', status: 'connected', signalOnly: true,
      };
      // Same agent, new run: replace the stale peer (its leave
      // may never have arrived) instead of already-joined.
      assert.equal(Protocol.existingPeerAction(agentPeer,
        { attemptId: 'a2', signalOnly: true }), 'replace');
      // Retry of the same attempt: acknowledge again.
      assert.equal(Protocol.existingPeerAction(agentPeer,
        { attemptId: 'a1', signalOnly: true }), 'ack');
      // Connected human peer, new attempt: explicit rejection.
      assert.equal(Protocol.existingPeerAction(
        { attemptId: 'a1', status: 'connected', signalOnly: false },
        { attemptId: 'a2', signalOnly: false }),
        'reject-already-joined');
      // Agent joining while the same identity's human tab is in:
      // still rejected (that tab is the live participant).
      assert.equal(Protocol.existingPeerAction(
        { attemptId: 'a1', status: 'connected', signalOnly: false },
        { attemptId: 'a2', signalOnly: true }),
        'reject-already-joined');
      // Not-yet-connected peer: replace as before.
      assert.equal(Protocol.existingPeerAction(
        { attemptId: 'a1', status: 'waiting-offer',
          signalOnly: false },
        { attemptId: 'a2', signalOnly: false }), 'replace');
      assert.equal(Protocol.existingPeerAction(null,
        { attemptId: 'a2', signalOnly: true }), 'new');
    });

  await check('join failure text splits by presence and reason',
    () => {
      // No host-presence: code verified, but nobody listening.
      assert.match(Protocol.joinFailureText({ presenceCount: 0 }),
        /応答信号が届いていません/);
      assert.match(Protocol.joinFailureText({ presenceCount: 3 }),
        /応答信号は届いています（3件）/);
      assert.match(Protocol.joinFailureText(
        { reason: 'meeting-ended' }), /セッションが終了/);
      assert.match(Protocol.joinFailureText(
        { reason: 'already-joined' }), /既にこのセッションに参加/);
      assert.match(Protocol.joinFailureText(
        { reason: 'signaling-closed' }), /接続用のチャネル/);
      assert.match(Protocol.joinFailureText(
        { reason: 'expired' }), /期限が切れ/);
      // The agent copy of the reject wording must match the
      // participant page original in shapes.js.
      assert.deepEqual(Protocol.JOIN_REJECT_TEXT,
        MPShapes.JOIN_REJECT_TEXT);
    });

  await check('lost ack leaves only unsettled for re-send', () => {
    // Real device 2026-12-26: the underline was drawn but its
    // acknowledgement never arrived, and the client reported
    // failure. Unsettled requests are re-sent (idempotent by id)
    // until every expanded object is answered.
    const objects = [{ id: 'q1' }, { id: 'o2' }];
    const expansions = new Map([['q1', ['q1-x1', 'q1-x2']]]);
    const results = new Map([['q1-x1', 'accepted']]);
    assert.equal(
      Protocol.annotationSettled(objects[0], results, expansions),
      false);
    assert.deepEqual(
      Protocol.unsettledAnnotations(objects, results, expansions)
        .map((o) => o.id),
      ['q1', 'o2']);
    assert.equal(
      Protocol.annotationOutcome(objects[0], results, expansions),
      null);
    results.set('q1-x2', 'accepted');
    results.set('o2', 'rejected');
    assert.deepEqual(
      Protocol.unsettledAnnotations(objects, results, expansions),
      []);
    assert.equal(
      Protocol.annotationOutcome(objects[0], results, expansions),
      'accepted');
    assert.equal(
      Protocol.annotationOutcome(objects[1], results, expansions),
      'rejected');
    // The client script actually re-sends unsettled requests and
    // does not call a possibly-placed annotation a plain failure.
    const fs = require('node:fs');
    const script = fs.readFileSync(path.join(__dirname, '..',
      'skills', 'ghost-band-agent', 'scripts', 'agent-join.mjs'),
      'utf8');
    assert.ok(script.includes('unsettledAnnotations'));
    assert.ok(script.includes('置かれている可能性'));
    // Host replays the original expansion on a re-sent quote
    // request (no re-search, same derived ids), and the
    // background acknowledges an identical re-send of a stored
    // annotation instead of rejecting it after a tab switch.
    const host = fs.readFileSync(
      path.join(__dirname, '..', 'src/host/host.js'), 'utf8');
    assert.ok(host.includes('peer.agentAnchored'));
    assert.ok(host.includes('peer.agentQuoteInFlight'),
      'in-flight quote search is not duplicated by a retry');
    const bg = fs.readFileSync(
      path.join(__dirname, '..', 'src/background/background.js'), 'utf8');
    assert.ok(bg.includes('identical re-send'));
  });

  await check('word pickup: every in-view occurrence marked',
    () => {
      const req = Protocol.sanitizeWordRequest({
        id: 'w-1', pageId: 'pg-1', type: 'symbol',
        symbol: 'heart', target: 'Mac', all: true,
      }, identity);
      assert.equal(req.symbol, 'heart');
      // Smaller default than a single quote symbol: several land
      // at once and must not hide the text.
      assert.equal(req.size, Protocol.DEFAULT_WORD_SYMBOL_SIZE);
      assert.ok(req.size < Protocol.DEFAULT_QUOTE_SYMBOL_SIZE);
      const matches = [
        { x: 0.3, y: 0.2, w: 0.03, h: 0.02, inView: true,
          context: '左のウインドウにはMac miniの' },
        { x: 0.4, y: 0.5, w: 0.03, h: 0.02, inView: true,
          context: '文字は当時のMacの書体Genevaで' },
        { x: 0.4, y: 4.5, w: 0.03, h: 0.02, inView: false,
          context: '下の方のMac' },
      ];
      const placed = Protocol.wordObjectsFromMatches(
        req, matches, identity, { total: 3 });
      assert.equal(placed.error, null);
      assert.equal(placed.objects.length, 2);
      assert.equal(placed.total, 3);
      assert.equal(placed.inViewCount, 2);
      assert.equal(placed.outOfView.length, 1);
      assert.equal(placed.outOfView[0].index, 3);
      assert.equal(placed.partial, true);
      // Centred on each word, one shared label group.
      assert.ok(Math.abs(
        placed.objects[0].x + placed.objects[0].w / 2 -
        0.315) < 1e-9);
      assert.equal(placed.objects[0].groupId, 'w-1');
      assert.equal(placed.objects[1].groupId, 'w-1');
      assert.equal(placed.objects[0].symbol, 'heart');
      assert.equal(placed.objects[0].w, req.size);
      // Ids follow the page-wide occurrence index: re-asking
      // after a scroll (only the 3rd occurrence now in view)
      // keeps its id and does not reuse the 1st one's.
      const again = Protocol.wordObjectsFromMatches(req, [
        { index: 3, x: 0.4, y: 0.3, w: 0.03, h: 0.02,
          inView: true, context: '下の方のMac' },
      ], identity, { total: 3, inViewTotal: 1 });
      assert.equal(again.objects[0].id, 'w-1-x3');
      assert.equal(placed.outOfViewCount, 1);
      // Off-view count stays exact past the candidate cap.
      const capped = Protocol.wordObjectsFromMatches(req, [
        { index: 1, x: 0.3, y: 0.2, w: 0.03, h: 0.02,
          inView: true, context: 'Mac' },
        ...Array.from({ length: 20 }, (_, i) => ({
          index: i + 2, x: 0.3, y: 2 + i, w: 0.03, h: 0.02,
          inView: false, context: 'Mac',
        })),
      ], identity, { total: 31, inViewTotal: 1 });
      assert.equal(capped.outOfView.length, 20);
      assert.equal(capped.outOfViewCount, 30);
      assert.notEqual(again.objects[0].id,
        placed.objects[0].id);
    });

  await check('word pickup: none, off-view, too many, size',
    () => {
      const req = Protocol.sanitizeWordRequest({
        id: 'w-1', pageId: 'pg-1', symbol: 'heart',
        target: 'Mac', all: true, size: 0.04,
      }, identity);
      assert.equal(req.size, 0.04);
      // Size bounds: visible, never page-filling.
      assert.equal(Protocol.clampSymbolSize(0.001, 0.04),
        Protocol.MIN_SYMBOL_SIZE);
      assert.equal(Protocol.clampSymbolSize(1, 0.04),
        Protocol.MAX_SYMBOL_SIZE);
      assert.equal(Protocol.clampSymbolSize('x', 0.04), 0.04);
      // Quote symbols take --size too (小さなハート).
      assert.equal(Protocol.sanitizeQuoteRequest({
        id: 'o-q', pageId: 'pg-1', type: 'symbol',
        symbol: 'heart', quote: 'Mac miniのCPU使用率',
        target: 'Mac', size: 0.04,
      }, identity).size, 0.04);
      const none = Protocol.wordObjectsFromMatches(
        req, [], identity, { total: 0 });
      assert.equal(none.error, 'not-found');
      const offView = Protocol.wordObjectsFromMatches(req, [
        { x: 0.4, y: 4.5, w: 0.03, h: 0.02, inView: false,
          context: '下の方のMac' },
      ], identity, { total: 1 });
      assert.equal(offView.error, 'not-in-view');
      assert.equal(offView.outOfView.length, 1);
      assert.equal(offView.objects.length, 0);
      // More in view than the cap: place none, report the count,
      // rather than marking an arbitrary subset.
      const many = Array.from(
        { length: Protocol.MAX_WORD_PLACED + 1 }, (_, i) => ({
          x: 0.1, y: i * 0.04, w: 0.03, h: 0.02,
          inView: true, context: 'Mac',
        }));
      const tooMany = Protocol.wordObjectsFromMatches(
        req, many, identity, { total: many.length });
      assert.equal(tooMany.error, 'too-many');
      assert.equal(tooMany.objects.length, 0);
      assert.equal(tooMany.inViewCount, many.length);
      // Validation: symbol only, target required, all required.
      assert.equal(Protocol.sanitizeWordRequest({
        id: 'w-1', pageId: 'pg-1', type: 'line',
        target: 'Mac', all: true,
      }, identity), null);
      assert.equal(Protocol.sanitizeWordRequest({
        id: 'w-1', pageId: 'pg-1', target: '', all: true,
      }, identity), null);
      assert.equal(Protocol.sanitizeWordRequest({
        id: 'w-1', pageId: 'pg-1', target: 'Mac',
      }, identity), null);
    });

  await check('agent script validates --all without network',
    () => {
      const script = path.join(__dirname, '..', 'skills',
        'ghost-band-agent', 'scripts', 'agent-join.mjs');
      const run = (extra) => {
        try {
          execFileSync(process.execPath,
            [script, '--code', '123456', '--name', 'x', ...extra],
            { stdio: 'pipe' });
        } catch (e) {
          return String(e.stderr || '');
        }
        return '';
      };
      // --all needs --target, and takes no quote. The stderr
      // must name the argument problem: a network or load
      // failure must not pass as validation.
      assert.match(run(['--all', '--symbol', 'heart']),
        /--all には --target/);
      assert.match(run(
        ['--all', '--target', 'Mac', '--quote', 'Mac mini']),
        /--quote とは一緒に指定しないで/);
      assert.match(run(['--target', 'Mac', '--symbol', 'heart']),
        /--target は --quote か --all/);
      // The client waits for a late pages event instead of
      // failing on an empty list, and the host acks with a
      // freshly fetched page list.
      const fs = require('node:fs');
      const client = fs.readFileSync(script, 'utf8');
      assert.ok(client.includes('pagesDeadline'));
      const host = fs.readFileSync(
        path.join(__dirname, '..', 'src/host/host.js'), 'utf8');
      assert.ok(host.includes('freshAgentPages'));
      assert.ok(host.includes('wordObjectsFromMatches'));
    });

  await check('agent script rejects a bad code without network', () => {
    const script = path.join(__dirname, '..', 'skills',
      'ghost-band-agent', 'scripts', 'agent-join.mjs');
    assert.throws(() => execFileSync(process.execPath,
      [script, '--code', 'abc', '--name', 'x', '--symbol', 'heart'],
      { stdio: 'pipe' }));
  });

  await check('agent participation defaults on, off only explicit',
    () => {
      assert.equal(Protocol.normalizeAgentParticipation(undefined),
        true);
      assert.equal(Protocol.normalizeAgentParticipation(null), true);
      assert.equal(Protocol.normalizeAgentParticipation(true), true);
      assert.equal(Protocol.normalizeAgentParticipation(false),
        false);
      assert.match(
        Protocol.joinFailureText({ reason: 'agent-not-allowed' }),
        /エージェントの参加.*オフ/);
    });

  await check('page-info text chunks fit and reassemble', () => {
    assert.deepEqual(Protocol.chunkPageInfoText(''), ['']);
    const text = 'あ'.repeat(Protocol.PAGE_INFO_CHUNK_CHARS * 2 + 5);
    const chunks = Protocol.chunkPageInfoText(text);
    assert.equal(chunks.length, 3);
    assert.equal(chunks.join(''), text);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= Protocol.PAGE_INFO_CHUNK_CHARS);
      // Base64 ciphertext of the UTF-8 bytes must stay inside
      // the 10240-byte signaling payload cap.
      assert.ok(Buffer.byteLength(chunk, 'utf8') * 4 / 3 < 10240);
    }
    const over = Protocol.chunkPageInfoText(
      'x'.repeat(Protocol.MAX_PAGE_INFO_CHARS + 100));
    assert.equal(over.join('').length,
      Protocol.MAX_PAGE_INFO_CHARS);
  });

  await check('page-info wiring is present on both sides', () => {
    const fs = require('node:fs');
    const read = (name) => fs.readFileSync(
      path.join(__dirname, '..', name), 'utf8');
    const host = read('src/host/host.js');
    assert.ok(host.includes('agent-participation-checkbox'));
    assert.ok(host.includes('disconnectAgentPeers'));
    assert.ok(host.includes("reason: 'agent-not-allowed'"));
    assert.ok(host.includes('agent-page-info-result'));
    const background = read('src/background/background.js');
    assert.ok(background.includes('set-agent-participation'));
    assert.ok(background.includes('requestPageInfo'));
    const content = read('src/content/content.js');
    assert.ok(content.includes('extractPageInfo'));
    const client = read(
      'skills/ghost-band-agent/scripts/agent-join.mjs');
    assert.ok(client.includes('--page-info'));
    assert.ok(client.includes('agent-page-info'));
  });

  console.log(passed + ' passed');
  // BroadcastChannel handles would keep the process alive.
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
