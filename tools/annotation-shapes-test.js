// Node unit tests for shapes.js (pointer trail, symbol, line) and
// the archive rendering of the new annotation types.
// Run: node tools/annotation-shapes-test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MPShapes = require('../shapes.js');
const MPArchive = require('../archive.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

function fakeCtx() {
  const calls = [];
  const ctx = { calls };
  for (const name of ['save', 'restore', 'beginPath', 'closePath',
    'moveTo', 'lineTo', 'stroke', 'fill', 'fillRect', 'strokeRect',
    'ellipse', 'arc', 'clip', 'rect', 'fillText', 'setLineDash']) {
    ctx[name] = (...args) => calls.push([name, ...args]);
  }
  ctx.measureText = (text) => ({ width: String(text).length * 6 });
  return ctx;
}

check('one fade duration shared by every screen', () => {
  assert.strictEqual(MPShapes.LASER_FADE_MS, 1800);
  for (const file of ['participant.js', 'content.js']) {
    const src = fs.readFileSync(
      path.join(__dirname, '..', file), 'utf8');
    assert.ok(src.includes(
      'const LASER_FADE_MS = window.MPShapes.LASER_FADE_MS;'), file);
    assert.ok(src.includes('normalizeLaserPoints'), file);
  }
});

check('received trail re-anchors to arrival, spacing preserved', () => {
  const now = 100000;
  // Sender clock 5s behind and 300ms of delay: using sender times
  // as-is would make every point already expired on the host.
  const points = MPShapes.normalizeLaserPoints([
    { x: 0.1, y: 0.1, t: now - 5600 },
    { x: 0.2, y: 0.2, t: now - 5300 },
  ], now);
  assert.strictEqual(points[1].t, now);
  assert.strictEqual(points[0].t, now - 300);
  assert.ok(now - points[0].t < MPShapes.LASER_FADE_MS);
});

check('symbol size is square in pixels on any stage aspect', () => {
  const size = MPShapes.symbolSize(56, 1600, 900);
  assert.ok(Math.abs(size.w * 1600 - 56) < 1e-9);
  assert.ok(Math.abs(size.h * 900 - 56) < 1e-9);
});

check('symbol draws square even from a stretched box', () => {
  const ctx = fakeCtx();
  MPShapes.drawObject(ctx,
    { type: 'symbol', symbol: 'triangle', color: '#e53935' },
    { x: 0, y: 0, w: 200, h: 80 }, {});
  const moves = ctx.calls.filter((c) => c[0] === 'moveTo');
  const lines = ctx.calls.filter((c) => c[0] === 'lineTo');
  // side = min(200, 80) = 80, centred at (100, 40)
  assert.deepStrictEqual(moves[0], ['moveTo', 100, 0]);
  assert.deepStrictEqual(lines[0], ['lineTo', 140, 80]);
  assert.deepStrictEqual(lines[1], ['lineTo', 60, 80]);
});

check('line endpoints follow direction fractions', () => {
  const p = MPShapes.lineEndpoints(
    { fx1: 1, fy1: 0, fx2: 0, fy2: 1 },
    { x: 10, y: 20, w: 100, h: 50 });
  assert.deepStrictEqual(p, { x1: 110, y1: 20, x2: 10, y2: 70 });
});

check('line styles dash and arrows draw arrowheads', () => {
  assert.deepStrictEqual(MPShapes.lineDash('solid', 4), []);
  assert.ok(MPShapes.lineDash('dashed', 4).length === 2);
  assert.ok(MPShapes.lineDash('dotted', 4).length === 2);
  const ctx = fakeCtx();
  MPShapes.drawObject(ctx,
    { type: 'line', color: '#e53935', lineStyle: 'dashed',
      arrow: 'both', fx1: 0, fy1: 0, fx2: 1, fy2: 1 },
    { x: 0, y: 0, w: 100, h: 100 }, {});
  const dashes = ctx.calls.filter((c) => c[0] === 'setLineDash');
  assert.ok(dashes.some((d) => d[1].length === 2));
  // main segment + 2 heads x 2 strokes
  const strokes = ctx.calls.filter((c) => c[0] === 'stroke');
  assert.strictEqual(strokes.length, 5);
});

check('drag-placed types need the minimum drag', () => {
  assert.strictEqual(MPShapes.MIN_DRAG_PX, 12);
  for (const type of ['rect', 'ellipse', 'marker', 'line']) {
    assert.strictEqual(MPShapes.meetsMinDrag(type, 0, 0), false, type);
    assert.strictEqual(MPShapes.meetsMinDrag(type, 3, 4), false, type);
    assert.strictEqual(MPShapes.meetsMinDrag(type, 12, 0), true, type);
    assert.strictEqual(MPShapes.meetsMinDrag(type, 9, 9), true, type);
  }
  // Click placement is the spec for symbol and sticky.
  assert.strictEqual(MPShapes.meetsMinDrag('symbol', 0, 0), true);
  assert.strictEqual(MPShapes.meetsMinDrag('sticky', 0, 0), true);
});

check('archive renders symbol and line with labels', () => {
  const archive = {
    format: 'ghost-band-archive', version: 1,
    startedAt: 0, endedAt: 60000,
    pages: [{ pageId: 'p1', url: 'https://example.com/',
      title: 'ページ', screenshot: 'data:image/jpeg;base64,/9j/abc' }],
    annotations: [
      { id: 'o1', pageId: 'p1', ownerId: 'u1', ownerName: '赤',
        color: '#e53935', type: 'symbol', symbol: 'triangle',
        x: 0.1, y: 0.1, w: 0.05, h: 0.09, createdAt: 1000 },
      { id: 'o2', pageId: 'p1', ownerId: 'u1', ownerName: '赤',
        color: '#e53935', type: 'line', lineStyle: 'dashed',
        arrow: 'both', fx1: 0, fy1: 1, fx2: 1, fy2: 0,
        x: 0.2, y: 0.2, w: 0.3, h: 0.2, createdAt: 2000 },
    ],
    participants: [],
  };
  const html = MPArchive.buildRecordHtml(archive, {});
  assert.ok(html.includes('<polygon'), 'symbol polygon');
  assert.ok(html.includes('stroke-dasharray="14 10"'), 'dashed line');
  assert.ok(html.includes('三角'), 'symbol label');
  assert.ok(html.includes('線（破線・両方矢印）'), 'line label');
  const md = MPArchive.buildMarkdown(archive);
  assert.ok(md.includes('三角'), 'markdown symbol label');
  assert.ok(md.includes('線（破線・両方矢印）'), 'markdown line label');
});

console.log(passed + ' passed');
