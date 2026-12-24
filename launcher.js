// Ghost-Band floating launcher.
//
// A PWA window (Loop installed as an app, for example) has no
// toolbar, so the extension popup cannot be reached from inside it.
// This button therefore appears in an app/standalone window, and
// also in a normal tab: on the real device Loop opened as a normal
// Chrome tab showed the button and sharing started from it, but
// after stopping it never came back because the refresh then
// judged the window a normal tab and hid it (2026-12-22). Showing
// it in both keeps start and stop symmetric.
//
// Position: right edge, above Replace-Solo's in-page button
// (right:16px, bottom:88px), so the two stack in one column without
// overlapping. The sharing indicator/stop button is top-right and
// the viewer chips top-left, so neither collides either. Dragging
// the button vertically moves it (for pages whose own controls sit
// on the right edge, Loop included); the position is saved.
(function () {
  'use strict';
  if (window.__meetingPointerLauncher) return;
  window.__meetingPointerLauncher = true;

  const DEFAULT_BOTTOM = 152; // above Replace-Solo (bottom:88px)
  let bottom = DEFAULT_BOTTOM;
  let hostEl = null;
  let button = null;
  let suppressClick = false;
  // Last known desired visibility, so the button can heal itself if
  // an SPA page (Loop) wipes unknown DOM nodes while re-rendering.
  let shouldShow = false;
  let refreshSeq = 0;
  let healTimer = null;

  function isAppWindow() {
    return window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches;
  }

  function clampBottom(value) {
    const max = Math.max(16, window.innerHeight - 80);
    return Math.min(max, Math.max(16, Math.round(value)));
  }

  function applyPosition() {
    if (button) button.style.bottom = clampBottom(bottom) + 'px';
  }

  function ensureButton() {
    if (hostEl && hostEl.isConnected) return;
    hostEl = document.createElement('div');
    hostEl.id = 'meeting-pointer-launcher-host';
    hostEl.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483001;';
    const shadow = hostEl.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = [
      '.mp-launcher{position:fixed;right:16px;bottom:' + DEFAULT_BOTTOM + 'px;',
      'display:inline-flex;align-items:center;gap:6px;',
      'min-height:44px;padding:10px 16px;border:none;border-radius:999px;',
      'background:#4f378b;color:#fff;font-size:13px;font-weight:600;',
      'font-family:"Segoe UI","Hiragino Kaku Gothic ProN","Yu Gothic UI",sans-serif;',
      'box-shadow:0 4px 12px rgba(0,0,0,.35);cursor:pointer;',
      'touch-action:none;user-select:none;}',
      '.mp-launcher:hover{background:#6750a4;}',
      '.mp-launcher .material-symbol{width:18px;height:18px;flex:none;}',
    ].join('');
    button = document.createElement('button');
    button.className = 'mp-launcher';
    button.title =
      'Ghost-Band: このページの共有を開始します（Alt+Shift+M）\n' +
      '上下にドラッグすると位置を変えられます';
    button.innerHTML =
      (window.MPIcons ? window.MPIcons.svg('screenShare') : '') +
      '<span>Ghost-Band</span>';
    button.addEventListener('click', async () => {
      if (suppressClick) return;
      button.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'toggle-sharing-current',
        });
        if (res && res.ok && res.sharing) {
          // The sharing overlay (top-right) takes over from here.
          shouldShow = false;
          removeButton();
          return;
        }
        button.title = '共有を開始できませんでした: ' +
          ((res && res.error) || '不明');
      } catch (e) {
        button.title = '共有を開始できませんでした: ' +
          (e && e.message || e);
      }
      button.disabled = false;
    });
    // Vertical drag to move along the right edge; saved on release.
    button.addEventListener('pointerdown', (e) => {
      const startY = e.clientY;
      const startBottom = bottom;
      let moved = false;
      const onMove = (ev) => {
        const dy = startY - ev.clientY;
        if (Math.abs(dy) > 4) moved = true;
        if (moved) {
          bottom = clampBottom(startBottom + dy);
          applyPosition();
        }
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        if (moved) {
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 0);
          chrome.runtime.sendMessage({
            type: 'save-launcher-bottom', bottom,
          }).catch(() => {});
        }
      };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
    });
    shadow.append(style, button);
    document.documentElement.appendChild(hostEl);
    applyPosition();
  }

  function removeButton() {
    if (hostEl) hostEl.remove();
    hostEl = null;
    button = null;
  }

  function contextAlive() {
    try { return !!(chrome.runtime && chrome.runtime.id); }
    catch (e) { return false; }
  }
  function teardownOrphan() {
    // Extension reload/update orphans this script; a leftover
    // button would be dead. Remove it and stop healing: the fresh
    // launcher is injected on the next page load.
    shouldShow = false;
    removeButton();
    observer.disconnect();
    window.__meetingPointerLauncher = false;
  }

  async function refresh() {
    if (!contextAlive()) { teardownOrphan(); return; }
    const seq = ++refreshSeq;
    let state = null;
    try {
      state = await chrome.runtime.sendMessage({
        type: 'launcher-state',
        appWindow: isAppWindow(),
      });
    } catch (e) {
      if (!contextAlive()) teardownOrphan();
      return;
    }
    // A slower earlier refresh must not undo a newer one (start and
    // stop refreshes can cross in flight).
    if (seq !== refreshSeq) return;
    if (!state || !state.ok) return;
    if (typeof state.bottom === 'number') bottom = state.bottom;
    shouldShow = !!(state.show && !state.shared);
    if (shouldShow) {
      ensureButton();
      applyPosition();
    } else {
      removeButton();
    }
  }

  // SPA pages can remove foreign DOM nodes when they re-render.
  // If the button should be visible but its host element is gone,
  // put it back (debounced; our own removeButton sets shouldShow
  // false first via refresh, so this never fights sharing).
  function scheduleHeal() {
    if (!shouldShow || healTimer != null) return;
    if (hostEl && hostEl.isConnected) return;
    healTimer = setTimeout(() => {
      healTimer = null;
      if (shouldShow && !(hostEl && hostEl.isConnected)) {
        hostEl = null;
        button = null;
        ensureButton();
        applyPosition();
      }
    }, 300);
  }
  const observer = new MutationObserver(() => {
    if (!contextAlive()) { teardownOrphan(); return; }
    scheduleHeal();
  });
  observer.observe(document.documentElement, { childList: true });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'launcher-refresh') refresh();
  });
  setInterval(() => {
    if (!contextAlive()) teardownOrphan();
  }, 5000);
  window.addEventListener('resize', applyPosition);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  refresh();
})();
