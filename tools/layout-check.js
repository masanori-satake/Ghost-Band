// Layout-stability check (0.5.5): state changes must not move
// buttons. Measures key element Y positions + document height
// across idle -> sharing -> ended on host / popup / participant.
//   PUPPETEER_CORE=... CHROME=... node tools/layout-check.js
'use strict';
const http = require('http');
const path = require('path');
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
const EXT = path.join(__dirname, '..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('OK   ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' ' + extra : '')); }
}
const POS = (ids) => `(() => { const o = { h: document.documentElement.scrollHeight };
  for (const id of ${JSON.stringify(ids)}) { const el = document.getElementById(id);
    o[id] = el ? Math.round(el.getBoundingClientRect().y + scrollY) : null; }
  return o; })()`;
function stable(name, a, b, ids) {
  for (const id of ids) {
    const d = (a[id] == null || b[id] == null) ? null : Math.abs(a[id] - b[id]);
    check(name + ' ' + id + ' y-stable', d != null && d <= 2,
      a[id] + '->' + b[id]);
  }
  check(name + ' docHeight stable', Math.abs(a.h - b.h) <= 2, a.h + '->' + b.h);
}
(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!DOCTYPE html><title>会議ページA</title><body style="margin:0">' +
      '<div style="height:1600px;padding:24px"><h1>会議ページA</h1></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${server.address().port}/a`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || undefined, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
      '--window-size=1280,900'],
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
    const target = await browser.newPage();
    await target.setViewport({ width: 1280, height: 900 });
    await target.goto(pageUrl, { waitUntil: 'load' });
    const host = await browser.newPage();
    await host.setViewport({ width: 1280, height: 900 });
    await host.goto(`chrome-extension://${extId}/src/host/host.html`, { waitUntil: 'load' });
    const popup = await browser.newPage();
    await popup.setViewport({ width: 332, height: 900 });
    await popup.goto(`chrome-extension://${extId}/src/popup/popup.html`, { waitUntil: 'load' });
    const part = await browser.newPage();
    await part.setViewport({ width: 1400, height: 1000 });
    await part.goto(`chrome-extension://${extId}/src/participant/participant.html`, { waitUntil: 'load' });
    await sleep(1200);
    if (await part.evaluate(() => !document.getElementById('name-gate').hidden)) {
      await part.click('#name-gate-button'); await sleep(600);
    }
    const HOST_IDS = ['open-acceptance-button', 'copy-invite-link-button',
      'stop-all-sharing-button', 'end-session-button', 'save-archive-button', 'resume-session-button',
      'discard-session-button', 'annotation-section',
      'archive-save-box', 'presence-section'];
    const POP_IDS = ['start-button', 'host-button', 'participant-button',
      'annotations-button', 'toggle-button', 'stop-all-button', 'stop-button', 'clear-button'];
    const PART_IDS = ['toolbar', 'disconnect-button', 'export-pdf-button',
      'roster-bar', 'page-bar', 'stage-shell'];
    const hostIdle = await host.evaluate(POS(HOST_IDS));
    const popIdle = await popup.evaluate(POS(POP_IDS));
    const partIdle = await part.evaluate(POS(PART_IDS));
    // idle -> sharing
    await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage({ type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      await chrome.runtime.sendMessage({ type: 'start-sharing', tabId: tab.tabId });
    }, pageUrl);
    await target.bringToFront(); await sleep(1600);
    await host.bringToFront(); await sleep(700);
    const hostSharing = await host.evaluate(POS(HOST_IDS));
    const popSharing = await popup.evaluate(POS(POP_IDS));
    const partSharing = await part.evaluate(POS(PART_IDS));
    stable('host idle->sharing', hostIdle, hostSharing, HOST_IDS);
    stable('popup idle->sharing', popIdle, popSharing, POP_IDS);
    stable('participant idle->sharing', partIdle, partSharing,
      ['toolbar', 'disconnect-button', 'export-pdf-button', 'roster-bar', 'page-bar']);
    // sharing -> ended (participant banner overlays; stage must not move)
    await host.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'end-session' }));
    await sleep(1200);
    const hostEnded = await host.evaluate(POS(HOST_IDS));
    const popEnded = await popup.evaluate(POS(POP_IDS));
    const partEnded = await part.evaluate(POS(PART_IDS));
    const banner = await part.evaluate(() => ({
      hidden: document.getElementById('session-banner').hidden,
      title: document.getElementById('session-banner-title').textContent,
      leave: document.getElementById('disconnect-button').textContent.trim(),
    }));
    stable('host sharing->ended', hostSharing, hostEnded, HOST_IDS);
    // Layout v12: fits 1440x1080 without scrolling in the normal
    // state, falls to one column at narrow width, and the
    // settings drawer overlays without moving the page.
    await host.setViewport({ width: 1440, height: 1080 });
    await sleep(500);
    const fitHost = await host.evaluate(() => ({
      docH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      docW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));
    check('host fits 1440x1080 without scrolling',
      fitHost.docH <= fitHost.innerH + 2 &&
        fitHost.docW <= fitHost.innerW + 2, JSON.stringify(fitHost));
    // Wide window: header contents align with the session frame.
    await host.setViewport({ width: 1920, height: 1080 });
    await sleep(400);
    const align = await host.evaluate(() => {
      const frame = document.querySelector('.session-frame')
        .getBoundingClientRect();
      const logo = document.querySelector('.logo')
        .getBoundingClientRect();
      const settings = document.getElementById('open-settings')
        .getBoundingClientRect();
      return {
        frameLeft: Math.round(frame.left),
        frameRight: Math.round(frame.right),
        logoLeft: Math.round(logo.left),
        settingsRight: Math.round(settings.right),
      };
    });
    check('header aligns with session frame on wide window',
      Math.abs(align.logoLeft - align.frameLeft) <= 2 &&
        Math.abs(align.settingsRight - align.frameRight) <= 2,
      JSON.stringify(align));
    await host.setViewport({ width: 900, height: 1000 });
    await sleep(400);
    const narrow = await host.evaluate(() => {
      const cols = getComputedStyle(
        document.querySelector('.middle')).gridTemplateColumns;
      return { cols, count: cols.split(' ').length };
    });
    check('host single column at 900px', narrow.count === 1,
      JSON.stringify(narrow));
    await host.setViewport({ width: 1280, height: 900 });
    await sleep(400);
    const drawerOpen = await host.evaluate(async () => {
      const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
      window.scrollTo(0, 120);
      const before = window.scrollY;
      document.getElementById('open-settings').click();
      await sleepIn(350);
      document.getElementById('close-settings').focus();
      return {
        before,
        opened: document.getElementById('settings-panel')
          .classList.contains('open'),
      };
    });
    // Real Shift+Tab from the first control must wrap to the
    // drawer's last control, not reach the background.
    await host.keyboard.down('Shift');
    await host.keyboard.press('Tab');
    await host.keyboard.up('Shift');
    await sleep(150);
    const drawer = await host.evaluate(async (before) => {
      const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
      const panel = document.getElementById('settings-panel');
      const focusable = Array.from(panel.querySelectorAll(
        'button, input, select, textarea, a[href], [tabindex]'))
        .filter((el) => !el.disabled && el.checkVisibility());
      const trapped = document.activeElement ===
        focusable[focusable.length - 1];
      document.getElementById('close-settings').click();
      await sleepIn(350);
      return {
        closed: !panel.classList.contains('open'),
        scrollKept: Math.abs(window.scrollY - before) <= 2,
        focusBack: document.activeElement.id === 'open-settings',
        trapped,
      };
    }, drawerOpen.before);
    drawer.opened = drawerOpen.opened;
    check('settings drawer overlays and restores scroll/focus',
      drawer.opened && drawer.closed && drawer.scrollKept &&
        drawer.focusBack && drawer.trapped, JSON.stringify(drawer));
    stable('popup sharing->ended', popSharing, popEnded, POP_IDS);
    stable('participant sharing->ended', partSharing, partEnded, PART_IDS);
    // 0.6.9: shared screen takes remaining height; the page
    // itself must not scroll and the stage must fit its wrap.
    const fit = await part.evaluate(() => {
      const wrap = document.getElementById('stage-wrap');
      const stage = document.getElementById('stage');
      return {
        docH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
        stageH: stage.getBoundingClientRect().height,
        wrapH: wrap.clientHeight,
        stageW: stage.getBoundingClientRect().width,
        wrapW: wrap.clientWidth,
      };
    });
    check('participant page does not scroll',
      fit.docH <= fit.innerH + 2, JSON.stringify(fit));
    check('participant stage fits wrap height',
      fit.stageH <= fit.wrapH, JSON.stringify(fit));
    check('participant stage fits wrap width',
      fit.stageW <= fit.wrapW, JSON.stringify(fit));
    check('participant ended banner shown', !banner.hidden, JSON.stringify(banner));
    check('participant leave button is 閉じる', /閉じる/.test(banner.leave), banner.leave);
    // Real-device-checks reorg (2026-12-27): DOM-level facts that
    // used to be person-only items are asserted here instead.
    const hostDom = await host.evaluate(async () => {
      const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
      const y = (id) => document.getElementById(id)
        .getBoundingClientRect().y;
      const order = ['presence-section', 'annotation-section',
        'archive-save-box', 'archive-resume-box']
        .map(y);
      const info = {};
      for (const btn of document.querySelectorAll('[data-info-toggle]')) {
        const target = document.getElementById(
          btn.getAttribute('data-info-toggle'));
        btn.click(); await sleepIn(80);
        info[btn.getAttribute('data-info-toggle')] =
          !target.hidden && target.textContent.trim().length > 0;
        btn.click(); await sleepIn(80);
        info[btn.getAttribute('data-info-toggle')] =
          info[btn.getAttribute('data-info-toggle')] && target.hidden;
      }
      const fold = document.getElementById('bottom-fold');
      fold.open = true; await sleepIn(80);
      const foldText = fold.textContent;
      fold.open = false;
      const list = document.getElementById('shareable-tab-list');
      const frame = document.getElementById('shared-tabs-section');
      const retained = frame.querySelector('.retained-note');
      return {
        orderOk: order.every((v, i) => i === 0 || v > order[i - 1]),
        info,
        noNextStep: !document.body.textContent.includes('次にすること'),
        foldHasCloseAcceptance: !!fold.querySelector(
          '#close-acceptance-button'),
        foldTextHasSessionInfo: foldText.includes('セッション情報'),
        foldHasShortcuts: foldText.includes('ショートカットと他の開始方法') &&
          foldText.includes('Alt+Shift+M') &&
          foldText.includes('Alt+Shift+H'),
        shareFrameHasNoShortcutHelp:
          !frame.textContent.includes('他の開始方法'),
        windowListHeight: Math.round(
          list.getBoundingClientRect().height),
        blankUnderRetainedNote: Math.round(
          frame.getBoundingClientRect().bottom -
          retained.getBoundingClientRect().bottom),
        showResolvedInAnnotationHeading: !!document.querySelector(
          '#annotation-section #show-resolved-checkbox'),
        countdownChip: !!document.getElementById('join-code-countdown'),
        stopAllInShareHeader: !!document.querySelector(
          '#shared-tabs-section #stop-all-sharing-button'),
      };
    });
    check('host right column order presence>annotations>save>resume',
      hostDom.orderOk, JSON.stringify(hostDom));
    check('host info buttons toggle their explanations',
      Object.values(hostDom.info).length === 3 &&
        Object.values(hostDom.info).every(Boolean),
      JSON.stringify(hostDom.info));
    check('host has no next-step band', hostDom.noNextStep);
    check('details fold holds session info and close-acceptance',
      hostDom.foldHasCloseAcceptance && hostDom.foldTextHasSessionInfo);
    check('shortcut help moved into details fold',
      hostDom.foldHasShortcuts && hostDom.shareFrameHasNoShortcutHelp,
      JSON.stringify(hostDom));
    check('window list fills share frame spare height',
      hostDom.windowListHeight > 216 &&
        hostDom.blankUnderRetainedNote < 80,
      JSON.stringify(hostDom));
    check('show-resolved checkbox sits in annotation section',
      hostDom.showResolvedInAnnotationHeading);
    check('invite countdown chip exists', hostDom.countdownChip);
    check('stop-all button sits in share frame',
      hostDom.stopAllInShareHeader);
    const hint = await part.evaluate(async () => {
      const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
      const panel = document.getElementById('hint');
      document.getElementById('hint-button').click();
      await sleepIn(80);
      const opened = !panel.hidden;
      document.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'Escape', bubbles: true }));
      await sleepIn(80);
      return { opened, closedByEscape: panel.hidden };
    });
    check('participant usage hint opens and Escape closes it',
      hint.opened && hint.closedByEscape, JSON.stringify(hint));
    console.log(JSON.stringify({ hostIdle, hostSharing, hostEnded,
      popIdle, popSharing, partIdle, partSharing, partEnded }, null, 1));
  } finally { await browser.close(); server.close(); }
  console.log(`layout-check: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
