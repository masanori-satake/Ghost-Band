// Node unit tests for shapes.js (pointer trail, symbol, line) and
// the archive rendering of the new annotation types.
// Run: node tools/annotation-shapes-test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MPShapes = require('../src/lib/shapes.js');
const MPArchive = require('../src/lib/archive.js');
const MPAgentProtocol = require('../src/lib/agent-protocol.js');

// Canvas Path2D stand-in: records the SVG path string handed over.
global.Path2D = class { constructor(d) { this.d = d; } };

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
    'ellipse', 'arc', 'clip', 'rect', 'fillText', 'setLineDash',
    'translate', 'scale']) {
    ctx[name] = (...args) => calls.push([name, ...args]);
  }
  ctx.measureText = (text) => ({ width: String(text).length * 6 });
  return ctx;
}

check('pointer trail holds while dragging, vanishes whole after release', () => {
  assert.strictEqual(MPShapes.POINTER_HOLD_MS, 2000);
  assert.strictEqual(MPShapes.POINTER_MAX_POINTS, 1200);
  for (const file of ['src/participant/participant.js', 'src/content/content.js']) {
    const src = fs.readFileSync(
      path.join(__dirname, '..', file), 'utf8');
    assert.ok(src.includes(
      'const POINTER_HOLD_MS = window.MPShapes.POINTER_HOLD_MS;'), file);
    assert.ok(src.includes('pointerTrailAlive'), file);
  }
  const pts = [{ x: 0, y: 0, t: 0 }];
  // Dragging (endedAt null): alive however old the first point is.
  assert.ok(MPShapes.pointerTrailAlive(pts, null, 60000));
  // Released: alive through the hold, then gone all at once.
  assert.ok(MPShapes.pointerTrailAlive(pts, 10000, 12000));
  assert.ok(!MPShapes.pointerTrailAlive(pts, 10000, 12001));
  const many = Array.from({ length: 1300 }, (_, i) => ({ x: i, y: 0, t: i }));
  const trimmed = MPShapes.trimPointerPoints(many);
  assert.strictEqual(trimmed.length, 1200);
  assert.strictEqual(trimmed[0].x, 100);
});

check('received trail re-anchors to arrival, spacing preserved', () => {
  const now = 100000;
  // Sender clock 5s behind and 300ms of delay: using sender times
  // as-is would make every point already expired on the host.
  const points = MPShapes.normalizePointerPoints([
    { x: 0.1, y: 0.1, t: now - 5600 },
    { x: 0.2, y: 0.2, t: now - 5300 },
  ], now);
  assert.strictEqual(points[1].t, now);
  assert.strictEqual(points[0].t, now - 300);
  assert.ok(now - points[0].t < MPShapes.POINTER_HOLD_MS);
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
  // side = min(200, 80) = 80, centred at (100, 40): the 100x100
  // glyph box is translated to (60, 0) and scaled by 0.8.
  assert.ok(ctx.calls.some((c) =>
    c[0] === 'translate' && c[1] === 60 && c[2] === 0));
  assert.ok(ctx.calls.some((c) =>
    c[0] === 'scale' && Math.abs(c[1] - 0.8) < 1e-9 &&
    Math.abs(c[2] - 0.8) < 1e-9));
  const fills = ctx.calls.filter((c) => c[0] === 'fill');
  assert.strictEqual(fills[0][1].d,
    MPShapes.symbolKind('triangle').path);
});

check('symbol kinds cover meeting meanings by shape alone', () => {
  const ids = MPShapes.SYMBOLS.map((s) => s.id);
  // agent-protocol.js carries its own copy (agent-join does not load
  // shapes.js); the two lists must stay identical.
  assert.deepStrictEqual(MPAgentProtocol.SYMBOL_IDS, ids);
  assert.deepStrictEqual(ids, ['star', 'triangle', 'pin', 'check',
    'cross', 'question', 'exclaim', 'heart', 'circle', 'square',
    'arrow']);
  for (const kind of MPShapes.SYMBOLS) {
    assert.ok(kind.label, kind.id);
    assert.ok(kind.path.startsWith('M'), kind.id);
    assert.ok(['fill', 'stroke', 'fill-stroke'].includes(kind.mode),
      kind.id);
    // Every kind draws on canvas without throwing.
    const ctx = fakeCtx();
    MPShapes.drawObject(ctx,
      { type: 'symbol', symbol: kind.id, color: '#e53935' },
      { x: 0, y: 0, w: 56, h: 56 }, {});
    assert.ok(ctx.calls.some((c) => c[0] === 'stroke'), kind.id);
  }
  // Unknown kinds fall back to star instead of breaking drawing.
  assert.strictEqual(MPShapes.symbolKind('nope').id, 'star');
  assert.strictEqual(MPShapes.symbolKind(undefined).id, 'star');
});

check('stage fits available box at zoom 1, no dead space', () => {
  // Host 1536x864 in a 1880x880 stage area: height is the limit,
  // the image touches top/bottom and keeps its aspect.
  const fit = MPShapes.fitStageSize(
    { w: 1536, h: 864 }, { w: 1880, h: 880 }, 1);
  assert.strictEqual(fit.h, 880);
  assert.ok(fit.w <= 1880);
  assert.ok(Math.abs(fit.w / fit.h - 1536 / 864) < 0.01);
  // Small host window in a tall area: scaled up to the width.
  const up = MPShapes.fitStageSize(
    { w: 1000, h: 600 }, { w: 1880, h: 880 }, 1);
  assert.strictEqual(up.w, 1467);
  assert.strictEqual(up.h, 880);
  // Zoom multiplies the fit size (scrolling is the wrap's job).
  const zoomed = MPShapes.fitStageSize(
    { w: 1536, h: 864 }, { w: 1880, h: 880 }, 2);
  assert.strictEqual(zoomed.h, 1760);
  // Degenerate inputs never produce zero/NaN sizes.
  const tiny = MPShapes.fitStageSize(
    { w: 0, h: 0 }, { w: 0, h: 0 }, 1);
  assert.ok(tiny.w >= 1 && tiny.h >= 1);
  // Layout wiring: 100dvh flex column, stage flexes, no fixed
  // 78dvh stage height in the effective (last) rules.
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.css'), 'utf8');
  assert.ok(css.includes('height: 100dvh; overflow: hidden;'));
  assert.ok(css.includes('#stage-shell {\n  flex: 1 1 auto;'));
  assert.ok(css.lastIndexOf('height: 100%; min-height: 0;') >
    css.lastIndexOf('height: min(78dvh'));
  const js = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  assert.ok(js.includes('MPShapes.fitStageSize'));
  assert.ok(js.includes('ResizeObserver'));
});

check('copy auto-close only after success', () => {
  assert.strictEqual(MPShapes.copyAutoCloseMs(false), null);
  assert.ok(MPShapes.copyAutoCloseMs(true) > 0);
});

check('options show only the selected annotation kind', () => {
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.html'), 'utf8');
  const js = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.css'), 'utf8');
  // Symbol and line controls live in separate groups, toggled by
  // the selected type; together they overflowed under the zoom
  // controls and could not be clicked (real device 2026-12-26).
  assert.ok(html.includes('id="symbol-options"'));
  assert.ok(html.includes('id="line-options"'));
  assert.ok(html.includes('id="symbol-palette"'));
  assert.ok(js.includes('symbolOptions.hidden = !isSymbol;'));
  assert.ok(js.includes('lineOptions.hidden = !isLine;'));
  assert.ok(css.includes('.selection-guide { max-width: none;'));
  assert.ok(css.includes('#symbol-palette'));
  // Invite panel copy feedback + auto-close wiring.
  const content = fs.readFileSync(
    path.join(__dirname, '..', 'src/content/content.js'), 'utf8');
  assert.ok(content.includes('scheduleInviteAutoClose(ok)'));
  // No automatic copy on panel open (clipboard is not overwritten).
  assert.ok(!content.includes('scheduleInviteAutoClose(copied'));
  assert.ok(content.includes("'コピーしました'"));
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
  assert.ok(html.includes(MPShapes.symbolKind('triangle').path),
    'symbol path');
  assert.ok(html.includes('stroke-dasharray="14 10"'), 'dashed line');
  assert.ok(html.includes('三角'), 'symbol label');
  assert.ok(html.includes('線（破線・両方矢印）'), 'line label');
  const md = MPArchive.buildMarkdown(archive);
  assert.ok(md.includes('三角'), 'markdown symbol label');
  assert.ok(md.includes('線（破線・両方矢印）'), 'markdown line label');
});

check('archive labels and draws every symbol kind', () => {
  for (const kind of MPShapes.SYMBOLS) {
    const archive = {
      format: 'ghost-band-archive', version: 1,
      startedAt: 0, endedAt: 60000,
      pages: [{ pageId: 'p1', url: 'https://example.com/',
        title: 'ページ', screenshot: 'data:image/jpeg;base64,/9j/abc' }],
      annotations: [{ id: 'o1', pageId: 'p1', ownerId: 'u1',
        ownerName: '赤', color: '#e53935', type: 'symbol',
        symbol: kind.id, x: 0.1, y: 0.1, w: 0.05, h: 0.05,
        createdAt: 1000 }],
      participants: [],
    };
    const html = MPArchive.buildRecordHtml(archive, {});
    assert.ok(html.includes(kind.path), kind.id + ' path in record');
    assert.ok(html.includes(kind.label), kind.id + ' label in record');
    const md = MPArchive.buildMarkdown(archive);
    assert.ok(md.includes(kind.label), kind.id + ' label in markdown');
  }
});

check('drag geometry is sent live, throttled', () => {
  // Owner-name label afterimage at 300% (2026-12-26): geometry
  // sent only on release left the host screenshot subtracting at
  // the drag-start position, exposing the fill. Live sends keep
  // the subtraction under the annotation.
  assert.strictEqual(MPShapes.DRAG_SEND_INTERVAL_MS, 80);
  assert.ok(MPShapes.dragSendDue(0, 1000), 'first send immediate');
  assert.ok(!MPShapes.dragSendDue(1000, 1079), 'inside interval');
  assert.ok(MPShapes.dragSendDue(1000, 1080), 'interval elapsed');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  const sends = src.match(/^\s+scheduleDragSend\(obj\);/gm) || [];
  assert.strictEqual(sends.length, 4,
    'move, line resize, symbol resize, generic resize');
  assert.ok(src.includes("drag.kind === 'move' || drag.kind === 'resize'"),
    'echo guard while dragging');
});

check('symbol/line presets chosen before placing, repeatable', () => {
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.html'), 'utf8');
  for (const id of ['symbol-tool-button', 'symbol-tool-menu-button',
      'symbol-tool-menu', 'line-tool-button', 'line-tool-menu-button',
      'line-tool-menu', 'line-tool-style-select',
      'line-tool-arrow-select']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  assert.ok(src.includes('renderToolPresets'), 'preset shown on button');
  assert.ok(src.includes('closeToolMenus'), 'menus close');
  assert.ok(!src.includes("setTool('select');\n          updateSelectionUi();\n        }\n      }\n    } else if (drag.kind === 'move'"),
    'placing symbol/line does not switch to select tool');
  assert.ok(src.includes('連続して置けます'), 'symbol repeat hint');
  assert.ok(src.includes('連続して引けます'), 'line repeat hint');
});

check('subtraction treats near-opaque pixels as opaque', () => {
  // Owner-name label afterimage, second report (2026-12-26): the
  // label background alpha 0.9 and solid-symbol fill 0.85 fell
  // under the old opaque threshold 0.92, so subtraction un-blended
  // them and amplified JPEG (quality 60) error 10x/6.7x, leaving
  // an orange fringe the participant's fixed-size label redraw
  // could not cover. Live drag sends (0.6.10) could not fix that.
  assert.strictEqual(MPShapes.subtractPixelKind(0.9), 'opaque',
    'label background');
  assert.strictEqual(MPShapes.subtractPixelKind(0.85), 'opaque',
    'solid symbol fill');
  assert.strictEqual(MPShapes.subtractPixelKind(1), 'opaque');
  assert.strictEqual(MPShapes.subtractPixelKind(0.35), 'unblend',
    'marker stays un-blended, text readable');
  assert.strictEqual(MPShapes.subtractPixelKind(0.12), 'unblend',
    'rect/ellipse fill');
  assert.strictEqual(MPShapes.subtractPixelKind(0.25), 'unblend',
    'fill-stroke symbol');
  assert.strictEqual(MPShapes.subtractPixelKind(0), 'none');
  // Un-blend amplification is capped at 2x by construction.
  assert.ok(1 / (1 - MPShapes.SUBTRACT_OPAQUE_ALPHA) <= 2);
  assert.ok(MPShapes.SUBTRACT_DILATE_PX >= 4,
    'mask dilation covers JPEG chroma bleeding');
  const bg = fs.readFileSync(
    path.join(__dirname, '..', 'src/background/background.js'), 'utf8');
  assert.ok(bg.includes("importScripts('../lib/shapes.js')"),
    'worker loads the shared rules');
  assert.ok(bg.includes('MPShapes.subtractPixelKind'),
    'subtraction uses the shared classification');
  assert.ok(bg.includes('MPShapes.SUBTRACT_DILATE_PX'),
    'subtraction dilates by the shared radius');
  const shapes = fs.readFileSync(
    path.join(__dirname, '..', 'src/lib/shapes.js'), 'utf8');
  assert.ok(!shapes.includes('0.9 * baseAlpha'),
    'label background is opaque');
});

check('subtraction bleed flood and capture scale alignment', () => {
  // Participant 200% zoom smear (real device 2026-12-27, Loop):
  // JPEG chroma bleed of a saturated pink annotation tinted the
  // neighbour-fill seeds, and the fill smeared that tint over the
  // mask as a trapezoid above the name label. The shared image
  // itself carried it, so 100% -> 200% could not clear it.
  const pink = [233, 30, 99];
  assert.strictEqual(
    MPShapes.isAnnotationBleed([255, 200, 220], pink), true,
    'diluted pink bleed matches');
  assert.strictEqual(
    MPShapes.isAnnotationBleed([255, 255, 255], pink), false,
    'white background does not');
  assert.strictEqual(
    MPShapes.isAnnotationBleed([40, 40, 40], pink), false,
    'black text does not');
  assert.strictEqual(
    MPShapes.isAnnotationBleed([180, 220, 255], pink), false,
    'blue page colour does not');
  assert.ok(MPShapes.SUBTRACT_BLEED_RADIUS_PX >= 16,
    'bleed flood reaches past JPEG chroma spread');
  // Uniform snapshot/capture scale mismatch scales to fit; a
  // scrollbar-width difference keeps top-left clipping.
  assert.deepStrictEqual(
    MPShapes.snapshotDrawSize(1600, 1000, 2000, 1250),
    { width: 1600, height: 1000 });
  assert.deepStrictEqual(
    MPShapes.snapshotDrawSize(1585, 1000, 1600, 1000),
    { width: 1600, height: 1000 });
  assert.deepStrictEqual(
    MPShapes.snapshotDrawSize(1600, 1000, 1600, 1000),
    { width: 1600, height: 1000 });
  // Capture CSS size: normal DPR bitmap divides back (scrollbar
  // included); a CSS-sized bitmap at DPR 1.25 must not invent a
  // 20%-narrower capture area.
  assert.deepStrictEqual(
    MPShapes.captureCssSize(2000, 1250,
      { innerWidth: 1600, innerHeight: 1000, devicePixelRatio: 1.25 }),
    { width: 1600, height: 1000 });
  assert.deepStrictEqual(
    MPShapes.captureCssSize(1600, 1000,
      { innerWidth: 1600, innerHeight: 1000, devicePixelRatio: 1.25 }),
    { width: 1600, height: 1000 });
  const bg = fs.readFileSync(
    path.join(__dirname, '..', 'src/background/background.js'), 'utf8');
  assert.ok(bg.includes('MPShapes.isAnnotationBleed'),
    'subtraction floods through bleed');
  assert.ok(bg.includes('MPShapes.snapshotDrawSize'),
    'snapshot aligned to capture scale');
  assert.ok(bg.includes('MPShapes.captureCssSize'),
    'capture area derived with scale guard');
});

check('usage help is headings and short bullets', () => {
  // One long paragraph read as a wall of text (2026-12-26).
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.html'), 'utf8');
  const hint = html.slice(html.indexOf('id="hint"'),
    html.indexOf('</section>', html.indexOf('id="hint"')));
  for (const heading of ['注釈を置く', '直す・消す', '画面の拡大']) {
    assert.ok(hint.includes('<h3>' + heading + '</h3>'), heading);
  }
  assert.ok((hint.match(/<li>/g) || []).length >= 10, 'bullets');
  assert.ok(!hint.includes('<p>'), 'no paragraph wall');
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.css'), 'utf8');
  assert.ok(css.includes('#hint h3'), 'heading style');
  assert.ok(/#hint \{[^}]*overflow: auto/.test(css),
    'panel scrolls internally');
});

check('line/marker label sits beside, not over, the text', () => {
  // Two-line quote underline (2026-12-26): the label above each
  // line covered the line's first words.
  const line = { type: 'line' };
  const rect = { x: 300, y: 200, w: 600, h: 4 };
  const left = MPShapes.labelRect(line, rect, 90, 1200);
  assert.ok(left.x + left.w <= rect.x, 'left of the start');
  assert.ok(Math.abs(left.y + left.h / 2 - 202) < 1e-9,
    'centred on the line');
  // Near the left edge: right of the end instead.
  const right = MPShapes.labelRect(line,
    { x: 40, y: 200, w: 600, h: 4 }, 90, 1200);
  assert.ok(right.x >= 640, 'right of the end');
  // Neither side fits: above, clamped inside the canvas.
  const above = MPShapes.labelRect(line,
    { x: 40, y: 200, w: 1120, h: 4 }, 90, 1200);
  assert.strictEqual(above.y, 182);
  assert.ok(above.x >= 0 && above.x + above.w <= 1200);
  // Marker: beside the highlighted text, vertically centred.
  const marker = MPShapes.labelRect({ type: 'marker' },
    { x: 300, y: 200, w: 600, h: 24 }, 90, 1200);
  assert.ok(marker.x + marker.w <= 300);
  assert.ok(Math.abs(marker.y + marker.h / 2 - 212) < 1e-9);
  // Other shapes keep the label above the box.
  const symbol = MPShapes.labelRect({ type: 'symbol' },
    { x: 300, y: 200, w: 56, h: 56 }, 90, 1200);
  assert.deepStrictEqual(symbol, { x: 300, y: 182, w: 98, h: 16 });
  // Drawing uses the beside position for a line.
  const ctx = fakeCtx();
  MPShapes.drawObject(ctx,
    { type: 'line', color: '#e53935', ownerName: '佐竹のエージェント',
      fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5 },
    rect, { label: true, canvasW: 1200 });
  const text = ctx.calls.find((c) => c[0] === 'fillText');
  assert.ok(text && text[2] < rect.x, 'label text left of the line');
});

check('sticky editing does not double-draw frame or text', () => {
  const obj = { type: 'sticky', color: '#e53935',
    ownerName: '佐竹', text: 'このページはやっぱり大事' };
  const rect = { x: 100, y: 80, w: 220, h: 120 };
  const shown = fakeCtx();
  MPShapes.drawObject(shown, obj, rect, {});
  assert.ok(shown.calls.some((c) => c[0] === 'fillText' &&
    String(c[1]).includes('大事')), 'body drawn normally');
  const editing = fakeCtx();
  MPShapes.drawObject(editing, obj, rect, { hideStickyText: true });
  assert.ok(!editing.calls.some((c) => c[0] === 'fillText' &&
    String(c[1]).includes('大事')),
    'stored text hidden while the editor overlays the body');
  assert.ok(editing.calls.some((c) => c[0] === 'fillText' &&
    c[1] === '佐竹'), 'header name still drawn');
  // The editor geometry derives from the same header height.
  assert.strictEqual(MPShapes.stickyHeaderH(rect),
    Math.min(20, Math.max(14, rect.h * 0.16)));
  const participant = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  assert.ok(participant.includes('hideStickyText'));
  assert.ok(participant.includes('MPShapes.stickyHeaderH'));
  assert.ok(!participant.includes('Math.max(140, obj.w'),
    'editor no longer larger than the sticky');
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.css'), 'utf8');
  const editorCss = css.slice(css.indexOf('#sticky-editor {'));
  assert.ok(editorCss.includes('background: transparent'));
  assert.ok(editorCss.includes('box-shadow: none'));
});

check('grouped lines carry one label, handed over on removal', () => {
  const lines = [
    { id: 'l1', groupId: 'q1', ownerId: 'u1', ownerName: '赤',
      pageId: 'p1', type: 'line', x: 0.1, y: 0.2 },
    { id: 'l2', groupId: 'q1', ownerId: 'u1', ownerName: '赤',
      pageId: 'p1', type: 'line', x: 0.1, y: 0.24 },
    { id: 's1', ownerId: 'u1', ownerName: '赤', pageId: 'p1',
      type: 'symbol', x: 0.5, y: 0.5 },
    { id: 'n1', ownerId: 'u1', ownerName: '赤', pageId: 'p1',
      type: 'sticky', x: 0.6, y: 0.6 },
  ];
  const bearers = MPShapes.labelBearerIds(lines);
  assert.deepStrictEqual([...bearers].sort(), ['l1', 's1']);
  // Topmost line gone: the next line takes the label.
  assert.ok(MPShapes.labelBearerIds(lines.slice(1)).has('l2'));
  // Every screen computes bearers the same way.
  for (const file of ['src/content/content.js', 'src/participant/participant.js']) {
    const src = fs.readFileSync(
      path.join(__dirname, '..', file), 'utf8');
    assert.ok(src.includes('MPShapes.labelBearerIds'), file);
    assert.ok(src.includes('canvasW'), file);
  }
});

check('record labels grouped lines once, beside the text', () => {
  const archive = {
    format: 'ghost-band-archive', version: 1,
    startedAt: 0, endedAt: 60000,
    pages: [{ pageId: 'p1', url: 'https://example.com/',
      title: 'ページ', screenshot: 'data:image/jpeg;base64,/9j/abc' }],
    annotations: [
      { id: 'l1', groupId: 'q1', pageId: 'p1', ownerId: 'u1',
        ownerName: '佐竹のエージェント', color: '#e53935',
        type: 'line', fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5,
        x: 0.3, y: 0.2, w: 0.6, h: 0.004, createdAt: 1000 },
      { id: 'l2', groupId: 'q1', pageId: 'p1', ownerId: 'u1',
        ownerName: '佐竹のエージェント', color: '#e53935',
        type: 'line', fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5,
        x: 0.3, y: 0.24, w: 0.4, h: 0.004, createdAt: 1000 },
    ],
    participants: [],
  };
  const html = MPArchive.buildRecordHtml(archive, {});
  // Figure label once (plus the one table row): the name appears
  // exactly twice, not once per line per surface.
  assert.strictEqual(
    html.split('佐竹のエージェント').length - 1, 2);
  assert.ok(html.includes('text-anchor="end"'),
    'label left of the line start');
  const md = MPArchive.buildMarkdown(archive);
  assert.strictEqual(
    md.split('佐竹のエージェント').length - 1, 1,
    'one minutes line for the group');
  // Neither side fits (full-width line near the left edge): the
  // SVG label goes above, clamped inside the figure, not off it.
  const wide = MPArchive.annotationSvg({
    type: 'line', color: '#e53935', ownerName: '佐竹のエージェント',
    fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5,
    x: 0.04, y: 0.2, w: 0.96, h: 0.004,
  });
  assert.ok(!wide.includes('<text x="1000"'), wide);
  assert.ok(wide.includes('佐竹のエージェント'), wide);
  // Mixed resolution is reported as mixed, not as the bearer
  // line's state.
  archive.annotations[0].resolved = true;
  archive.annotations[0].resolvedBy = '佐竹';
  archive.annotations[0].resolvedAt = 2000;
  const mixedHtml = MPArchive.buildRecordHtml(archive, {});
  assert.ok(mixedHtml.includes('一部解決済み（1/2行）'), 'html mixed');
  const mixedMd = MPArchive.buildMarkdown(archive);
  assert.ok(mixedMd.includes('一部解決済み（1/2行）'), 'md mixed');
  assert.ok(mixedMd.includes('- [ ]'), 'not checked off');
  // Sticky notes keep their owner name in the record figure.
  const stickyArchive = {
    ...archive,
    annotations: [{ id: 'n1', pageId: 'p1', ownerId: 'u1',
      ownerName: '佐竹のエージェント', color: '#e53935',
      type: 'sticky', text: 'メモ',
      x: 0.3, y: 0.2, w: 0.2, h: 0.16, createdAt: 1000 }],
  };
  const stickyHtml = MPArchive.buildRecordHtml(stickyArchive, {});
  assert.ok(
    stickyHtml.split('佐竹のエージェント').length - 1 >= 2,
    'sticky label in figure and table');
});

check('indicator labels name both sharing levels', () => {
  // Tab sharing, current page never shared: the bar must say
  // the meeting continues AND this page is not shared, or
  // 「未共有」 beside 「共有を停止」 reads as a contradiction
  // (real device 2026-12-26).
  const suspended = MPShapes.indicatorLabels({
    suspended: true, sharedTabCount: 1,
    overlayVisible: true, annotationsEnabled: true,
  });
  assert.strictEqual(suspended.label,
    'セッションは共有中・このページは未共有');
  assert.strictEqual(suspended.addVisible, true);
  assert.strictEqual(suspended.addLabel, 'このページも共有する');
  assert.strictEqual(suspended.inviteVisible, false);
  assert.strictEqual(suspended.stopLabel, '共有を停止');
  assert.match(suspended.stopTitle, /このページではなく/);
  const suspendedMany = MPShapes.indicatorLabels({
    suspended: true, sharedTabCount: 3,
  });
  assert.strictEqual(suspendedMany.stopLabel, '共有を停止');
  assert.match(suspendedMany.stopTitle, /他のタブの共有は続きます/);
  // Shared page: no add button, invite visible, sharing label.
  const shared = MPShapes.indicatorLabels({
    suspended: false, sharedTabCount: 1,
    overlayVisible: true, annotationsEnabled: true,
  });
  assert.strictEqual(shared.label,
    '● 共有中（注釈は表示中・新しい注釈を受け付け中）');
  assert.strictEqual(shared.addVisible, false);
  assert.strictEqual(shared.inviteVisible, true);
  // Bar overlay toggle names the action, not the state.
  assert.strictEqual(shared.overlayVisible, true);
  assert.strictEqual(shared.overlayLabel, '注釈を非表示');
  assert.match(shared.overlayTitle, /Alt\+Shift\+H/);
  assert.strictEqual(shared.stopLabel, '共有を停止');
  const sharedMany = MPShapes.indicatorLabels({
    suspended: false, sharedTabCount: 2,
    overlayVisible: false, annotationsEnabled: false,
  });
  assert.strictEqual(sharedMany.label,
    '● 共有中（注釈は非表示・新しい注釈は停止中）');
  assert.strictEqual(sharedMany.overlayLabel, '注釈を表示');
  // Showing-but-not-accepting is its own clear wording: the two
  // toggles are independent (real device 2026-12-27).
  const shownStopped = MPShapes.indicatorLabels({
    suspended: false, sharedTabCount: 1,
    overlayVisible: true, annotationsEnabled: false,
  });
  assert.strictEqual(shownStopped.label,
    '● 共有中（注釈は表示中・新しい注釈は停止中）');
  assert.strictEqual(shownStopped.overlayLabel, '注釈を非表示');
  assert.strictEqual(suspended.overlayVisible, false);
  assert.strictEqual(sharedMany.stopLabel, '共有を停止');
  // content.js actually uses the table.
  const content = fs.readFileSync(
    path.join(__dirname, '..', 'src/content/content.js'), 'utf8');
  assert.ok(content.includes('MPShapes.indicatorLabels'));
  assert.ok(content.includes('meeting-pointer-overlay-button'));
  assert.ok(content.includes("{ type: 'toggle-overlay' }"));
  const background = fs.readFileSync(
    path.join(__dirname, '..', 'src/background/background.js'),
    'utf8');
  assert.ok(background.includes(
    "msg.type === 'toggle-overlay'"));
  assert.ok(!content.includes("'このページは未共有'"));
  assert.match(suspended.labelTitle, /認証途中/);
  // Participant side of the same transition (auth page, then a
  // new unshared page): the old page tab and banner must say
  // the host moved to an unshared page and what happens next,
  // not a bare 「移動済み」.
  const participant = fs.readFileSync(
    path.join(__dirname, '..', 'src/participant/participant.js'), 'utf8');
  assert.ok(participant.includes("'ホストは別ページ'"));
  assert.ok(!participant.includes("badge.textContent = '移動済み'"));
  assert.ok(participant.includes(
    'ホストは未共有のページへ移動しました'));
  assert.ok(participant.includes('ページを共有すると'));
  // Only an actually unshared host page gets that wording,
  // and a pinned participant is not promised an auto switch.
  assert.ok(participant.includes(
    "hostDisplayStatus === 'unshared'"));
  assert.ok(participant.includes(
    '追従ボタンでそちらへ切り替えられます'));
});

check('shared UI helpers: tab list, viewers, next step, diagnostics', () => {
  const pages = [
    { pageId: 'a1', tabId: 1, isTabCurrent: true, tabShared: true },
    { pageId: 'a2', tabId: 1, isTabCurrent: false, tabShared: true },
    { pageId: 'b', tabId: 2, isTabCurrent: true, tabShared: true,
      tabClosed: true },
    { pageId: 'c', tabId: 3, isTabCurrent: true, tabShared: false },
  ];
  const groups = MPShapes.classifySharedTabs(pages);
  assert.deepStrictEqual(groups.rows.map((p) => p.pageId),
    ['a1', 'b', 'c']);
  assert.deepStrictEqual(groups.active.map((p) => p.pageId), ['a1']);
  assert.deepStrictEqual(groups.inactive.map((p) => p.pageId),
    ['b', 'c']);
  assert.deepStrictEqual(MPShapes.sharedTabMarks({
    isCurrent: true, objectCount: 2, annotationsEnabled: false,
    tabPageCount: 3,
  }, true), ['表示中', '注釈 2', '注釈受付停止',
    '同じタブ内ページ3件']);
  assert.deepStrictEqual(MPShapes.sharedTabMarks(
    { tabClosed: true }, false), ['閉じたタブ']);
  assert.deepStrictEqual(MPShapes.sharedTabMarks({}, false),
    ['共有停止済み']);
  assert.strictEqual(MPShapes.stopTabButtonLabel(), '停止');
  // Stopped-tab visibility setting (2026-12-27): default keep,
  // only an explicit 'hide' hides.
  assert.strictEqual(
    MPShapes.normalizeStoppedTabVisibility('hide'), 'hide');
  assert.strictEqual(
    MPShapes.normalizeStoppedTabVisibility('keep'), 'keep');
  assert.strictEqual(
    MPShapes.normalizeStoppedTabVisibility(undefined), 'keep');
  assert.strictEqual(
    MPShapes.normalizeStoppedTabVisibility('bogus'), 'keep');
  const visInputs = [
    { value: 'keep', checked: false, disabled: true },
    { value: 'hide', checked: false, disabled: true },
  ];
  MPShapes.syncStoppedTabVisibilityInputs(visInputs, 'hide');
  assert.deepStrictEqual(visInputs.map((i) => i.checked),
    [false, true]);
  assert.ok(visInputs.every((i) => !i.disabled));
  MPShapes.syncStoppedTabVisibilityInputs(visInputs, null);
  assert.ok(visInputs.every((i) => i.disabled && !i.checked));
  assert.strictEqual(MPShapes.hideTabButtonLabel(false), '非表示');
  assert.strictEqual(MPShapes.hideTabButtonLabel(true), '表示\u3000');
  assert.strictEqual(
    MPShapes.hideTabButtonLabel(false).length,
    MPShapes.hideTabButtonLabel(true).length);
  assert.match(MPShapes.hideTabButtonTitle(true, false),
    /共有を停止し、参加者側の一覧と画面からも消します/);
  assert.match(MPShapes.hideTabButtonTitle(false, false),
    /注釈はホスト側に保持され、「表示」で戻せます/);
  assert.match(MPShapes.hideTabButtonTitle(false, true),
    /共有は再開せず、最後の画面と注釈が見える状態に戻ります/);
  assert.deepStrictEqual(MPShapes.sharedTabMarks(
    { hiddenFromParticipants: true }, false),
    ['共有停止済み', '参加者側では非表示']);
  // The host record keeps a hidden page, marked as hidden from
  // participants; its annotations stay in the record.
  const hiddenArchive = {
    format: 'ghost-band-archive', version: 1,
    startedAt: 0, endedAt: 60000,
    pages: [{ pageId: 'p1', url: 'https://example.com/secret',
      title: '機密ページ', screenshot: null,
      hiddenFromParticipants: true }],
    annotations: [{ id: 'n1', pageId: 'p1', ownerId: 'u1',
      ownerName: '佐竹', color: '#e53935', type: 'sticky',
      text: 'メモ', x: 0.3, y: 0.2, w: 0.2, h: 0.16,
      createdAt: 1000 }],
    participants: [],
  };
  assert.ok(MPArchive.buildRecordHtml(hiddenArchive, {})
    .includes('参加者側では非表示でした'));
  assert.ok(MPArchive.buildMarkdown(hiddenArchive)
    .includes('参加者側では非表示でした'));
  assert.match(MPShapes.stopTabButtonTitle(1), /セッションと参加者の接続は続きます/);
  assert.strictEqual(MPShapes.rosterStatusLabel('connected'), '接続中');
  assert.strictEqual(MPShapes.rosterStatusLabel('left', true), '（退席）');
  assert.strictEqual(
    MPShapes.rosterStatusLabel('connected', true), '');
  assert.strictEqual(MPShapes.presenceText('left'), 'が退席しました');
  assert.match(MPShapes.presenceText('disconnected', true),
    /ネットワーク切断/);
  const viewers = MPShapes.viewerGroups([
    { ownerId: 'me', pageId: 'a' },
    { ownerId: 'x', pageId: 'a' },
    { ownerId: 'y', pageId: 'b' },
  ], 'a', 'me');
  assert.deepStrictEqual(viewers.here.map((v) => v.ownerId), ['x']);
  assert.deepStrictEqual(
    viewers.elsewhere.map((v) => v.ownerId), ['y']);
  const diag = MPShapes.captureDiagnosticText({
    pausedReason: 'mismatch', sent: 10, droppedMismatch: 2,
    droppedSnapshotTimeout: 1, repairedMismatch: 3,
    consecutiveDrops: 1, lastMismatchRatio: 0.25, lastSentAt: null,
  }, { hostPrefix: true });
  assert.match(diag, /送らなかった回数 3回/);
  assert.match(diag, /直して送った回数 3回/);
  assert.match(diag, /直近のずれ 25%/);
  assert.match(MPShapes.JOIN_REJECT_TEXT.expired, /期限が切れています/);
});

check('stop armer requires a second press for the same key', () => {
  const armer = MPShapes.createStopArmer();
  assert.strictEqual(armer.isArmed('a'), false);
  assert.strictEqual(armer.press('a'), false);
  assert.strictEqual(armer.isArmed('a'), true);
  assert.strictEqual(armer.press('b'), false);
  assert.strictEqual(armer.isArmed('a'), false);
  assert.strictEqual(armer.isArmed('b'), true);
  assert.strictEqual(armer.press('b'), true);
  assert.strictEqual(armer.isArmed('b'), false);
  armer.clear();
});

console.log(passed + ' passed');
