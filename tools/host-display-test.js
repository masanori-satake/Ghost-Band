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
check('window rows can ellipsize inside the frame', () => {
  const css = fs.readFileSync(path.join(root, 'src/host/host.css'), 'utf8');
  assert.ok(/\.window-head \{[^}]*min-width: 0/.test(css));
  assert.ok(/\.window-head \.window-name \{[^}]*text-overflow: ellipsis/
    .test(css));
  assert.ok(/\.tab-text[^{]*\{[^}]*min-width: 0/.test(css));
});

check('session screen layout v13 structure', () => {
  const html = fs.readFileSync(path.join(root, 'src/host/host.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/host/host.css'), 'utf8');
  // Start/end are a same-size pair at the frame top corners.
  assert.strictEqual((html.match(/pair-button/g) || []).length, 2);
  assert.ok(html.includes('終了すると参加者は切断され'));
  // Countdown chip + auto-replace note beside the invite code.
  assert.ok(html.includes('id="join-code-countdown"'));
  assert.ok(/\.window-list \{[^}]*flex: 1 1 auto[^}]*min-height: 216px[^}]*max-height: 640px[^}]*overflow-y: auto/
    .test(css), 'window list fills spare frame height, inner scroll');
  // Shortcut help lives in the bottom details fold, not the share
  // frame, so the window list gets the frame's full height.
  const shareFrame = html.slice(
    html.indexOf('id="shared-tabs-section"'),
    html.indexOf('class="right-col"'));
  assert.ok(!shareFrame.includes('他の開始方法'));
  const bottomFold = html.slice(
    html.indexOf('id="bottom-fold"'),
    html.indexOf('id="peer-list"'));
  assert.ok(bottomFold.includes('ショートカットと他の開始方法'),
    'shortcut help inside the bottom details fold');
  assert.ok(/@media \(max-width: 980px\)/.test(css),
    'single column at narrow width');
  // Settings is a drawer; details/hand-off fold at the bottom.
  assert.ok(html.includes('id="settings-panel"'));
  assert.ok(html.includes('id="bottom-fold"'));
  assert.ok(html.indexOf('id="bottom-fold"') <
    html.indexOf('id="close-acceptance-button"'));
  assert.ok(html.includes('残っている注釈を破棄する'));
  // Stop-all sits at the share frame's top right (host note
  // 2026-12-27, moved from the mockup's bottom right).
  const shareHead = html.slice(
    html.indexOf('class="frame-head share-head"'),
    html.indexOf('id="shareable-tabs-empty"'));
  assert.ok(shareHead.includes('id="stop-all-sharing-button"'));
  // Right column: participants -> annotations -> save -> resume,
  // with no 保存・再開 outer box; the resolved checkbox sits in
  // the annotation heading row.
  assert.ok(!html.includes('id="archive-section"'));
  assert.ok(html.indexOf('id="presence-section"') <
    html.indexOf('id="annotation-section"'));
  assert.ok(html.indexOf('id="annotation-section"') <
    html.indexOf('id="archive-save-box"'));
  assert.ok(html.indexOf('id="archive-save-box"') <
    html.indexOf('id="archive-resume-box"'));
  const annotationHead = html.slice(
    html.indexOf('class="annotation-head"'),
    html.indexOf('id="annotation-list"'));
  assert.ok(annotationHead.includes('id="annotation-list-title"'));
  assert.ok(annotationHead.includes('id="show-resolved-checkbox"'));
  // Save/resume explanations are split per box, and the dynamic
  // save-state note lives inside the save info panel.
  assert.ok(html.includes('data-info-toggle="archive-save-info"'));
  assert.ok(html.includes('data-info-toggle="archive-resume-info"'));
  const saveInfo = html.slice(
    html.indexOf('id="archive-save-info"'),
    html.indexOf('id="save-archive-button"'));
  assert.ok(saveInfo.includes('id="archive-save-note"'));
  assert.ok(html.includes('id="annotation-list-title"'));
  // One unified window list: no separate shared/shareable lists.
  assert.ok(!html.includes('id="shared-tab-list"'));
  assert.ok(!html.includes('id="inactive-tab-list"'));
});

console.log(passed + ' passed, 0 failed');
