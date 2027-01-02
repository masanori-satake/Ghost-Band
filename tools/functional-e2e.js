// Functional-toggle E2E (2027-01-02 re-sort of the real-device
// checks): button-press -> state-change behaviour that a human
// used to verify by hand, covered here with one real extension
// host tab and one real participant page in the same Chromium.
//   viewer-panel toggle (participant + shared-tab bar) ->
//   annotation visibility toggle (bar -> popup -> back) ->
//   symbol/line preset menus (open, Escape, outside click,
//   choose, place twice with two presets each, four-corner and
//   both-end drags) -> selection options geometry (5-4) ->
//   agent rejoin through the real signal path (same code, first
//   client left open, existing peer replaced, stale attempt can
//   no longer annotate) -> invite-panel copy auto-close /
//   failure stays open (5-4) -> invite-code duration setting
//   sync + persistence (4-2) -> acceptance open (countdown
//   chip, duration shortening, close-acceptance button while a
//   participant stays connected) -> end-session two-press
//   confirm with the 5s grace expiring once (4-5) ->
//   stopped-tab setting restored by a fresh service worker
//   after the worker is killed (9-1).
// What stays human: looks, feel, real Pusher/auth endpoint,
// real network. The stub below replaces only meeting issuance
// (createMeeting/closeMeeting/reissueMeetingCode) in the host
// page with fixed mock values; createClient is the real one,
// running on the ?pusherMock=1 BroadcastChannel transport with
// the real encryption, so join-request -> host onSignal ->
// peer replacement is the production code path. No production
// endpoint is touched and no real code/token exists in this
// run.
//   PUPPETEER_CORE=/path/to/puppeteer-core CHROME=/path/to/chrome \
//     node tools/functional-e2e.js
'use strict';
const http = require('http');
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');

const EXT = require('path').join(__dirname, '..');
let passed = 0; const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log('ok -', name); }
  else { failures.push(name); console.log('FAIL -', name, extra || ''); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(label, fn, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000);
  let last;
  while (Date.now() < deadline) {
    last = await fn().catch(() => null);
    if (last) return last;
    await sleep(150);
  }
  console.log('waitFor timeout:', label);
  return last;
}

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const label = req.url.startsWith('/b') ? '会議ページB' : '会議ページA';
    res.end(`<!DOCTYPE html><title>${label}</title>` +
      '<body style="background:#fff;color:#111;margin:0">' +
      `<div style="height:900px"><h1>${label}</h1>` +
      '<p>本文テキストです。</p></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const urlA = `http://127.0.0.1:${port}/a`;
  const urlB = `http://127.0.0.1:${port}/b`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || undefined,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
      '--window-size=1400,1000'],
  });
  try {
    let extId = null;
    for (let i = 0; i < 50 && !extId; i++) {
      for (const t of browser.targets()) {
        const m = /chrome-extension:\/\/([a-z]+)\//.exec(t.url());
        if (m) extId = m[1];
      }
      if (!extId) await sleep(200);
    }
    check('extension loaded', !!extId);
    const ctx = browser.defaultBrowserContext();
    await ctx.overridePermissions(
      `http://127.0.0.1:${port}`,
      ['clipboard-read', 'clipboard-write']).catch(() => {});
    await ctx.overridePermissions(
      `chrome-extension://${extId}`,
      ['clipboard-read', 'clipboard-write']).catch(() => {});

    const target = await browser.newPage();
    await target.goto(urlA, { waitUntil: 'load' });
    const host = await browser.newPage();
    host.on('dialog', (d) => d.accept().catch(() => {}));
    await host.goto(
      `chrome-extension://${extId}/src/host/host.html?pusherMock=1`,
      { waitUntil: 'load' });
    await sleep(700);
    const bg = (msg) => host.evaluate(
      async (m) => chrome.runtime.sendMessage(m), msg);
    const bgState = async () => (await bg({ type: 'get-state' })).state;
    // Replace only meeting issuance in the host page before any
    // invite operation: no production endpoint, no Pusher, no
    // real code/token. createClient stays the real one; with
    // ?pusherMock=1 it runs on the BroadcastChannel transport,
    // so signals really travel (encrypted) between pages.
    // Re-install after host reload.
    const installStub = () => host.evaluate(() => {
      const sig = window.MPPusherSignaling;
      sig.createMeeting = async (opts) => ({
        meetingId: 'e2e-meeting',
        hostToken: 'e2e-host-token',
        channel: 'private-ghost-band-e2e',
        code: '000000',
        expiresAt: new Date(Date.now() +
          (opts.codeTtlMinutes || 5) * 60000).toISOString(),
      });
      sig.closeMeeting = async () => {};
      sig.reissueMeetingCode = async (id, token, opts) => ({
        code: '000001',
        expiresAt: new Date(Date.now() +
          (opts.codeTtlMinutes || 5) * 60000).toISOString(),
      });
    });
    await installStub();

    const startRes = await host.evaluate(async (u) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === u);
      if (!tab) return { ok: false };
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, urlA);
    check('host starts sharing page A', !!(startRes && startRes.ok));
    await target.bringToFront(); await sleep(800);

    const part = await browser.newPage();
    await part.setViewport({ width: 1400, height: 1000 });
    await part.evaluateOnNewDocument(() => {
      const preset = JSON.stringify({
        ownerId: 'p-func-1', name: '佐竹', color: '#e53935',
        nameCustom: true, kind: 'human',
      });
      const origGet = Storage.prototype.getItem;
      const origSet = Storage.prototype.setItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'meeting-pointer-identity') return preset;
        return origGet.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === 'meeting-pointer-identity') return;
        return origSet.call(this, key, value);
      };
    });
    await part.goto(
      `chrome-extension://${extId}/src/participant/participant.html`,
      { waitUntil: 'load' });
    await waitFor('name gate', () => part.evaluate(() =>
      !document.getElementById('name-gate').hidden &&
      !document.getElementById('name-gate-button').disabled));
    await part.evaluate(() => {
      document.getElementById('name-gate-input').value = '佐竹';
      document.getElementById('name-gate-button').click();
    });
    const joined = await waitFor('participant can annotate', () =>
      part.evaluate(() => window.MPParticipant.getState().canAnnotate));
    check('participant joins and can annotate', !!joined);
    const pState = () => part.evaluate(
      () => window.MPParticipant.getState());
    const overlayBox = () => part.evaluate(() => {
      const r = document.getElementById('overlay')
        .getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });

    // --- viewer panel toggle (participant side) ----------------
    const viewerBefore = await part.evaluate(() => ({
      hidden: document.getElementById('viewer-panel').hidden,
      active: document.getElementById('viewer-toggle-button')
        .classList.contains('active'),
    }));
    await part.evaluate(() =>
      document.getElementById('viewer-toggle-button').click());
    const viewerOff = await part.evaluate(() => ({
      hidden: document.getElementById('viewer-panel').hidden,
      active: document.getElementById('viewer-toggle-button')
        .classList.contains('active'),
    }));
    check('viewer toggle hides the viewer panel',
      !viewerBefore.hidden && viewerBefore.active &&
        viewerOff.hidden && !viewerOff.active,
      JSON.stringify({ viewerBefore, viewerOff }));
    await part.evaluate(() =>
      document.getElementById('viewer-toggle-button').click());
    const viewerOn = await part.evaluate(() => ({
      hidden: document.getElementById('viewer-panel').hidden,
      active: document.getElementById('viewer-toggle-button')
        .classList.contains('active'),
    }));
    check('viewer toggle shows the viewer panel again',
      !viewerOn.hidden && viewerOn.active,
      JSON.stringify(viewerOn));
    // Shared-tab bar has its own viewer toggle (chips only).
    await target.bringToFront(); await sleep(400);
    const barViewer = await target.evaluate(() => {
      const btn = document.getElementById(
        'meeting-pointer-viewer-toggle');
      const chips = document.getElementById(
        'meeting-pointer-viewer-chips');
      if (!btn || !chips) return null;
      const before = getComputedStyle(chips).display;
      btn.click();
      const off = getComputedStyle(chips).display;
      const labelOff = btn.textContent;
      btn.click();
      const on = getComputedStyle(chips).display;
      return { before, off, on, labelOff };
    });
    check('shared-tab viewer toggle hides chips only',
      !!barViewer && barViewer.off === 'none' &&
        barViewer.on !== 'none',
      JSON.stringify(barViewer));

    // --- annotation visibility toggle: bar -> popup -> back ----
    const popup = await browser.newPage();
    await popup.goto(
      `chrome-extension://${extId}/src/popup/popup.html`,
      { waitUntil: 'load' });
    await sleep(600);
    await target.bringToFront();
    await target.evaluate(() => document.getElementById(
      'meeting-pointer-overlay-button').click());
    const overlayOff = await waitFor('overlay hidden via bar',
      async () => {
        const st = await bgState();
        return st && st.overlayVisible === false && st;
      });
    check('bar toggle hides annotations (background state)',
      !!overlayOff);
    const barOff = await target.evaluate(() => ({
      button: document.getElementById(
        'meeting-pointer-overlay-button').textContent,
      label: document.getElementById(
        'meeting-pointer-indicator-label').textContent,
    }));
    check('bar label follows hidden state',
      barOff.button.includes('注釈を表示') &&
        barOff.label.includes('注釈は非表示'),
      JSON.stringify(barOff));
    const bannerOn = await waitFor('participant hidden banner', () =>
      part.evaluate(() =>
        !document.getElementById('hidden-banner').hidden));
    check('participant sees the hidden banner', !!bannerOn);
    // A real popup is reopened each time and reads state then;
    // reloading the popup page is that reopen.
    await popup.reload({ waitUntil: 'load' });
    await sleep(600);
    const popupOff = await waitFor('popup label follows', () =>
      popup.evaluate(() => {
        const t = document.getElementById('toggle-button')
          .textContent;
        return t.includes('注釈を表示') && t;
      }));
    check('popup toggle label follows bar toggle', !!popupOff,
      String(popupOff));
    await popup.evaluate(() =>
      document.getElementById('toggle-button').click());
    const overlayOn = await waitFor('overlay shown via popup',
      async () => {
        const st = await bgState();
        return st && st.overlayVisible === true && st;
      });
    check('popup toggle shows annotations again', !!overlayOn);
    const bannerOff = await waitFor('participant banner clears', () =>
      part.evaluate(() =>
        document.getElementById('hidden-banner').hidden));
    check('participant hidden banner clears', !!bannerOff);

    // --- symbol preset menu: open/Escape/outside/choose/place --
    await part.bringToFront();
    await part.evaluate(() =>
      document.getElementById('symbol-tool-menu-button').click());
    const menuOpen = await part.evaluate(() => ({
      hidden: document.getElementById('symbol-tool-menu').hidden,
      expanded: document.getElementById('symbol-tool-menu-button')
        .getAttribute('aria-expanded'),
      symbols: Array.from(document.querySelectorAll(
        '#symbol-tool-menu [data-symbol]'))
        .map(b => b.dataset.symbol),
    }));
    check('symbol menu opens with 11 symbols',
      !menuOpen.hidden && menuOpen.expanded === 'true' &&
        menuOpen.symbols.length === 11,
      JSON.stringify(menuOpen));
    await part.keyboard.press('Escape');
    const menuEsc = await part.evaluate(() =>
      document.getElementById('symbol-tool-menu').hidden);
    check('symbol menu closes on Escape', !!menuEsc);
    await part.evaluate(() =>
      document.getElementById('symbol-tool-menu-button').click());
    await part.evaluate(() =>
      document.getElementById('roster-bar').click());
    const menuOutside = await part.evaluate(() =>
      document.getElementById('symbol-tool-menu').hidden);
    check('symbol menu closes on outside click', !!menuOutside);
    await part.evaluate(() => {
      document.getElementById('symbol-tool-menu-button').click();
      document.querySelector(
        '#symbol-tool-menu [data-symbol="heart"]').click();
    });
    const preset = await part.evaluate(() => ({
      menuHidden: document.getElementById('symbol-tool-menu').hidden,
      title: document.getElementById('symbol-tool-button').title,
    }));
    check('choosing a symbol closes menu and sets preset',
      preset.menuHidden && preset.title.includes('ハート'),
      JSON.stringify(preset));
    const box = await overlayBox();
    await part.mouse.click(box.x + box.w * 0.30, box.y + box.h * 0.30);
    await part.mouse.click(box.x + box.w * 0.55, box.y + box.h * 0.45);
    const hearts = await waitFor('two hearts placed', async () => {
      const objs = (await pState()).objects
        .filter(o => o.type === 'symbol' && o.symbol === 'heart');
      return objs.length === 2 && objs;
    });
    check('preset symbol places twice in a row', !!hearts);
    // Continuous placement is not specific to the heart preset:
    // a different preset also stays chosen for the second click.
    await part.evaluate(() => {
      document.getElementById('symbol-tool-menu-button').click();
      document.querySelector(
        '#symbol-tool-menu [data-symbol="circle"]').click();
    });
    await part.mouse.click(box.x + box.w * 0.88, box.y + box.h * 0.18);
    await part.mouse.click(box.x + box.w * 0.88, box.y + box.h * 0.34);
    const circles = await waitFor('two circles placed', async () => {
      const objs = (await pState()).objects
        .filter(o => o.type === 'symbol' && o.symbol === 'circle');
      return objs.length === 2 && objs;
    });
    check('another preset symbol also places twice in a row',
      !!circles);

    // Every symbol in the menu can be chosen and placed (5-3).
    const symbolIds = await part.evaluate(() =>
      [...document.querySelectorAll('#symbol-tool-menu [data-symbol]')]
        .map(el => el.dataset.symbol));
    for (let i = 0; i < symbolIds.length; i++) {
      await part.evaluate((id) => {
        document.getElementById('symbol-tool-menu-button').click();
        document.querySelector(
          `#symbol-tool-menu [data-symbol="${id}"]`).click();
      }, symbolIds[i]);
      const gx = 0.12 + (i % 4) * 0.22;
      const gy = 0.12 + Math.floor(i / 4) * 0.16;
      await part.mouse.click(box.x + box.w * gx, box.y + box.h * gy);
      await sleep(150);
    }
    const placedSymbols = await waitFor('all symbols placed', async () => {
      const kinds = new Set((await pState()).objects
        .filter(o => o.type === 'symbol').map(o => o.symbol));
      return symbolIds.every(id => kinds.has(id)) && [...kinds];
    });
    check('all 11 menu symbols can be chosen and placed',
      !!placedSymbols && symbolIds.length === 11,
      JSON.stringify({ symbolIds, placedSymbols }));
    // Corner drag resizes the selected symbol, keeping its aspect.
    const symBefore = (await pState()).objects
      .filter(o => o.type === 'symbol').slice(-1)[0];
    await part.evaluate(() =>
      document.querySelector('[data-tool="select"]').click());
    await part.mouse.click(
      box.x + box.w * (symBefore.x + symBefore.w / 2),
      box.y + box.h * (symBefore.y + symBefore.h / 2));
    await sleep(300);
    const cornerX = box.x + box.w * (symBefore.x + symBefore.w);
    const cornerY = box.y + box.h * (symBefore.y + symBefore.h);
    await part.mouse.move(cornerX, cornerY);
    await part.mouse.down();
    await part.mouse.move(cornerX + 60, cornerY + 45, { steps: 8 });
    await part.mouse.up();
    const resized = await waitFor('symbol resized', async () => {
      const o = (await pState()).objects.find(x => x.id === symBefore.id);
      return o && o.w > symBefore.w * 1.2 && o;
    });
    check('se corner drag resizes keeping aspect and anchor',
      !!resized &&
        Math.abs((resized.w / resized.h) -
          (symBefore.w / symBefore.h)) < 0.05 &&
        Math.abs(resized.x - symBefore.x) < 0.01 &&
        Math.abs(resized.y - symBefore.y) < 0.01,
      JSON.stringify({ before: symBefore, after: resized }));
    // The other three corners too (5-3 claims four corners):
    // drag each outward and require growth, the same aspect,
    // and the opposite corner staying anchored.
    for (const [name, fx, fy, dx, dy] of [
      ['nw', 0, 0, -45, -35],
      ['ne', 1, 0, 45, -35],
      ['sw', 0, 1, -45, 35],
    ]) {
      const before = (await pState()).objects
        .find(o => o.id === symBefore.id);
      const anchor = {
        x: before.x + (1 - fx) * before.w,
        y: before.y + (1 - fy) * before.h,
      };
      const cx = box.x + box.w * (before.x + fx * before.w);
      const cy = box.y + box.h * (before.y + fy * before.h);
      await part.mouse.move(cx, cy);
      await part.mouse.down();
      await part.mouse.move(cx + dx, cy + dy, { steps: 8 });
      await part.mouse.up();
      const after = await waitFor(name + ' corner resized', async () => {
        const o = (await pState()).objects
          .find(x => x.id === symBefore.id);
        return o && o.w > before.w * 1.1 && o;
      });
      check(name + ' corner drag resizes keeping aspect and anchor',
        !!after &&
          Math.abs((after.w / after.h) - (before.w / before.h)) < 0.05 &&
          Math.abs((after.x + (1 - fx) * after.w) - anchor.x) < 0.01 &&
          Math.abs((after.y + (1 - fy) * after.h) - anchor.y) < 0.01,
        JSON.stringify({ before, after, anchor }));
    }

    // --- selection options geometry (5-4) ----------------------
    const geom = await part.evaluate(() => {
      const opts = document.getElementById('annotation-options');
      const zoom = document.querySelector('.zoom-controls');
      const sym = document.getElementById('symbol-options');
      const line = document.getElementById('line-options');
      const picker = document.getElementById('symbol-picker-button');
      const r = picker.getBoundingClientRect();
      const hit = document.elementFromPoint(
        r.x + r.width / 2, r.y + r.height / 2);
      const o = opts.getBoundingClientRect();
      const z = zoom.getBoundingClientRect();
      const overlap = !(o.right <= z.left || z.right <= o.left ||
        o.bottom <= z.top || z.bottom <= o.top);
      return {
        symHidden: sym.hidden, lineHidden: line.hidden,
        overlap, hitIsPicker: hit === picker ||
          picker.contains(hit),
      };
    });
    check('symbol options shown, line options hidden, no zoom overlap',
      !geom.symHidden && geom.lineHidden && !geom.overlap &&
        geom.hitIsPicker, JSON.stringify(geom));

    // --- line preset menu: dashed + both arrows, draw twice ----
    await part.evaluate(() => {
      document.getElementById('line-tool-menu-button').click();
      const style = document.getElementById('line-tool-style-select');
      style.value = 'dashed';
      style.dispatchEvent(new Event('change', { bubbles: true }));
      const arrow = document.getElementById('line-tool-arrow-select');
      arrow.value = 'both';
      arrow.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const lineMenu = await part.evaluate(() =>
      document.getElementById('line-tool-menu').hidden);
    check('line preset menu stays open while choosing', !lineMenu);
    await part.keyboard.press('Escape');
    const lineMenuEsc = await part.evaluate(() =>
      document.getElementById('line-tool-menu').hidden);
    check('line menu closes on Escape', !!lineMenuEsc);
    await part.evaluate(() =>
      document.getElementById('line-tool-menu-button').click());
    await part.evaluate(() =>
      document.getElementById('roster-bar').click());
    const lineMenuOutside = await part.evaluate(() =>
      document.getElementById('line-tool-menu').hidden);
    check('line menu closes on outside click', !!lineMenuOutside);
    const boxL = await overlayBox();
    const dragLine = async (x1, y1, x2, y2) => {
      await part.mouse.move(boxL.x + boxL.w * x1,
        boxL.y + boxL.h * y1);
      await part.mouse.down();
      await part.mouse.move(boxL.x + boxL.w * x2,
        boxL.y + boxL.h * y2, { steps: 8 });
      await part.mouse.up();
      await sleep(300);
    };
    await dragLine(0.2, 0.65, 0.45, 0.65);
    await dragLine(0.2, 0.8, 0.45, 0.8);
    const lines = await waitFor('two dashed lines', async () => {
      const objs = (await pState()).objects
        .filter(o => o.type === 'line');
      return objs.length === 2 && objs;
    });
    check('preset line places twice with style and arrows',
      !!lines && lines.every(
        o => o.lineStyle === 'dashed' && o.arrow === 'both'),
      JSON.stringify(lines && lines.map(
        o => [o.lineStyle, o.arrow])));
    // Selected line: options switch to line, change reaches host.
    const lineGeom = await part.evaluate(() => {
      const hitOf = (id) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(
          r.x + r.width / 2, r.y + r.height / 2);
        return hit === el || el.contains(hit);
      };
      const opts = document.getElementById('annotation-options')
        .getBoundingClientRect();
      const zoom = document.querySelector('.zoom-controls')
        .getBoundingClientRect();
      const overlap = !(opts.right <= zoom.left ||
        zoom.right <= opts.left || opts.bottom <= zoom.top ||
        zoom.bottom <= opts.top);
      return {
        symHidden: document.getElementById('symbol-options').hidden,
        lineHidden: document.getElementById('line-options').hidden,
        overlap,
        styleHit: hitOf('line-style-select'),
        arrowHit: hitOf('line-arrow-select'),
      };
    });
    check('line options shown, clickable, no zoom overlap',
      lineGeom.symHidden && !lineGeom.lineHidden &&
        !lineGeom.overlap && lineGeom.styleHit && lineGeom.arrowHit,
      JSON.stringify(lineGeom));
    const selectedLineId = lines[lines.length - 1].id;
    await part.evaluate(() => {
      const sel = document.getElementById('line-style-select');
      sel.value = 'solid';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const solid = await waitFor('line style change reaches host',
      async () => {
        const anns = await bg({ type: 'list-annotations' });
        const ls = (anns.annotations || [])
          .filter(o => o.type === 'line');
        const changed = ls.find(o => o.id === selectedLineId);
        const other = ls.find(o => o.id !== selectedLineId);
        return changed && changed.lineStyle === 'solid' &&
          other && other.lineStyle === 'dashed' && ls;
      });
    check('selected line style change reaches host by id', !!solid);

    // Changing the selected line's arrow also reaches the host.
    await part.evaluate(() => {
      const sel = document.getElementById('line-arrow-select');
      sel.value = 'end';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const arrowChanged = await waitFor('arrow change reaches host',
      async () => {
        const anns = await bg({ type: 'list-annotations' });
        const o = (anns.annotations || [])
          .find(x => x.id === selectedLineId);
        return o && o.arrow === 'end' && o;
      });
    check('selected line arrow change reaches host', !!arrowChanged);
    // Changing a placed symbol via the palette reaches the host.
    const symToChange = (await pState()).objects
      .find(o => o.type === 'symbol' && o.symbol === 'heart');
    await part.evaluate(() =>
      document.querySelector('[data-tool="select"]').click());
    await part.mouse.click(
      box.x + box.w * (symToChange.x + symToChange.w / 2),
      box.y + box.h * (symToChange.y + symToChange.h / 2));
    await sleep(300);
    await part.evaluate(() => {
      document.getElementById('symbol-picker-button').click();
      document.querySelector(
        '#symbol-palette [data-symbol="star"]').click();
    });
    const symChanged = await waitFor('symbol change reaches host',
      async () => {
        const anns = await bg({ type: 'list-annotations' });
        const o = (anns.annotations || [])
          .find(x => x.id === symToChange.id);
        return o && o.symbol === 'star' && o;
      });
    check('placed symbol change reaches host', !!symChanged);

    // Remaining line style/arrow choices also place (5-3), and an
    // endpoint drag changes the selected line.
    const drawPresetLine = async (style, arrow, y) => {
      await part.evaluate((st, ar) => {
        document.getElementById('line-tool-menu-button').click();
        const sEl = document.getElementById('line-tool-style-select');
        sEl.value = st;
        sEl.dispatchEvent(new Event('change', { bubbles: true }));
        const aEl = document.getElementById('line-tool-arrow-select');
        aEl.value = ar;
        aEl.dispatchEvent(new Event('change', { bubbles: true }));
      }, style, arrow);
      await part.keyboard.press('Escape');
      await dragLine(0.55, y, 0.8, y);
    };
    await drawPresetLine('dotted', 'end', 0.55);
    // Continuous placement is not specific to the dashed/both
    // preset: draw again without re-choosing from the menu.
    await dragLine(0.55, 0.70, 0.8, 0.70);
    const dottedTwice = await waitFor('two dotted lines', async () => {
      const objs = (await pState()).objects
        .filter(o => o.type === 'line' &&
          o.lineStyle === 'dotted' && o.arrow === 'end');
      return objs.length === 2 && objs;
    });
    check('another preset line also places twice in a row',
      !!dottedTwice);
    await drawPresetLine('solid', 'none', 0.92);
    await sleep(800);
    const allLines = (await pState()).objects
      .filter(o => o.type === 'line')
      .map(o => o.lineStyle + '/' + o.arrow);
    check('line styles and arrows can each be chosen and placed',
      ['dashed/both', 'dotted/end', 'solid/none']
        .every(c => allLines.includes(c)),
      JSON.stringify(allLines));
    const lineBefore = (await pState()).objects
      .filter(o => o.type === 'line').slice(-1)[0];
    await part.evaluate(() =>
      document.querySelector('[data-tool="select"]').click());
    await part.mouse.click(
      boxL.x + boxL.w * (lineBefore.x + lineBefore.w / 2),
      boxL.y + boxL.h * (lineBefore.y + lineBefore.h / 2));
    await sleep(300);
    const endX = boxL.x + boxL.w *
      (lineBefore.x + (lineBefore.fx2 || 0) * lineBefore.w);
    const endY = boxL.y + boxL.h *
      (lineBefore.y + (lineBefore.fy2 || 0) * lineBefore.h);
    await part.mouse.move(endX, endY);
    await part.mouse.down();
    await part.mouse.move(endX + 50, endY + 40, { steps: 8 });
    await part.mouse.up();
    const lineMoved = await waitFor('line endpoint dragged', async () => {
      const o = (await pState()).objects
        .find(x => x.id === lineBefore.id);
      return o && (Math.abs(o.w - lineBefore.w) > 0.01 ||
        Math.abs(o.h - lineBefore.h) > 0.01) && o;
    });
    // Both end drags must keep the opposite end put (5-3).
    const frac = (o, key, fallback) =>
      typeof o[key] === 'number' ? o[key] : fallback;
    const startAt = (o) => ({
      x: o.x + frac(o, 'fx1', 0) * o.w,
      y: o.y + frac(o, 'fy1', 0) * o.h,
    });
    check('endpoint drag changes line keeping its start',
      !!lineMoved &&
        Math.abs(startAt(lineMoved).x - startAt(lineBefore).x) < 0.01 &&
        Math.abs(startAt(lineMoved).y - startAt(lineBefore).y) < 0.01,
      JSON.stringify({ before: lineBefore, after: lineMoved }));
    // The start point too (5-3 claims both ends): drag it and
    // require the geometry to change while the end stays put.
    const startBefore = (await pState()).objects
      .find(o => o.id === lineBefore.id);
    const fixedEnd = {
      x: startBefore.x + frac(startBefore, 'fx2', 1) * startBefore.w,
      y: startBefore.y + frac(startBefore, 'fy2', 1) * startBefore.h,
    };
    const startX = boxL.x + boxL.w *
      (startBefore.x + frac(startBefore, 'fx1', 0) * startBefore.w);
    const startY = boxL.y + boxL.h *
      (startBefore.y + frac(startBefore, 'fy1', 0) * startBefore.h);
    await part.mouse.move(startX, startY);
    await part.mouse.down();
    await part.mouse.move(startX - 45, startY - 35, { steps: 8 });
    await part.mouse.up();
    const startMoved = await waitFor('line start dragged', async () => {
      const o = (await pState()).objects
        .find(x => x.id === lineBefore.id);
      return o && (Math.abs(o.x - startBefore.x) > 0.01 ||
        Math.abs(o.y - startBefore.y) > 0.01) && o;
    });
    check('start-point drag changes line keeping its end',
      !!startMoved &&
        Math.abs((startMoved.x +
          frac(startMoved, 'fx2', 1) * startMoved.w) - fixedEnd.x) < 0.01 &&
        Math.abs((startMoved.y +
          frac(startMoved, 'fy2', 1) * startMoved.h) - fixedEnd.y) < 0.01,
      JSON.stringify({ before: startBefore, after: startMoved }));


    // --- copy URL content, also after sharing stops (5-6) -----
    await part.bringToFront();
    const readClipboard = () => part.evaluate(async () => {
      try { return await navigator.clipboard.readText(); }
      catch (e) { return null; }
    });
    await part.evaluate(() =>
      document.querySelector('.tab-copy-url').click());
    await sleep(500);
    const copiedUrl = await readClipboard();
    check('copy-url puts the page URL on the clipboard',
      copiedUrl === urlA, JSON.stringify(copiedUrl));
    const tabIdA = await host.evaluate(async (u) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === u);
      return tab && tab.tabId;
    }, urlA);
    await bg({ type: 'stop-sharing-tab', tabId: tabIdA });
    const stoppedTab = await waitFor('tab stopped, kept for participant',
      async () => {
        const st = await pState();
        const page = (st.pages || []).find(pg => pg.url === urlA);
        return page && !page.sharing && page;
      });
    check('stopped tab stays listed for the participant',
      !!stoppedTab, JSON.stringify(stoppedTab));
    await part.evaluate(async () => {
      await navigator.clipboard.writeText('sentinel-before-copy');
    });
    const sentinel = await readClipboard();
    await part.evaluate(() =>
      document.querySelector('.tab-copy-url').click());
    await sleep(500);
    const copiedAfterStop = await readClipboard();
    check('clipboard sentinel was in place before second copy',
      sentinel === 'sentinel-before-copy', JSON.stringify(sentinel));
    check('copy-url still works after sharing stops',
      copiedAfterStop === urlA, JSON.stringify(copiedAfterStop));
    await bg({ type: 'start-sharing', tabId: tabIdA });
    await target.bringToFront(); await sleep(600);
    await part.bringToFront();

    // --- agent rejoin via the signal path + annotation to a
    // non-displayed page (8-1, 8-5): the agent joins exactly
    // like skills/ghost-band-agent/scripts/agent-join.mjs --
    // joinMeeting code check, createClient, join-request with
    // transport:'signal' -- from a separate extension page, so
    // host onSignal -> existing-peer replacement really runs.
    // The first client stays open (its leave never arrives);
    // the second run with the same code and identity must
    // replace the existing peer, not be rejected or ignored,
    // and the stale first attempt must no longer annotate.
    const pageA = (await pState()).objects[0].pageId;
    // Host displays a different shared page (B) while the agent
    // annotates page A (8-5).
    const targetB = await browser.newPage();
    await targetB.goto(urlB, { waitUntil: 'load' });
    const startB = await host.evaluate(async (u) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === u);
      if (!tab) return { ok: false };
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, urlB);
    check('host also shares page B', !!(startB && startB.ok));
    await targetB.bringToFront(); await sleep(800);
    const displayedB = await waitFor('page B displayed by host',
      async () => {
        const st = await pState();
        const pg = (st.pages || []).find(x => x.url === urlB);
        return pg && st.effectiveHostPageId === pg.pageId &&
          pg.pageId !== pageA && pg;
      });
    check('host displays other page B before agent annotates A',
      !!displayedB);
    await host.bringToFront();
    await host.evaluate(() =>
      document.getElementById('open-acceptance-button').click());
    const acceptanceOpen = await waitFor(
      'acceptance open for agent joins', () => host.evaluate(() => {
        const a = window.MPHost.getAcceptance();
        return a.open && a;
      }));
    check('acceptance opens for agent signal joins',
      !!acceptanceOpen);
    // Separate page for the agent clients (popup page plus the
    // signaling library; ?pusherMock=1 selects the
    // BroadcastChannel transport and the mock join check, so
    // no production endpoint is touched).
    const agentPage = await browser.newPage();
    await agentPage.goto(
      `chrome-extension://${extId}/src/popup/popup.html?pusherMock=1`,
      { waitUntil: 'load' });
    await agentPage.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL('src/lib/pusher-signaling.js');
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    });
    const agentSignalRun = (attemptId, objects) =>
      agentPage.evaluate(async (attempt, objs) => {
        const sig = window.MPPusherSignaling;
        const joined = await sig.joinMeeting('000000', 'e2e-meeting');
        let accepted = null;
        let rejected = null;
        const events = [];
        const client = await sig.createClient({
          // Channel of the stubbed meeting (installStub); the
          // mock joinMeeting derives a different name, while the
          // real endpoint hands both sides the same channel.
          meetingId: joined.meetingId,
          channel: 'private-ghost-band-e2e',
          code: '000000', token: joined.participantToken,
          selfId: 'agent-e2e-' + attempt,
          onMessage(payload) {
            if (payload.to !== 'agent-func-1') return;
            if (payload.attemptId !== attempt) return;
            if (payload.kind === 'join-accepted') accepted = payload;
            else if (payload.kind === 'join-rejected') {
              rejected = payload;
            } else if (payload.kind === 'agent-event') {
              events.push(payload);
            }
          },
        });
        window.__agentClients = window.__agentClients || {};
        window.__agentClients[attempt] = client;
        const joinPayload = {
          kind: 'join-request', participantId: 'agent-func-1',
          attemptId: attempt, name: '佐竹のエージェント',
          nameCustom: true, preferredName: '佐竹のエージェント',
          participantKind: 'agent', transport: 'signal',
        };
        await client.send(joinPayload);
        let lastSend = Date.now();
        const joinDeadline = Date.now() + 10000;
        while (!accepted && !rejected &&
            Date.now() < joinDeadline) {
          await new Promise(r => setTimeout(r, 200));
          // Same-attempt retry, like the real client; the host
          // gate dedupes by attemptId.
          if (!accepted && !rejected &&
              Date.now() - lastSend > 1500) {
            lastSend = Date.now();
            await client.send(joinPayload).catch(() => {});
          }
        }
        let acked = [];
        if (accepted && objs && objs.length) {
          await client.send({
            kind: 'agent-annotations',
            participantId: 'agent-func-1', attemptId: attempt,
            objects: objs,
          });
          const ackDeadline = Date.now() + 8000;
          while (Date.now() < ackDeadline) {
            acked = events
              .filter(e => e.event === 'object-accepted')
              .map(e => e.id);
            if (objs.every(o => acked.includes(o.id))) break;
            await new Promise(r => setTimeout(r, 200));
          }
        }
        return {
          accepted: !!accepted,
          rejected: rejected && rejected.reason,
          acked,
          pageIds: accepted && accepted.pages
            ? accepted.pages.map(pg => pg.pageId) : null,
        };
      }, attemptId, objects);
    const agentPeers = () => host.evaluate(() =>
      window.MPHost.getPeers()
        .filter(p => p.participantId === 'agent-func-1'));
    const agentObj = (id, text) => ({
      id, pageId: pageA, type: 'sticky', x: 0.5, y: 0.5,
      w: 0.2, h: 0.1, text,
    });
    await targetB.bringToFront(); await sleep(400);
    const agentFirst = await agentSignalRun('attempt-func-1',
      [agentObj('agent-func-obj-0', 'エージェント初回の注釈')]);
    const peersFirst = await agentPeers();
    check('agent first signal join accepted and annotates',
      agentFirst.accepted &&
        agentFirst.acked.includes('agent-func-obj-0') &&
        peersFirst.length === 1 &&
        peersFirst[0].method === 'pusher' &&
        peersFirst[0].status === 'connected',
      JSON.stringify({ agentFirst, peersFirst }));
    // Re-request with the same code while the first client is
    // still open: a new attempt, so the host must delete the
    // existing peer and create a new one.
    const agentSecond = await agentSignalRun('attempt-func-2',
      [agentObj('agent-func-obj-1', 'エージェント再依頼の注釈')]);
    const peersSecond = await agentPeers();
    check('agent rejoin with same code replaces the existing peer',
      agentSecond.accepted &&
        agentSecond.acked.includes('agent-func-obj-1') &&
        peersSecond.length === 1 &&
        peersSecond[0].id !== peersFirst[0].id &&
        peersSecond[0].status === 'connected',
      JSON.stringify({ agentSecond, peersFirst, peersSecond }));
    const agentSeen = await waitFor(
      'participant sees agent annotation on page A', async () => {
        const o = (await pState()).objects
          .find(x => x.id === 'agent-func-obj-1');
        return o && o.pageId === pageA && o;
      });
    check('agent annotation lands on its target page', !!agentSeen);
    // The replaced first attempt is gone: annotations sent on
    // it must not land (handleAgentSignal finds no peer).
    await agentPage.evaluate(async (obj) => {
      const client = window.__agentClients['attempt-func-1'];
      await client.send({
        kind: 'agent-annotations',
        participantId: 'agent-func-1',
        attemptId: 'attempt-func-1', objects: [obj],
      });
    }, agentObj('agent-func-obj-stale', '古い試行の注釈'));
    await sleep(1500);
    const staleLanded = await bg({ type: 'list-annotations' })
      .then(r => (r.annotations || [])
        .some(o => o.id === 'agent-func-obj-stale'));
    check('stale first attempt can no longer annotate after replace',
      !staleLanded);
    // Close acceptance again so the duration segment below
    // opens a fresh one at the chosen duration.
    await host.evaluate(() => window.MPHost.closeAcceptance('closed'));
    await waitFor('acceptance closed after agent joins', async () => {
      const st = await bgState();
      return !(st.joinAcceptance && st.joinAcceptance.open) && st;
    });
    await sleep(500);
    await targetB.close().catch(() => {});
    await target.bringToFront(); await sleep(500);

    // --- stopped-tab setting: both screens + persistence (9-1) -
    await host.evaluate(() => {
      document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]')
        .click();
    });
    const hideStored = await waitFor('hide setting stored', async () => {
      const got = await host.evaluate(async () => {
        const g = await chrome.storage.local.get(
          'meetingPointerSettings');
        return g.meetingPointerSettings;
      });
      return got && got.stoppedTabVisibility === 'hide' && got;
    });
    check('stopped-tab hide setting persists in storage', !!hideStored);
    await popup.reload({ waitUntil: 'load' }); await sleep(600);
    const popupHide = await popup.evaluate(() => {
      const r = document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]');
      return r && r.checked;
    });
    check('popup stopped-tab radio syncs with host', !!popupHide);
    await host.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await sleep(800);
    await installStub();
    const hostHide = await host.evaluate(() => {
      const r = document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]');
      return r && r.checked;
    });
    check('stopped-tab setting survives host reload', !!hostHide);
    await host.evaluate(() => {
      document.querySelector(
        'input[name="stopped-tab-visibility"][value="keep"]')
        .click();
    });
    await sleep(400);
    // Reverse direction: change in the popup, host follows.
    await popup.reload({ waitUntil: 'load' }); await sleep(600);
    await popup.evaluate(() => {
      document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]')
        .click();
    });
    const popupSetHide = await waitFor('popup-set hide stored',
      async () => {
        const got = await host.evaluate(async () => {
          const g = await chrome.storage.local.get(
            'meetingPointerSettings');
          return g.meetingPointerSettings;
        });
        return got && got.stoppedTabVisibility === 'hide' && got;
      });
    check('popup change persists stopped-tab setting', !!popupSetHide);
    await host.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await sleep(800);
    await installStub();
    const hostFollowsPopup = await host.evaluate(() => {
      const r = document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]');
      return r && r.checked;
    });
    check('host follows popup stopped-tab change', !!hostFollowsPopup);
    await host.evaluate(() => {
      document.querySelector(
        'input[name="stopped-tab-visibility"][value="keep"]')
        .click();
    });
    await sleep(400);

    // --- invite panel copy: success auto-closes, failure stays -
    await target.bringToFront();
    await target.evaluate(() => document.getElementById(
      'meeting-pointer-invite-button').click());
    const panelShown = await waitFor('invite panel shown', () =>
      target.evaluate(() => {
        const p = document.getElementById(
          'meeting-pointer-invite-panel');
        return p && getComputedStyle(p).display !== 'none';
      }));
    check('invite panel opens from the bar', !!panelShown);
    // Signaling is stubbed and the host page is in mock mode, so
    // opening the panel never reaches the production endpoint.
    // Inject a value to verify copy feedback + auto-close only.
    await target.evaluate(() => {
      document.getElementById('meeting-pointer-invite-link').value =
        'https://example.invalid/invite';
      document.getElementById('meeting-pointer-invite-copy').click();
    });
    const copied = await waitFor('copy feedback', () =>
      target.evaluate(() => document.getElementById(
        'meeting-pointer-invite-copy').textContent
        .includes('コピーしました')));
    check('invite copy shows コピーしました', !!copied);
    const autoClosed = await waitFor('invite panel auto-closes', () =>
      target.evaluate(() => {
        const p = document.getElementById(
          'meeting-pointer-invite-panel');
        return getComputedStyle(p).display === 'none';
      }), 4000);
    check('invite panel auto-closes after copy', !!autoClosed);
    await target.evaluate(() => document.getElementById(
      'meeting-pointer-invite-button').click());
    await waitFor('invite panel reshown', () =>
      target.evaluate(() => {
        const p = document.getElementById(
          'meeting-pointer-invite-panel');
        return getComputedStyle(p).display !== 'none';
      }));
    await target.evaluate(() => {
      document.getElementById('meeting-pointer-invite-link').value =
        '';
      document.getElementById('meeting-pointer-invite-copy').click();
    });
    const copyFailed = await waitFor('copy failure feedback', () =>
      target.evaluate(() => document.getElementById(
        'meeting-pointer-invite-copy').textContent
        .includes('コピーできませんでした')));
    check('empty invite copy reports failure', !!copyFailed);
    await sleep(2200);
    const staysOpen = await target.evaluate(() => {
      const p = document.getElementById(
        'meeting-pointer-invite-panel');
      return getComputedStyle(p).display !== 'none';
    });
    check('invite panel stays open after copy failure', !!staysOpen);
    await target.evaluate(() => document.getElementById(
      'meeting-pointer-invite-close').click());

    // --- invite-code duration: sync + persistence (4-2) --------
    await host.bringToFront();
    await host.evaluate(() => {
      const radio = document.querySelector(
        'input[name="invite-code-duration"][value="30"]');
      radio.click();
    });
    const dur30 = await waitFor('duration 30 in background',
      async () => {
        const st = await bgState();
        return st.settings &&
          st.settings.inviteCodeDurationMinutes === 30 && st;
      });
    check('duration setting reaches background', !!dur30);
    await popup.reload({ waitUntil: 'load' });
    await sleep(600);
    const popupDur = await waitFor('popup duration syncs', () =>
      popup.evaluate(() => {
        const r = document.querySelector(
          'input[name="invite-code-duration"][value="30"]');
        return r && r.checked;
      }));
    check('popup duration radio syncs with host', !!popupDur);
    const stored = await host.evaluate(async () => {
      const got = await chrome.storage.local.get(
        'meetingPointerSettings');
      return got.meetingPointerSettings;
    });
    check('duration setting persists in storage',
      !!stored && stored.inviteCodeDurationMinutes === 30,
      JSON.stringify(stored));
    await host.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await sleep(800);
    const afterReload = await host.evaluate(() => {
      const r = document.querySelector(
        'input[name="invite-code-duration"][value="30"]');
      return r && r.checked;
    });
    check('duration setting survives host reload', !!afterReload);

    // --- acceptance with stubbed signaling ---------------------
    await installStub();
    await host.evaluate(() =>
      document.getElementById('open-acceptance-button').click());
    const chip30 = await waitFor('countdown chip near 30min', () =>
      host.evaluate(() => {
        const t = document.getElementById('join-code-countdown')
          .textContent;
        return /残り (29|30):/.test(t) && t;
      }));
    check('countdown chip shows the 30min duration', !!chip30,
      String(chip30));
    const closeEnabled = await host.evaluate(() =>
      !document.getElementById('close-acceptance-button').disabled);
    check('close-acceptance enabled while acceptance open',
      !!closeEnabled);
    // Shortening the duration applies to the issued code at once.
    await host.evaluate(() => {
      document.querySelector(
        'input[name="invite-code-duration"][value="5"]').click();
    });
    const chip5 = await waitFor('countdown chip drops to 5min', () =>
      host.evaluate(() => {
        const t = document.getElementById('join-code-countdown')
          .textContent;
        return /残り [45]:/.test(t) && t;
      }));
    check('shortening duration drops the countdown chip', !!chip5,
      String(chip5));

    // --- close acceptance: participant stays, session continues -
    const objectsBefore = (await pState()).objects.length;
    await host.evaluate(() => {
      document.getElementById('bottom-fold').open = true;
      document.getElementById('close-acceptance-button').click();
    });
    const closed = await waitFor('acceptance closed in background',
      async () => {
        const st = await bgState();
        return st.sessionActive &&
          !(st.joinAcceptance && st.joinAcceptance.open) && st;
      });
    check('close-acceptance closes acceptance, session continues',
      !!closed);
    const hostClosedText = await host.evaluate(() => ({
      status: document.getElementById('close-acceptance-button')
        .title,
      closeDisabled: document.getElementById(
        'close-acceptance-button').disabled,
      openDisabled: document.getElementById(
        'open-acceptance-button').disabled,
    }));
    check('host shows closed-to-new-joins, reopen possible',
      hostClosedText.status.includes('既に締め切られています') &&
        hostClosedText.closeDisabled &&
        !hostClosedText.openDisabled,
      JSON.stringify(hostClosedText));
    await part.bringToFront();
    const stillAnnotates = await waitFor(
      'participant still annotates after close', async () => {
        const st = await pState();
        return st.canAnnotate &&
          st.objects.length === objectsBefore && st;
      });
    check('connected participant stays after close-acceptance',
      !!stillAnnotates);

    // --- end-session two-press confirm (4-5) -------------------
    await host.bringToFront();
    await host.evaluate(() =>
      document.getElementById('open-acceptance-button').click());
    const reopened = await waitFor('acceptance reopened', async () => {
      const st = await bgState();
      return st.joinAcceptance && st.joinAcceptance.open && st;
    });
    check('acceptance reopens after closing', !!reopened);
    const endEnabled = await waitFor('end button enabled', () =>
      host.evaluate(() =>
        !document.getElementById('end-session-button').disabled));
    check('end-session enabled once session started', !!endEnabled);
    await host.evaluate(() =>
      document.getElementById('end-session-button').click());
    const armed = await host.evaluate(() => ({
      label: document.getElementById('end-session-button')
        .textContent,
      armed: document.getElementById('end-session-button')
        .classList.contains('armed'),
    }));
    const notEndedYet = await bgState();
    check('first end press only arms, session continues',
      armed.armed && armed.label.includes('本当に') &&
        notEndedYet.sessionActive,
      JSON.stringify(armed));
    await sleep(5400);
    const disarmed = await host.evaluate(() => ({
      label: document.getElementById('end-session-button')
        .textContent,
      armed: document.getElementById('end-session-button')
        .classList.contains('armed'),
    }));
    const stillActive = await bgState();
    check('armed end expires after the 5s grace',
      !disarmed.armed && stillActive.sessionActive,
      JSON.stringify(disarmed));
    await host.evaluate(() => {
      const btn = document.getElementById('end-session-button');
      btn.click();
      btn.click();
    });
    const ended = await waitFor('participant sees end', async () => {
      const st = await pState();
      return st.sessionStatus === 'ended' && st;
    });
    check('second end press within grace ends the session',
      !!ended);

    // --- stopped-tab setting after worker restart (9-1) -------
    // Host reload alone cannot prove restoration: the worker
    // keeps the setting in memory. Set 'hide', mark the live
    // worker, kill it (the worker.close() pattern from
    // abnormal-e2e), then wake a fresh worker with get-state.
    // A fresh worker starts from null, so 'hide' can only come
    // from chrome.storage via loadSettings(); the missing mark
    // proves the worker really is a new instance.
    await host.bringToFront();
    await host.evaluate(() => {
      document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]')
        .click();
    });
    const hideBeforeRestart = await waitFor(
      'hide set before worker restart', async () => {
        const st = await bgState();
        return st.settings &&
          st.settings.stoppedTabVisibility === 'hide' && st;
      });
    check('stopped-tab hide set before worker restart',
      !!hideBeforeRestart);
    let workerKilled = false;
    for (const t of browser.targets()) {
      if (t.type() === 'service_worker' &&
          t.url().includes(extId)) {
        const worker = await t.worker().catch(() => null);
        if (worker) {
          await worker.evaluate(() => {
            globalThis.__e2eWorkerMark = 'before-restart';
          }).catch(() => {});
          await worker.close().catch(() => {});
          workerKilled = true;
        }
      }
    }
    await sleep(1200);
    const afterRestart = await waitFor(
      'fresh worker restores hide setting', async () => {
        const st = await bgState().catch(() => null);
        return st && st.settings &&
          st.settings.stoppedTabVisibility === 'hide' && st;
      });
    let freshMark = 'unread';
    for (const t of browser.targets()) {
      if (t.type() === 'service_worker' &&
          t.url().includes(extId)) {
        const worker = await t.worker().catch(() => null);
        if (worker) {
          freshMark = await Promise.race([
            worker.evaluate(
              () => globalThis.__e2eWorkerMark || null),
            sleep(4000).then(() => 'timeout'),
          ]).catch(() => 'error');
        }
      }
    }
    check('fresh service worker restores stopped-tab setting',
      workerKilled && !!afterRestart && freshMark === null,
      JSON.stringify({
        workerKilled, freshMark,
        settings: afterRestart && afterRestart.settings,
      }));
    await host.reload(
      { waitUntil: 'domcontentloaded', timeout: 15000 });
    await sleep(800);
    const radioAfterRestart = await host.evaluate(() => {
      const r = document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]');
      return r && r.checked;
    });
    check('host radio shows restored hide after worker restart',
      !!radioAfterRestart);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`functional-e2e: ${passed} passed, ` +
    `${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
