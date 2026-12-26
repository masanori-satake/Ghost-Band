// Unit tests for host-display.js (presenting-page selection and
// the follow-button state table) plus static regressions for the
// host page (duplicate stop-all button, window-row overflow),
// all from the 2026-12-26 real-device report.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { selectPresentingPageId, followButtonState } =
  require('../src/lib/host-display.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

const cand = (pageId, windowId, windowState, active) => ({
  pageId, windowId, windowState: windowState || 'normal',
  active: active !== false,
});

check('focused window shared page wins', () => {
  assert.strictEqual(selectPresentingPageId(
    [cand('a', 1), cand('b', 2)],
    { focusedWindowId: 2, currentPageId: 'a' }), 'b');
});
check('unfocused shared window still presents (sticky)', () => {
  // Reception page / participant window focused: no candidate in
  // the focused window, the presented page must not flap away.
  assert.strictEqual(selectPresentingPageId(
    [cand('a', 1), cand('b', 2)],
    { focusedWindowId: 99, currentPageId: 'b' }), 'b');
});
check('no focus at all still presents', () => {
  assert.strictEqual(selectPresentingPageId(
    [cand('a', 1)], { focusedWindowId: -1, currentPageId: null }),
  'a');
});
check('minimized window does not present', () => {
  assert.strictEqual(selectPresentingPageId(
    [cand('a', 1, 'minimized')],
    { focusedWindowId: 1, currentPageId: 'a' }), null);
});
check('inactive tab does not present', () => {
  assert.strictEqual(selectPresentingPageId(
    [cand('a', 1, 'normal', false)],
    { focusedWindowId: 1, currentPageId: null }), null);
});
check('deterministic first candidate without focus/current', () => {
  assert.strictEqual(selectPresentingPageId(
    [cand('b', 2), cand('a', 1)],
    { focusedWindowId: -1, currentPageId: null }), 'a');
});
check('empty candidates present nothing', () => {
  assert.strictEqual(selectPresentingPageId([], {}), null);
  assert.strictEqual(selectPresentingPageId(null, null), null);
});

check('follow: presenting same page disabled', () => {
  const s = followButtonState({ sharing: true, presenting: true,
    sameAsHost: true, followMode: true, hostDisplayStatus: 'presenting' });
  assert.strictEqual(s.disabled, true);
  assert.strictEqual(s.label, 'ホストに追従中');
  assert.strictEqual(s.statusText, '');
});
check('follow: presenting other page enabled', () => {
  const s = followButtonState({ sharing: true, presenting: true,
    sameAsHost: false, followMode: false,
    hostDisplayStatus: 'presenting' });
  assert.strictEqual(s.disabled, false);
  assert.strictEqual(s.label, 'ホストに追従');
});
check('follow: not presenting shows reason, follower waits', () => {
  const s = followButtonState({ sharing: true, presenting: false,
    sameAsHost: false, followMode: true, hostDisplayStatus: 'none' });
  assert.strictEqual(s.disabled, true);
  assert.strictEqual(s.waiting, true);
  assert.strictEqual(s.label, 'ホストに追従（待機中）');
  assert.strictEqual(s.statusText,
    'ホストは共有タブを表示していません');
});
check('follow: unshared page wording differs', () => {
  const s = followButtonState({ sharing: true, presenting: false,
    sameAsHost: false, followMode: false,
    hostDisplayStatus: 'unshared' });
  assert.strictEqual(s.statusText, 'ホストは別ページ（未共有）');
});
check('follow: ended disables with no status text', () => {
  const s = followButtonState({ sharing: false, presenting: false,
    sameAsHost: false, followMode: true, hostDisplayStatus: 'none' });
  assert.strictEqual(s.disabled, true);
  assert.strictEqual(s.statusText, '');
  assert.strictEqual(s.waiting, false);
});

const root = path.join(__dirname, '..');
check('host page has one stop-all and one end-session button', () => {
  const html = fs.readFileSync(path.join(root, 'src/host/host.html'), 'utf8');
  assert.strictEqual(
    (html.match(/id="stop-all-sharing-button"/g) || []).length, 1);
  assert.strictEqual(
    (html.match(/id="end-session-button"/g) || []).length, 1);
});
check('window summary can ellipsize inside the frame', () => {
  const css = fs.readFileSync(path.join(root, 'src/host/host.css'), 'utf8');
  assert.ok(/\.shareable-window summary \{[^}]*min-width: 0/.test(css));
  assert.ok(/\.shareable-window summary \{[^}]*text-overflow: ellipsis/
    .test(css) || css.includes('text-overflow: ellipsis'));
});

console.log(passed + ' passed, 0 failed');
