// Ghost-Band - host display judgement and follow-button state.
//
// Which shared page counts as "the host is displaying it", and what
// the participant's 「ホストに追従」 button should look like, are
// pure decisions over plain data. Keeping them here (instead of
// inline in the service worker / participant page) lets unit tests
// pin the whole state table, including the multi-window cases that
// only show up on a real device.
//
// Display judgement (revised 2026-12-26, real-device report): a
// shared page is being presented while it is the active tab of a
// non-minimized window. Window focus is NOT required. The host
// routinely looks at the reception page or another window while the
// shared tab stays visible on a second monitor, and a participant
// testing in the same Chrome focuses the participant window; under
// the old focus-required rule both made participants see
// 「ホストは共有タブを表示していません」 with capture paused and
// the follow button disabled, even though the shared tab was on
// screen the whole time. Minimized windows still do not count:
// captureVisibleTab would return a stale frame for them.
//
// When several windows each show a shared page, the focused
// window's page wins (that is where the host just moved); otherwise
// the page presented until now stays (sticky), so operating the
// reception page does not make the presented page flap between
// windows.
(function (global) {
  'use strict';

  // candidates: [{ pageId, windowId, windowState, active }] for
  // explicitly shared pages whose tab still shows them. Only
  // active tabs in non-minimized windows can be presented.
  // Returns the pageId to present, or null.
  function selectPresentingPageId(candidates, options) {
    const opts = options || {};
    const usable = (candidates || []).filter((c) => c && c.pageId &&
      c.active && c.windowState !== 'minimized');
    if (!usable.length) return null;
    if (opts.focusedWindowId != null && opts.focusedWindowId !== -1) {
      const focused = usable.find(
        (c) => c.windowId === opts.focusedWindowId);
      if (focused) return focused.pageId;
    }
    if (opts.currentPageId) {
      const sticky = usable.find(
        (c) => c.pageId === opts.currentPageId);
      if (sticky) return sticky.pageId;
    }
    const sorted = usable.slice().sort((a, b) =>
      (a.windowId - b.windowId) || String(a.pageId)
        .localeCompare(String(b.pageId)));
    return sorted[0].pageId;
  }

  // Follow-button state table. Inputs describe the participant's
  // situation; the result is everything renderPageBar needs.
  //   presenting + same page      -> disabled (already there)
  //   presenting + different page -> enabled (jump + follow)
  //   not presenting, sharing     -> disabled, reason as status text;
  //                                  a follower waits and resumes
  //                                  automatically
  //   not sharing (ended / left)  -> disabled, no status text
  function followButtonState(input) {
    const sharing = !!(input && input.sharing);
    const presenting = sharing && !!(input && input.presenting);
    const sameAsHost = presenting && !!(input && input.sameAsHost);
    const followMode = !!(input && input.followMode);
    const unshared = sharing && !presenting &&
      input.hostDisplayStatus === 'unshared';
    return {
      disabled: !presenting || sameAsHost,
      active: presenting && (followMode || sameAsHost),
      waiting: followMode && !presenting && sharing,
      label: presenting
        ? (followMode ? 'ホストに追従中'
          : sameAsHost ? 'ホストと同じページ' : 'ホストに追従')
        : (followMode && sharing
          ? 'ホストに追従（待機中）' : 'ホストに追従'),
      statusText: presenting ? ''
        : sharing
          ? (unshared
            ? 'ホストは別ページ（未共有）'
            : 'ホストは共有タブを表示していません')
          : '',
    };
  }

  const api = { selectPresentingPageId, followButtonState };
  global.MPHostDisplay = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
