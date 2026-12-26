// Node unit tests for archive.js (record HTML / validation / names).
// Run: node tools/archive-test.js
'use strict';
const assert = require('assert');
const MPArchive = require('../src/lib/archive.js');
// Canvas Path2D stand-in for symbol glyph drawing.
global.Path2D = class { constructor(d) { this.d = d; } };

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

const archive = {
  format: 'ghost-band-archive',
  version: 1,
  startedAt: new Date('2026-12-23T10:00:00+09:00').getTime(),
  endedAt: new Date('2026-12-23T11:00:00+09:00').getTime(),
  pages: [{
    pageId: 'p1', url: 'https://example.com/a?x=1',
    canonicalUrl: 'https://example.com/a?x=1',
    title: '会議ページ<script>',
    screenshot: 'data:image/jpeg;base64,/9j/abc',
  }, {
    pageId: 'p2', url: 'https://example.com/b',
    canonicalUrl: 'https://example.com/b',
    title: '画像なしページ', screenshot: null,
  }],
  annotations: [{
    id: 'o1', pageId: 'p1', ownerId: 'u1', ownerName: '赤いキツネ',
    color: '#e53935', type: 'sticky', x: 0.1, y: 0.2, w: 0.2, h: 0.15,
    text: 'ここを確認\n2行目', createdAt: archive0(),
    resolved: true, resolvedBy: 'ホスト',
    resolvedAt: archive0() + 60000, carriedOver: false,
  }, {
    id: 'o2', pageId: 'p1', ownerId: 'u2', ownerName: '青いクジラ',
    color: '#1e88e5', type: 'rect', x: 0.5, y: 0.5, w: 0.2, h: 0.2,
    text: '', createdAt: null, resolved: false,
    resolvedBy: null, resolvedAt: null, carriedOver: true,
  }],
  participants: [{
    ownerId: 'u1', name: '赤いキツネ', color: '#e53935',
    kind: 'human', method: 'remote',
    events: [
      { kind: 'joined', at: archive0() },
      { kind: 'meeting-ended', at: archive0() + 3600000 },
    ],
  }],
};
function archive0() {
  return new Date('2026-12-23T10:05:00+09:00').getTime();
}

check('validate accepts v1 archive', () => {
  assert.strictEqual(MPArchive.validateArchive(archive).ok, true);
});
check('validate rejects other JSON', () => {
  assert.strictEqual(MPArchive.validateArchive({}).ok, false);
  assert.strictEqual(MPArchive.validateArchive(null).ok, false);
  assert.strictEqual(MPArchive.validateArchive(
    { ...archive, version: 2 }).ok, false);
});
check('filename carries date and title', () => {
  const name = MPArchive.archiveFilename(archive, 'json');
  assert.ok(/^ghost-band-20261223-\d{4}-/.test(name), name);
  assert.ok(name.endsWith('.json'), name);
  assert.ok(!name.includes('<'), name);
});
check('record HTML is a single self-contained file', () => {
  const html = MPArchive.buildRecordHtml(archive);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('data:image/jpeg;base64,/9j/abc'));
  assert.ok(!html.includes('src="http'), 'no external resources');
});
check('record HTML escapes titles and shows roster history', () => {
  const html = MPArchive.buildRecordHtml(archive);
  assert.ok(html.includes('会議ページ&lt;script&gt;'));
  assert.ok(html.includes('赤いキツネ'));
  assert.ok(html.includes('参加'));
  assert.ok(html.includes('セッション終了で切断'));
});
check('record HTML lists annotations with state', () => {
  const html = MPArchive.buildRecordHtml(archive);
  assert.ok(html.includes('ここを確認'));
  assert.ok(html.includes('解決済み（ホスト'));
  assert.ok(html.includes('未解決'));
  assert.ok(html.includes('前回以前から引き継ぎ'));
  assert.ok(html.includes('時刻不明'));
  assert.ok(html.includes('画像なしページ'));
  assert.ok(html.includes('静止画は保存されていません'));
});
check('annotation SVG fades resolved and dashes carried', () => {
  const resolved = MPArchive.annotationSvg(archive.annotations[0]);
  const carried = MPArchive.annotationSvg(archive.annotations[1]);
  assert.ok(resolved.includes('opacity="0.35"'));
  assert.ok(resolved.includes('>解決済み</text>'), 'resolved tag in SVG');
  assert.ok(carried.includes('stroke-dasharray'));
  assert.ok(carried.includes('>前回以前</text>'), 'carried tag wording');
});

check('markdown minutes carry owner, sticky text, state, time', () => {
  const md = MPArchive.buildMarkdown(archive);
  assert.ok(md.startsWith('# Ghost-Band セッションメモ'));
  assert.ok(md.includes('- [x] 赤いキツネ・付箋・解決済み（ホスト'));
  assert.ok(md.includes('  > ここを確認'));
  assert.ok(md.includes('  > 2行目'));
  assert.ok(md.includes('- [ ] 青いクジラ・四角・未解決・時刻不明・前回以前から引き継ぎ'));
  assert.ok(md.includes('画像なしページ'));
  assert.ok(md.includes('注釈はありません。'));
});
check('record HTML print variant auto-prints with print CSS', () => {
  const html = MPArchive.buildRecordHtml(archive, { autoPrint: true });
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('@page{margin:12mm}'));
  assert.ok(html.includes('window.print()'));
  const plain = MPArchive.buildRecordHtml(archive);
  assert.ok(!plain.includes('window.print()'));
});


// shapes.js: resolved fade must survive every shape branch (the
// 2026-12-23 bug reset globalAlpha to 1 before stroking), and the
// 解決済み / 前回以前 tags must be drawn.
require('../src/lib/shapes.js');
function fakeCtx() {
  const calls = [];
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
    lineJoin: '', lineCap: '', font: '', textBaseline: '',
    shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
    save() { calls.push(['save', this.globalAlpha]); },
    restore() { calls.push(['restore']); },
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
    ellipse() {}, arc() {}, rect() {}, clip() {},
    translate() {}, scale() {},
    setLineDash() {},
    measureText(t) { return { width: String(t).length * 10 }; },
    fillRect() { calls.push(['fillRect', this.globalAlpha]); },
    strokeRect() { calls.push(['strokeRect', this.globalAlpha]); },
    fill() { calls.push(['fill', this.globalAlpha]); },
    stroke() { calls.push(['stroke', this.globalAlpha]); },
    fillText(t) { calls.push(['fillText', String(t), this.globalAlpha]); },
  };
  return { ctx, calls };
}
for (const type of ['rect', 'ellipse', 'marker', 'symbol', 'sticky', 'line']) {
  check('resolved ' + type + ' strokes faded with tag', () => {
    const { ctx, calls } = fakeCtx();
    globalThis.MPShapes.drawObject(ctx,
      { type, symbol: 'star', fx1: 0, fy1: 0, fx2: 1, fy2: 1,
        color: '#e53935', ownerName: '赤いキツネ', text: 'メモ',
        resolved: true, carriedOver: true },
      { x: 10, y: 30, w: 120, h: 80 }, { label: true });
    const strokes = calls.filter((c) =>
      c[0] === 'stroke' || c[0] === 'strokeRect' ||
      c[0] === 'fill' || c[0] === 'fillRect');
    assert.ok(strokes.length > 0, 'shape drawn');
    // Marker fill is 0.35 alpha even unresolved; resolved multiplies
    // it to 0.1225. Other shapes stroke at the 0.35 base alpha.
    const limit = type === 'marker' ? 0.13 : 0.35 + 1e-9;
    assert.ok(strokes.some((c) => c[1] <= limit),
      'a faded draw: ' + JSON.stringify(strokes));
    const texts = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
    assert.ok(texts.includes('解決済み'), 'resolved tag: ' + texts);
    assert.ok(texts.includes('前回以前'), 'carried tag: ' + texts);
  });
  check('unresolved ' + type + ' strokes at full alpha, no tag', () => {
    const { ctx, calls } = fakeCtx();
    globalThis.MPShapes.drawObject(ctx,
      { type, symbol: 'star', fx1: 0, fy1: 0, fx2: 1, fy2: 1,
        color: '#e53935', ownerName: '赤いキツネ', text: 'メモ',
        resolved: false, carriedOver: false },
      { x: 10, y: 30, w: 120, h: 80 }, { label: true });
    const strokes = calls.filter((c) =>
      c[0] === 'stroke' || c[0] === 'strokeRect');
    if (type !== 'marker') {
      assert.ok(strokes.some((c) => c[1] === 1),
        'full-alpha stroke: ' + JSON.stringify(strokes));
    }
    const texts = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
    assert.ok(!texts.includes('解決済み'), 'no resolved tag');
  });
}
check('record HTML marker carries participant color, not gray', () => {
  const svg = MPArchive.annotationSvg({
    type: 'marker', color: '#fb8c00', ownerName: '佐竹',
    x: 0.1, y: 0.2, w: 0.3, h: 0.1, resolved: false, carriedOver: false,
  });
  assert.ok(svg.includes('fill="#fb8c00"'), svg);
  assert.ok(svg.includes('fill-opacity="0.35"'), svg);
  assert.ok(!svg.includes(' opacity="0.35"'), 'unresolved marker not faded: ' + svg);
  const resolvedSvg = MPArchive.annotationSvg({
    type: 'marker', color: '#fb8c00', ownerName: '佐竹',
    x: 0.1, y: 0.2, w: 0.3, h: 0.1, resolved: true, carriedOver: false,
  });
  assert.ok(resolvedSvg.includes('fill="#fb8c00"'), resolvedSvg);
  assert.ok(resolvedSvg.includes('opacity="0.35"'), resolvedSvg);
});
check('owner label is not clamped to canvas top when scrolled out', () => {
  const { ctx, calls } = fakeCtx();
  const rects = [];
  ctx.fillRect = function (x, y, w, h) { rects.push([x, y, w, h]); };
  globalThis.MPShapes.drawObject(ctx,
    { type: 'marker', color: '#fb8c00', ownerName: '佐竹',
      resolved: false, carriedOver: false },
    { x: 10, y: -80, w: 120, h: 40 }, { label: true });
  // Marker labels sit beside the shape (right of the end here,
  // vertically centred on it), off-canvas with it, not pinned at
  // y=0 where it lingered after scroll-out.
  assert.ok(rects.some((r) => r[0] === 134 && r[1] === -68),
    JSON.stringify(rects));
  assert.ok(!rects.some((r) => r[1] === 0 && r[3] === 16),
    'no label pinned at top: ' + JSON.stringify(rects));
});
check('standalone download gets public settings, no secret involved', () => {
  globalThis.window = globalThis;
  require('../src/lib/pusher-signaling.js');
  const sig = globalThis.MPPusherSignaling;
  const html = '<script>window.GHOST_BAND_CONFIG = {\n' +
    '  "pusherKey": "old-key"\n};</script>';
  const filled = sig.injectConfigIntoStandalone(html, {
    pusherKey: 'new-key', pusherCluster: 'ap3',
    authEndpoint: 'https://auth.example.test',
    participantPageUrl: 'https://example.test/',
  });
  assert.ok(filled.includes('"pusherKey": "new-key"'), filled);
  assert.ok(!filled.includes('secret'), filled);
  const untouched = sig.injectConfigIntoStandalone(html, {});
  assert.strictEqual(untouched, html);
  assert.ok(!sig.CONFIG_INCOMPLETE_MESSAGE.includes('secret'));
  assert.ok(!sig.CONFIG_INCOMPLETE_MESSAGE.includes('Pusher'));
});
console.log(passed + '/' + passed + ' passed');
