// E2E for multi-participant race conditions (host + 2 or more
// participants): simultaneous annotation, same-object operations,
// color/name assignment, join/leave/rejoin, host stop/clear/save/
// import racing participant operations, out-of-order delivery, and
// late-joiner sync. Protocol-level fake participants (extra
// 'participant' ports, exactly what the background sees from local
// and relayed remote participants) give deterministic ordering;
// real participant pages cover the UI side.
//   PUPPETEER_CORE=/path/to/puppeteer-core CHROME=/path/to/chrome \
//     node tools/multi-participant-e2e.js
// Real WebRTC/Pusher multi-connection is not covered here (the VM
// cannot reach Pusher and ICE may be blocked); see the current-state
// note for the real-device checklist (11-13).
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
  const deadline = Date.now() + (timeoutMs || 6000);
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(120);
  }
  console.log('waitFor timeout:', label);
  return last;
}

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const title = req.url.startsWith('/b') ? '会議ページB' : '会議ページA';
    res.end('<!DOCTYPE html><title>' + title + '</title>' +
      '<body style="background:#fff;color:#111;margin:0">' +
      '<div style="height:900px"><h1>' + title + '</h1><p>本文</p></div>' +
      '<div style="height:900px;background:#f5f5f5"><h2>続き</h2></div></body>');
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
    check('extension loaded', !!extId);

    const targetA = await browser.newPage();
    await targetA.goto(urlA, { waitUntil: 'load' });
    const host = await browser.newPage();
    await host.goto(`chrome-extension://${extId}/src/host/host.html`,
      { waitUntil: 'load' });
    await sleep(700);

    const bg = (msg) => host.evaluate(
      async (m) => chrome.runtime.sendMessage(m), msg);
    const bgState = async () => (await bg({ type: 'get-state' })).state;
    const bgAnns = async () =>
      (await bg({ type: 'list-annotations' })).annotations;
    const startSharing = (url) => host.evaluate(async (u) => {
      const list = await chrome.runtime.sendMessage(
        { type: 'list-shareable-tabs' });
      const tab = list.tabs.find(t => t.url === u);
      if (!tab) return { ok: false, tabs: list.tabs.map(t => t.url) };
      return chrome.runtime.sendMessage(
        { type: 'start-sharing', tabId: tab.tabId });
    }, url);

    let res = await startSharing(urlA);
    check('sharing started', res && res.ok, JSON.stringify(res));
    await targetA.bringToFront(); await sleep(1000);
    let st = await bgState();
    const pageA = st.pages[0].pageId;
    const gen = async () => (await bgState()).objectGeneration;

    // --- fake protocol participants ---------------------------------
    await host.evaluate(() => {
      window.__fakes = {};
      window.__fakeOpen = (key) => {
        const port = chrome.runtime.connect({ name: 'participant' });
        const fake = { port, msgs: [], disconnected: false };
        port.onDisconnect.addListener(() => {
          fake.disconnected = true;
        });
        port.onMessage.addListener((msg) => {
          const copy = { ...msg };
          if (copy.type === 'screenshot') copy.dataUrl = '(image)';
          fake.msgs.push(copy);
          if (fake.msgs.length > 600) fake.msgs.shift();
        });
        window.__fakes[key] = fake;
      };
      window.__fakeSend = (key, msg) =>
        window.__fakes[key].port.postMessage(msg);
      window.__fakeMsgs = (key, type) =>
        window.__fakes[key].msgs.filter(m => !type || m.type === type);
      window.__fakeClear = (key) => { window.__fakes[key].msgs = []; };
      window.__fakeDisconnected = (key) =>
        !!(window.__fakes[key] && window.__fakes[key].disconnected);
      window.__fakeClose = (key) => {
        try { window.__fakes[key].port.disconnect(); } catch (e) {}
        delete window.__fakes[key];
      };
    });
    const fakeOpen = (key) => host.evaluate((k) => window.__fakeOpen(k), key);
    const fakeSend = (key, msg) =>
      host.evaluate((k, m) => window.__fakeSend(k, m), key, msg);
    const fakeMsgs = (key, type) =>
      host.evaluate((k, t) => window.__fakeMsgs(k, t), key, type || null);
    const fakeClear = (key) => host.evaluate((k) => window.__fakeClear(k), key);
    const fakeClose = (key) => host.evaluate((k) => window.__fakeClose(k), key);
    const fakeDisconnected = (key) =>
      host.evaluate((k) => window.__fakeDisconnected(k), key);
    async function fakeJoin(key, identity) {
      await fakeOpen(key);
      await fakeSend(key, { type: 'identity-claim', identity });
      const assignment = await waitFor('assignment ' + key, async () => {
        const msgs = await fakeMsgs(key, 'identity-assignment');
        return msgs.length && msgs[msgs.length - 1].assignment;
      });
      const settled = { ...identity };
      if (assignment && assignment.color) settled.color = assignment.color;
      await fakeSend(key, { type: 'hello', identity: settled });
      await waitFor('sync ' + key, async () =>
        (await fakeMsgs(key, 'sync')).length > 0);
      return assignment;
    }
    const ident = (ownerId, name) => ({
      ownerId, name, color: '#e53935', nameCustom: true, kind: 'human',
    });
    async function makeObj(id, owner, x, y, pageId) {
      return {
        id, pageId: pageId || pageA, ownerId: owner.ownerId,
        ownerName: owner.name, color: owner.color || '#e53935',
        type: 'rect', x, y, w: 0.1, h: 0.1, text: '',
        createdAt: Date.now(), generation: await gen(),
      };
    }
    const rosterOf = async (ownerId) =>
      (await bgState()).participants.find(p => p.ownerId === ownerId);

    // --- real participant pages --------------------------------------
    async function openParticipant(ownerId, name) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1400, height: 1200 });
      // Simulate a separate browser per participant: same-origin
      // pages share localStorage, so pin this page's identity entry
      // instead of letting another page's save overwrite it before
      // participant.js reads it.
      await page.evaluateOnNewDocument((id, nm) => {
        const preset = JSON.stringify({
          ownerId: id, name: nm, color: '#e53935',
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
      }, ownerId, name);
      await page.goto(`chrome-extension://${extId}/src/participant/participant.html`,
        { waitUntil: 'load' });
      await waitFor('name gate ' + name, () => page.evaluate(() =>
        !document.getElementById('name-gate').hidden &&
        !document.getElementById('name-gate-button').disabled));
      await page.evaluate((nm) => {
        document.getElementById('name-gate-input').value = nm;
        document.getElementById('name-gate-button').click();
      }, name);
      await waitFor('canAnnotate ' + name, () => page.evaluate(() =>
        window.MPParticipant.getState().canAnnotate));
      return page;
    }
    const pState = (page) =>
      page.evaluate(() => window.MPParticipant.getState());
    async function drawRect(page, x1, y1, x2, y2) {
      await page.evaluate(() =>
        document.querySelector('[data-tool="rect"]').click());
      const box = await page.evaluate(() => {
        const r = document.getElementById('overlay')
          .getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      await page.mouse.move(box.x + box.w * x1, box.y + box.h * y1);
      await page.mouse.down();
      await page.mouse.move(box.x + box.w * x2, box.y + box.h * y2,
        { steps: 6 });
      await page.mouse.up();
    }

    // 1. Two real participants join at the same time, same preferred
    //    color: colors must differ, roster has one entry each.
    const [p1, p2] = await Promise.all([
      openParticipant('p-real-1', '実参加者1'),
      openParticipant('p-real-2', '実参加者2'),
    ]);
    st = await bgState();
    const realRoster = st.participants.filter(
      p => p.ownerId.startsWith('p-real-'));
    check('simultaneous join: roster one entry each, colors unique',
      realRoster.length === 2 &&
      realRoster[0].color !== realRoster[1].color,
      JSON.stringify(realRoster));

    // 2. Simultaneous UI annotation from both: neither is lost and
    //    each sees the other's.
    await Promise.all([
      drawRect(p1, 0.1, 0.1, 0.3, 0.3),
      drawRect(p2, 0.55, 0.55, 0.75, 0.75),
    ]);
    await waitFor('two UI annotations', async () =>
      (await bgAnns()).length === 2);
    let anns = await bgAnns();
    check('simultaneous UI annotation: both kept, distinct owners',
      anns.length === 2 &&
      new Set(anns.map(a => a.ownerId)).size === 2,
      JSON.stringify(anns.map(a => a.ownerId)));
    await waitFor('p1 sees both', async () =>
      (await pState(p1)).objects.length === 2);
    await waitFor('p2 sees both', async () =>
      (await pState(p2)).objects.length === 2);
    check('simultaneous UI annotation: each participant sees both',
      (await pState(p1)).objects.length === 2 &&
      (await pState(p2)).objects.length === 2);

    // 3. Three protocol participants join and annotate at once.
    const F1 = ident('p-fake-1', '仮参加者1');
    const F2 = ident('p-fake-2', '仮参加者2');
    const F3 = ident('p-fake-3', '仮参加者3');
    await Promise.all([
      fakeJoin('F1', F1), fakeJoin('F2', F2), fakeJoin('F3', F3),
    ]);
    st = await bgState();
    const colors = st.participants
      .filter(p => p.status === 'connected').map(p => p.color);
    check('three more join: connected colors all unique',
      colors.length === 5 && new Set(colors).size === 5,
      JSON.stringify(colors));
    for (const k of ['F1', 'F2', 'F3']) await fakeClear(k);
    const [o1, o2, o3] = await Promise.all([
      makeObj('o-f1', F1, 0.05, 0.6),
      makeObj('o-f2', F2, 0.35, 0.6),
      makeObj('o-f3', F3, 0.65, 0.6),
    ]);
    await Promise.all([
      fakeSend('F1', { type: 'object-upsert', object: o1 }),
      fakeSend('F2', { type: 'object-upsert', object: o2 }),
      fakeSend('F3', { type: 'object-upsert', object: o3 }),
    ]);
    await waitFor('five annotations', async () =>
      (await bgAnns()).length === 5);
    anns = await bgAnns();
    check('simultaneous protocol annotation: none lost',
      ['o-f1', 'o-f2', 'o-f3'].every(id => anns.some(a => a.id === id)),
      JSON.stringify(anns.map(a => a.id)));
    await sleep(400);
    const f1Seen = (await fakeMsgs('F1', 'object-upsert'))
      .map(m => m.object.id);
    check('each annotator receives the others\' upserts',
      f1Seen.includes('o-f2') && f1Seen.includes('o-f3'),
      JSON.stringify(f1Seen));
    await waitFor('p1 sees five', async () =>
      (await pState(p1)).objects.length === 5);

    // 4. Same-object operations by a non-owner, and owner move racing
    //    host resolve.
    await fakeClear('F2');
    await fakeSend('F2', {
      type: 'object-upsert',
      object: { ...o1, x: 0.9, ownerId: F1.ownerId },
    });
    await fakeSend('F2', { type: 'object-delete', id: 'o-f1' });
    await fakeSend('F2', {
      type: 'object-resolve', id: 'o-f1', resolved: true,
    });
    await sleep(500);
    anns = await bgAnns();
    const o1Now = anns.find(a => a.id === 'o-f1');
    check('non-owner move/delete/resolve have no effect',
      !!o1Now && o1Now.x === 0.05 && !o1Now.resolved,
      JSON.stringify(o1Now));
    check('non-owner upsert is rejected to the sender',
      (await fakeMsgs('F2', 'object-rejected'))
        .some(m => m.id === 'o-f1'));
    await Promise.all([
      fakeSend('F1', {
        type: 'object-upsert',
        object: { ...(await makeObj('o-f1', F1, 0.15, 0.6)) },
      }),
      bg({ type: 'host-resolve-object', id: 'o-f1', resolved: true }),
    ]);
    await sleep(500);
    anns = await bgAnns();
    const o1Moved = anns.find(a => a.id === 'o-f1');
    check('owner move + host resolve both survive',
      !!o1Moved && o1Moved.x === 0.15 && o1Moved.resolved === true,
      JSON.stringify(o1Moved));

    // 5. Delete racing a stale move from the owner's second
    //    connection: the delete wins, no resurrection anywhere.
    await fakeJoin('F1b', F1);
    await fakeSend('F1', { type: 'object-delete', id: 'o-f1' });
    await waitFor('o-f1 deleted', async () =>
      !(await bgAnns()).some(a => a.id === 'o-f1'));
    await fakeClear('F2');
    await fakeSend('F1b', {
      type: 'object-upsert',
      object: await makeObj('o-f1', F1, 0.2, 0.6),
    });
    await sleep(500);
    check('stale move after delete does not resurrect (background)',
      !(await bgAnns()).some(a => a.id === 'o-f1'));
    check('stale move after delete is not broadcast to others',
      !(await fakeMsgs('F2', 'object-upsert'))
        .some(m => m.object.id === 'o-f1'));
    check('stale move after delete is rejected to its sender',
      (await fakeMsgs('F1b', 'object-rejected'))
        .some(m => m.id === 'o-f1'));

    // 6. Ungreeted and post-leave senders cannot annotate, delete,
    //    rename others, or pointer.
    const beforeIds = (await bgAnns()).map(a => a.id).sort().join(',');
    await fakeOpen('F9');
    await fakeSend('F9', {
      type: 'object-upsert',
      object: await makeObj('o-f9', ident('p-fake-9', '未挨拶'), 0.1, 0.1),
    });
    await fakeSend('F9', { type: 'object-delete', id: 'o-f2' });
    await fakeSend('F9', {
      type: 'identity', ownerId: F2.ownerId, name: '乗っ取り',
    });
    await fakeSend('F9', {
      type: 'pointer', pageId: pageA, ownerId: 'p-fake-9',
      points: [{ x: 0.5, y: 0.5, t: Date.now() }],
    });
    await sleep(500);
    check('ungreeted upsert/delete/rename have no effect',
      (await bgAnns()).map(a => a.id).sort().join(',') === beforeIds &&
      (await rosterOf(F2.ownerId)).name === '仮参加者2');
    check('ungreeted pointer is not relayed',
      !(await pState(p1)).remotePointerTrails
        .some(t => t.ownerId === 'p-fake-9'));
    await fakeJoin('F9', ident('p-fake-9', '仮参加者9'));
    await fakeSend('F9', { type: 'leave' });
    await sleep(300);
    await fakeSend('F9', {
      type: 'object-upsert',
      object: await makeObj('o-f9b', ident('p-fake-9', '仮参加者9'),
        0.1, 0.1),
    });
    await fakeSend('F9', {
      type: 'identity', ownerId: 'p-fake-9', name: '退席後改名',
    });
    await sleep(500);
    check('post-leave upsert/rename have no effect',
      !(await bgAnns()).some(a => a.id === 'o-f9b') &&
      (await rosterOf('p-fake-9')).name === '仮参加者9');
    await fakeClose('F9');

    // 7. Simultaneous join / leave / disconnect, then rejoin; same
    //    person on two connections leaving one at a time.
    const F4 = ident('p-fake-4', '仮参加者4');
    const F5 = ident('p-fake-5', '仮参加者5');
    const F6 = ident('p-fake-6', '仮参加者6');
    await Promise.all([fakeJoin('F4', F4), fakeJoin('F5', F5)]);
    await Promise.all([
      fakeSend('F4', { type: 'leave' }),
      fakeClose('F5'),
      fakeJoin('F6', F6),
    ]);
    await sleep(600);
    check('leave/disconnect/join at once: roster statuses distinct',
      (await rosterOf(F4.ownerId)).status === 'left' &&
      (await rosterOf(F5.ownerId)).status === 'disconnected' &&
      (await rosterOf(F6.ownerId)).status === 'connected',
      JSON.stringify((await bgState()).participants
        .filter(p => [F4, F5, F6].some(f => f.ownerId === p.ownerId))));
    await fakeJoin('F4', F4);
    st = await bgState();
    check('rejoin: still one roster entry, connected, rejoined event',
      st.participants.filter(p => p.ownerId === F4.ownerId).length === 1 &&
      (await rosterOf(F4.ownerId)).status === 'connected' &&
      st.presenceEvents.some(
        e => e.ownerId === F4.ownerId && e.kind === 'rejoined'));
    const seqs = st.presenceEvents.map(e => e.seq);
    check('presence event seqs unique and increasing',
      new Set(seqs).size === seqs.length &&
      seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
    await fakeJoin('F6b', F6);
    await fakeSend('F6', { type: 'leave' });
    await sleep(500);
    st = await bgState();
    check('two connections, one leaves: still connected, no left event',
      (await rosterOf(F6.ownerId)).status === 'connected' &&
      !st.presenceEvents.some(
        e => e.ownerId === F6.ownerId && e.kind === 'left'));
    await fakeSend('F6b', { type: 'leave' });
    await sleep(500);
    check('two connections, both leave: left',
      (await rosterOf(F6.ownerId)).status === 'left');
    await fakeClose('F6'); await fakeClose('F6b');

    // 8. Simultaneous renames propagate to roster, stored objects and
    //    real participant pages.
    await Promise.all([
      fakeSend('F1', {
        type: 'identity', ownerId: F1.ownerId, name: '改名1',
      }),
      fakeSend('F2', {
        type: 'identity', ownerId: F2.ownerId, name: '改名2',
      }),
    ]);
    await sleep(600);
    anns = await bgAnns();
    check('simultaneous rename: roster and objects updated',
      (await rosterOf(F1.ownerId)).name === '改名1' &&
      (await rosterOf(F2.ownerId)).name === '改名2' &&
      (anns.find(a => a.id === 'o-f2') || {}).ownerName === '改名2');
    await waitFor('p1 sees renamed owner', async () =>
      (await pState(p1)).objects
        .some(o => o.id === 'o-f2' && o.ownerName === '改名2'));

    // 9. Simultaneous pointers from two participants stay separate.
    await Promise.all([
      fakeSend('F1', {
        type: 'pointer', pageId: pageA, ownerId: F1.ownerId,
        points: [{ x: 0.2, y: 0.2, t: Date.now() },
          { x: 0.25, y: 0.25, t: Date.now() }],
      }),
      fakeSend('F2', {
        type: 'pointer', pageId: pageA, ownerId: F2.ownerId,
        points: [{ x: 0.7, y: 0.7, t: Date.now() },
          { x: 0.75, y: 0.75, t: Date.now() }],
      }),
    ]);
    await waitFor('both pointer trails on p1', async () => {
      const trails = (await pState(p1)).remotePointerTrails;
      return trails.some(t => t.ownerId === F1.ownerId) &&
        trails.some(t => t.ownerId === F2.ownerId);
    });
    const trails = (await pState(p1)).remotePointerTrails;
    const t1 = trails.find(t => t.ownerId === F1.ownerId);
    const t2 = trails.find(t => t.ownerId === F2.ownerId);
    check('simultaneous pointers: separate trails, assigned colors',
      !!t1 && !!t2 && t1.color !== t2.color &&
      t1.color === (await rosterOf(F1.ownerId)).color &&
      t2.color === (await rosterOf(F2.ownerId)).color,
      JSON.stringify(trails));

    // 10. Viewing chips: a fake viewing the same page appears on a
    //     real participant page and disappears on leave.
    await fakeSend('F3', {
      type: 'viewing', pageId: pageA, followMode: true,
    });
    await waitFor('viewer chip for F3', async () =>
      (await pState(p1)).viewerChips
        .some(c => c.ownerId === F3.ownerId && !c.elsewhere));
    check('viewing chip appears for other participant', true);
    await fakeSend('F3', { type: 'leave' });
    await waitFor('viewer chip gone', async () =>
      !(await pState(p1)).viewerChips
        .some(c => c.ownerId === F3.ownerId));
    check('viewing chip removed on leave', true);
    await fakeJoin('F3', F3);

    // 11. Simultaneous joins produce one notice naming both (the
    //     second join must not overwrite the first notice).
    const F7 = ident('p-fake-7', '仮参加者7');
    const F8 = ident('p-fake-8', '仮参加者8');
    await Promise.all([fakeJoin('F7', F7), fakeJoin('F8', F8)]);
    await sleep(600);
    const notice = (await pState(p1)).presenceNoticeText;
    check('simultaneous join notice names both joiners',
      notice.includes('仮参加者7') && notice.includes('仮参加者8'),
      notice);

    // 12. Late joiner syncs every existing annotation and the roster,
    //     then annotates; everyone else sees it.
    const countBeforeLate = (await bgAnns()).length;
    const p3 = await openParticipant('p-real-3', '実参加者3');
    await waitFor('late joiner objects', async () =>
      (await pState(p3)).objects.length === countBeforeLate);
    const p3State = await pState(p3);
    check('late joiner receives all annotations and roster',
      p3State.objects.length === countBeforeLate &&
      p3State.participants.length >= 8,
      JSON.stringify({
        objects: p3State.objects.length,
        participants: p3State.participants.length,
      }));
    await drawRect(p3, 0.4, 0.05, 0.55, 0.2);
    await waitFor('late joiner annotation stored', async () =>
      (await bgAnns()).length === countBeforeLate + 1);
    await waitFor('p1 sees late annotation', async () =>
      (await pState(p1)).objects.length === countBeforeLate + 1);
    check('late joiner annotation reaches existing participants', true);

    // 13. Real participant leaves and rejoins: viewer chip returns on
    //     the other page (viewing must be re-sent after rejoin).
    await p1.evaluate(() =>
      document.getElementById('disconnect-button').click());
    await waitFor('p1 left', async () =>
      (await pState(p1)).sessionStatus === 'left');
    await waitFor('p1 chip gone on p2', async () =>
      !(await pState(p2)).viewerChips
        .some(c => c.ownerId === 'p-real-1'));
    await p1.evaluate(() =>
      document.getElementById('rejoin-local-button').click());
    await waitFor('p1 gate again', () => p1.evaluate(() =>
      !document.getElementById('name-gate').hidden &&
      !document.getElementById('name-gate-button').disabled));
    await p1.evaluate(() => {
      document.getElementById('name-gate-input').value = '実参加者1';
      document.getElementById('name-gate-button').click();
    });
    await waitFor('p1 can annotate again', async () =>
      (await pState(p1)).canAnnotate);
    const chipBack = await waitFor('p1 chip back on p2', async () =>
      (await pState(p2)).viewerChips
        .some(c => c.ownerId === 'p-real-1' && !c.elsewhere));
    check('viewer chip returns after leave + rejoin', !!chipBack);
    check('rejoin keeps the same color',
      (await rosterOf('p-real-1')).color ===
        realRoster.find(p => p.ownerId === 'p-real-1').color);

    // 14. Annotation acceptance switched off racing annotation: new upserts are
    //     rejected, deleting your own still works, re-enabling
    //     accepts again.
    await bg({ type: 'toggle-annotations', pageId: pageA });
    await fakeClear('F2');
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-noannotation', F2, 0.1, 0.85),
    });
    await sleep(500);
    check('upsert while annotation acceptance is off is rejected',
      !(await bgAnns()).some(a => a.id === 'o-noannotation') &&
      (await fakeMsgs('F2', 'object-rejected'))
        .some(m => m.id === 'o-noannotation'));
    await fakeSend('F2', { type: 'object-delete', id: 'o-f2' });
    await waitFor('own delete while annotation acceptance is off', async () =>
      !(await bgAnns()).some(a => a.id === 'o-f2'));
    check('own delete still works while annotation acceptance is off', true);
    await bg({ type: 'toggle-annotations', pageId: pageA });
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-f2', F2, 0.35, 0.6),
    });
    await waitFor('upsert after annotation acceptance back on', async () =>
      (await bgAnns()).some(a => a.id === 'o-f2'));
    check('annotation resumes after annotation acceptance back on', true);

    // 15. Second shared tab, then stopping only that tab: its page
    //     rejects new annotations, the first page keeps working and
    //     nobody is disconnected.
    const targetB = await browser.newPage();
    await targetB.goto(urlB, { waitUntil: 'load' });
    res = await startSharing(urlB);
    check('second tab sharing started', res && res.ok,
      JSON.stringify(res));
    await sleep(600);
    st = await bgState();
    const pageBEntry = st.pages.find(p => p.url === urlB);
    const pageB = pageBEntry.pageId;
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-pageb', F2, 0.2, 0.2, pageB),
    });
    await waitFor('annotation on second page', async () =>
      (await bgAnns()).some(a => a.id === 'o-pageb'));
    check('annotation on second shared page accepted', true);
    await bg({ type: 'stop-sharing-tab', tabId: pageBEntry.tabId });
    await sleep(500);
    await fakeClear('F2');
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-pageb2', F2, 0.3, 0.3, pageB),
    });
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-pagea2', F2, 0.45, 0.85, pageA),
    });
    await sleep(600);
    anns = await bgAnns();
    st = await bgState();
    check('stopping one tab: that page rejects, other page accepts',
      st.sharing === true &&
      !anns.some(a => a.id === 'o-pageb2') &&
      anns.some(a => a.id === 'o-pagea2') &&
      anns.some(a => a.id === 'o-pageb'),
      JSON.stringify(anns.map(a => a.id)));
    check('stopping one of several tabs does not disconnect anyone',
      (await pState(p1)).sessionStatus === 'active' &&
      !(await fakeDisconnected('F2')) &&
      (await fakeMsgs('F2', 'sharing-ended')).length === 0 &&
      (await rosterOf(F2.ownerId)).status === 'connected');

    // 16. Clear-all racing an in-flight upsert: the upsert created
    //     before the clear must not resurrect after it; a fresh one
    //     after the clear works, from protocol and UI alike.
    const genBeforeClear = await gen();
    await bg({ type: 'clear-objects' });
    await sleep(400);
    check('clear-all empties background and participants',
      (await bgAnns()).length === 0 &&
      (await pState(p1)).objects.length === 0);
    await fakeClear('F2');
    const staleObj = await makeObj('o-stale-clear', F2, 0.1, 0.1);
    staleObj.generation = genBeforeClear;
    await fakeSend('F2', { type: 'object-upsert', object: staleObj });
    await sleep(500);
    check('in-flight upsert from before clear does not resurrect',
      (await bgAnns()).length === 0 &&
      (await fakeMsgs('F2', 'object-rejected'))
        .some(m => m.id === 'o-stale-clear'));
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-after-clear', F2, 0.1, 0.1),
    });
    await waitFor('fresh upsert after clear', async () =>
      (await bgAnns()).some(a => a.id === 'o-after-clear'));
    await drawRect(p2, 0.6, 0.1, 0.75, 0.25);
    await waitFor('UI annotation after clear', async () =>
      (await bgAnns()).length === 2);
    check('fresh annotations after clear work (protocol + UI)', true);

    // 17. Archive import racing a participant annotation: an upsert
    //     that arrives after the import sync must still reach its
    //     creator (echo), so creator and everyone else agree.
    const archiveIn = {
      format: 'ghost-band-archive', version: 1,
      startedAt: Date.now() - 60000, endedAt: Date.now(),
      pages: [{
        pageId: 'pg-old', url: urlA, canonicalUrl: urlA,
        title: '会議ページA', screenshot: null,
      }],
      annotations: [{
        id: 'o-imported', pageId: 'pg-old', ownerId: F1.ownerId,
        ownerName: '改名1', color: '#e53935', type: 'sticky',
        x: 0.7, y: 0.7, w: 0.15, h: 0.15, text: '前回メモ',
        createdAt: Date.now() - 50000, resolved: false,
        resolvedBy: null, resolvedAt: null, carriedOver: false,
      }],
      participants: [{
        ownerId: F1.ownerId, name: '改名1', color: '#e53935',
        kind: 'human', method: 'local', events: [],
      }],
    };
    res = await bg({ type: 'import-archive', archive: archiveIn });
    check('import restored carried annotation',
      res && res.ok && res.restoredCount === 1 &&
      (await bgAnns()).some(a => a.id === 'o-imported' && a.carriedOver),
      JSON.stringify(res));
    await fakeClear('F2');
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-during-import', F2, 0.2, 0.45),
    });
    await waitFor('import-race annotation stored', async () =>
      (await bgAnns()).some(a => a.id === 'o-during-import'));
    await sleep(500);
    check('creator receives echo of own upsert after import sync',
      (await fakeMsgs('F2', 'object-upsert'))
        .some(m => m.object.id === 'o-during-import'));
    await waitFor('p1 has imported + concurrent annotations', async () => {
      const ids = (await pState(p1)).objects.map(o => o.id);
      return ids.includes('o-imported') &&
        ids.includes('o-during-import');
    });
    check('import + concurrent annotation agree everywhere', true);

    // 18. Save racing a change: marking saved with the revision from
    //     before a resolve/rename must not clear the unsaved flag.
    let arch = await bg({ type: 'get-archive' });
    await fakeSend('F1', {
      type: 'object-resolve', id: 'o-imported', resolved: true,
    });
    await sleep(500);
    await bg({
      type: 'mark-archive-saved', archiveRev: arch.archiveRev,
    });
    st = await bgState();
    check('change during save keeps unsaved flag',
      st.archive.unsaved === true, JSON.stringify(st.archive));
    arch = await bg({ type: 'get-archive' });
    await bg({
      type: 'mark-archive-saved', archiveRev: arch.archiveRev,
    });
    st = await bgState();
    check('marking saved at current revision clears unsaved flag',
      st.archive.unsaved === false, JSON.stringify(st.archive));
    await fakeSend('F1', {
      type: 'identity', ownerId: F1.ownerId, name: '改名1b',
    });
    await sleep(500);
    st = await bgState();
    check('rename after save re-arms unsaved flag',
      st.archive.unsaved === true, JSON.stringify(st.archive));

    // 19. Color claim storm: 20 simultaneous claims with the same
    //     preferred color (beyond the 16-color palette) all get
    //     distinct colors and distinct default names.
    await host.evaluate(() => {
      for (let i = 0; i < 20; i++) {
        window.__fakeOpen('C' + i);
        window.__fakeSend('C' + i, {
          type: 'identity-claim',
          identity: {
            ownerId: 'p-claim-' + i, name: '申告' + i,
            color: '#e53935', nameCustom: false, kind: 'human',
          },
        });
      }
    });
    const assignments = await waitFor('20 assignments', async () => {
      const all = await host.evaluate(() => {
        const out = [];
        for (let i = 0; i < 20; i++) {
          const msgs = window.__fakeMsgs('C' + i, 'identity-assignment');
          out.push(msgs.length ? msgs[msgs.length - 1].assignment : null);
        }
        return out;
      });
      return all.every(Boolean) && all;
    });
    check('20 simultaneous color claims: colors unique',
      !!assignments &&
      new Set(assignments.map(a => a.color)).size === 20,
      JSON.stringify(assignments && assignments.map(a => a.color)));
    check('20 simultaneous color claims: default names unique',
      !!assignments &&
      new Set(assignments.map(a => a.defaultName)).size === 20,
      JSON.stringify(assignments && assignments.map(a => a.defaultName)));
    await host.evaluate(() => {
      for (let i = 0; i < 20; i++) window.__fakeClose('C' + i);
    });

    // 20. Two host relay ports (host page opened twice): a remote
    //     participant's traffic goes only to the relay that owns the
    //     peer, and closing the other relay does not drop them.
    await host.evaluate(() => {
      window.__relays = {};
      for (const key of ['R1', 'R2']) {
        const port = chrome.runtime.connect({ name: 'host-relay' });
        const relay = { port, msgs: [] };
        port.onMessage.addListener((msg) => {
          const copy = { ...msg };
          if (copy.msg && copy.msg.type === 'screenshot') {
            copy.msg = { type: 'screenshot' };
          }
          relay.msgs.push(copy);
          if (relay.msgs.length > 600) relay.msgs.shift();
        });
        window.__relays[key] = relay;
      }
      window.__relaySend = (key, msg) =>
        window.__relays[key].port.postMessage(msg);
      window.__relayMsgs = (key, type) =>
        window.__relays[key].msgs.filter(m => !type || m.type === type);
      window.__relayClose = (key) => {
        try { window.__relays[key].port.disconnect(); } catch (e) {}
        delete window.__relays[key];
      };
    });
    const relaySend = (key, msg) =>
      host.evaluate((k, m) => window.__relaySend(k, m), key, msg);
    const relayMsgs = (key, type) =>
      host.evaluate((k, t) => window.__relayMsgs(k, t), key, type || null);
    await relaySend('R1', { type: 'remote-open', peerId: 'peer-x' });
    await relaySend('R1', {
      type: 'remote-message', peerId: 'peer-x',
      msg: {
        type: 'hello',
        identity: ident('p-remote-x', '遠隔参加者X'),
      },
    });
    await waitFor('remote sync via owning relay', async () =>
      (await relayMsgs('R1', 'remote-send'))
        .some(m => m.peerId === 'peer-x' && m.msg.type === 'sync'));
    check('remote participant sync goes to owning relay only',
      !(await relayMsgs('R2', 'remote-send'))
        .some(m => m.peerId === 'peer-x'));
    await host.evaluate(() => window.__relayClose('R2'));
    await sleep(600);
    check('closing the other relay keeps remote participant connected',
      (await rosterOf('p-remote-x')).status === 'connected');
    await relaySend('R1', {
      type: 'remote-message', peerId: 'peer-x',
      msg: {
        type: 'object-upsert',
        object: await makeObj('o-remote-x',
          ident('p-remote-x', '遠隔参加者X'), 0.5, 0.45),
      },
    });
    await waitFor('remote annotation after other relay closed',
      async () => (await bgAnns()).some(a => a.id === 'o-remote-x'));
    check('remote annotation still accepted', true);
    await host.evaluate(() => window.__relayClose('R1'));
    await sleep(600);
    check('closing owning relay disconnects remote participant',
      (await rosterOf('p-remote-x')).status === 'disconnected');

    // 21. Whole-meeting end disconnects participants (2026-12-23
    //     decision): they are told it ended, the transport is
    //     actually closed, late operations cannot change the kept
    //     annotations, and the participant page keeps its still
    //     image/annotations with a new-code-required display.
    const genBeforeStop = await gen();
    const annIdsBeforeStop = (await bgAnns()).map(a => a.id).sort();
    await fakeClear('F2');
    await bg({ type: 'end-session' });
    await sleep(700);
    const p1Ended = await pState(p1);
    check('participants see meeting ended',
      p1Ended.sessionStatus === 'ended' && !p1Ended.sharing);
    check('ended participant keeps annotations for export',
      p1Ended.objects.length === annIdsBeforeStop.length,
      JSON.stringify(p1Ended.objects.map(o => o.id)));
    const endedUi = await p1.evaluate(() => ({
      banner: document.getElementById('session-banner').textContent,
      connectStatus: document.getElementById('connect-status')
        .textContent,
      codeBoxes: [...document.querySelectorAll('.join-code-box')]
        .map((input) => ({ value: input.value,
          disabled: input.disabled })),
      rejoinVisible:
        !document.getElementById('rejoin-local-button').hidden,
    }));
    check('ended display requires a new join code, inputs usable',
      endedUi.banner.includes('ホストがセッションを終了しました') &&
      endedUi.banner.includes('再参加には新しい招待コードが必要') &&
      endedUi.connectStatus.includes('新しい招待コード') &&
      endedUi.codeBoxes.every((box) => box.value === '' &&
        !box.disabled),
      JSON.stringify(endedUi));
    check('whole-meeting end disconnects fake participant transport',
      (await fakeMsgs('F2', 'sharing-ended')).length >= 1 &&
      (await fakeDisconnected('F2')));
    st = await bgState();
    check('roster records meeting-ended disconnect, acceptance closed',
      (await rosterOf(F2.ownerId)).status === 'meeting-ended' &&
      (await rosterOf('p-real-1')).status === 'meeting-ended' &&
      st.joinAcceptance.open === false &&
      st.presenceEvents.some((ev) =>
        ev.ownerId === F2.ownerId && ev.kind === 'meeting-ended'),
      JSON.stringify(st.participants));
    // Late operations on the disconnected transports must not land.
    try {
      await fakeSend('F2', {
        type: 'object-upsert',
        object: await makeObj('o-after-stop', F2, 0.1, 0.1),
      });
      await fakeSend('F2', { type: 'object-delete', id: 'o-after-clear' });
      await fakeSend('F1', {
        type: 'object-resolve', id: 'o-imported', resolved: false,
      });
    } catch (e) { /* disconnected port: sending itself may throw */ }
    await sleep(600);
    anns = await bgAnns();
    check('late upsert/delete/resolve after end do not land',
      anns.map(a => a.id).sort().join(',') ===
        annIdsBeforeStop.join(',') &&
      anns.some(a => a.id === 'o-imported' && a.resolved),
      JSON.stringify(anns.map(a => a.id)));
    // Defensive guard: a stale sharing=true state injected into the
    // ended participant page must not revive it.
    await p1.evaluate(() => window.MPParticipant._handleMessage({
      type: 'state',
      state: {
        sharing: true, phase: 'sharing', meetingEpoch: 999,
        pages: [], participants: [], presenceEvents: [],
        joinAcceptance: { open: true, code: '123456' },
      },
    }));
    await sleep(300);
    check('stale sharing=true state does not revive ended participant',
      (await pState(p1)).sessionStatus === 'ended' &&
      (await pState(p1)).objects.length === annIdsBeforeStop.length);

    // 22. Next meeting starts clean and former participants do NOT
    //     auto-revive; explicit rejoin (new connection, as a fresh
    //     join code / manual exchange produces) works, and a stale
    //     upsert from the previous meeting is still rejected.
    res = await startSharing(urlA);
    check('sharing restarted', res && res.ok, JSON.stringify(res));
    await sleep(800);
    check('new meeting starts with no annotations',
      (await bgAnns()).length === 0);
    const p1AfterRestart = await pState(p1);
    check('former participant does not auto-revive into next meeting',
      p1AfterRestart.sessionStatus === 'ended' &&
      !p1AfterRestart.sharing &&
      p1AfterRestart.objects.length === annIdsBeforeStop.length,
      JSON.stringify(p1AfterRestart.sessionStatus));
    check('former fake participant stays disconnected',
      (await fakeDisconnected('F2')) &&
      !(await rosterOf(F2.ownerId)) ||
      (await rosterOf(F2.ownerId)).status !== 'connected');
    // Explicit rejoin: real page via its rejoin button (same-Chrome
    // explicit path), fake via a brand-new port (what a fresh code
    // produces on the protocol level).
    await p1.evaluate(() =>
      document.getElementById('rejoin-local-button').click());
    await waitFor('p1 gate after explicit rejoin', () => p1.evaluate(() =>
      !document.getElementById('name-gate').hidden &&
      !document.getElementById('name-gate-button').disabled));
    await p1.evaluate(() => {
      document.getElementById('name-gate-input').value = '実参加者1';
      document.getElementById('name-gate-button').click();
    });
    await waitFor('p1 active after explicit rejoin', async () => {
      const s2 = await pState(p1);
      return s2.sessionStatus === 'active' && s2.sharing &&
        s2.objects.length === 0;
    });
    check('explicit rejoin enters the new meeting clean', true);
    await fakeJoin('F2', F2);
    const staleMeetingObj = await makeObj('o-stale-meeting', F2, 0.1, 0.1);
    staleMeetingObj.generation = genBeforeStop;
    await fakeClear('F2');
    await fakeSend('F2', {
      type: 'object-upsert', object: staleMeetingObj,
    });
    await sleep(500);
    check('stale upsert from previous meeting rejected after rejoin',
      (await bgAnns()).length === 0 &&
      (await fakeMsgs('F2', 'object-rejected'))
        .some(m => m.id === 'o-stale-meeting'));
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-new-meeting', F2, 0.3, 0.3),
    });
    await waitFor('new meeting annotation', async () =>
      (await bgAnns()).some(a => a.id === 'o-new-meeting'));
    await waitFor('p1 in new meeting with annotation', async () => {
      const s2 = await pState(p1);
      return s2.sharing && s2.objects.some(o => o.id === 'o-new-meeting');
    });
    check('rejoined participants annotate in the new meeting', true);
    check('old participants absent from clean-start roster',
      !(await rosterOf('p-real-2')) &&
      !(await rosterOf(F1.ownerId)),
      JSON.stringify((await bgState()).participants));

    // 23. Out-of-order delivery at a participant page (a screenshot
    //     delayed by host-side shrinking can arrive after newer
    //     annotation messages): stale upsert, stale rects and an old
    //     frame must not move the annotation back.
    anns = await bgAnns();
    const liveObj = anns.find(a => a.id === 'o-new-meeting');
    const liveRev = liveObj.rev || 0;
    await waitFor('p1 has live object', async () =>
      (await pState(p1)).objects.some(o => o.id === 'o-new-meeting'));
    const inject = (msg) => p1.evaluate(
      (m) => window.MPParticipant._handleMessage(m), msg);
    await inject({
      type: 'object-upsert',
      object: { ...liveObj, x: 0.99, rev: liveRev - 1 },
    });
    await sleep(200);
    let p1Obj = (await pState(p1)).objects
      .find(o => o.id === 'o-new-meeting');
    check('stale upsert (older revision) ignored by participant',
      !!p1Obj && p1Obj.x === liveObj.x, JSON.stringify(p1Obj));
    const viewingPageId = (await pState(p1)).viewingPageId;
    const tinyGif = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    await inject({
      type: 'screenshot', pageId: viewingPageId, dataUrl: tinyGif,
      frameSeq: 999999,
      rects: {
        'o-new-meeting': {
          x: 0.99, y: 0.99, w: 0.1, h: 0.1, rev: liveRev - 1,
        },
      },
    });
    await sleep(200);
    p1Obj = (await pState(p1)).objects
      .find(o => o.id === 'o-new-meeting');
    check('stale screenshot rects do not move annotation back',
      !!p1Obj && p1Obj.x === liveObj.x, JSON.stringify(p1Obj));
    await inject({
      type: 'screenshot', pageId: viewingPageId, dataUrl: tinyGif,
      frameSeq: 1,
      rects: {
        'o-new-meeting': {
          x: 0.5, y: 0.5, w: 0.1, h: 0.1, rev: liveRev,
        },
      },
    });
    await sleep(200);
    p1Obj = (await pState(p1)).objects
      .find(o => o.id === 'o-new-meeting');
    check('old frame (lower frameSeq) ignored by participant',
      !!p1Obj && p1Obj.x === liveObj.x, JSON.stringify(p1Obj));
    await inject({
      type: 'screenshot', pageId: viewingPageId, dataUrl: tinyGif,
      frameSeq: 1000000,
      rects: {
        'o-new-meeting': {
          x: 0.5, y: 0.5, w: 0.1, h: 0.1, rev: liveRev,
        },
      },
    });
    await sleep(200);
    p1Obj = (await pState(p1)).objects
      .find(o => o.id === 'o-new-meeting');
    check('current frame rects still apply (scroll following)',
      !!p1Obj && p1Obj.x === 0.5, JSON.stringify(p1Obj));

    // 24. Host display judgement reaches participants: while the
    //     host displays the shared tab there is no
    //     「ホストは共有タブを表示していません」; moving to another
    //     tab shows it; coming back clears it (2026-12-23 report:
    //     the notice stayed while the shared tab was displayed).
    const followText = () => p1.evaluate(() =>
      document.getElementById('follow-status').textContent);
    await targetA.bringToFront();
    await waitFor('presenting clears not-displaying notice', async () =>
      (await pState(p1)).hostDisplayStatus === 'presenting' &&
      !(await followText()).includes('表示していません'));
    check('shared tab displayed: no not-displaying notice', true);
    await host.bringToFront();
    await waitFor('other tab shows not-displaying notice', async () =>
      (await followText()).includes('表示していません'));
    check('other tab displayed: not-displaying notice shows', true);
    await targetA.bringToFront();
    await waitFor('returning clears not-displaying notice', async () =>
      (await pState(p1)).hostDisplayStatus === 'presenting' &&
      !(await followText()).includes('表示していません'));
    check('back on shared tab: notice clears again', true);
    // Static page: identical frames are not re-sent (measured
    // 86/min -> ~4/min, 2026-12-23); capture keeps judging so a
    // scroll is picked up at the usual cadence.
    const statsBefore = (await bgState()).captureStats;
    await sleep(2800);
    const statsAfter = (await bgState()).captureStats;
    check('unchanged frames skipped while static',
      statsAfter.skippedUnchanged > statsBefore.skippedUnchanged &&
      statsAfter.sent - statsBefore.sent <= 1,
      JSON.stringify({
        skipped: statsAfter.skippedUnchanged -
          statsBefore.skippedUnchanged,
        sent: statsAfter.sent - statsBefore.sent,
      }));

    // 24b. Follow button state table (real device 2026-12-23:
    //      enabled while host and participant showed the same
    //      page) and page-tab shape (tabs stretched, badges pushed
    //      to the far right).
    const followBtn = () => p1.evaluate(() => {
      const b = document.getElementById('follow-button');
      return { disabled: b.disabled, title: b.title,
        text: b.textContent.trim() };
    });
    await targetA.bringToFront();
    await waitFor('same page follow disabled', async () =>
      (await followBtn()).disabled);
    let fb = await followBtn();
    check('same page as host: follow disabled with reason',
      fb.disabled && fb.title.includes('同じページ'), JSON.stringify(fb));
    const tabMetrics = await p1.evaluate(() =>
      Array.from(document.querySelectorAll('#page-list .page-tab'))
        .map((t) => {
          const r = t.getBoundingClientRect();
          const bar = document.getElementById('page-bar')
            .getBoundingClientRect();
          return { w: r.width, h: r.height,
            bottomGap: bar.bottom - r.bottom,
            text: t.textContent.trim() };
        }));
    check('page tabs content-sized, fixed height, flush bottom',
      tabMetrics.length > 0 && tabMetrics.every((t) =>
        t.h === 44 && t.w < 300 && Math.abs(t.bottomGap) < 1),
      JSON.stringify(tabMetrics));
    if (process.env.GB_SCREENSHOT) {
      await p1.screenshot({ path: process.env.GB_SCREENSHOT });
    }
    // Host presents another shared page; pinning the first page
    // makes the button enabled, clicking it follows again.
    res = await startSharing(urlB);
    check('second page sharing for follow table', res && res.ok,
      JSON.stringify(res));
    await targetB.bringToFront();
    await waitFor('participant follows to page B', async () => {
      const s = await pState(p1);
      return s.effectiveHostPageId &&
        s.viewingPageId === s.effectiveHostPageId &&
        s.pages.length >= 2;
    });
    fb = await followBtn();
    check('following page B: follow disabled again', fb.disabled,
      JSON.stringify(fb));
    await p1.evaluate(() => {
      const tabs = document.querySelectorAll('#page-list .page-tab');
      tabs[0].click(); // pin the first page
    });
    await sleep(300);
    fb = await followBtn();
    check('host on other shared page: follow enabled', !fb.disabled,
      JSON.stringify(fb));
    await p1.evaluate(() =>
      document.getElementById('follow-button').click());
    await sleep(300);
    fb = await followBtn();
    check('after clicking follow: same page, disabled', fb.disabled,
      JSON.stringify(fb));
    // Host on an unshared page/tab: disabled with reason.
    await host.bringToFront();
    await waitFor('unshared disables follow', async () =>
      (await followBtn()).disabled &&
      (await followText()).includes('表示していません'));
    fb = await followBtn();
    check('host not presenting shared page: follow disabled',
      fb.disabled && fb.title.includes('追従できません'),
      JSON.stringify(fb));
    await targetB.bringToFront(); await sleep(600);

    // 25. Rapid annotate + delete, then service-worker restart: the
    //     restored leftover reflects the final state, not an older
    //     snapshot write landing late.
    await fakeSend('F2', {
      type: 'object-upsert',
      object: await makeObj('o-ephemeral', F2, 0.6, 0.6),
    });
    await waitFor('ephemeral stored', async () =>
      (await bgAnns()).some(a => a.id === 'o-ephemeral'));
    await fakeSend('F2', { type: 'object-delete', id: 'o-ephemeral' });
    await waitFor('ephemeral deleted', async () =>
      !(await bgAnns()).some(a => a.id === 'o-ephemeral'));
    await sleep(900); // let the debounced snapshot persist
    await bg({ type: 'end-session' });
    await sleep(600);
    let workerStopped = false;
    for (const t of browser.targets()) {
      if (t.type() === 'service_worker' && t.url().includes(extId)) {
        const worker = await t.worker().catch(() => null);
        if (worker) {
          await worker.close().catch(() => {});
          workerStopped = true;
        }
      }
    }
    await sleep(1200);
    st = await bgState().catch(() => null);
    anns = await bgAnns().catch(() => []);
    check('worker restart restores final annotations only',
      workerStopped && !!st && st.sharing === false &&
      anns.some(a => a.id === 'o-new-meeting') &&
      !anns.some(a => a.id === 'o-ephemeral'),
      JSON.stringify({
        workerStopped, sharing: st && st.sharing,
        ids: anns.map(a => a.id),
      }));
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('failures:', failures.join(' / '));
    process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
