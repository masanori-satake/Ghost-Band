// Functional-toggle E2E (2027-01-02 re-sort of the real-device
// checks): button-press -> state-change behaviour that a human
// used to verify by hand, covered here with one real extension
// host tab and one real participant page in the same Chromium.
//   viewer-panel toggle (participant + shared-tab bar) ->
//   annotation visibility toggle (bar -> popup -> back) ->
//   symbol/line preset menus (open, Escape, outside click,
//   choose, place twice) -> selection options geometry (5-4) ->
//   invite-panel copy auto-close / failure stays open (5-4) ->
//   invite-code duration setting sync + persistence (4-2) ->
//   acceptance open with a stubbed signaling layer (countdown
//   chip, duration shortening, close-acceptance button while a
//   participant stays connected) -> end-session two-press
//   confirm with the 5s grace expiring once (4-5).
// What stays human: looks, feel, real Pusher/auth endpoint,
// real network. The signaling stub below replaces
// MPPusherSignaling.createMeeting/createClient/closeMeeting in
// the host page only, so no production endpoint is touched and
// no real code/token exists in this run.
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
    // Replace only the network-facing functions in the host page
    // before any invite operation: no production endpoint, no
    // Pusher, no real code/token. Re-install after host reload.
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
      sig.createClient = async (opts) => {
        setTimeout(() => opts.onStatus &&
          opts.onStatus({ type: 'subscribed' }), 50);
        return {
          channel: opts.channel,
          addCode: () => {},
          send: async () => {},
          close: () => {},
        };
      };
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
    check('corner drag resizes symbol keeping aspect',
      !!resized &&
        Math.abs((resized.w / resized.h) -
          (symBefore.w / symBefore.h)) < 0.05,
      JSON.stringify({ before: symBefore, after: resized }));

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
    check('endpoint drag changes the selected line', !!lineMoved,
      JSON.stringify({ before: lineBefore, after: lineMoved }));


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

    // --- agent rejoin + annotation to a non-displayed page -----
    // (8-1 local half, 8-5): same agent identity claims twice;
    // the second claim is admitted (not silence) and can annotate
    // page A while the host page, not page A, is in front.
    const pageA = (await pState()).objects[0].pageId;
    const generation = (await pState()).objects[0].generation;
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
    const agentRun = (withObject, keepOpen) => host.evaluate(
      async (obj, keep) => new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: 'participant' });
        const identity = {
          ownerId: 'agent-func-1', name: '佐竹のエージェント',
          color: '#00838f', nameCustom: true, kind: 'agent',
        };
        const done = (extra) => {
          if (keep) window.__agentFirstPort = port;
          else try { port.disconnect(); } catch (e) {}
          resolve(extra);
        };
        port.onMessage.addListener((msg) => {
          if (msg.type === 'identity-assignment') {
            const settled = { ...identity };
            if (msg.assignment && msg.assignment.color) {
              settled.color = msg.assignment.color;
            }
            port.postMessage({ type: 'hello', identity: settled });
            if (obj) {
              setTimeout(() => {
                port.postMessage({ type: 'object-upsert', object: obj });
                setTimeout(() => done({ assignment: true }), 700);
              }, 300);
            } else {
              setTimeout(() => done({ assignment: true }), 400);
            }
          } else if (msg.type === 'join-rejected') {
            done({ assignment: false, reason: msg.reason });
          }
        });
        port.postMessage({ type: 'identity-claim', identity });
        setTimeout(() => done({ assignment: false, timeout: true }),
          6000);
      }), withObject, keepOpen);
    const agentObj = {
      id: 'agent-func-obj-1', pageId: pageA,
      ownerId: 'agent-func-1', ownerName: '佐竹のエージェント',
      color: '#00838f', type: 'sticky', x: 0.5, y: 0.5,
      w: 0.2, h: 0.1, text: 'エージェント再依頼の注釈',
      createdAt: Date.now(), generation,
    };
    await targetB.bringToFront(); await sleep(400);
    const agentFirst = await agentRun(null, true);
    const agentSecond = await agentRun(agentObj);
    await host.evaluate(() => {
      try { window.__agentFirstPort.disconnect(); } catch (e) {}
    });
    check('agent re-claim while first peer open is admitted',
      !!(agentFirst.assignment && agentSecond.assignment),
      JSON.stringify({ agentFirst, agentSecond }));
    const agentSeen = await waitFor(
      'participant sees agent annotation on page A', async () => {
        const o = (await pState()).objects
          .find(x => x.id === 'agent-func-obj-1');
        return o && o.pageId === pageA && o;
      });
    check('agent annotation lands on its target page', !!agentSeen);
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
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`functional-e2e: ${passed} passed, ` +
    `${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
