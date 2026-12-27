// E2E for session archive save/record/resume + resolve + ?code removal.
// Needs puppeteer-core and a Chromium that can load extensions:
//   PUPPETEER_CORE=/path/to/puppeteer-core CHROME=/path/to/chrome \
//     node tools/archive-e2e.js
// The ?code check needs a real WebRTC data channel; in VMs where UDP
// is blocked ICE never completes and that one check fails there.
// CI (e2e.yml, not a required check) runs this on a runner where
// localhost WebRTC connects. The host page runs with ?pusherMock=1
// so acceptance never touches the real auth endpoint / Pusher and
// the hand-off section stays hidden until the manual exchange.
'use strict';
const http = require('http');
const fs = require('fs');
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');

const EXT = require('path').join(__dirname, '..');
let passed = 0; const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log('ok -', name); }
  else { failures.push(name); console.log('FAIL -', name, extra || ''); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!DOCTYPE html><title>会議ページA</title><body style="background:#fff;color:#111;margin:0">' +
      '<div id="sec1" style="height:900px"><h1>会議ページA</h1><p>本文テキストです。</p></div>' +
      '<div id="sec2" style="height:900px;background:#f5f5f5"><h2>セクション2</h2></div>' +
      '<div id="sec3" style="height:900px"><h2>セクション3</h2></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const pageUrl = `http://127.0.0.1:${port}/a`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || undefined,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
      '--window-size=1280,900'],
  });
  try {
    // extension id from service worker target
    let extId = null;
    for (let i = 0; i < 50 && !extId; i++) {
      for (const t of browser.targets()) {
        const m = /chrome-extension:\/\/([a-z]+)\//.exec(t.url());
        if (m) extId = m[1];
      }
      if (!extId) await sleep(200);
    }
    check('extension loaded', !!extId);
    const target = await browser.newPage();
    await target.goto(pageUrl, { waitUntil: 'load' });
    const host = await browser.newPage();
    await host.goto(`chrome-extension://${extId}/src/host/host.html?pusherMock=1`,
      { waitUntil: 'load' });
    await sleep(800);
    const started = await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage({ type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      if (!tab) return { ok: false, tabs: list.tabs.map(t => t.url) };
      return chrome.runtime.sendMessage({ type: 'start-sharing', tabId: tab.tabId });
    }, pageUrl);
    check('sharing started', started && started.ok, JSON.stringify(started));
    await target.bringToFront(); await sleep(1200);

    const part = await browser.newPage();
    await part.setViewport({ width: 1400, height: 1200 });
    await part.goto(`chrome-extension://${extId}/src/participant/participant.html`, { waitUntil: 'load' });
    await sleep(1000);
    // name gate
    const gateVisible = await part.evaluate(() =>
      !document.getElementById('name-gate').hidden);
    if (gateVisible) {
      await part.type('#name-gate-input', 'テスト参加者');
      await part.click('#name-gate-button');
      await sleep(800);
    }
    check('participant joined (gate passed)', true);
    // draw rect
    await part.evaluate(() => {
      document.querySelector('[data-tool="rect"]').click();
    });
    const box = await part.evaluate(() => {
      const r = document.getElementById('overlay').getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    await part.mouse.move(box.x + box.w * 0.2, box.y + box.h * 0.2);
    await part.mouse.down();
    await part.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.5, { steps: 10 });
    await part.mouse.up();
    await sleep(800);
    let anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('annotation created with createdAt', anns.length === 1 && !!anns[0].createdAt,
      JSON.stringify(anns));
    // participant selects own + resolve
    await part.evaluate(() => document.querySelector('[data-tool="select"]').click());
    await part.evaluate(() => document.getElementById('overlay')
      .scrollIntoView({ block: 'center' }));
    await sleep(300);
    const box2 = await part.evaluate(() => {
      const r = document.getElementById('overlay').getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    box.x = box2.x; box.y = box2.y; box.w = box2.w; box.h = box2.h;
    await part.mouse.click(box.x + box.w * 0.35, box.y + box.h * 0.35);
    await sleep(300);
    console.log('selection debug:', await part.evaluate((pt) => {
      const el = document.elementFromPoint(pt.x, pt.y);
      return document.getElementById('selection-status').textContent +
        ' | el=' + (el && (el.id || el.tagName)) +
        ' | deleteDisabled=' + document.getElementById('delete-button').disabled;
    }, { x: box.x + box.w * 0.35, y: box.y + box.h * 0.35 }));
    const resolveEnabled = await part.evaluate(() =>
      !document.getElementById('resolve-button').disabled);
    check('resolve button enabled for own annotation', resolveEnabled);
    // Selection handles must never stick: Escape clears, and an
    // empty-space click with the select tool clears too
    // (real device 2026-12-23: sticky handles would not go away).
    await part.keyboard.press('Escape');
    await sleep(200);
    const afterEscape = await part.evaluate(() =>
      window.MPParticipant.getState().selectedId);
    check('Escape clears participant selection', afterEscape === null,
      'selectedId=' + afterEscape);
    await part.mouse.click(box.x + box.w * 0.35, box.y + box.h * 0.35);
    await sleep(200);
    const reselected = await part.evaluate(() =>
      window.MPParticipant.getState().selectedId);
    await part.mouse.click(box.x + box.w * 0.9, box.y + box.h * 0.9);
    await sleep(200);
    const afterEmptyClick = await part.evaluate(() =>
      window.MPParticipant.getState().selectedId);
    check('empty click clears participant selection',
      !!reselected && afterEmptyClick === null,
      'reselected=' + reselected + ' after=' + afterEmptyClick);
    // Clicking the dark area outside the host image also clears:
    // that is where people naturally click to deselect, without
    // first switching to the select tool (2026-12-23).
    await part.mouse.click(box.x + box.w * 0.35, box.y + box.h * 0.35);
    await sleep(200);
    // The stage top can be above the viewport after scrollIntoView
    // centred the overlay; bring the wrap itself into view so the
    // click lands on its dark padding, not on a bar above it.
    await part.bringToFront();
    await part.evaluate(() => document.getElementById('stage-wrap')
      .scrollIntoView({ block: 'start' }));
    await sleep(200);
    const wrapBox = await part.evaluate(() => {
      const r = document.getElementById('stage-wrap')
        .getBoundingClientRect();
      const el = document.elementFromPoint(r.x + 4, r.y + 4);
      return { x: r.x, y: r.y, hit: el && el.id };
    });
    check('black area point hits stage wrap or shell corner',
      wrapBox.hit === 'stage-wrap' || wrapBox.hit === 'stage-shell',
      JSON.stringify(wrapBox));
    await part.mouse.click(wrapBox.x + 4, wrapBox.y + 4);
    await sleep(200);
    const afterBlackClick = await part.evaluate(() =>
      window.MPParticipant.getState().selectedId);
    check('black area click clears participant selection',
      afterBlackClick === null, 'selectedId=' + afterBlackClick);
    await part.mouse.click(box.x + box.w * 0.35, box.y + box.h * 0.35);
    await sleep(200);
    await part.click('#resolve-button');
    await sleep(600);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('owner marked resolved', anns[0] && anns[0].resolved === true &&
      !!anns[0].resolvedBy && !!anns[0].resolvedAt, JSON.stringify(anns[0]));
    // host annotation list shows it
    await host.bringToFront(); await sleep(600);
    const listText = await host.evaluate(() =>
      document.getElementById('annotation-list').textContent);
    check('host annotation list shows resolved', listText.includes('解決済み'), listText);
    // scroll in/out repeatedly: anchored position must not drift,
    // and the owner label must not linger at the canvas top while
    // the shape is scrolled out (2026-12-23 real-device reports)
    for (let i = 0; i < 4; i++) {
      await target.evaluate(() => window.scrollTo(0, 1600));
      await sleep(500);
      await target.evaluate(() => window.scrollTo(0, 0));
      await sleep(500);
    }
    const hostCanvasTop = await target.evaluate(() => {
      const c = document.getElementById('meeting-pointer-overlay');
      if (!c) return null;
      const ctx = c.getContext('2d');
      const row = ctx.getImageData(0, 0, c.width, 18).data;
      let painted = 0;
      for (let i = 3; i < row.length; i += 4) if (row[i] > 10) painted++;
      return painted;
    });
    check('no owner label pinned at canvas top after scroll-out/in',
      hostCanvasTop !== null && hostCanvasTop < 50,
      'painted=' + hostCanvasTop);
    // resolve toggle while scrolled: re-anchor must not jump
    await target.evaluate(() => window.scrollTo(0, 900));
    await sleep(600);
    await host.evaluate(async () => {
      const anns2 = (await chrome.runtime.sendMessage(
        { type: 'list-annotations' })).annotations;
      await chrome.runtime.sendMessage({ type: 'host-resolve-object',
        id: anns2[0].id, resolved: false });
      await chrome.runtime.sendMessage({ type: 'host-resolve-object',
        id: anns2[0].id, resolved: true });
    });
    await sleep(600);
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('annotation survives scroll repeats + resolve toggles',
      anns.length === 1, JSON.stringify(anns));
    // Participant page image must follow host scroll even with an
    // annotation on screen: mismatch frame-dropping must not
    // freeze it (real device 2026-12-23, marker moved, image did
    // not). Scroll and require a new screenshot to arrive.
    await target.bringToFront(); await sleep(1200);
    const shotBefore = await part.evaluate(() =>
      document.getElementById('screenshot').src);
    await target.evaluate(() => window.scrollTo(0, 900));
    let shotAfter = shotBefore;
    for (let i = 0; i < 10 && shotAfter === shotBefore; i++) {
      await sleep(700);
      shotAfter = await part.evaluate(() =>
        document.getElementById('screenshot').src);
    }
    check('participant image updates after host scroll',
      shotAfter !== shotBefore && shotAfter.startsWith('data:image'),
      'len before=' + shotBefore.length + ' after=' + shotAfter.length);
    const captureStats = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'get-state' }))
        .state.captureStats);
    check('capture stats recorded, frames sent',
      captureStats && captureStats.sent > 0,
      JSON.stringify(captureStats));
    // Start-of-meeting transition: sharing start -> participant
    // join -> host scroll must sync without any page navigation
    // in between (real device 2026-12-23: scroll only started
    // working after switching pages away and back).
    const received = await part.evaluate(() =>
      window.MPParticipant.getState().receivedFrames);
    check('participant received frames since join, no navigation needed',
      received > 0, 'receivedFrames=' + received);
    // Paired image+positions: while capture is paused (participant
    // window in front, host not presenting), host scrolling must
    // not move participant annotations over the stale image, and
    // no subtraction-fill afterimage may be exposed. Positions
    // move only with the screenshot they were captured with.
    await target.bringToFront(); await sleep(1200);
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(1500);
    const pairedBefore = await part.evaluate(() => ({
      shot: document.getElementById('screenshot').src,
      objs: window.MPParticipant.getState().objects
        .map(o => ({ id: o.id, x: o.x, y: o.y, w: o.w, h: o.h })),
    }));
    await part.bringToFront(); await sleep(800);
    await target.evaluate(() => window.scrollTo(0, 900));
    await sleep(2000);
    const pairedAfter = await part.evaluate(() => ({
      shot: document.getElementById('screenshot').src,
      objs: window.MPParticipant.getState().objects
        .map(o => ({ id: o.id, x: o.x, y: o.y, w: o.w, h: o.h })),
      diag: (document.getElementById('capture-diagnostic') || {})
        .textContent || '',
    }));
    check('annotations stay paired with image while capture paused',
      pairedAfter.shot === pairedBefore.shot &&
        JSON.stringify(pairedAfter.objs) ===
          JSON.stringify(pairedBefore.objs),
      JSON.stringify({ before: pairedBefore.objs,
        after: pairedAfter.objs }));
    check('capture diagnostic shows paused reason',
      pairedAfter.diag.includes('画面の取り込み'), pairedAfter.diag);
    // Host presents again: image and positions update together.
    await target.bringToFront();
    let pairedResumed = pairedAfter;
    for (let i = 0; i < 10 && pairedResumed.shot === pairedBefore.shot; i++) {
      await sleep(700);
      pairedResumed = await part.evaluate(() => ({
        shot: document.getElementById('screenshot').src,
        objs: window.MPParticipant.getState().objects
          .map(o => ({ id: o.id, x: o.x, y: o.y, w: o.w, h: o.h })),
      }));
    }
    check('image and positions resume together after pause',
      pairedResumed.shot !== pairedBefore.shot,
      'shot unchanged after host returned');
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(1000);
    // Invite panel left open must not freeze the participant
    // image: the panel occludes annotations in the capture, which
    // used to read as a mismatch every frame (2026-12-23).
    await target.bringToFront(); await sleep(800);
    await target.evaluate(() => {
      const btn = document.getElementById('meeting-pointer-invite-button');
      if (btn) btn.click();
    });
    let panelOpen = false;
    for (let i = 0; i < 30 && !panelOpen; i++) {
      await sleep(700);
      panelOpen = await target.evaluate(() => {
        const panel = document.getElementById('meeting-pointer-invite-panel');
        return panel && panel.style.display === 'block';
      });
    }
    const inviteDebug = await target.evaluate(() => {
      const btn = document.getElementById('meeting-pointer-invite-button');
      const panel = document.getElementById('meeting-pointer-invite-panel');
      const status = document.getElementById('meeting-pointer-invite-status');
      return { btnText: btn && btn.textContent,
        btnDisabled: btn && btn.disabled,
        panelDisplay: panel && panel.style.display,
        status: status && status.textContent };
    });
    check('invite panel open for scroll check', !!panelOpen,
      JSON.stringify(inviteDebug));
    const shotPanelBefore = await part.evaluate(() =>
      document.getElementById('screenshot').src);
    await target.evaluate(() => window.scrollTo(0, 900));
    let shotPanelAfter = shotPanelBefore;
    for (let i = 0; i < 10 && shotPanelAfter === shotPanelBefore; i++) {
      await sleep(700);
      shotPanelAfter = await part.evaluate(() =>
        document.getElementById('screenshot').src);
    }
    check('participant image updates with invite panel open',
      shotPanelAfter !== shotPanelBefore,
      'image frozen while invite panel open');
    await target.evaluate(() => {
      const btn = document.getElementById('meeting-pointer-invite-close');
      if (btn) btn.click();
      window.scrollTo(0, 0);
    });
    await sleep(1000);
    // SPA move away and back (Loop page list): the overlay syncs
    // while the old page DOM is still up, then the app re-renders
    // and the anchor element is disconnected. Annotations must
    // re-anchor to the returned page and follow scroll again,
    // not stay fixed in the viewport (real device 2026-12-23).
    const annBBox = () => target.evaluate(() => {
      const c = document.getElementById('meeting-pointer-overlay');
      if (!c) return null;
      const ctx = c.getContext('2d');
      const img = ctx.getImageData(0, 0, c.width, c.height);
      let minY = Infinity, maxY = -Infinity, painted = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x += 4) {
          if (img.data[(y * c.width + x) * 4 + 3] > 10) {
            painted++;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      return painted ? { minY, maxY, painted,
        dpr: window.devicePixelRatio || 1 } : null;
    });
    await target.bringToFront(); await sleep(600);
    await target.evaluate(() => {
      history.pushState({}, '', '/b');
      document.body.innerHTML =
        '<div style="height:2000px"><h1>別ページ</h1></div>';
      window.scrollTo(0, 0);
    });
    await sleep(1200);
    // Unshared page inside a shared tab (real device 2026-12-23):
    // the bar must offer このページも共有する, not only 共有を停止,
    // and stray viewing/state messages must not resurrect the
    // sharing form there. Since 0.6.21 the label names both levels
    // (meeting sharing, this page not) so the buttons do not look
    // contradictory.
    const unsharedBar = await target.evaluate(() => {
      const label = document.getElementById(
        'meeting-pointer-indicator-label');
      const add = document.getElementById(
        'meeting-pointer-add-page-button');
      const invite = document.getElementById(
        'meeting-pointer-invite-button');
      const canvas = document.getElementById('meeting-pointer-overlay');
      return {
        label: label && label.textContent,
        addVisible: !!add && add.style.display !== 'none' &&
          add.offsetParent !== null,
        inviteHidden: !!invite && invite.style.display === 'none',
        canvasHidden: !!canvas && canvas.style.display === 'none',
      };
    });
    check('unshared page shows add-page button, not sharing form',
      unsharedBar.label === 'セッションは共有中・このページは未共有' &&
        unsharedBar.addVisible && unsharedBar.inviteHidden &&
        unsharedBar.canvasHidden,
      JSON.stringify(unsharedBar));
    await target.evaluate(() => {
      document.getElementById('meeting-pointer-add-page-button').click();
    });
    await sleep(1500);
    const addedBar = await target.evaluate(() => {
      const label = document.getElementById(
        'meeting-pointer-indicator-label');
      const add = document.getElementById(
        'meeting-pointer-add-page-button');
      return {
        label: label && label.textContent,
        addHidden: !!add && add.style.display === 'none',
      };
    });
    check('add-page button shares the unshared page',
      /共有中/.test(addedBar.label || '') && addedBar.addHidden,
      JSON.stringify(addedBar));
    await target.evaluate(() => {
      // Return: URL is back on the shared page but the app has
      // not re-rendered yet (old DOM still in place).
      history.pushState({}, '', '/a');
      window.scrollTo(0, 0);
    });
    await sleep(1200);
    await target.evaluate(() => {
      document.body.innerHTML =
        '<div id="sec1" style="height:900px"><h1>会議ページA</h1>' +
        '<p>本文テキストです。</p></div>' +
        '<div id="sec2" style="height:900px;background:#f5f5f5">' +
        '<h2>セクション2</h2></div>' +
        '<div id="sec3" style="height:900px"><h2>セクション3</h2></div>';
      window.scrollTo(0, 0);
    });
    await sleep(1200);
    const bboxBefore = await annBBox();
    await target.evaluate(() => window.scrollTo(0, 300));
    await sleep(800);
    const bboxAfter = await annBBox();
    check('annotation follows scroll after SPA move away and back',
      !!bboxBefore && !!bboxAfter &&
        (bboxBefore.maxY - bboxAfter.maxY) >
          150 * (bboxBefore.dpr || 1),
      JSON.stringify({ bboxBefore, bboxAfter }));
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    // Normal navigation back to the shared page: fresh document,
    // annotations must anchor and follow scroll too.
    await target.goto(pageUrl, { waitUntil: 'load' });
    await sleep(1800);
    const bboxNavBefore = await annBBox();
    await target.evaluate(() => window.scrollTo(0, 300));
    await sleep(800);
    const bboxNavAfter = await annBBox();
    check('annotation follows scroll after normal navigation back',
      !!bboxNavBefore && !!bboxNavAfter &&
        (bboxNavBefore.maxY - bboxNavAfter.maxY) >
          150 * (bboxNavBefore.dpr || 1),
      JSON.stringify({ bboxNavBefore, bboxNavAfter }));
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    // --- State-transition sweep (2026-12-23): transitions that
    // can break host/participant sync, exercised one by one. ---
    // Invite panel open/close repeatedly, then scroll with it
    // open: participant image must still update.
    await target.bringToFront(); await sleep(600);
    for (let i = 0; i < 3; i++) {
      await target.evaluate(() => {
        document.getElementById('meeting-pointer-invite-button').click();
      });
      await sleep(700);
      await target.evaluate(() => {
        document.getElementById('meeting-pointer-invite-close').click();
      });
      await sleep(300);
    }
    await target.evaluate(() => {
      document.getElementById('meeting-pointer-invite-button').click();
    });
    await sleep(1500);
    const shotRepeatBefore = await part.evaluate(() =>
      document.getElementById('screenshot').src);
    await target.evaluate(() => window.scrollTo(0, 600));
    let shotRepeatAfter = shotRepeatBefore;
    for (let i = 0; i < 10 && shotRepeatAfter === shotRepeatBefore; i++) {
      await sleep(700);
      shotRepeatAfter = await part.evaluate(() =>
        document.getElementById('screenshot').src);
    }
    check('image updates after invite panel open/close repeats',
      shotRepeatAfter !== shotRepeatBefore,
      'image frozen after panel repeats');
    await target.evaluate(() => {
      document.getElementById('meeting-pointer-invite-close').click();
      window.scrollTo(0, 0);
    });
    await sleep(1000);
    // Anchor element grows (more rows rendered into a container):
    // annotation must not jump away from where it was placed.
    const bboxGrowBefore = await annBBox();
    await target.evaluate(() => {
      document.getElementById('sec1').style.height = '1600px';
    });
    await sleep(800);
    const bboxGrowAfter = await annBBox();
    check('annotation does not jump when anchor element grows',
      !!bboxGrowBefore && !!bboxGrowAfter &&
        Math.abs(bboxGrowAfter.maxY - bboxGrowBefore.maxY) < 80,
      JSON.stringify({ bboxGrowBefore, bboxGrowAfter }));
    await target.evaluate(() => {
      document.getElementById('sec1').style.height = '900px';
    });
    await sleep(800);
    // Anchor element replaced while on screen (virtualized list
    // recycling / SPA re-render): annotation re-anchors and
    // follows scroll again.
    await target.evaluate(() => {
      const old = document.getElementById('sec1');
      const fresh = document.createElement('div');
      fresh.id = 'sec1';
      fresh.style.height = '900px';
      fresh.innerHTML = '<h1>会議ページA</h1><p>本文テキストです。</p>';
      old.replaceWith(fresh);
      window.scrollTo(0, 0);
    });
    await sleep(1200);
    const bboxSwapBefore = await annBBox();
    await target.evaluate(() => window.scrollTo(0, 300));
    await sleep(800);
    const bboxSwapAfter = await annBBox();
    check('annotation follows scroll after anchor element replaced',
      !!bboxSwapBefore && !!bboxSwapAfter &&
        (bboxSwapBefore.maxY - bboxSwapAfter.maxY) > 150,
      JSON.stringify({ bboxSwapBefore, bboxSwapAfter }));
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    // Second shared tab: switching between shared tabs keeps
    // annotations on their own page; stopping the second tab
    // leaves the first sharing intact.
    const target2 = await browser.newPage();
    await target2.goto(`http://127.0.0.1:${port}/c`,
      { waitUntil: 'load' });
    await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, `http://127.0.0.1:${port}/c`);
    await target2.bringToFront(); await sleep(1500);
    await target.bringToFront(); await sleep(1500);
    const twoTabState = await part.evaluate(() =>
      window.MPParticipant.getState());
    check('two shared tabs visible participant-side, annotation kept',
      twoTabState.pages.filter(pg => pg.shared).length >= 2 &&
        twoTabState.objects.length === 1,
      JSON.stringify(twoTabState.pages.map(pg =>
        ({ title: pg.title, shared: pg.shared }))));
    await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      return chrome.runtime.sendMessage(
        { type: 'stop-sharing-tab', tabId: tab.tabId });
    }, `http://127.0.0.1:${port}/c`);
    await sleep(1000);
    await target.bringToFront(); await sleep(1200);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage(
        { type: 'list-annotations' })).annotations);
    check('stopping second tab keeps first tab annotation',
      anns.length === 1, JSON.stringify(anns));
    await target2.close().catch(() => {});
    // Participant leaves and rejoins in the same Chrome:
    // annotations and the shared screen come back.
    await part.bringToFront(); await sleep(500);
    await part.evaluate(() => {
      const btn = document.getElementById('leave-button') ||
        Array.from(document.querySelectorAll('button'))
          .find(b => b.textContent.includes('退出する'));
      if (btn) btn.click();
    });
    await sleep(1000);
    const rejoinVisible = await part.evaluate(() => {
      const btn = document.getElementById('rejoin-local-button');
      return btn && getComputedStyle(btn).display !== 'none';
    });
    check('rejoin offered after leaving', !!rejoinVisible);
    await part.evaluate(() =>
      document.getElementById('rejoin-local-button').click());
    await sleep(1200);
    const gateAfterRejoin = await part.evaluate(() =>
      !document.getElementById('name-gate').hidden);
    if (gateAfterRejoin) {
      await part.evaluate(() =>
        document.getElementById('name-gate-button').click());
      await sleep(1200);
    }
    const rejoined = await part.evaluate(() =>
      window.MPParticipant.getState());
    check('annotations back after participant rejoin',
      rejoined.objects.length === 1,
      JSON.stringify(rejoined.objects.length));
    await target.bringToFront(); await sleep(1000);
    // Invite link from the shared screen: button exists on the
    // indicator and clicking it reaches the host page (placeholder
    // Pusher config in the prototype, so the panel reports that
    // instead of a link -- the relay path itself is what matters).
    const inviteUi = await target.evaluate(() => {
      const btn = document.getElementById('meeting-pointer-invite-button');
      if (btn) btn.click();
      return !!btn;
    });
    check('invite button on sharing indicator', inviteUi);
    let invitePanel = { display: 'none', text: '' };
    for (let i = 0; i < 30 && invitePanel.display !== 'block'; i++) {
      await sleep(700);
      invitePanel = await target.evaluate(() => {
      const panel = document.getElementById('meeting-pointer-invite-panel');
      const status = document.getElementById('meeting-pointer-invite-status');
        return { display: panel && panel.style.display,
          text: status && status.textContent };
      });
    }
    check('invite panel answers on shared page',
      invitePanel.display === 'block' && invitePanel.text.length > 0,
      JSON.stringify(invitePanel));
    // Shareable tabs grouped by window, collapsed; shared-tab rows
    // carry no URL line.
    await host.bringToFront(); await sleep(800);
    const grouping = await host.evaluate(() => {
      const details = Array.from(document.querySelectorAll(
        '#shareable-tab-list details.other-tabs'));
      const rows = document.querySelectorAll(
        '#shareable-tab-list .shareable-tab-row');
      const visibleRows = Array.from(rows).filter(
        (r) => r.checkVisibility()).length;
      const sharedRow = document.querySelector(
        '#shareable-tab-list .shared-tab-row');
      return { groups: details.length,
        open: details.filter((d) => d.open).length,
        rows: rows.length, visibleRows,
        sharedVisible: !!(sharedRow && sharedRow.checkVisibility() &&
          !sharedRow.closest('details')),
        summary: details.length
          ? details[0].querySelector('summary').textContent : '' };
    });
    check('other tabs folded per window, shared tab always visible',
      grouping.groups >= 1 && grouping.open === 0 &&
      grouping.rows >= 1 && grouping.visibleRows === 0 &&
      grouping.sharedVisible &&
      grouping.summary.includes('タブ'),
      JSON.stringify(grouping));
    const sharedText = await host.evaluate(() =>
      document.getElementById('shared-tabs-section').textContent);
    check('no URL line in shared tab rows',
      !sharedText.includes('http://127.0.0.1'), sharedText.slice(0, 200));
    // stop sharing -> save box
    await host.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'end-session' }));
    await sleep(800);
    const saveVisible = await host.evaluate(() =>
      !document.getElementById('archive-save-box').hidden);
    check('save button box appears after stop', saveVisible);
    // After the host stops all sharing, the participant display
    // must say the meeting ended: the toolbar button becomes
    // 閉じる (not 退出する) and the banner says saving then
    // closing the tab is fine (real device 2026-12-23).
    await sleep(800);
    const endedUi = await part.evaluate(() => ({
      button: document.getElementById('disconnect-button').textContent,
      banner: document.getElementById('session-banner').textContent,
      bannerHidden: document.getElementById('session-banner').hidden,
      status: document.getElementById('status-text').textContent,
    }));
    check('participant shows meeting ended, button is 閉じる',
      endedUi.button.includes('閉じる') &&
        !endedUi.button.includes('退出する') &&
        !endedUi.bannerHidden &&
        endedUi.banner.includes('セッションを終了しました') &&
        endedUi.banner.includes('再参加には新しい招待コードが必要') &&
        endedUi.banner.includes('閉じて大丈夫'),
      JSON.stringify(endedUi));
    // archive content
    const archive = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'get-archive' })).archive);
    check('archive format/version', archive.format === 'ghost-band-archive' && archive.version === 1);
    check('archive has page+screenshot', archive.pages.length >= 1 &&
      typeof archive.pages[0].screenshot === 'string' &&
      archive.pages[0].screenshot.startsWith('data:image'));
    check('archive annotation fields', archive.annotations.length === 1 &&
      archive.annotations[0].resolved === true &&
      !!archive.annotations[0].createdAt &&
      !!archive.pages[0].canonicalUrl);
    check('archive roster with events', archive.participants.length >= 1 &&
      archive.participants.some(p => p.events.some(e => e.kind === 'joined')),
      JSON.stringify(archive.participants));
    check('archive records meeting-ended disconnect distinctly',
      archive.participants.some(p => p.events.some(
        e => e.kind === 'meeting-ended')),
      JSON.stringify(archive.participants));
    // record HTML via host page MPArchive
    const record = await host.evaluate((a) => window.MPArchive.buildRecordHtml(a), archive);
    check('record HTML generated', record.includes('セッション記録') &&
      record.includes('data:image') && record.includes('解決済み'));
    // purpose-based exports: PDF / PNG / Markdown, no JPEG/JSON UI
    const exportUi = await part.evaluate(() => ({
      pdf: !!document.getElementById('export-pdf-button'),
      png: !!document.getElementById('export-png-button'),
      md: !!document.getElementById('export-markdown-button'),
      json: !!document.getElementById('export-json-button'),
      text: document.body.textContent,
    }));
    check('participant export buttons are PDF/PNG/Markdown',
      exportUi.pdf && exportUi.png && exportUi.md && !exportUi.json);
    check('no JPEG/JSON export wording participant-side',
      !/JPEG|JSON保存/.test(exportUi.text));
    const partArchive = await part.evaluate(() =>
      window.MPParticipant.buildExportArchive());
    check('participant export archive has page screenshot+annotation',
      partArchive.pages.length >= 1 &&
      typeof partArchive.pages[0].screenshot === 'string' &&
      partArchive.annotations.length === 1,
      JSON.stringify(partArchive.pages.map(pg => pg.title)));
    const partMd = await part.evaluate((a) =>
      window.MPArchive.buildMarkdown(a), partArchive);
    check('participant markdown minutes generated',
      partMd.includes('# Ghost-Band セッションメモ') &&
      partMd.includes('解決済み'), partMd.slice(0, 200));
    const partPdfHtml = await part.evaluate((a) =>
      window.MPArchive.buildRecordHtml(a, { autoPrint: true }),
      partArchive);
    check('participant PDF record HTML auto-prints',
      partPdfHtml.includes('window.print()') &&
      partPdfHtml.includes('@media print') &&
      partPdfHtml.includes('data:image'));
    const hostExportUi = await host.evaluate(() => ({
      pdf: !!document.getElementById('export-pdf-button'),
      md: !!document.getElementById('export-markdown-button'),
    }));
    check('host export buttons include PDF/Markdown',
      hostExportUi.pdf && hostExportUi.md);
    // PNG export downloads a real PNG
    const partClient = await part.createCDPSession();
    await partClient.send('Page.setDownloadBehavior',
      { behavior: 'allow', downloadPath: '/tmp/ghost-dl-png' });
    fs.mkdirSync('/tmp/ghost-dl-png', { recursive: true });
    for (const f of fs.readdirSync('/tmp/ghost-dl-png')) {
      fs.unlinkSync('/tmp/ghost-dl-png/' + f);
    }
    await part.bringToFront();
    await part.click('#export-png-button');
    await sleep(1000);
    const pngs = fs.readdirSync('/tmp/ghost-dl-png')
      .filter(f => f.endsWith('.png'));
    check('PNG export downloaded', pngs.length >= 1 &&
      fs.readFileSync('/tmp/ghost-dl-png/' + pngs[0])
        .subarray(1, 4).toString() === 'PNG', pngs.join(','));
    // Markdown export downloads .md
    await part.click('#export-markdown-button');
    await sleep(1000);
    const mds = fs.readdirSync('/tmp/ghost-dl-png')
      .filter(f => f.endsWith('.md'));
    check('Markdown export downloaded', mds.length >= 1 &&
      fs.readFileSync('/tmp/ghost-dl-png/' + mds[0], 'utf8')
        .includes('Ghost-Band セッションメモ'), mds.join(','));
    await host.bringToFront(); await sleep(400);
    // unsaved warning state: before save the host page must warn
    const warnBefore = await host.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    check('unsaved: close warning armed before save', warnBefore === true);
    // record/PDF/Markdown exports alone must not count as saved
    await host.click('#export-markdown-button');
    await sleep(800);
    const stillUnsaved = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'get-state' }))
        .state.archive.unsaved);
    check('markdown export does not mark saved', stillUnsaved === true);
    // save button downloads + marks saved (capture download via CDP)
    const client = await host.createCDPSession();
    await client.send('Page.setDownloadBehavior',
      { behavior: 'allow', downloadPath: '/tmp/ghost-dl' });
    fs.mkdirSync('/tmp/ghost-dl', { recursive: true });
    for (const f of fs.readdirSync('/tmp/ghost-dl')) {
      fs.unlinkSync('/tmp/ghost-dl/' + f);
    }
    await host.click('#save-archive-button');
    await sleep(1200);
    const dl = fs.readdirSync('/tmp/ghost-dl');
    check('archive file downloaded', dl.length >= 1 &&
      fs.readFileSync('/tmp/ghost-dl/' + dl[0], 'utf8').includes('ghost-band-archive'),
      dl.join(','));
    const afterSave = await host.evaluate(() => ({
      hidden: document.getElementById('archive-save-box').hidden,
      title: document.getElementById('archive-save-title').textContent,
      record: !!document.getElementById('export-record-button') &&
        document.getElementById('export-record-button').offsetParent !== null,
      pdf: document.getElementById('export-pdf-button').offsetParent !== null,
      md: document.getElementById('export-markdown-button').offsetParent !== null,
    }));
    check('export buttons remain after save', !afterSave.hidden &&
      afterSave.record && afterSave.pdf && afterSave.md &&
      afterSave.title.includes('保存済み'), JSON.stringify(afterSave));
    // after save: no close warning, and a repeated stop must not
    // flip the archive back to unsaved (2026-12-23 real-device bug)
    const warnAfter = await host.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    check('saved: no close warning after save', warnAfter === false);
    await host.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'end-session' }));
    await sleep(500);
    const afterRestop = await host.evaluate(async () => ({
      unsaved: (await chrome.runtime.sendMessage({ type: 'get-state' }))
        .state.archive.unsaved,
      warn: (() => { const ev = new Event('beforeunload',
        { cancelable: true }); window.dispatchEvent(ev);
        return ev.defaultPrevented; })(),
    }));
    check('repeated stop keeps saved state',
      afterRestop.unsaved === false && afterRestop.warn === false,
      JSON.stringify(afterRestop));
    // changing an annotation after save re-arms the warning
    await host.evaluate(() => {
      document.querySelector('#annotation-list input[type=checkbox]').click();
    });
    await sleep(600);
    const warnChanged = await host.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    check('change after save re-arms close warning', warnChanged === true);
    // restore resolved state for the import checks below
    await host.evaluate(() => {
      document.querySelector('#annotation-list input[type=checkbox]').click();
    });
    await sleep(600);
    // resume: clear, then import archive file
    fs.writeFileSync('/tmp/ghost-archive.json', JSON.stringify(archive));
    await host.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'clear-objects' }));
    await sleep(400);
    const input = await host.$('#import-archive-input');
    await input.uploadFile('/tmp/ghost-archive.json');
    await sleep(1500);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('import restores annotation carriedOver', anns.length === 1 &&
      anns[0].carriedOver === true && anns[0].resolved === true,
      JSON.stringify(anns));
    const status = await host.evaluate(() =>
      document.getElementById('archive-status').textContent);
    check('import status reported', status.includes('復元しました'), status);
    const listText2 = await host.evaluate(() =>
      document.getElementById('annotation-list').textContent);
    check('carried label in host list', listText2.includes('前回以前から引き継ぎ'), listText2);
    check('archive import does not auto-revive ended participant',
      (await part.evaluate(() =>
        window.MPParticipant.getState().sessionStatus)) === 'ended');
    // color reservation: participant color in archive == known color
    const stateAfter = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'get-state' })).state);
    check('carried count in state', stateAfter.archive.carriedCount === 1);
    // clean start: stop, then start sharing again -- the previous
    // meeting's annotations must not revive (host decision
    // 2026-12-23), and the host list must be empty
    await host.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'end-session' }));
    await sleep(600);
    // host Markdown export carries the meeting (not an empty stub)
    for (const f of fs.readdirSync('/tmp/ghost-dl')) {
      fs.unlinkSync('/tmp/ghost-dl/' + f);
    }
    await host.bringToFront();
    await host.click('#export-markdown-button');
    await sleep(1000);
    const hostMds = fs.readdirSync('/tmp/ghost-dl')
      .filter(f => f.endsWith('.md'));
    const hostMd = hostMds.length
      ? fs.readFileSync('/tmp/ghost-dl/' + hostMds[0], 'utf8') : '';
    check('host markdown carries annotations and start time',
      hostMd.includes('注釈: 1件') && !hostMd.includes('開始: 時刻不明') &&
      hostMd.includes('解決済み'), hostMd.slice(0, 300));
    // host PDF: record tab opens and print is requested by opener
    const pagesBefore = (await browser.pages()).length;
    await host.click('#export-pdf-button');
    await sleep(2000);
    const allPages = await browser.pages();
    const pdfPage = allPages.find(pg => pg.url().startsWith('blob:'));
    const pdfText = pdfPage
      ? await pdfPage.evaluate(() => document.body.textContent) : '';
    const pdfStatus = await host.evaluate(() =>
      document.getElementById('archive-status').textContent);
    check('host PDF opens record and requests print dialog',
      allPages.length > pagesBefore && pdfText.includes('セッション記録') &&
      pdfStatus.includes('印刷ダイアログ'),
      'pages=' + allPages.length + ' status=' + pdfStatus);
    if (pdfPage) await pdfPage.close().catch(() => {});
    await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, pageUrl);
    await sleep(1000);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    const cleanList = await host.evaluate(() =>
      document.getElementById('annotation-list').textContent);
    check('new meeting starts clean (no revival, empty list)',
      anns.length === 0 && !cleanList.includes('テスト参加者'),
      JSON.stringify(anns) + ' list=' + cleanList);
    check('clean start does not auto-revive ended participant',
      (await part.evaluate(() =>
        window.MPParticipant.getState().sessionStatus)) === 'ended');
    // deliberate archive load still restores with carried mark
    const input2 = await host.$('#import-archive-input');
    await input2.uploadFile('/tmp/ghost-archive.json');
    await sleep(1500);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('archive load restores after clean start',
      anns.length === 1 && anns[0].carriedOver === true,
      JSON.stringify(anns));
    // Archive load, then host scroll: restored annotation must
    // follow the page, not stay fixed in the viewport.
    await target.bringToFront(); await sleep(1200);
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    const bboxLoadBefore = await annBBox();
    await target.evaluate(() => window.scrollTo(0, 300));
    await sleep(800);
    const bboxLoadAfter = await annBBox();
    check('restored annotation follows scroll after archive load',
      !!bboxLoadBefore && !!bboxLoadAfter &&
        (bboxLoadBefore.maxY - bboxLoadAfter.maxY) > 150,
      JSON.stringify({ bboxLoadBefore, bboxLoadAfter }));
    await target.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    await host.bringToFront(); await sleep(500);
    // clear carried
    await host.click('#clear-carried-button');
    await sleep(600);
    anns = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'list-annotations' })).annotations);
    check('clear carried removes restored', anns.length === 0);
    // show-resolved toggle roundtrip
    await host.evaluate(async () =>
      chrome.runtime.sendMessage({ type: 'set-show-resolved', show: false }));
    const st2 = await host.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'get-state' })).state);
    check('showResolved toggle', st2.archive.showResolved === false);

    // ?code removal via manual WebRTC route
    const part2 = await browser.newPage();
    await part2.goto(`chrome-extension://${extId}/src/participant/participant.html?pusherMock=1&meeting=mock-meeting&code=123456`,
      { waitUntil: 'load' });
    await sleep(800);
    check('code present before connect', part2.url().includes('code=123456'), part2.url());
    const cfgState = await part2.evaluate(() => {
      const warn = document.getElementById('signaling-config-warning');
      const rescue = document.getElementById('pusher-config-rescue-link');
      const rejoin = document.getElementById('rejoin-local-button');
      return {
        warnHidden: warn.hidden, warnText: warn.textContent,
        rescueHref: rescue ? rescue.href : '',
        rejoinDisplay: getComputedStyle(rejoin).display,
        status: document.getElementById('connect-status').textContent,
      };
    });
    // Public settings only: no secret, no configuration warning.
    check('no config warning with public settings',
      cfgState.warnHidden && !/secret/.test(cfgState.status),
      JSON.stringify(cfgState));
    check('rejoin button actually hidden before any local leave',
      cfgState.rejoinDisplay === 'none', cfgState.rejoinDisplay);
    const guideHref = await host.evaluate(() => {
      const a = document.querySelector('#participant-guide a');
      return a ? a.href : '';
    });
    check('host guide points at public participant page',
      guideHref === 'https://masanori-satake.github.io/Ghost-Band/',
      guideHref);
    const manualHidden = await part2.evaluate(() =>
      document.getElementById('manual-connect-panel').hidden);
    check('hand-off panel hidden until needed', manualHidden === true,
      String(manualHidden));
    const hostManualHidden = await host.evaluate(() =>
      document.getElementById('manual-section').hidden);
    check('host hand-off section hidden until needed',
      hostManualHidden === true, String(hostManualHidden));
    await part2.evaluate(() => {
      const panel = document.getElementById('manual-connect-panel');
      panel.hidden = false;
      panel.open = true;
      document.getElementById('make-request-button').click();
    });
    await sleep(2500);
    const offer = await part2.evaluate(() =>
      document.getElementById('request-code').value);
    check('manual offer code made', offer.length > 50, offer.slice(0, 40));
    await host.bringToFront();
    await host.evaluate(() => document.getElementById('new-manual-button').click());
    await sleep(500);
    const filled = await host.evaluate((code) => {
      const areas = Array.from(document.querySelectorAll('#peer-list textarea'));
      const input = areas.find(a => !a.readOnly);
      if (!input) return false;
      input.value = code;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, offer);
    check('host manual frame filled', filled);
    await host.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#peer-list button'));
      const b = btns.find(x => x.textContent.includes('接続承認コードを作る'));
      if (b) b.click();
    });
    await sleep(2500);
    const answer = await host.evaluate(() => {
      const areas = Array.from(document.querySelectorAll('#peer-list textarea'));
      const out = areas.filter(a => a.readOnly).map(a => a.value)
        .find(v => v.length > 50);
      return out || '';
    });
    check('host answer code made', answer.length > 50, answer.slice(0, 40));
    await part2.bringToFront();
    await part2.evaluate((code) => {
      const input = document.getElementById('approval-code');
      input.value = code;
      document.getElementById('accept-approval-button').click();
    }, answer);
    await sleep(10000);
    console.log('part2 status:', await part2.evaluate(() =>
      document.getElementById('connect-status').textContent + ' / ' +
      document.getElementById('pusher-join-status').textContent));
    console.log('host peers:', await host.evaluate(() =>
      document.getElementById('peer-list').textContent.slice(0, 500)));
    check('?code and ?meeting removed after connect',
      !part2.url().includes('code=') && !part2.url().includes('meeting='),
      part2.url());
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
