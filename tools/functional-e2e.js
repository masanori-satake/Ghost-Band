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
    res.end('<!DOCTYPE html><title>会議ページA</title>' +
      '<body style="background:#fff;color:#111;margin:0">' +
      '<div style="height:900px"><h1>会議ページA</h1>' +
      '<p>本文テキストです。</p></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const urlA = `http://127.0.0.1:${port}/a`;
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

    const target = await browser.newPage();
    await target.goto(urlA, { waitUntil: 'load' });
    const host = await browser.newPage();
    host.on('dialog', (d) => d.accept().catch(() => {}));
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
    const lineGeom = await part.evaluate(() => ({
      symHidden: document.getElementById('symbol-options').hidden,
      lineHidden: document.getElementById('line-options').hidden,
    }));
    check('line options shown, symbol options hidden',
      lineGeom.symHidden && !lineGeom.lineHidden,
      JSON.stringify(lineGeom));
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
        return ls.some(o => o.lineStyle === 'solid') && ls;
      });
    check('selected line style change reaches host', !!solid);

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
    // The link-issuing path needs the real endpoint; inject a
    // value to verify copy feedback + auto-close only.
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
    // Replace only the network-facing functions in the host page:
    // no production endpoint, no Pusher, no real code/token.
    await host.evaluate(() => {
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
    await waitFor('acceptance reopened', async () => {
      const st = await bgState();
      return st.joinAcceptance && st.joinAcceptance.open && st;
    });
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
