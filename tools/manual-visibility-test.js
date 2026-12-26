// The hand-off path is a fallback: hidden in normal use, revealed
// only when the normal route fails. These static checks pin that
// contract so the fallback does not creep back into the normal
// screen. The hand-off exchange itself is covered by archive-e2e.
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

const participantHtml = read('src/participant/participant.html');
const participantJs = read('src/participant/participant.js');
const hostHtml = read('src/host/host.html');
const hostJs = read('src/host/host.js');

check('participant hand-off panel starts hidden',
  /<details id="manual-connect-panel" hidden>/.test(participantHtml));
check('host hand-off section starts hidden',
  /<section id="manual-section" hidden>/.test(hostHtml));
check('participant reveals hand-off on endpoint unreachable',
  /endpoint_unreachable'\) \{\s*revealManualConnectPanel\(\);/
    .test(participantJs));
check('participant reveals hand-off on auth error',
  /revealManualConnectPanel\(\);\s*closePusherClient\(\);/
    .test(participantJs));
check('host reveals hand-off on acceptance failure',
  (hostJs.match(/revealManualSection\(\);/g) || []).length >= 3);
check('error text points at the revealed panel',
  participantJs.includes('下に表示した「手渡し（予備）」') &&
  hostJs.includes('下に表示した「予備（手渡し）」'));
check('participant file download stays inside the collapsed guide',
  hostHtml.indexOf('id="participant-guide"') <
    hostHtml.indexOf('id="download-participant-button"') &&
  hostHtml.includes('参加者ページは公開URLが正です'));

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
