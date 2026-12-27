// Static checks for the floating-button flow (host decision
// 2026-12-27): session start -> share this tab -> invite panel,
// no automatic clipboard copy, and no sharing when the session
// cannot start. The live sequence needs the real extension, so
// these pin the wiring and ordering in the sources.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

const launcher = read('src/content/launcher.js');
const background = read('src/background/background.js');
const content = read('src/content/content.js');
const hostHtml = read('src/host/host.html');
const hostJs = read('src/host/host.js');

check('launcher sends launcher-start, not the sharing toggle', () => {
  assert.ok(launcher.includes("type: 'launcher-start'"));
  assert.ok(!launcher.includes("type: 'toggle-sharing-current'"));
});

check('background routes launcher-start to launcherStart', () => {
  assert.ok(background.includes("msg.type === 'launcher-start'"));
  assert.ok(background.includes('await launcherStartOnce(sender && sender.tab)'));
  assert.ok(background.includes('launcherStartsInFlight'),
    'concurrent presses join one start');
});

check('session starts before sharing; failure shares nothing', () => {
  const fn = background.slice(background.indexOf('async function launcherStart'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const requestAt = body.indexOf('await requestInviteLink(tab.id)');
  const shareAt = body.indexOf('await addSharedTab(tab.id)', requestAt);
  assert.ok(requestAt >= 0 && shareAt > requestAt,
    'invite link (session start) must precede sharing');
  const failure = body.slice(body.indexOf('if (!invite.link)'), shareAt);
  assert.ok(failure.includes('共有は開始していません'));
  assert.ok(!failure.includes('addSharedTab'));
  // The panel is shown on the shared page after sharing starts,
  // held until the overlay port registers if needed.
  const panelAt = body.indexOf("type: 'invite-link-result'", shareAt);
  assert.ok(panelAt > shareAt);
  assert.ok(body.includes('pendingInvitePanels.set(tab.id, panelMsg)'));
  // A page change during the wait must not be shared.
  assert.ok(body.includes('current.url !== startUrl'));
});

check('running session: press only adds sharing', () => {
  const fn = background.slice(background.indexOf('async function launcherStart'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const running = body.slice(body.indexOf('if (sessionRunning)'),
    body.indexOf('await requestInviteLink'));
  assert.ok(running.includes('await addSharedTab(tab.id)'));
  assert.ok(!running.includes('requestInviteLink'));
  assert.ok(running.includes('sessionStarted: false'));
});

check('invite panel never copies automatically', () => {
  const fn = content.slice(content.indexOf('async function showInvitePanel'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  assert.ok(!body.includes('copyText'),
    'showing the panel must not touch the clipboard');
  assert.ok(body.includes('「コピー」を押して'));
  // The explicit copy button still copies.
  assert.ok(content.includes('MPShapes.copyText(inviteLinkInput.value)'));
});

check('session screen: session frame wraps sharing, no step numbers', () => {
  assert.ok(hostHtml.indexOf('class="session-frame"') <
    hostHtml.indexOf('id="shared-tabs-section"'));
  assert.ok(hostHtml.indexOf('id="open-acceptance-button"') <
    hostHtml.indexOf('id="end-session-button"'));
  assert.ok(!/<h2>[0-9]\./.test(hostHtml), 'no numbered headings');
  // No next-step band (host decision 2026-12-27: its wording
  // could mislead after inviting/closing/ending).
  assert.ok(!hostHtml.includes('id="next-step"'));
  assert.ok(!hostJs.includes('次にすること'));
});

console.log(`launcher-flow-test: ${passed} passed`);
