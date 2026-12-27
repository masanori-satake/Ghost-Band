// Pseudo host + participant E2E: one real extension host tab and
// one real participant page in the same Chromium, covering the
// flows that used to be found only on a real device:
//   share start -> participant join -> sticky place/edit (the
//   editor must not look like a second sticky) -> move/delete ->
//   auth-page transition to an unshared page (host bar and
//   participant badge/banner must agree with the real state) ->
//   add the landed page -> annotate it -> agent-kind join ->
//   stop the last tab (session waits, participant stays) ->
//   reshare (same participant, annotations kept) ->
//   stopped-tab visibility (hide setting, keep setting,
//   参加者側からも消す on stopped and shared tabs, annotations
//   return on reshare) -> stop all -> end the session
//   (disconnect, visible pages kept for export).
// Visual checks are DOM geometry/computed style and canvas
// pixels; what a human eye would call "looks doubled" beyond
// that (shadow softness, colour taste) is not judged here.
//   PUPPETEER_CORE=/path/to/puppeteer-core CHROME=/path/to/chrome \
//     node tools/host-participant-e2e.js
// Real WebRTC/Pusher and the auth endpoint are not covered:
// the participant joins over the local port, exactly what the
// background sees from a relayed remote participant.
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
    const titles = {
      '/a': '会議ページA', '/auth': '認証中', '/b': '会議ページB',
    };
    const title = titles[req.url] || '会議ページA';
    res.end('<!DOCTYPE html><title>' + title + '</title>' +
      '<body style="background:#fff;color:#111;margin:0">' +
      '<div style="height:900px"><h1>' + title + '</h1>' +
      '<p>本文テキストです。</p></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const urlA = `http://127.0.0.1:${port}/a`;
  const urlAuth = `http://127.0.0.1:${port}/auth`;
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

    const target = await browser.newPage();
    await target.goto(urlA, { waitUntil: 'load' });
    const host = await browser.newPage();
    await host.goto(`chrome-extension://${extId}/src/host/host.html`,
      { waitUntil: 'load' });
    await sleep(700);
    const bg = (msg) => host.evaluate(
      async (m) => chrome.runtime.sendMessage(m), msg);
    const bgState = async () => (await bg({ type: 'get-state' })).state;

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

    // Button states in the sharing-only state (no session yet):
    // end-session must be disabled, stop-all enabled and effective
    // in one press (docs/button-states.md, real device 2026-12-27).
    const sharingOnly = await host.evaluate(() => ({
      endDisabled: document.getElementById('end-session-button').disabled,
      endTitle: document.getElementById('end-session-button').title,
      stopAllDisabled:
        document.getElementById('stop-all-sharing-button').disabled,
      copyDisabled:
        document.getElementById('copy-invite-link-button').disabled,
      closeDisabled:
        document.getElementById('close-acceptance-button').disabled,
    }));
    check('sharing-only: end-session disabled with reason',
      sharingOnly.endDisabled &&
        sharingOnly.endTitle.includes('開始していない'),
      JSON.stringify(sharingOnly));
    check('sharing-only: stop-all enabled, copy/close disabled',
      !sharingOnly.stopAllDisabled && sharingOnly.copyDisabled &&
        sharingOnly.closeDisabled, JSON.stringify(sharingOnly));
    // Layout v12: the shared tab is always visible outside the
    // fold in the one window list, its row button reads 停止, and
    // the status does not claim a session that never started.
    const layoutV12 = await host.evaluate(() => {
      const row = document.querySelector(
        '#shareable-tab-list .shared-tab-row');
      const stop = document.querySelector('.stop-one-tab');
      return {
        rowVisible: !!(row && row.checkVisibility()),
        rowInFold: !!(row && row.closest('details')),
        stopLabel: stop ? stop.textContent.trim() : '',
        pusher: document.getElementById('pusher-status-text')
          .textContent,
        otherSummary: Array.from(document.querySelectorAll(
          'details.other-tabs > summary'))
          .map((el) => el.textContent.trim()),
      };
    });
    check('layout v12: shared tab visible outside fold, 停止 button',
      layoutV12.rowVisible && !layoutV12.rowInFold &&
        layoutV12.stopLabel === '停止' &&
        layoutV12.pusher.includes('開始していません'),
      JSON.stringify(layoutV12));
    await host.evaluate(() =>
      document.getElementById('stop-all-sharing-button').click());
    const stoppedOnce = await waitFor('one-press stop-all', async () => {
      const st = await bgState();
      return st && !st.sharing ? st : null;
    });
    check('stop-all works in one press', !!stoppedOnce);
    const restartRes = await host.evaluate(async (u) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === u);
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, urlA);
    check('host reshares page A after stop-all',
      !!(restartRes && restartRes.ok));
    await target.bringToFront(); await sleep(800);

    // --- participant joins -------------------------------------
    const part = await browser.newPage();
    await part.setViewport({ width: 1400, height: 1000 });
    await part.evaluateOnNewDocument(() => {
      const preset = JSON.stringify({
        ownerId: 'p-e2e-1', name: '佐竹', color: '#e53935',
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
    await part.goto(`chrome-extension://${extId}/src/participant/participant.html`,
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

    // --- sticky place + edit: no doubled frame ------------------
    await part.evaluate(() =>
      document.querySelector('[data-tool="sticky"]').click());
    const box = await overlayBox();
    await part.mouse.click(box.x + box.w * 0.3, box.y + box.h * 0.3);
    const editorShown = await waitFor('sticky editor', () =>
      part.evaluate(() =>
        !document.getElementById('sticky-editor').hidden));
    check('sticky editor opens on placement', !!editorShown);
    await part.keyboard.type('このページはやっぱり大事');
    const geom = await part.evaluate(() => {
      const st = window.MPParticipant.getState();
      const obj = st.objects.find(o => o.type === 'sticky');
      const ed = document.getElementById('sticky-editor');
      const r = ed.getBoundingClientRect();
      const cs = getComputedStyle(ed);
      const ov = document.getElementById('overlay')
        .getBoundingClientRect();
      return {
        obj, edRect: { x: r.x, y: r.y, w: r.width, h: r.height },
        ovRect: { x: ov.x, y: ov.y, w: ov.width, h: ov.height },
        bg: cs.backgroundColor, borderTop: cs.borderTopWidth,
        shadow: cs.boxShadow,
      };
    });
    const stickyPx = {
      x: geom.ovRect.x + geom.obj.x * geom.ovRect.w,
      y: geom.ovRect.y + geom.obj.y * geom.ovRect.h,
      w: geom.obj.w * geom.ovRect.w,
      h: geom.obj.h * geom.ovRect.h,
    };
    check('editor width equals sticky width (no second frame)',
      Math.abs(geom.edRect.w - stickyPx.w) < 1.5,
      JSON.stringify({ ed: geom.edRect, stickyPx }));
    check('editor starts below the sticky header',
      geom.edRect.y > stickyPx.y + 10 &&
      geom.edRect.y < stickyPx.y + 24,
      JSON.stringify({ ed: geom.edRect, stickyPx }));
    check('editor bottom equals sticky bottom',
      Math.abs((geom.edRect.y + geom.edRect.h) -
        (stickyPx.y + stickyPx.h)) < 1.5);
    check('editor has no own background/border/shadow',
      (geom.bg === 'rgba(0, 0, 0, 0)' || geom.bg === 'transparent') &&
      geom.borderTop === '0px' && geom.shadow === 'none',
      JSON.stringify(geom));
    await part.keyboard.down('Control');
    await part.keyboard.press('Enter');
    await part.keyboard.up('Control');
    const committed = await waitFor('sticky committed', async () => {
      const st = await pState();
      const obj = st.objects.find(o => o.type === 'sticky');
      return obj && obj.text.includes('大事') && obj;
    });
    check('sticky text committed', !!committed);
    const hostAnns = await bg({ type: 'list-annotations' });
    check('host received the sticky',
      (hostAnns.annotations || []).some(
        a => a.type === 'sticky' && a.text.includes('大事')));

    // --- move + delete ------------------------------------------
    const before = (await pState()).objects
      .find(o => o.type === 'sticky');
    await part.evaluate(() =>
      document.querySelector('[data-tool="select"]').click());
    const box2 = await overlayBox();
    const cx = box2.x + box2.w * (before.x + before.w / 2);
    const cy = box2.y + box2.h * (before.y + before.h / 2);
    await part.mouse.move(cx, cy);
    await part.mouse.down();
    await part.mouse.move(cx + 60, cy + 40, { steps: 6 });
    await part.mouse.up();
    const moved = await waitFor('sticky moved', async () => {
      const obj = (await pState()).objects
        .find(o => o.type === 'sticky');
      return obj && Math.abs(obj.x - before.x) > 0.01 && obj;
    });
    check('sticky can be moved', !!moved);
    await part.keyboard.press('Delete');
    const deleted = await waitFor('sticky deleted', async () =>
      !(await pState()).objects.some(o => o.type === 'sticky'));
    check('sticky can be deleted', !!deleted);

    // --- zoomed annotation leaves no smear in the shared image --
    // Real device 2026-12-27: at participant 200% zoom, a pink
    // smear surrounded the symbol/line and 100% -> 200% did not
    // clear it, because the shared image itself carried the
    // subtraction neighbour-fill tint. Place a symbol zoomed in,
    // let the host capture/subtract, then count strongly tinted
    // pixels in the shared image around the symbol: the baked
    // annotation must be gone, not smeared around the redraw.
    await part.bringToFront();
    for (let i = 0; i < 10; i++) {
      const label = await part.evaluate(() =>
        document.getElementById('zoom-reset-button').textContent);
      if (label.includes('200')) break;
      await part.evaluate(() =>
        document.getElementById('zoom-in-button').click());
      await sleep(200);
    }
    await part.evaluate(() =>
      document.querySelector('[data-tool="symbol"]').click());
    await part.mouse.click(700, 450);
    const symbolPlaced = await waitFor('symbol placed at 200%', async () => {
      const obj = (await pState()).objects.find(o => o.type === 'symbol');
      return obj || null;
    });
    check('symbol placed while zoomed to 200%', !!symbolPlaced);
    await target.bringToFront();
    // Read an image captured after placement, not whatever was
    // already on screen: the frame's rects must include the
    // placed symbol, which only a capture taken with it on the
    // host canvas carries. (One such frame is enough; static
    // follow-up frames are suppressed for 10s.)
    const frameAdvanced = await waitFor(
      'post-placement frame', async () => {
        const ids = (await pState()).lastScreenshotRectIds || [];
        return ids.includes(symbolPlaced.id) ? ids.length : null;
      });
    check('shared image refreshed after placement',
      !!frameAdvanced, 'rects=' + frameAdvanced);
    await part.bringToFront();
    const smear = await part.evaluate(async (obj) => {
      const img = document.getElementById('screenshot');
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const x0 = Math.max(0, Math.floor((obj.x - 0.06) * c.width));
      const x1 = Math.min(c.width,
        Math.ceil((obj.x + obj.w + 0.06) * c.width));
      const y0 = Math.max(0, Math.floor((obj.y - 0.10) * c.height));
      const y1 = Math.min(c.height,
        Math.ceil((obj.y + obj.h + 0.06) * c.height));
      const d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let tinted = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] - d[i + 1] > 40 && d[i] - d[i + 2] > 20) tinted++;
      }
      return { tinted, w: c.width, h: c.height };
    }, symbolPlaced);
    check('shared image has no annotation smear at 200% zoom',
      smear.tinted < 200, JSON.stringify(smear));
    await part.keyboard.press('Delete');
    await waitFor('symbol deleted', async () =>
      !(await pState()).objects.some(o => o.type === 'symbol'));
    await part.evaluate(() =>
      document.getElementById('zoom-reset-button').click());
    await sleep(300);

    // --- auth transition to an unshared page --------------------
    await target.bringToFront();
    await target.goto(urlAuth, { waitUntil: 'load' });
    await target.bringToFront(); await sleep(800);
    const barAuth = await waitFor('host bar on auth page', () =>
      target.evaluate(() => {
        const label = document.getElementById(
          'meeting-pointer-indicator-label');
        const add = document.getElementById(
          'meeting-pointer-add-page-button');
        if (!label || !add) return null;
        return {
          label: label.textContent, labelTitle: label.title,
          addText: add.textContent, addTitle: add.title,
          addVisible: add.offsetParent !== null ||
            getComputedStyle(add).display !== 'none',
        };
      }));
    check('host bar says meeting continues, page unshared',
      !!barAuth && barAuth.label.includes('セッションは共有中') &&
      barAuth.label.includes('このページは未共有'),
      JSON.stringify(barAuth));
    check('host bar warns about transient auth pages',
      !!barAuth && /認証途中/.test(
        barAuth.labelTitle + barAuth.addTitle));
    const partMoved = await waitFor('participant moved banner',
      async () => {
        const st = await pState();
        return st.annotationsBannerText.includes('未共有のページ') &&
          st;
      });
    check('participant banner explains the move',
      !!partMoved, JSON.stringify(partMoved &&
        partMoved.annotationsBannerText));
    const badge = await part.evaluate(() =>
      Array.from(document.querySelectorAll('.tab-badge'))
        .map(b => b.textContent));
    check('participant old page badge reads ホストは別ページ',
      badge.includes('ホストは別ページ'), JSON.stringify(badge));
    check('participant cannot annotate the moved-away page',
      !(await pState()).canAnnotate);

    await target.goto(urlB, { waitUntil: 'load' });
    await target.bringToFront(); await sleep(800);
    await target.evaluate(() => document.getElementById(
      'meeting-pointer-add-page-button').click());
    const onB = await waitFor('participant sees page B', async () => {
      const st = await pState();
      return st.pages.some(p => p.url === urlB) &&
        st.canAnnotate && st;
    });
    check('adding the landed page shares it; annotate resumes',
      !!onB);
    const barB = await target.evaluate(() => {
      const label = document.getElementById(
        'meeting-pointer-indicator-label');
      return label && label.textContent;
    });
    check('host bar back to 共有中 on page B',
      !!barB && barB.includes('共有中') &&
      !barB.includes('未共有'), barB);

    // --- agent-kind join over the local port --------------------
    const agentRes = await host.evaluate(async () => {
      return await new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: 'participant' });
        const msgs = [];
        port.onMessage.addListener((msg) => {
          msgs.push(msg.type);
          if (msg.type === 'identity-assignment' ||
              msg.type === 'join-rejected') {
            resolve({ msgs, assignment: msg.assignment || null,
              reason: msg.reason || null });
          }
        });
        port.postMessage({
          type: 'identity-claim',
          identity: {
            ownerId: 'agent-e2e-1', name: '佐竹のエージェント',
            color: '#00838f', nameCustom: true, kind: 'agent',
          },
        });
        setTimeout(() => resolve({ msgs, timeout: true }), 5000);
      });
    });
    check('agent-kind participant is admitted (setting on)',
      !!agentRes.assignment, JSON.stringify(agentRes));

    // One annotation on page B, so the stop/hide/reshare checks
    // below prove annotations really leave and return (not a
    // vacuous zero).
    await part.bringToFront();
    await part.evaluate(() =>
      document.querySelector('[data-tool="sticky"]').click());
    const boxB = await overlayBox();
    await part.mouse.click(boxB.x + boxB.w * 0.4, boxB.y + boxB.h * 0.4);
    await waitFor('sticky editor on B', () => part.evaluate(() =>
      !document.getElementById('sticky-editor').hidden));
    await part.keyboard.type('停止しても戻る注釈');
    await part.keyboard.down('Control');
    await part.keyboard.press('Enter');
    await part.keyboard.up('Control');
    const stickyB = await waitFor('sticky on B committed', async () => {
      const st = await pState();
      const obj = st.objects.find(o => o.type === 'sticky');
      return obj && obj.text.includes('戻る注釈') && obj;
    });
    check('annotation placed on page B before stop checks',
      !!stickyB);
    // Copy-URL icon button beside each participant tab title
    // (2026-12-27): copies that page's URL, does not switch
    // the viewed page, and gives visible feedback.
    const copyButtons = await part.evaluate(() =>
      Array.from(document.querySelectorAll('.tab-copy-url'))
        .map(b => ({
          pageId: b.dataset.copyPageId, title: b.title,
          disabled: b.disabled,
          label: b.getAttribute('aria-label'),
          h: b.getBoundingClientRect().height,
          inset: (() => {
            const r = b.getBoundingClientRect();
            const w = b.closest('.page-tab-wrap')
              .getBoundingClientRect();
            return r.top > w.top && r.bottom < w.bottom &&
              r.right < w.right;
          })(),
        })));
    check('copy-URL button on every participant tab',
      copyButtons.length >= 2 &&
        copyButtons.every(b => !b.disabled &&
          b.title.includes('URLをコピー') && b.inset),
      JSON.stringify(copyButtons));
    const viewingBeforeCopy = (await pState()).viewingPageId;
    await part.evaluate(() => {
      const btns = document.querySelectorAll('.tab-copy-url');
      btns[btns.length - 1].click();
    });
    const copyFeedback = await waitFor('copy feedback', () =>
      part.evaluate(() => {
        const toast = document.getElementById('copy-toast');
        return toast && !toast.hidden &&
          toast.textContent.includes('URLをコピーしました') &&
          toast.textContent;
      }));
    check('copy-URL click gives feedback', !!copyFeedback,
      String(copyFeedback));
    check('copy-URL click does not switch the viewed page',
      (await pState()).viewingPageId === viewingBeforeCopy);

    // --- stop the tab, then end everything ----------------------
    const stBefore = await bgState();
    const tabId = stBefore.pages.find(p => p.url === urlB).tabId;
    await bg({ type: 'stop-sharing-tab', tabId });
    const stopped = await waitFor('participant sees stop', async () => {
      const st = await pState();
      return st.pages.some(p => p.url === urlB && p.shareStopped) &&
        st;
    });
    check('stopping the tab marks its pages 共有停止', !!stopped);
    // Stopping the last tab keeps the session: the participant
    // stays connected in a waiting display, annotations kept.
    const waiting = await waitFor('participant waits in session',
      async () => {
        const st = await pState();
        return st.sessionWaiting &&
          st.sessionStatus === 'active' && st;
      });
    check('last-tab stop keeps participant connected (waiting)',
      !!waiting && waiting.statusText.includes('次の共有を待っています'),
      waiting && waiting.statusText);
    const bgWaiting = await bgState();
    check('background session stays active with no shared tab',
      bgWaiting.sessionActive && !bgWaiting.sharing &&
      bgWaiting.phase === 'waiting');
    const objectIdsBefore = (await pState()).objects
      .map(o => o.id).sort();
    const objectsBefore = objectIdsBefore.length;
    // Sharing again resumes for the same participant, no new code,
    // annotations preserved.
    const reshare = await bg({ type: 'start-sharing', tabId });
    check('host shares the same tab again', !!(reshare && reshare.ok));
    const resumed = await waitFor('participant sees reshare', async () => {
      const st = await pState();
      return st.sharing && st.canAnnotate && st;
    });
    check('reshare reaches the same participant, annotate resumes',
      !!resumed);
    const objectIdsAfter = (await pState()).objects
      .map(o => o.id).sort();
    check('annotations survive stop-all and reshare',
      objectIdsBefore.length > 0 &&
        JSON.stringify(objectIdsAfter) ===
          JSON.stringify(objectIdsBefore),
      JSON.stringify({ objectIdsBefore, objectIdsAfter }));
    // --- stopped-tab visibility (2026-12-27) --------------------
    // Setting 'hide': stopping removes the tab from the
    // participant list/screen (annotations and still image
    // dropped participant-side), the host keeps everything, and
    // resharing brings the tab and its annotations back.
    const setHide = await bg({
      type: 'set-stopped-tab-visibility', value: 'hide',
    });
    check('stopped-tab setting saved as hide',
      !!(setHide && setHide.ok &&
        setHide.state.settings.stoppedTabVisibility === 'hide'));
    const hideRadio = await host.evaluate(() => {
      const input = document.querySelector(
        'input[name="stopped-tab-visibility"][value="hide"]');
      return input && input.checked;
    });
    check('host settings drawer shows hide selected', !!hideRadio);
    await bg({ type: 'stop-sharing-tab', tabId });
    const hiddenFromPart = await waitFor('participant tab hidden',
      async () => {
        const st = await pState();
        return st.sessionWaiting && st.pages.length === 0 &&
          st.objects.length === 0 &&
          st.screenshotPageIds.length === 0 && st;
      });
    check('hide setting: stop removes tab, image, annotations ' +
      'from participant', !!hiddenFromPart);
    const bgHidden = await bgState();
    check('hide setting: host keeps pages and annotations',
      bgHidden.pages.length > 0 &&
        bgHidden.pages.every(p => p.hiddenFromParticipants) &&
        bgHidden.objectCount === objectsBefore,
      JSON.stringify(bgHidden.pages.map(
        p => [p.url, p.hiddenFromParticipants])));
    // A participant (re)joining while the tab is hidden must
    // not receive its pages/annotations in the join sync.
    const rejoinSync = await host.evaluate(async () => {
      return await new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: 'participant' });
        const identity = {
          ownerId: 'p-e2e-rejoin', name: '再参加者',
          color: '#00838f', nameCustom: true, kind: 'human',
        };
        let sync = null;
        port.onMessage.addListener((msg) => {
          if (msg.type === 'identity-assignment' && !sync) {
            port.postMessage({ type: 'hello', identity });
          } else if (msg.type === 'sync') {
            sync = {
              objects: (msg.objects || []).length,
              pages: ((msg.state && msg.state.pages) || []).length,
            };
            try { port.disconnect(); } catch (e) { /* gone */ }
            resolve(sync);
          }
        });
        port.postMessage({ type: 'identity-claim', identity });
        setTimeout(() => resolve(sync), 5000);
      });
    });
    check('rejoining participant gets no hidden tab in sync',
      !!rejoinSync && rejoinSync.objects === 0 &&
        rejoinSync.pages === 0, JSON.stringify(rejoinSync));
    await bg({ type: 'start-sharing', tabId });
    const backAgain = await waitFor('reshare after hide', async () => {
      const st = await pState();
      return st.sharing && st.pages.some(p => p.url === urlB) &&
        st.objects.length === objectsBefore && st;
    });
    check('reshare after hide brings tab and annotations back',
      !!backAgain);
    // Setting back to 'keep': stop leaves the tab visible, then
    // the per-tab 「参加者側からも消す」 removes it anyway.
    await bg({ type: 'set-stopped-tab-visibility', value: 'keep' });
    await bg({ type: 'stop-sharing-tab', tabId });
    const keptVisible = await waitFor('keep leaves tab visible',
      async () => {
        const st = await pState();
        return st.sessionWaiting &&
          st.pages.some(p => p.url === urlB && p.shareStopped) &&
          st.objects.length === objectsBefore && st;
      });
    check('keep setting: stop leaves tab and annotations visible',
      !!keptVisible);
    const pageBId = (await bgState()).pages
      .find(p => p.url === urlB).pageId;
    await waitFor('hide button rendered for stopped tab', () =>
      host.evaluate((id) => {
        const btn = document.querySelector(
          '.hide-one-tab[data-hide-page-id="' + id + '"]');
        if (!btn) return false;
        btn.click();
        return true;
      }, pageBId));
    const hiddenByButton = await waitFor('hide button removes tab',
      async () => {
        const st = await pState();
        return st.pages.length === 0 && st.objects.length === 0 &&
          st.screenshotPageIds.length === 0 && st;
      });
    check('非表示 removes the stopped tab', !!hiddenByButton);
    // 「表示」 brings the stopped tab back without resuming.
    await waitFor('show button rendered for hidden tab', () =>
      host.evaluate(() => {
        const btn = Array.from(
          document.querySelectorAll('.hide-one-tab')).find(
          (b) => !b.textContent.includes('非表示') &&
            b.textContent.includes('表示'));
        if (!btn) return false;
        btn.click();
        return true;
      }));
    const shownAgain = await waitFor('show button restores tab',
      async () => {
        const st = await pState();
        return st.sessionWaiting &&
          st.pages.some(p => p.url === urlB && p.shareStopped) &&
          st.objects.length === objectsBefore &&
          st.screenshotPageIds.length > 0 && st;
      });
    check('表示 restores stopped tab and annotations', !!shownAgain);
    await waitFor('hide button rendered again', () =>
      host.evaluate(() => {
        const btn = Array.from(
          document.querySelectorAll('.hide-one-tab')).find(
          (b) => b.textContent.includes('非表示'));
        if (!btn) return false;
        btn.click();
        return true;
      }));
    await waitFor('hidden again before reshare', async () => {
      const st = await pState();
      return st.pages.length === 0 && st;
    });
    await bg({ type: 'start-sharing', tabId });
    const backAgain2 = await waitFor('reshare after hide button',
      async () => {
        const st = await pState();
        return st.sharing && st.pages.some(p => p.url === urlB) &&
          st.objects.length === objectsBefore && st;
      });
    check('reshare after 非表示 restores annotations',
      !!backAgain2);
    // The same button on a still-shared tab stops and hides in
    // one press (the mistaken-share escape hatch).
    await host.evaluate(() => {
      const btn = document.querySelector(
        '.shared-tab-row .hide-one-tab');
      if (btn) btn.click();
    });
    const hiddenWhileSharing = await waitFor(
      'hide while sharing', async () => {
        const st = await pState();
        const bgSt = await bgState();
        return st.sessionWaiting && st.pages.length === 0 &&
          !bgSt.sharing && st;
      });
    check('非表示 on a shared tab stops and hides it',
      !!hiddenWhileSharing);
    await bg({ type: 'start-sharing', tabId });
    const backAgain3 = await waitFor('reshare after shared hide',
      async () => {
        const st = await pState();
        return st.sharing &&
          st.objects.length === objectsBefore && st;
      });
    check('annotations return after shared-tab hide + reshare',
      !!backAgain3);
    // Stop-all follows the setting too: with 'hide' every tab
    // leaves the participant side; back to 'keep' afterwards.
    await bg({ type: 'set-stopped-tab-visibility', value: 'hide' });
    await bg({ type: 'stop-all-sharing' });
    const hiddenByStopAll = await waitFor('stop-all hides tabs',
      async () => {
        const st = await pState();
        return st.sessionWaiting && st.pages.length === 0 &&
          st.objects.length === 0 && st;
      });
    check('stop-all with hide setting removes tabs from participant',
      !!hiddenByStopAll);
    await bg({ type: 'set-stopped-tab-visibility', value: 'keep' });
    await bg({ type: 'start-sharing', tabId });
    const backAgain4 = await waitFor('reshare after stop-all hide',
      async () => {
        const st = await pState();
        return st.sharing &&
          st.objects.length === objectsBefore && st;
      });
    check('annotations return after stop-all hide + reshare',
      !!backAgain4);
    // Stop all sharing: still waiting, still connected.
    await bg({ type: 'stop-all-sharing' });
    const waiting2 = await waitFor('participant waits again', async () => {
      const st = await pState();
      return st.sessionWaiting &&
        st.sessionStatus === 'active' && st;
    });
    check('stop-all keeps participant connected (waiting)', !!waiting2);
    // Hide the tab, then end: the ended screen (export) must
    // not bring the hidden tab back.
    const pageBId2 = (await bgState()).pages
      .find(p => p.url === urlB).pageId;
    await waitFor('hide button before end', () =>
      host.evaluate((id) => {
        const btn = document.querySelector(
          '.hide-one-tab[data-hide-page-id="' + id + '"]');
        if (!btn) return false;
        btn.click();
        return true;
      }, pageBId2));
    await waitFor('hidden before end', async () => {
      const st = await pState();
      return st.pages.length === 0 && st;
    });
    // Ending the session disconnects and invalidates acceptance.
    await bg({ type: 'end-session' });
    const ended = await waitFor('participant sees end', async () => {
      const st = await pState();
      return !st.sharing && !st.sessionWaiting &&
        st.sessionStatus === 'ended' && st;
    });
    check('ending the session reaches the participant', !!ended);
    // A delayed screenshot of an unlisted (hidden) page must
    // not be stored participant-side (Greptile 2026-12-27).
    await part.evaluate((pid) => {
      window.MPParticipant._handleMessage({
        type: 'screenshot', pageId: pid,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      });
    }, pageBId);
    check('delayed screenshot of hidden page is dropped',
      !(await pState()).screenshotPageIds.includes(pageBId));
    check('ended participant does not get the hidden tab back',
      ended.pages.length === 0 && ended.objects.length === 0 &&
        ended.screenshotPageIds.length === 0);
    const bgEnded = await bgState();
    check('session end clears sessionActive and acceptance',
      !bgEnded.sessionActive &&
      !(bgEnded.joinAcceptance && bgEnded.joinAcceptance.open));
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`host-participant-e2e: ${passed} passed, ` +
    `${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
