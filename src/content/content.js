// Ghost-Band Prototype - host overlay content script.
// Draws participant annotations on top of the shared tab.
// Objects are anchored to the element under their center so they follow
// scroll, resize and zoom.
(function () {
  'use strict';
  if (window.__meetingPointerInjected) return;
  window.__meetingPointerInjected = true;

  const POINTER_HOLD_MS = window.MPShapes.POINTER_HOLD_MS;

  let canvas = null;
  let ctx = null;
  let indicator = null;
  let indicatorLabel = null;
  let stopButton = null;
  let inviteButton = null;
  let overlayButton = null;
  let addPageButton = null;
  let suspended = false; // on a page never explicitly shared
  let invitePanel = null;
  let inviteLinkInput = null;
  let inviteStatus = null;
  let inviteRequestTimer = null;
  let inviteCopyButton = null;
  let inviteAutoCloseTimer = null;
  let stopArmed = false;
  let stopArmTimer = null;
  let sharedTabCount = 1;
  let overlayVisible = true;
  let showResolved = true;
  let annotationsEnabled = true;
  let sharing = true;
  // id -> {obj, anchorEl, relX, relY, relW, relH}
  const anchored = new Map();
  let pointerTrails = []; // {color, name, points:[{x,y,t}] viewport px}
  let rafId = null;
  // Viewer chips on the shared screen: name chips for the participants
  // looking at this tab. A per-person viewport frame was dropped
  // because participants can only see the host's current tab range, so
  // a frame only meant something while they were zoomed in. The chips
  // are small and translucent on the host screen. They intentionally
  // stay visible during screenshot capture: hiding the top bars made
  // them flicker about every 0.7 seconds on the host screen (real
  // device, 2026-12-22). Participants may therefore see the host's
  // viewer panel and sharing indicator baked into the still image;
  // that is accepted to keep the host display steady. The annotation
  // canvas also stays visible: the background worker subtracts a
  // snapshot of it from the captured image instead of hiding it,
  // because hiding it made the annotations themselves flicker.
  let viewerPanel = null;
  let viewerChips = null;
  let viewerToggle = null;
  let showViewers = true;
  let viewingState = []; // [{ownerId, name, color, pageId, followMode}]
  let currentPageId = null; // page in this tab
  let viewportSendTimer = null;
  let lastViewportSentAt = 0;
  let lastViewportSignature = '';
  // Screenshot capture never hides anything on the host screen.
  // Hiding the annotation canvas for each capture made the
  // annotations flicker (real-device video, 2026-12-22: the orange
  // rectangles vanished for 1-19 frames at a time). Instead, the
  // background worker asks for a snapshot of this canvas and
  // subtracts it from the captured image, so participants, who
  // redraw annotations themselves, do not see a second delayed
  // copy baked into the still image. The dataset values let tests
  // confirm snapshots are taken without any blanked frame.
  let captureSnapshotCount = 0;
  // CSS size of the captured image area, measured by the background
  // worker from the actual JPEG dimensions / devicePixelRatio.
  // Participant coordinates are fractions of the captured image, so
  // converting them with innerWidth/innerHeight is only correct when
  // the capture covers exactly that area. A classic scrollbar (in
  // innerWidth but not in the captured content area, or vice versa)
  // or bitmap rounding otherwise scales every annotation slightly
  // away from where the participant pointed.
  let captureCssSize = null;

  function captureSize() {
    return captureCssSize || {
      width: window.innerWidth,
      height: window.innerHeight,
    };
  }

  // The link arrives asynchronously (acceptance may need opening),
  // so the original click's clipboard permission may have lapsed.
  // Always show the link with its own copy button as the fallback.
  // After a successful copy the panel has done its job: show the
  // feedback briefly, then close without making the host press
  // 閉じる (real device 2026-12-26). Failure keeps it open as the
  // select + Ctrl+C fallback. See MPShapes.copyAutoCloseMs.
  function scheduleInviteAutoClose(ok) {
    clearTimeout(inviteAutoCloseTimer);
    const ms = window.MPShapes.copyAutoCloseMs(ok);
    if (ms == null) return;
    inviteAutoCloseTimer = setTimeout(() => {
      invitePanel.style.display = 'none';
      if (inviteCopyButton) inviteCopyButton.textContent = 'コピー';
    }, ms);
  }

  async function showInvitePanel(link, error) {
    if (!invitePanel) return;
    clearTimeout(inviteAutoCloseTimer);
    invitePanel.style.display = 'block';
    if (inviteCopyButton) inviteCopyButton.textContent = 'コピー';
    if (!link) {
      inviteStatus.textContent = error || '招待リンクを取得できませんでした。';
      inviteLinkInput.value = '';
      inviteLinkInput.style.display = 'none';
      return;
    }
    inviteLinkInput.style.display = '';
    inviteLinkInput.value = link;
    // Never copy automatically (host decision 2026-12-27): the
    // clipboard may hold something the host still needs. Showing
    // the panel is as far as the automation goes; copying is the
    // host's explicit button press.
    inviteStatus.textContent =
      '招待リンクです。「コピー」を押して、Teamsチャットなどに' +
      '貼り付けてください（有効期限は設定した持続期間までです）。';
  }

  function sizeViewerToggleIcon() {
    if (!viewerToggle) return;
    const icon = viewerToggle.querySelector('.material-symbol');
    if (icon) {
      icon.style.width = '14px';
      icon.style.height = '14px';
      icon.style.flex = 'none';
      icon.style.display = 'block';
    }
    const label = viewerToggle.querySelector('.button-label');
    if (label) {
      label.style.whiteSpace = 'nowrap';
      label.style.wordBreak = 'keep-all';
      label.style.lineHeight = '1';
      label.style.margin = '0';
      label.style.padding = '0';
      label.style.flex = 'none';
    }
  }

  const port = chrome.runtime.connect({ name: 'host' });

  function ensureDom() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.id = 'meeting-pointer-overlay';
    Object.assign(canvas.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      zIndex: '2147483646',
    });
    document.documentElement.appendChild(canvas);
    ctx = canvas.getContext('2d');

    // Top-right sharing indicator. The label toggles comment
    // acceptance; the separate stop button stops sharing this tab.
    // Stopping is two-step (arm, then confirm) so a stray click on
    // the label can never end sharing, and the button text says
    // whether only this tab or the whole sharing stops.
    indicator = document.createElement('div');
    indicator.id = 'meeting-pointer-indicator';
    Object.assign(indicator.style, {
      position: 'fixed',
      right: '10px',
      top: '10px',
      zIndex: '2147483647',
      background: 'rgba(147,0,10,0.94)',
      color: '#fff',
      font: '600 12px/1.4 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1.4', whiteSpace: 'nowrap', margin: '0',
      boxSizing: 'border-box', width: 'max-content',
      maxWidth: 'calc(100vw - 20px)',
      padding: '4px 6px 4px 10px',
      borderRadius: '16px',
      border: '1px solid rgba(255,255,255,0.22)',
      pointerEvents: 'auto',
      boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
    });
    indicatorLabel = document.createElement('span');
    indicatorLabel.id = 'meeting-pointer-indicator-label';
    Object.assign(indicatorLabel.style, {
      cursor: 'pointer', flex: 'none', whiteSpace: 'nowrap',
      lineHeight: '1.4', margin: '0', padding: '0',
    });
    indicatorLabel.title = 'クリックで、このタブの注釈受付を切り替えます';
    indicatorLabel.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (suspended) return;
      try { port.postMessage({ type: 'toggle-annotations' }); } catch (err) { /* gone */ }
    });
    // Show/hide existing annotations from the bar itself. This
    // is the same overlayVisible state as the popup button and
    // Alt+Shift+H (background owns it and broadcasts), so any
    // surface's toggle is reflected here; it is independent of
    // accepting new annotations (the label click).
    overlayButton = document.createElement('button');
    overlayButton.id = 'meeting-pointer-overlay-button';
    overlayButton.type = 'button';
    overlayButton.textContent = '注釈を非表示';
    Object.assign(overlayButton.style, {
      font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1', flex: 'none', width: 'auto',
      minWidth: 'max-content', height: '44px', margin: '0',
      padding: '2px 9px', boxSizing: 'border-box',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,0.85)',
      background: 'rgba(255,255,255,0.16)',
      color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap',
    });
    overlayButton.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (suspended) return;
      try { port.postMessage({ type: 'toggle-overlay' }); } catch (err) { /* gone */ }
    });
    stopButton = document.createElement('button');
    stopButton.id = 'meeting-pointer-stop-button';
    stopButton.type = 'button';
    Object.assign(stopButton.style, {
      font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1', flex: 'none', width: 'auto',
      minWidth: 'max-content', height: '44px', margin: '0',
      padding: '2px 9px', boxSizing: 'border-box',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,0.85)',
      background: 'rgba(255,255,255,0.16)',
      color: '#fff',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    });
    stopButton.style.display = 'inline-flex';
    stopButton.style.alignItems = 'center';
    stopButton.style.gap = '4px';
    stopButton.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      // One press: stopping this tab's sharing is reversible and
      // the session continues (2026-12-27).
      try { port.postMessage({ type: 'stop-sharing-tab' }); } catch (err) { /* gone */ }
    });
    // Invite link from the shared screen itself: starting sharing
    // in Loop (a PWA window) and then travelling to the Chrome
    // window for セッションを開始する → 招待リンクをコピー was the cumbersome
    // part (real device 2026-12-23). This button asks the host
    // page (via background) to open acceptance if needed and
    // return the link; it is copied here, on the shared page.
    inviteButton = document.createElement('button');
    inviteButton.id = 'meeting-pointer-invite-button';
    inviteButton.type = 'button';
    inviteButton.textContent = '招待リンク';
    inviteButton.title =
      'セッションを開始して、招待パネルをこの画面に表示します' +
      '（コピーはパネルのボタンで）';
    Object.assign(inviteButton.style, {
      font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1', flex: 'none', width: 'auto',
      minWidth: 'max-content', height: '44px', margin: '0',
      padding: '2px 9px', boxSizing: 'border-box',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,0.85)',
      background: 'rgba(255,255,255,0.16)',
      color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap',
    });
    inviteButton.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      inviteButton.disabled = true;
      inviteButton.textContent = '招待リンクを取得しています…';
      clearTimeout(inviteRequestTimer);
      inviteRequestTimer = setTimeout(() => {
        inviteButton.disabled = false;
        inviteButton.textContent = '招待リンク';
        showInvitePanel(null,
          '招待リンクを取得できませんでした。セッション画面で' +
          '「セッションを開始する」を押してから、もう一度お試しください。');
      }, 25000);
      try {
        port.postMessage({ type: 'invite-link-request' });
      } catch (err) { /* gone */ }
    });
    // On a page reached by navigating inside a shared tab (never
    // explicitly shared) the bar stays, but as an unshared-page bar:
    // annotations/viewers hide and this button explicitly adds the
    // page. Without it the only choice was 共有を停止, so a second
    // Loop page could not be added from the page itself
    // (real device 2026-12-23).
    addPageButton = document.createElement('button');
    addPageButton.id = 'meeting-pointer-add-page-button';
    addPageButton.type = 'button';
    addPageButton.textContent = 'このページも共有する';
    addPageButton.title =
      'このページも共有します。参加者側のページ一覧に加わります。認証途中のような一時的なページは追加せず、遷移が終わってから押してください';
    Object.assign(addPageButton.style, {
      font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1', flex: 'none', width: 'auto',
      minWidth: 'max-content', height: '44px', margin: '0',
      padding: '2px 9px', boxSizing: 'border-box',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,0.85)',
      background: 'rgba(255,255,255,0.92)',
      color: '#4f378b', cursor: 'pointer', whiteSpace: 'nowrap',
      display: 'none',
    });
    addPageButton.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      addPageButton.disabled = true;
      addPageButton.textContent = '追加しています…';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'toggle-sharing-current',
        });
        if (!res || !res.ok) {
          addPageButton.disabled = false;
          addPageButton.textContent = 'このページも共有する';
          addPageButton.title = '共有に追加できませんでした: ' +
            ((res && res.error) || '不明');
        }
        // On success the sync for this page clears the suspended
        // state and the bar returns to the sharing form.
      } catch (err) {
        addPageButton.disabled = false;
        addPageButton.textContent = 'このページも共有する';
      }
    });
    indicator.append(indicatorLabel, overlayButton, inviteButton,
      addPageButton,
      stopButton);
    document.documentElement.appendChild(indicator);

    invitePanel = document.createElement('div');
    invitePanel.id = 'meeting-pointer-invite-panel';
    Object.assign(invitePanel.style, {
      position: 'fixed', right: '10px', top: '70px',
      zIndex: '2147483647', width: 'min(420px, calc(100vw - 20px))',
      boxSizing: 'border-box', margin: '0', padding: '10px 12px',
      background: 'rgba(33,31,38,0.96)', color: '#e6e1e5',
      font: '600 12px/1.5 Roboto, "Noto Sans JP", sans-serif',
      borderRadius: '16px', border: '1px solid rgba(230,225,229,0.25)',
      boxShadow: '0 2px 8px rgba(0,0,0,0.4)', display: 'none',
    });
    inviteStatus = document.createElement('div');
    inviteStatus.id = 'meeting-pointer-invite-status';
    inviteLinkInput = document.createElement('input');
    inviteLinkInput.id = 'meeting-pointer-invite-link';
    inviteLinkInput.type = 'text';
    inviteLinkInput.readOnly = true;
    Object.assign(inviteLinkInput.style, {
      width: '100%', boxSizing: 'border-box', margin: '6px 0',
      padding: '6px 8px', borderRadius: '8px',
      border: '1px solid rgba(230,225,229,0.4)',
      background: 'rgba(255,255,255,0.08)', color: '#fff',
      font: '12px/1.4 monospace',
    });
    const inviteRow = document.createElement('div');
    Object.assign(inviteRow.style, {
      display: 'flex', gap: '8px', justifyContent: 'flex-end',
    });
    inviteCopyButton = document.createElement('button');
    inviteCopyButton.id = 'meeting-pointer-invite-copy';
    inviteCopyButton.type = 'button';
    inviteCopyButton.textContent = 'コピー';
    const inviteCloseButton = document.createElement('button');
    inviteCloseButton.id = 'meeting-pointer-invite-close';
    inviteCloseButton.type = 'button';
    inviteCloseButton.textContent = '閉じる';
    for (const btn of [inviteCopyButton, inviteCloseButton]) {
      Object.assign(btn.style, {
        font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
        height: '36px', padding: '2px 14px', margin: '0',
        borderRadius: '999px', cursor: 'pointer', whiteSpace: 'nowrap',
        border: '1px solid rgba(255,255,255,0.7)',
        background: 'rgba(255,255,255,0.14)', color: '#fff',
      });
    }
    inviteCopyButton.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await window.MPShapes.copyText(inviteLinkInput.value);
      // The button itself says the result, so the feedback is
      // visible even before reading the status line.
      inviteCopyButton.textContent =
        ok ? 'コピーしました' : 'コピーできませんでした';
      inviteStatus.textContent = ok
        ? '招待リンクをコピーしました。Teamsチャットなどに' +
          '貼り付けてください（有効期限は設定した持続期間までです）。'
        : 'コピーできませんでした。リンクを選択したので' +
          'Ctrl+Cでコピーしてください。';
      if (!ok) { inviteLinkInput.focus(); inviteLinkInput.select(); }
      scheduleInviteAutoClose(ok);
    });
    inviteCloseButton.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(inviteAutoCloseTimer);
      invitePanel.style.display = 'none';
    });
    inviteRow.append(inviteCopyButton, inviteCloseButton);
    invitePanel.append(inviteStatus, inviteLinkInput, inviteRow);
    document.documentElement.appendChild(invitePanel);

    viewerPanel = document.createElement('div');
    viewerPanel.id = 'meeting-pointer-viewers';
    // Host pages (Loop included) bring their own global span/button
    // styles. Every layout-critical property is therefore set inline
    // with nowrap / flex:none / explicit icon size; otherwise the
    // label and empty text can overlap and 「隠す」 can wrap vertically
    // (real device screenshot, 2026-12-22).
    Object.assign(viewerPanel.style, {
      position: 'fixed', left: '10px', top: '10px',
      width: 'max-content', maxWidth: 'calc(100vw - 20px)',
      boxSizing: 'border-box', margin: '0',
      zIndex: '2147483647', background: 'rgba(33,31,38,0.88)',
      color: '#e6e1e5',
      font: '600 11px/1.4 Roboto, "Noto Sans JP", sans-serif',
      padding: '5px 6px 5px 10px',
      borderRadius: '16px', border: '1px solid rgba(230,225,229,0.18)',
      pointerEvents: 'auto',
      boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
      display: 'flex', alignItems: 'center', gap: '6px',
      flexWrap: 'wrap', lineHeight: '1.4', whiteSpace: 'nowrap',
    });
    const viewerLabel = document.createElement('span');
    viewerLabel.textContent = '見ている人';
    Object.assign(viewerLabel.style, {
      flex: 'none', whiteSpace: 'nowrap', lineHeight: '1.4',
      margin: '0', padding: '0', fontWeight: 'bold', opacity: '0.85',
    });
    viewerChips = document.createElement('span');
    viewerChips.id = 'meeting-pointer-viewer-chips';
    Object.assign(viewerChips.style, {
      display: 'inline-flex', alignItems: 'center', gap: '4px',
      flexWrap: 'wrap', flex: '0 1 auto', minWidth: '0',
      margin: '0', padding: '0', lineHeight: '1.4',
    });
    viewerToggle = document.createElement('button');
    viewerToggle.id = 'meeting-pointer-viewer-toggle';
    viewerToggle.type = 'button';
    if (window.MPIcons) {
      window.MPIcons.setButton(viewerToggle, 'visibilityOff', '隠す');
    } else {
      viewerToggle.textContent = '隠す';
    }
    viewerToggle.title = '見ている人の表示を隠します';
    Object.assign(viewerToggle.style, {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      gap: '4px', flex: 'none', width: 'auto', minWidth: 'max-content',
      height: '32px', minHeight: '32px', margin: '0',
      font: '600 12px/1 Roboto, "Noto Sans JP", sans-serif',
      lineHeight: '1', whiteSpace: 'nowrap', wordBreak: 'keep-all',
      padding: '0 8px', borderRadius: '999px',
      border: '1px solid rgba(230,225,229,0.45)',
      background: 'transparent', color: '#e6e1e5', cursor: 'pointer',
      boxSizing: 'border-box', textTransform: 'none',
    });
    sizeViewerToggleIcon();
    viewerToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      showViewers = !showViewers;
      if (window.MPIcons) {
        window.MPIcons.setButton(viewerToggle,
          showViewers ? 'visibilityOff' : 'visibility',
          showViewers ? '隠す' : '表示');
      } else {
        viewerToggle.textContent = showViewers ? '隠す' : '表示';
      }
      sizeViewerToggleIcon();
      viewerToggle.title = showViewers
        ? '見ている人の表示を隠します'
        : '見ている人の表示を表示します';
      renderViewers();
    });
    viewerPanel.append(viewerLabel, viewerChips, viewerToggle);
    document.documentElement.appendChild(viewerPanel);

    updateIndicator();
    resizeCanvas();
    renderViewers();
    scheduleViewportSend(true);
  }

  // Snapshot of the annotation layer for subtraction from the
  // captured still image. Cropped to the captured area (which can
  // be narrower than innerWidth by a classic scrollbar) so the
  // background worker can align it pixel-for-pixel at the top-left.
  function annotationSnapshotDataUrl() {
    if (suspended) return null;
    ensureDom();
    draw();
    const hasPointer = pointerTrails.some((trail) => trail.points.length > 1);
    if (!overlayVisible || (!anchored.size && !hasPointer)) return null;
    const dpr = window.devicePixelRatio || 1;
    const size = captureSize();
    const width = Math.max(1, Math.min(canvas.width,
      Math.round(size.width * dpr)));
    const height = Math.max(1, Math.min(canvas.height,
      Math.round(size.height * dpr)));
    let source = canvas;
    if (width !== canvas.width || height !== canvas.height) {
      source = document.createElement('canvas');
      source.width = width;
      source.height = height;
      source.getContext('2d').drawImage(canvas, 0, 0);
    }
    return source.toDataURL('image/png');
  }

  // Only the host viewport size is reported, so participants can show
  // the still image at 100% = this range's real CSS size.
  function currentHostViewport() {
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
    };
  }

  // Throttled to about 7/sec while scrolling, with a trailing send so
  // the final resting position always arrives.
  function scheduleViewportSend(immediate) {
    const send = () => {
      viewportSendTimer = null;
      const viewport = currentHostViewport();
      const signature = JSON.stringify(viewport);
      if (!immediate && signature === lastViewportSignature) return;
      lastViewportSignature = signature;
      lastViewportSentAt = Date.now();
      try {
        port.postMessage({ type: 'host-viewport', viewport });
      } catch (e) { /* gone */ }
    };
    const wait = immediate ? 0
      : Math.max(0, 150 - (Date.now() - lastViewportSentAt));
    if (wait === 0) {
      if (viewportSendTimer != null) clearTimeout(viewportSendTimer);
      send();
    } else if (viewportSendTimer == null) {
      viewportSendTimer = setTimeout(send, wait);
    }
  }

  function viewerChip(entry, elsewhere) {
    const chip = document.createElement('span');
    chip.className = 'mp-viewer-chip';
    chip.dataset.ownerId = entry.ownerId;
    chip.dataset.name = entry.name;
    chip.dataset.pageId = entry.pageId || '';
    chip.dataset.elsewhere = elsewhere ? '1' : '';
    Object.assign(chip.style, {
      display: 'inline-flex', alignItems: 'center', gap: '4px',
      flex: 'none', margin: '0', lineHeight: '1.4',
      padding: '1px 8px 1px 5px', borderRadius: '999px',
      background: elsewhere
        ? 'rgba(230,225,229,0.08)' : 'rgba(230,225,229,0.16)',
      color: elsewhere ? 'rgba(230,225,229,0.62)' : '#e6e1e5',
      font: '600 11px Roboto, "Noto Sans JP", sans-serif', whiteSpace: 'nowrap',
      maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis',
    });
    const dot = document.createElement('span');
    Object.assign(dot.style, {
      width: '8px', height: '8px', borderRadius: '50%', flex: 'none',
      background: entry.color || '#e53935',
      opacity: elsewhere ? '0.55' : '1',
    });
    const name = document.createElement('span');
    name.textContent = elsewhere
      ? entry.name + '（別タブ）' : entry.name;
    Object.assign(name.style, {
      overflow: 'hidden', textOverflow: 'ellipsis',
      whiteSpace: 'nowrap', lineHeight: '1.4', margin: '0', padding: '0',
    });
    chip.append(dot, name);
    return chip;
  }

  function renderViewers() {
    if (!viewerPanel || !viewerChips) return;
    viewerChips.style.display = showViewers ? 'inline-flex' : 'none';
    if (!showViewers) return;
    viewerChips.textContent = '';
    const { here, elsewhere } =
      window.MPShapes.viewerGroups(viewingState, currentPageId, null);
    if (!here.length && !elsewhere.length) {
      const empty = document.createElement('span');
      empty.id = 'meeting-pointer-viewer-empty';
      empty.textContent = 'まだいません';
      Object.assign(empty.style, {
        flex: 'none', whiteSpace: 'nowrap', wordBreak: 'keep-all',
        lineHeight: '1.4', margin: '0', padding: '0', opacity: '0.72',
      });
      viewerChips.appendChild(empty);
    }
    for (const entry of here) viewerChips.appendChild(viewerChip(entry, false));
    for (const entry of elsewhere) {
      viewerChips.appendChild(viewerChip(entry, true));
    }
    viewerPanel.dataset.viewerCount = String(here.length);
    viewerPanel.dataset.elsewhereCount = String(elsewhere.length);
    viewerPanel.dataset.viewerNames =
      here.map((entry) => entry.name).join('、');
  }

  function updateIndicator() {
    if (!indicator || !indicatorLabel || !stopButton) return;
    // Wording for the two sharing levels (tab vs page) lives in
    // shapes.js indicatorLabels, tested as a table: while the
    // tab's meeting continues on a never-shared page, the bar
    // must say both, or 「未共有」 beside 「共有を停止」 reads
    // as a contradiction.
    const labels = window.MPShapes.indicatorLabels({
      suspended, sharedTabCount, stopArmed,
      overlayVisible, annotationsEnabled,
    });
    if (addPageButton) {
      addPageButton.style.display = labels.addVisible ? '' : 'none';
      if (!suspended) {
        addPageButton.disabled = false;
        addPageButton.textContent = labels.addLabel;
      }
    }
    if (inviteButton) {
      inviteButton.style.display = labels.inviteVisible ? '' : 'none';
    }
    if (overlayButton) {
      overlayButton.style.display =
        labels.overlayVisible ? '' : 'none';
      overlayButton.textContent = labels.overlayLabel;
      overlayButton.title = labels.overlayTitle;
    }
    if (canvas) canvas.style.display = suspended ? 'none' : '';
    if (viewerPanel) viewerPanel.style.display = suspended ? 'none' : 'flex';
    indicatorLabel.textContent = labels.label;
    indicatorLabel.title = labels.labelTitle;
    indicatorLabel.style.cursor = suspended ? 'default' : 'pointer';
    const stopLabel = labels.stopLabel;
    if (window.MPIcons) {
      window.MPIcons.setButton(stopButton, 'stop', stopLabel);
      const icon = stopButton.querySelector('.material-symbol');
      if (icon) {
        icon.style.width = '14px';
        icon.style.height = '14px';
        icon.style.flex = 'none';
        icon.style.display = 'block';
        icon.style.margin = '0';
      }
      const label = stopButton.querySelector('.button-label');
      if (label) {
        label.style.whiteSpace = 'nowrap';
        label.style.wordBreak = 'keep-all';
        label.style.lineHeight = '1';
        label.style.margin = '0';
        label.style.padding = '0';
        label.style.flex = 'none';
      }
    } else {
      stopButton.textContent = stopLabel;
    }
    stopButton.title = labels.stopTitle;
    stopButton.style.background = stopArmed
      ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.16)';
    stopButton.style.color = stopArmed ? '#ba1a1a' : '#fff';
    stopButton.style.fontWeight = stopArmed ? 'bold' : 'normal';
    indicator.style.background = suspended
      ? 'rgba(71,70,79,0.94)'
      : !annotationsEnabled
      ? 'rgba(71,70,79,0.94)'
      : overlayVisible
        ? 'rgba(147,0,10,0.94)'
        : 'rgba(71,70,79,0.94)';
  }

  function resizeCanvas() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();

  }

  function viewportRect(obj) {
    const size = captureSize();
    return {
      x: obj.x * size.width,
      y: obj.y * size.height,
      w: obj.w * size.width,
      h: obj.h * size.height,
    };
  }

  // An element only works as an anchor if it moves with the page
  // content. Our own fixed UI, the root/body, and a viewport-sized
  // scroll container (what elementFromPoint returns while an SPA
  // such as Loop has not re-rendered the returned page yet) all
  // stay fixed in the viewport: anchoring to them pins the
  // annotation to the screen while the content scrolls under it
  // (real device 2026-12-23, move away and back).
  function isUsableAnchor(el) {
    if (!el || !el.isConnected) return false;
    if (el === canvas || el === document.documentElement ||
        el === document.body || el === document.scrollingElement) {
      return false;
    }
    if ((indicator && indicator.contains(el)) ||
        (invitePanel && invitePanel.contains(el)) ||
        (viewerPanel && viewerPanel.contains(el))) return false;
    const er = el.getBoundingClientRect();
    if (!(er.width > 0 && er.height > 0)) return false;
    const coversViewport =
      er.width >= window.innerWidth * 0.98 &&
      er.height >= window.innerHeight * 0.98;
    if (coversViewport &&
        (el.scrollHeight > el.clientHeight + 4 ||
         el.scrollWidth > el.clientWidth + 4)) return false;
    return true;
  }

  function anchorObject(obj, rectOverride) {
    const rect = rectOverride || viewportRect(obj);
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const el = document.elementFromPoint(
      Math.min(Math.max(cx, 0), window.innerWidth - 1),
      Math.min(Math.max(cy, 0), window.innerHeight - 1)
    );
    if (isUsableAnchor(el)) {
      const er = el.getBoundingClientRect();
      return {
        obj,
        anchorEl: el,
        relX: (rect.x - er.left) / er.width,
        relY: (rect.y - er.top) / er.height,
        relW: rect.w / er.width,
        relH: rect.h / er.height,
        anchorW: er.width,
        anchorH: er.height,
        lastRect: { ...rect },
      };
    }
    return {
      obj, anchorEl: null, relX: 0, relY: 0, relW: 0, relH: 0,
      anchorW: 0, anchorH: 0, lastRect: { ...rect },
    };
  }

  // Re-establish anchors that were lost or never found. Returning
  // to a shared page syncs immediately, but an SPA re-renders the
  // page content afterwards, disconnecting whatever element the
  // annotation anchored to; without re-anchoring the annotation
  // stays at its last viewport rect forever while the content
  // scrolls under it (real device 2026-12-23). Retries run on DOM
  // mutation and a few timed attempts after each sync. Only
  // annotations whose last rect is on screen are re-anchored, so
  // a virtualized list recycling an off-screen anchor keeps the
  // last-position policy instead of snapping to unrelated content
  // at the viewport edge.
  let anchorRetryTimer = null;
  let anchorRetryCount = 0;
  function entryNeedsAnchor(entry) {
    return !entry.anchorEl || !entry.anchorEl.isConnected;
  }
  function tryReanchor() {
    let changed = false;
    for (const [id, entry] of anchored) {
      if (!entryNeedsAnchor(entry)) continue;
      const rect = entry.lastRect || viewportRect(entry.obj);
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      if (cx < 0 || cy < 0 || cx >= window.innerWidth ||
          cy >= window.innerHeight) continue;
      const next = anchorObject(entry.obj, rect);
      if (next.anchorEl) {
        anchored.set(id, next);
        changed = true;
      }
    }
    if (changed) { draw(); }
    return Array.from(anchored.values()).some(entryNeedsAnchor);
  }
  function scheduleAnchorRetry() {
    if (anchorRetryTimer != null) return;
    if (!Array.from(anchored.values()).some(entryNeedsAnchor)) return;
    anchorRetryCount = 0;
    const attempt = () => {
      anchorRetryTimer = null;
      const stillNeeded = tryReanchor();
      anchorRetryCount += 1;
      if (stillNeeded && anchorRetryCount < 6) {
        anchorRetryTimer = setTimeout(attempt,
          Math.min(2000, 150 * anchorRetryCount));
      }
    };
    anchorRetryTimer = setTimeout(attempt, 80);
  }
  const anchorObserver = new MutationObserver(() => {
    if (anchored.size &&
        Array.from(anchored.values()).some(entryNeedsAnchor)) {
      scheduleAnchorRetry();
    }
  });
  anchorObserver.observe(document.documentElement,
    { childList: true, subtree: true });

  function currentRect(entry) {
    const el = entry.anchorEl;
    if (el && el.isConnected) {
      const er = el.getBoundingClientRect();
      if (er.width > 0 && er.height > 0) {
        // If the anchor element grew in one dimension only (Loop
        // rendering more rows into a container), fractional offsets
        // scale the annotation away from where it was placed, and
        // repeating scroll in/out made the drift accumulate
        // (real-device report 2026-12-23). Keep pixel offsets for
        // the dimension whose scale disagrees with the other;
        // uniform scale (zoom/resize) keeps fractions.
        const scaleX = entry.anchorW ? er.width / entry.anchorW : 1;
        const scaleY = entry.anchorH ? er.height / entry.anchorH : 1;
        const uniform = Math.abs(scaleX - scaleY) <=
          0.02 * Math.max(scaleX, scaleY);
        const rect = {
          x: er.left + entry.relX * er.width,
          y: uniform
            ? er.top + entry.relY * er.height
            : er.top + entry.relY * entry.anchorH * scaleX,
          w: entry.relW * er.width,
          h: uniform
            ? entry.relH * er.height
            : entry.relH * entry.anchorH * scaleX,
        };
        entry.lastRect = rect;
        return rect;
      }
    }
    // Anchor element gone (virtualized list recycled it): keep the
    // last known rect instead of jumping back to the original
    // viewport fractions, which participants then received as a
    // new position and the drift compounded.
    return entry.lastRect || viewportRect(entry.obj);
  }

  // Re-anchoring from obj.x/y is only correct for a fresh placement:
  // those fractions describe where the participant pointed in the
  // viewport at placement time. A later sync/upsert with unchanged
  // geometry (resolve toggle, page return, capture calibration)
  // must keep the existing anchor, or the annotation re-anchors to
  // whatever element now sits at the old viewport spot after
  // scrolling -- the accumulating drift reported 2026-12-23.
  function upsertAnchored(obj) {
    const existing = anchored.get(obj.id);
    if (existing && !entryNeedsAnchor(existing) &&
        existing.obj.x === obj.x && existing.obj.y === obj.y &&
        existing.obj.w === obj.w && existing.obj.h === obj.h) {
      existing.obj = obj;
      return existing;
    }
    const entry = anchorObject(obj,
      existing && entryNeedsAnchor(existing) &&
      existing.obj.x === obj.x && existing.obj.y === obj.y
        ? (existing.lastRect || viewportRect(obj)) : undefined);
    anchored.set(obj.id, entry);
    scheduleAnchorRetry();
    return entry;
  }

  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    if (!overlayVisible) return;
    const visible = Array.from(anchored.values())
      .filter((entry) => !(entry.obj.resolved && !showResolved));
    // One name label per grouped annotation (a wrapped quote's
    // lines), not one per line over the text.
    const bearers = window.MPShapes.labelBearerIds(
      visible.map((entry) => entry.obj));
    for (const entry of visible) {
      window.MPShapes.drawObject(ctx, entry.obj, currentRect(entry), {
        label: bearers.has(entry.obj.id),
        canvasW: window.innerWidth,
      });
    }
    const now = Date.now();
    pointerTrails = pointerTrails.filter((trail) =>
      window.MPShapes.pointerTrailAlive(trail.points, trail.endedAt, now));
    for (const trail of pointerTrails) {
      window.MPShapes.drawPointer(ctx, trail.points, trail.color);
    }
  }

  function animatePointer() {
    draw();
    const now = Date.now();
    const alive = pointerTrails.some((trail) =>
      window.MPShapes.pointerTrailAlive(trail.points, trail.endedAt, now));
    if (alive) {
      rafId = requestAnimationFrame(animatePointer);
    } else {
      rafId = null;
      draw();
    }
  }

  // Annotation rects as viewport fractions, right now. The capture
  // snapshot carries these so the participant can move annotations
  // together with the still image they belong to; standalone rect
  // updates are no longer applied participant-side, because while
  // capture is paused (host window unfocused/minimized, mismatch
  // drops) they moved annotations over a stale image and exposed
  // the subtraction fill as striped afterimages (2026-12-23).
  function currentRects() {
    const rects = {};
    const size = captureSize();
    for (const [id, entry] of anchored) {
      // Do not report a frozen rect for a recycled anchor element;
      // participants keep their last position until it reconnects.
      if (entry.anchorEl && !entry.anchorEl.isConnected) continue;
      const r = currentRect(entry);
      rects[id] = {
        x: r.x / size.width,
        y: r.y / size.height,
        w: r.w / size.width,
        h: r.h / size.height,
        // Revision this position belongs to: if the annotation was
        // changed after this snapshot (another participant moved it
        // while the frame was in flight), receivers skip the rect
        // instead of moving the annotation back.
        rev: typeof entry.obj.rev === 'number' ? entry.obj.rev : null,
      };
    }
    return rects;
  }

  function onViewportChange() {
    resizeCanvas();
    scheduleViewportSend(false);
  }

  window.addEventListener('scroll', () => {
    draw(); scheduleViewportSend(false);
  }, { passive: true, capture: true });
  window.addEventListener('resize', onViewportChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onViewportChange);
  }
  // Poll devicePixelRatio changes (browser zoom) that may not fire resize.
  let lastDpr = window.devicePixelRatio;
  setInterval(() => {
    if (window.devicePixelRatio !== lastDpr) {
      lastDpr = window.devicePixelRatio;
      onViewportChange();
    }
  }, 500);

  // suspend=true: the host moved to a page that was never explicitly
  // shared. Remove the overlay DOM but keep this script (and its
  // port) alive so returning to the shared page re-syncs in place
  // instead of injecting a second copy.
  function teardown(suspend) {
    sharing = !!suspend;
    if (suspend) {
      // Keep the bar as the unshared-page form (add-page button +
      // stop). Removing it and relying on the launcher left the
      // host with no on-page way to add this page once a stray
      // state/viewing message resurrected the sharing form
      // (real device 2026-12-23).
      suspended = true;
      anchored.clear();
      pointerTrails = [];
      if (invitePanel) invitePanel.style.display = 'none';
      ensureDom();
      updateIndicator();
      return;
    }
    suspended = false;
    if (viewportSendTimer != null) clearTimeout(viewportSendTimer);
    viewportSendTimer = null;
    clearTimeout(stopArmTimer);
    stopArmTimer = null;
    stopArmed = false;
    clearTimeout(inviteRequestTimer);
    if (anchorRetryTimer != null) clearTimeout(anchorRetryTimer);
    anchorRetryTimer = null;
    if (!suspend) anchorObserver.disconnect();
    if (canvas) canvas.remove();
    if (indicator) indicator.remove();
    if (invitePanel) invitePanel.remove();
    if (viewerPanel) viewerPanel.remove();
    canvas = null;
    ctx = null;
    indicator = null;
    indicatorLabel = null;
    stopButton = null;
    inviteButton = null;
    addPageButton = null;
    invitePanel = null;
    inviteLinkInput = null;
    inviteStatus = null;
    viewerPanel = null;
    viewerChips = null;
    viewerToggle = null;
    anchored.clear();
    pointerTrails = [];
    if (!suspend) window.__meetingPointerInjected = false;
  }

  // Extension reload/update or worker death disconnects this port
  // and orphans the script: remove the overlay instead of leaving
  // a dead sharing indicator and annotations on the page forever.
  port.onDisconnect.addListener(() => {
    teardown();
  });
  const MAX_QUOTE_SEARCH_CHARS = 500000;
  const MAX_QUOTE_MATCHES = 20;
  // Page-wide word pickup locates more occurrences (the host
  // caps how many symbols it places); the total count is always
  // reported, even past this locate cap.
  const MAX_WORD_MATCHES = 100;

  function findQuoteMatches(quote, target, limit, all) {
    const needle = quote.replace(/\s+/g, ' ').trim();
    const matchCap = Math.min(MAX_WORD_MATCHES,
      Math.max(1, Number(limit) || MAX_QUOTE_MATCHES));
    if (needle.length < 1 || needle.length > 300) {
      return { matches: [], total: 0, inViewTotal: 0 };
    }
    // Optional target word inside the quote: its occurrences
    // within each match are reported so a symbol can point at
    // the word itself, not at the quote's start.
    const targetNeedle = String(target || '')
      .replace(/\s+/g, ' ').trim();
    const wantedTarget = targetNeedle && targetNeedle.length <= 100
      ? targetNeedle : null;
    // Concatenate visible text nodes with an index back to
    // (node, offset), collapsing whitespace the same way the
    // quote was normalised. Our own overlay UI is excluded.
    const walker = document.createTreeWalker(
      document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest(
              '[id^="meeting-pointer-"], script, style, noscript,' +
              ' textarea, input, select')) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.nodeValue.trim()
            ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
      });
    let text = '';
    const spans = []; // {start, node, map:[rawOffset per char]}
    let node;
    while ((node = walker.nextNode()) &&
        text.length < MAX_QUOTE_SEARCH_CHARS) {
      const raw = node.nodeValue;
      let normalised = '';
      const map = [];
      let pendingSpace = -1;
      for (let i = 0; i < raw.length; i++) {
        if (/\s/.test(raw[i])) {
          if (normalised && pendingSpace < 0) pendingSpace = i;
          continue;
        }
        if (pendingSpace >= 0) {
          normalised += ' ';
          map.push(pendingSpace);
          pendingSpace = -1;
        }
        normalised += raw[i];
        map.push(i);
      }
      if (!normalised) continue;
      if (text) {
        spans.push({ start: text.length, node: null, map: [0] });
        text += ' ';
      }
      spans.push({ start: text.length, node, map });
      text += normalised;
    }
    const size = captureSize();
    const matches = [];
    let total = 0;
    let inViewTotal = 0;
    let keptInView = 0;
    let keptOffView = 0;
    let located = 0;
    let from = 0;
    while (true) {
      const at = text.indexOf(needle, from);
      if (at < 0) break;
      from = at + 1;
      total++;
      // Quote search locates only the first matches (candidates
      // for disambiguation). Page-wide word pickup must locate
      // every occurrence to know which are in view -- capping at
      // the first 100 hid an in-view 101st occurrence and made
      // the in-view count wrong. It keeps in-view matches (up
      // to the cap) plus the first off-view ones, and counts
      // the rest. A hard locate bound keeps a pathological page
      // (thousands of occurrences) from building ranges forever;
      // past it, occurrences are counted only.
      if (!all && matches.length >= matchCap) continue;
      if (all && located >= 5000) continue;
      located++;
      const end = at + needle.length;
      const locate = (index, isEnd) => {
        for (let i = spans.length - 1; i >= 0; i--) {
          const span = spans[i];
          if (!span.node || index < span.start) continue;
          const local = Math.min(index - span.start,
            span.map.length - (isEnd ? 0 : 1));
          if (local < 0) continue;
          const rawOffset = isEnd && local >= span.map.length
            ? span.map[span.map.length - 1] + 1
            : span.map[Math.max(0, local)] + (isEnd ? 1 : 0);
          return { node: span.node, offset: Math.min(rawOffset,
            span.node.nodeValue.length) };
        }
        return null;
      };
      const rectOf = (fromIndex, toIndex) => {
        const startPos = locate(fromIndex, false);
        const endPos = locate(toIndex - 1, true);
        if (!startPos || !endPos) return null;
        const range = document.createRange();
        range.setStart(startPos.node, startPos.offset);
        range.setEnd(endPos.node, endPos.offset);
        const clientRects = Array.from(range.getClientRects())
          .filter((r) => r.width > 0 && r.height > 0);
        if (!clientRects.length) return null;
        const toFraction = (r) => ({
          x: r.left / size.width,
          y: r.top / size.height,
          w: r.width / size.width,
          h: r.height / size.height,
          inView: r.bottom > 0 && r.top < size.height &&
            r.right > 0 && r.left < size.width,
        });
        const left = Math.min(...clientRects.map((r) => r.left));
        const top = Math.min(...clientRects.map((r) => r.top));
        const right = Math.max(...clientRects.map((r) => r.right));
        const bottom = Math.max(
          ...clientRects.map((r) => r.bottom));
        return {
          x: left / size.width,
          y: top / size.height,
          w: (right - left) / size.width,
          h: (bottom - top) / size.height,
          inView: bottom > 0 && top < size.height &&
            right > 0 && left < size.width,
          // Visual lines of the range, so a wrapped quote can be
          // underlined/highlighted line by line.
          rects: clientRects.map(toFraction),
        };
      };
      const match = rectOf(at, end);
      if (!match) continue;
      if (wantedTarget) {
        match.targets = [];
        let searchFrom = at;
        while (match.targets.length < MAX_QUOTE_MATCHES) {
          const targetAt = text.indexOf(
            wantedTarget, searchFrom);
          if (targetAt < 0 ||
              targetAt + wantedTarget.length > end) {
            break;
          }
          const targetRect = rectOf(
            targetAt, targetAt + wantedTarget.length);
          if (targetRect) {
            const { rects, ...bbox } = targetRect;
            match.targets.push(bbox);
          }
          searchFrom = targetAt + 1;
        }
      }
      match.context = text.slice(
        Math.max(0, at - 30), end + 30);
      match.index = total;
      if (all) {
        if (match.inView) {
          inViewTotal++;
          if (keptInView < matchCap) {
            keptInView++;
            matches.push(match);
          }
        } else if (keptOffView < MAX_QUOTE_MATCHES) {
          keptOffView++;
          matches.push(match);
        }
      } else {
        matches.push(match);
      }
    }
    matches.sort((a, b) => a.index - b.index);
    return { matches, total, inViewTotal };
  }

  // Visible page text for the agent page-info hand-over: the
  // whole page as a reader sees it (headings, body, tables,
  // links), not only the viewport. innerText already drops
  // hidden elements and keeps block/table layout; our own
  // overlay is excluded by cloning it out. Links keep their
  // destinations, since "見えるものすべて" includes where a
  // link leads. Capped in agent-protocol.js; past the cap the
  // head is sent with truncated:true and the true length.
  function extractPageInfo() {
    const cap = (window.MPAgentProtocol &&
      window.MPAgentProtocol.MAX_PAGE_INFO_CHARS) || 50000;
    let text = '';
    // innerText needs layout, so read the live body with our
    // own overlay hidden for the read, then restore it. The
    // hide/restore is synchronous: no frame paints in between.
    const overlay = Array.from(document.querySelectorAll(
      '[id^="meeting-pointer-"]'));
    const savedDisplay = overlay.map((el) => el.style.display);
    try {
      for (const el of overlay) el.style.display = 'none';
      text = (document.body.innerText || '').trim();
    } catch (e) {
      text = '';
    } finally {
      overlay.forEach((el, i) => {
        el.style.display = savedDisplay[i];
      });
    }
    // No textContent fallback: an empty visible text means the
    // page shows nothing, and textContent would hand over
    // hidden elements' text the reader never saw.
    const links = [];
    try {
      for (const a of document.querySelectorAll('a[href]')) {
        if (links.length >= 200) break;
        if (a.closest('[id^="meeting-pointer-"]')) continue;
        // Visible links only: a hidden link's destination is
        // not something the reader sees on the page.
        const visible = typeof a.checkVisibility === 'function'
          ? a.checkVisibility(
            { checkOpacity: true, checkVisibilityCSS: true })
          : a.getClientRects().length > 0;
        if (!visible) continue;
        const label = (a.innerText || a.textContent || '')
          .replace(/\s+/g, ' ').trim().slice(0, 120);
        const href = String(a.href || '').slice(0, 500);
        if (href && !href.startsWith('javascript:')) {
          links.push({ text: label, href });
        }
      }
    } catch (e) { /* links are best-effort */ }
    const totalChars = text.length;
    return {
      title: document.title || '',
      url: location.href,
      text: text.slice(0, cap),
      totalChars,
      truncated: totalChars > cap,
      links,
    };
  }

  port.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'page-info') {
      try {
        port.postMessage({
          type: 'page-info-result', requestId: msg.requestId,
          info: extractPageInfo(),
        });
      } catch (e) {
        try {
          port.postMessage({
            type: 'page-info-result', requestId: msg.requestId,
            info: null,
          });
        } catch (e2) { /* gone */ }
      }
      return;
    }
    if (msg.type === 'stop') {
      teardown();
      return;
    }
    if (msg.type === 'suspend') {
      // Freshly injected after a full navigation, this overlay
      // has not seen a state message yet: take the shared-tab
      // count from here so the stop button's scope label and
      // tooltip match how many tabs are actually shared.
      if (typeof msg.sharedTabCount === 'number') {
        sharedTabCount = msg.sharedTabCount;
      }
      teardown(true);
      return;
    }
    if (msg.type === 'find-quote') {
      // Agent quote anchoring: find the quoted text in this page
      // and report every match (never pick one silently). Rects
      // are viewport fractions, the annotation coordinate system;
      // a match outside the current view is reported with
      // inView:false instead of being anchored off-screen, since
      // annotations do not follow page scroll.
      try {
        const found = findQuoteMatches(String(msg.quote || ''),
          String(msg.target || ''), msg.limit, !!msg.all);
        port.postMessage({
          type: 'find-quote-result',
          requestId: msg.requestId,
          matches: found.matches, total: found.total,
          inViewTotal: found.inViewTotal,
        });
      } catch (e) {
        try {
          port.postMessage({
            type: 'find-quote-result',
            requestId: msg.requestId, matches: [], total: 0,
          });
        } catch (e2) { /* gone */ }
      }
      return;
    }
    if (msg.type === 'capture-snapshot') {
      let annotationDataUrl = null;
      try {
        annotationDataUrl = annotationSnapshotDataUrl();
      } catch (e) { annotationDataUrl = undefined; }
      captureSnapshotCount += 1;
      if (canvas) {
        canvas.dataset.captureSnapshotCount = String(captureSnapshotCount);
        canvas.dataset.captureHidden = '';
      }
      try {
        port.postMessage({
          type: 'capture-snapshot',
          requestId: msg.requestId,
          annotationDataUrl,
          // Rects at snapshot time: paired with the still image
          // captured right after this reply.
          rects: currentRects(),
          viewport: currentHostViewport(),
          // Our own fixed UI (sharing indicator, invite panel,
          // viewer chips) sits above the annotation canvas, so
          // annotations under it are occluded in the capture but
          // present in the snapshot. Without telling the worker,
          // that occlusion read as a scroll mismatch every frame
          // while the invite panel was open, and frames were
          // dropped/repaired in a cycle that left the participant
          // image stale (real device 2026-12-23). Fractions of
          // the capture area.
          uiRects: [indicator, invitePanel, viewerPanel]
            .filter((el) => el && el.style.display !== 'none')
            .map((el) => {
              const r = el.getBoundingClientRect();
              const size = captureSize();
              return {
                x: r.left / size.width, y: r.top / size.height,
                w: r.width / size.width, h: r.height / size.height,
              };
            })
            .filter((r) => r.w > 0 && r.h > 0),
        });
      } catch (e) { /* gone; background skips this capture */ }
      return;
    }
    // A sync/state saying sharing is over (for example the worker
    // restarted and restored the ended session) must not resurrect
    // the overlay on a page that is no longer shared.
    if ((msg.type === 'sync' || msg.type === 'state') &&
        msg.state && !msg.state.sharing) {
      teardown();
      return;
    }
    if (suspended) {
      // Stray viewing/object/state messages for the previously
      // shared page must not resurrect the sharing form here.
      // Only a sync/state carrying a page (this page was added, or
      // the host returned to a shared page) resumes the overlay.
      if (((msg.type === 'sync' || msg.type === 'state') && msg.page) ||
          msg.type === 'invite-link-result') {
        suspended = false;
      } else {
        return;
      }
    }
    ensureDom();
    if (msg.type === 'invite-link-result') {
      clearTimeout(inviteRequestTimer);
      if (inviteButton) {
        inviteButton.disabled = false;
        inviteButton.textContent = '招待リンク';
      }
      showInvitePanel(msg.link || null, msg.error || null);
    } else if (msg.type === 'sync') {
      const keep = new Map(anchored);
      anchored.clear();
      for (const obj of msg.objects || []) {
        const existing = keep.get(obj.id);
        if (existing && !entryNeedsAnchor(existing) &&
            existing.obj.x === obj.x && existing.obj.y === obj.y &&
            existing.obj.w === obj.w && existing.obj.h === obj.h) {
          existing.obj = obj;
          anchored.set(obj.id, existing);
        } else if (existing && entryNeedsAnchor(existing) &&
            existing.obj.x === obj.x && existing.obj.y === obj.y &&
            existing.obj.w === obj.w && existing.obj.h === obj.h) {
          // Same annotation, lost anchor (SPA re-render after
          // returning to the page): re-anchor from where it was
          // last drawn, not from the placement fractions.
          anchored.set(obj.id,
            anchorObject(obj, existing.lastRect || viewportRect(obj)));
        } else {
          anchored.set(obj.id, anchorObject(obj));
        }
      }
      scheduleAnchorRetry();
      if (msg.state) {
        overlayVisible = msg.state.overlayVisible;
      if (msg.state.archive) showResolved = msg.state.archive.showResolved !== false;
        if (msg.state.archive) showResolved = msg.state.archive.showResolved !== false;
        if (typeof msg.state.sharedTabCount === 'number') {
          sharedTabCount = msg.state.sharedTabCount;
        }
        if (msg.state.viewing) viewingState = msg.state.viewing;
        currentPageId = msg.state.currentPageId || currentPageId;
      }
      if (msg.page) {
        annotationsEnabled = msg.page.annotationsEnabled;
        currentPageId = msg.page.pageId;
      }
      updateIndicator();
      draw();

      renderViewers();
      scheduleViewportSend(true);
    } else if (msg.type === 'state') {
      overlayVisible = msg.state.overlayVisible;
      if (msg.state.archive) showResolved = msg.state.archive.showResolved !== false;
      if (typeof msg.state.sharedTabCount === 'number') {
        sharedTabCount = msg.state.sharedTabCount;
      }
      if (msg.state.viewing) viewingState = msg.state.viewing;
      currentPageId = msg.state.currentPageId || currentPageId;
      if (msg.page) {
        annotationsEnabled = msg.page.annotationsEnabled;
        currentPageId = msg.page.pageId;
      }
      updateIndicator();
      draw();
      renderViewers();
    } else if (msg.type === 'viewing-state') {
      viewingState = msg.viewing || viewingState;
      renderViewers();
    } else if (msg.type === 'object-upsert') {
      upsertAnchored(msg.object);
      draw();

    } else if (msg.type === 'object-delete') {
      anchored.delete(msg.id);
      draw();
    } else if (msg.type === 'clear-objects') {
      anchored.clear();
      draw();
    } else if (msg.type === 'identity') {
      for (const entry of anchored.values()) {
        if (entry.obj.ownerId === msg.ownerId) entry.obj.ownerName = msg.name;
      }
      draw();
    } else if (msg.type === 'capture-size') {
      const next = msg.captureCssSize;
      if (next && next.width > 0 && next.height > 0 &&
          (!captureCssSize ||
           Math.abs(captureCssSize.width - next.width) > 0.5 ||
           Math.abs(captureCssSize.height - next.height) > 0.5)) {
        captureCssSize = { width: next.width, height: next.height };
        if (canvas) {
          canvas.dataset.captureCssWidth = String(Math.round(next.width));
          canvas.dataset.captureCssHeight = String(Math.round(next.height));
        }
        // Re-anchor from the relative coordinates so objects placed
        // before calibration land where the participant pointed.
        for (const [id, entry] of anchored) {
          anchored.set(id, anchorObject(entry.obj, currentRect(entry)));
        }
        draw();

      }
    } else if (msg.type === 'pointer') {
      // Even while the overlay is hidden, track trails and their
      // end so a trail does not outlive its hold when shown again.
      // draw() itself respects overlayVisible.
      const size = captureSize();
      // Arrival time drives the hold countdown, as on participant
      // screens. Sender timestamps let delay/clock skew eat it, so
      // the trail vanished almost as soon as it appeared here
      // (real-device report 2026-12-26).
      const points = window.MPShapes.normalizePointerPoints(
        msg.points, Date.now()).map((p) => ({
          x: p.x * size.width,
          y: p.y * size.height,
          t: p.t,
        }));
      let trail = pointerTrails.find((t) => t.ownerId === msg.ownerId);
      if (!trail) {
        trail = { ownerId: msg.ownerId, color: msg.color, points: [] };
        pointerTrails.push(trail);
      }
      trail.color = msg.color;
      if (trail.endedAt != null && points.length) {
        trail.points = [];
        trail.endedAt = null;
      }
      trail.points = window.MPShapes.trimPointerPoints(
        trail.points.concat(points));
      if (msg.ended) trail.endedAt = Date.now();
      if (rafId == null) rafId = requestAnimationFrame(animatePointer);
    }
  });

  ensureDom();
})();
