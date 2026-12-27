// UI audit: screenshots + mechanical usability metrics for the
// host page, popup, participant page and in-page sharing indicator.
//   PUPPETEER_CORE=/path/to/puppeteer-core CHROME=/path/to/chrome \
//     node tools/ui-audit.js <label> [outdir]
// Prints one JSON object; screenshots land in outdir (default /tmp/gb-ui).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');

const EXT = path.join(__dirname, '..');
const label = process.argv[2] || 'audit';
const outDir = process.argv[3] || '/tmp/gb-ui';
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const METRICS = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' &&
      s.display !== 'none';
  };
  const buttons = [...document.querySelectorAll('button, summary, input, textarea, select, a[href], label.file-label')]
    .filter(vis).map(el => {
      const r = el.getBoundingClientRect();
      return {
        id: el.id || '', tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.value || el.title || '').trim().slice(0, 40),
        x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY),
        w: Math.round(r.width), h: Math.round(r.height),
        disabled: !!el.disabled,
      };
    });
  const keyY = {};
  for (const el of document.querySelectorAll('[id]')) {
    if (vis(el)) keyY[el.id] = Math.round(el.getBoundingClientRect().y + scrollY);
  }
  return {
    docHeight: document.documentElement.scrollHeight,
    viewportH: innerHeight,
    visibleTextChars: (document.body.innerText || '').replace(/\\s+/g, '').length,
    focusable: buttons.length,
    smallTargets: buttons.filter(b => b.h < 40 && b.tag !== 'a')
      .map(b => (b.id || b.text) + ':' + b.h + 'px'),
    buttons, keyY,
  };
})()`;

function dist(a, b) {
  if (!a || !b) return null;
  return Math.round(Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2),
    a.y + a.h / 2 - (b.y + b.h / 2)));
}
function byId(m, id) { return m.buttons.find(b => b.id === id); }

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!DOCTYPE html><title>会議ページA</title><body style="background:#fff;color:#111;margin:0;font-family:sans-serif">' +
      '<div style="height:900px;padding:24px"><h1>会議ページA</h1><p>本文テキストです。</p></div>' +
      '<div style="height:900px;background:#f5f5f5;padding:24px"><h2>セクション2</h2></div></body>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${server.address().port}/a`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || undefined,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
      '--window-size=1280,900'],
  });
  const out = { label };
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

    // Host page (idle: nothing shared yet)
    const host = await browser.newPage();
    await host.setViewport({ width: 1280, height: 900 });
    await host.goto(`chrome-extension://${extId}/src/host/host.html`, { waitUntil: 'load' });
    await sleep(900);
    out.hostIdle = await host.evaluate(METRICS);
    out.flowChecks = await host.evaluate(() => ({
      hostStatusIdle: document.getElementById('host-status')?.textContent || '',
      copyInviteDisabledReason:
        document.getElementById('copy-invite-link-button').disabled,
      inviteStatus: document.getElementById('invite-status').textContent.trim(),
      diagnosticFolded: !document.getElementById('pusher-diagnostic')
        .closest('details')?.open,
      stopAllTitle: document.getElementById('stop-all-sharing-button').title,
    }));
    await host.screenshot({ path: path.join(outDir, label + '-host.png') });

    // Popup as a page at popup width
    const popup = await browser.newPage();
    await popup.setViewport({ width: 332, height: 900 });
    await popup.goto(`chrome-extension://${extId}/src/popup/popup.html`, { waitUntil: 'load' });
    await sleep(700);
    out.popup = await popup.evaluate(METRICS);
    await popup.screenshot({ path: path.join(outDir, label + '-popup.png') });

    // Participant page (unconnected)
    const part = await browser.newPage();
    await part.setViewport({ width: 1400, height: 1000 });
    await part.goto(`chrome-extension://${extId}/src/participant/participant.html`, { waitUntil: 'load' });
    await sleep(900);
    out.participant = await part.evaluate(METRICS);
    await part.screenshot({ path: path.join(outDir, label + '-participant.png') });
    const gate = await part.evaluate(() =>
      !document.getElementById('name-gate').hidden);
    if (gate) {
      await part.click('#name-gate-button');
      await sleep(600);
    }
    out.participantJoined = await part.evaluate(METRICS);
    await part.screenshot({ path: path.join(outDir, label + '-participant-joined.png') });

    // Start sharing, then measure host (sharing) + in-page indicator
    await host.bringToFront();
    const started = await host.evaluate(async (url) => {
      const list = await chrome.runtime.sendMessage({ type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === url);
      if (!tab) return { ok: false };
      return chrome.runtime.sendMessage({ type: 'start-sharing', tabId: tab.tabId });
    }, pageUrl);
    out.sharingStarted = !!(started && started.ok);
    await target.bringToFront();
    await sleep(1500);
    out.indicator = await target.evaluate(METRICS);
    await target.screenshot({ path: path.join(outDir, label + '-shared-page.png') });
    await host.bringToFront();
    await sleep(600);
    out.hostSharing = await host.evaluate(METRICS);
    out.flowChecks.hostStatusSharing = await host.evaluate(() =>
      document.getElementById('host-status')?.textContent || '');
    await host.screenshot({ path: path.join(outDir, label + '-host-sharing.png') });

    // Sequential-operation distances on the host page
    const h = out.hostSharing;
    out.hostFlow = {
      openAcceptanceY: byId(h, 'open-acceptance-button')?.y ?? null,
      copyInviteY: byId(h, 'copy-invite-link-button')?.y ?? null,
      openToCopyInvitePx: dist(byId(h, 'open-acceptance-button'),
        byId(h, 'copy-invite-link-button')),
      stopAllY: byId(h, 'stop-all-sharing-button')?.y ?? null,
      saveY: h.keyY['archive-save-box'] ?? null,
      stopAllToSavePx: dist(byId(h, 'stop-all-sharing-button'),
        byId(h, 'save-archive-button')),
    };
    const p = out.participant;
    out.participantFlow = {
      toolbarButtons: p.buttons.filter(b => b.y < 200).length,
      exportPdfW: byId(p, 'export-pdf-button')?.w ?? null,
      hintY: p.keyY['hint'] ?? null,
    };
  } finally {
    await browser.close();
    server.close();
  }
  // Trim button lists for the printed summary; full JSON to file.
  fs.writeFileSync(path.join(outDir, label + '.json'), JSON.stringify(out, null, 1));
  const slim = JSON.parse(JSON.stringify(out));
  for (const k of Object.keys(slim)) {
    if (slim[k] && slim[k].buttons) delete slim[k].buttons;
    if (slim[k] && slim[k].keyY) {
      slim[k].keyY = Object.fromEntries(Object.entries(slim[k].keyY)
        .filter(([id]) => /section|button|status|hint|toolbar|connect|archive|pusher|manual|presence|name-entry|shared|start/.test(id)));
    }
  }
  console.log(JSON.stringify(slim, null, 1));
})().catch(e => { console.error(e); process.exit(1); });
