// Regression checks for the 2026-12-26 join failures:
// - a second tab in the same browser profile (same participantId)
//   joining while the first is connected was silently dropped by
//   the host, so it retried for two minutes and blamed code expiry;
// - join replies were encrypted under an existing peer's old code
//   instead of the code the request decrypted under;
// - host presence under every issued code counted as decrypt
//   failures for joiners holding only the current code;
// - concurrent open/reissue could create a second meeting or leave
//   the screen showing a code the endpoint had replaced;
// - offer creation failing (no ICE candidates) was reported as a
//   wrong join code.
// Static checks in the style of manual-visibility-test.js; the
// endpoint side is covered by auth-worker/test/client-e2e.test.js.
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log('ok - ' + name);
  } else {
    failed++;
    console.log('FAIL - ' + name + (detail ? ' :: ' + detail : ''));
  }
}

const hostJs = read('src/host/host.js');
const participantJs = read('src/participant/participant.js');
const participantHtml = read('src/participant/participant.html');
const participantCss = read('src/participant/participant.css');
const webrtcJs = read('src/lib/webrtc.js');
const shapesJs = read('src/lib/shapes.js');

check('host rejects a same-browser second join explicitly',
  hostJs.includes("reason: 'already-joined'") &&
  shapesJs.includes("'already-joined':") &&
  participantJs.includes('MPShapes.JOIN_REJECT_TEXT'));
check('already-joined text says what to do',
  shapesJs.includes('別のブラウザやプロファイルから'));
check('join replies encrypt under the matched code',
  (hostJs.match(/\}, matchedCode\);/g) || []).length >= 3 &&
  hostJs.includes('async function sendSignal(payload, explicitCode)'));
check('presence is sent under the current code only',
  /client\.send\(\s*\{ kind: 'host-presence' \}, acceptance\.code\)/
    .test(hostJs) &&
  !hostJs.includes('codes.map((code)'));
check('opening acceptance is guarded against concurrency',
  hostJs.includes('if (openingAcceptance) return openingAcceptance;') &&
  hostJs.includes('async function openAcceptanceOnce()'));
check('reissuing is guarded against concurrency',
  hostJs.includes('if (reissuingCode) return false;') &&
  hostJs.includes('async function reissueCodeOnce(current)'));
check('no-candidate failure is not blamed on the code',
  webrtcJs.includes("error.code = 'no-ice-candidates'") &&
  participantJs.includes("e.code === 'no-ice-candidates'") &&
  participantJs.includes('直接接続の候補を取得できませんでした'));
check('name gate does not wait forever without an assignment',
  participantJs.includes('identityAssignmentKnown = true;\n' +
    '              renderNameGate();'));

check('connection status sits in the top toolbar',
  participantHtml.indexOf('id="status-text"') <
    participantHtml.indexOf('id="connect-status"') &&
  participantHtml.indexOf('id="connect-status"') <
    participantHtml.indexOf('id="connect-panel"'));
check('connect panel disappears while connected',
  participantJs.includes('connectPanel.hidden = true;') &&
  participantJs.includes('connectPanel.hidden = false;'));
check('usage help floats over the stage, hidden by default',
  participantHtml.includes('id="hint-button"') &&
  /<section id="hint" hidden/.test(participantHtml) &&
  participantHtml.indexOf('id="hint"') <
    participantHtml.indexOf('</main>') &&
  /#hint \{\s*position: absolute;/.test(participantCss) &&
  /#hint-button \{\s*position: absolute;/.test(participantCss));
check('usage help has an obvious way to close',
  participantHtml.includes('id="hint-close-button"') &&
  participantJs.includes("e.key === 'Escape'"));

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
