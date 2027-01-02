// Ghost-Band Prototype - host page for network participants.
// Holds the RTCPeerConnections (a service worker cannot) and relays between
// each data channel and the background worker, which treats every remote
// participant exactly like a local participant page.
// Signaling has two routes. Primary: Pusher rendezvous with a 6-digit
// join code (pusher-signaling.js); the host opens/closes acceptance at
// any time. The code expires in 10 minutes, so knowing it is itself the
// qualification to join: a valid join request is answered with a WebRTC
// offer automatically, with no host approval step. Nothing connects to
// Pusher until the host
// explicitly shows the code. Fallback: manual request/approval
// code exchange by copy/paste, where accepting the request is
// the approval.
(function () {
  'use strict';

  const SCREENSHOT_JPEG_QUALITY = 0.65;
  const BACKPRESSURE_LIMIT = 1024 * 1024; // skip frames beyond this

  const hostStatus = document.getElementById('host-status');
  const captureWarning = document.getElementById('capture-warning');
  const peerList = document.getElementById('peer-list');
  const presenceToast = document.getElementById('presence-toast');
  const presenceHistory = document.getElementById('presence-history');
  const presenceEmpty = document.getElementById('presence-empty');
  const participantRoster =
    document.getElementById('participant-roster');
  const stopAllSharingButton =
    document.getElementById('stop-all-sharing-button');
  const endSessionButton =
    document.getElementById('end-session-button');
  const sharedTabsStatus = document.getElementById('shared-tabs-status');
  const shareableTabList =
    document.getElementById('shareable-tab-list');
  const shareableTabsEmpty =
    document.getElementById('shareable-tabs-empty');
  const startSharingStatus =
    document.getElementById('start-sharing-status');
  const archiveSaveBox = document.getElementById('archive-save-box');
  const archiveSaveNote = document.getElementById('archive-save-note');
  const archiveSaveTitle =
    document.getElementById('archive-save-title');
  const saveArchiveButton = document.getElementById('save-archive-button');
  const exportRecordButton =
    document.getElementById('export-record-button');
  const exportPdfButton =
    document.getElementById('export-pdf-button');
  const exportMarkdownButton =
    document.getElementById('export-markdown-button');
  const resumeSessionButton =
    document.getElementById('resume-session-button');
  const discardSessionButton =
    document.getElementById('discard-session-button');
  const importArchiveInput =
    document.getElementById('import-archive-input');
  const clearCarriedButton =
    document.getElementById('clear-carried-button');
  const showResolvedCheckbox =
    document.getElementById('show-resolved-checkbox');
  const annotationList = document.getElementById('annotation-list');
  const annotationListEmpty =
    document.getElementById('annotation-list-empty');
  const annotationListTitle =
    document.getElementById('annotation-list-title');
  const importArchiveButton =
    document.getElementById('import-archive-button');
  const importArchiveName =
    document.getElementById('import-archive-name');
  const archiveStatus = document.getElementById('archive-status');
  let archiveUnsaved = false;
  let archiveObjectCount = 0;
  let lastSharedTabsState = null;
  let participantCount = 0;
  const stopArmer = window.MPShapes.createStopArmer(() => {
    if (lastSharedTabsState) renderSharedTabs(lastSharedTabsState);
  });
  const nameEntryModeInputs = Array.from(
    document.querySelectorAll('input[name="name-entry-mode"]'));
  let nameEntryMode = null; // host setting, synced from the background
  // Host setting 「エージェントの参加」 (default on until
  // release). Null until the background state arrives; the
  // checkbox starts checked to match the default.
  let agentParticipation = null;
  const agentParticipationCheckbox = document.getElementById(
    'agent-participation-checkbox');
  // Host setting 「招待コードの持続期間」 (minutes, default 5).
  // Null until the background state arrives.
  let inviteCodeDurationMinutes = null;
  let inviteCodeDurationReadyResolve = null;
  const inviteCodeDurationReady = new Promise((resolve) => {
    inviteCodeDurationReadyResolve = resolve;
  });
  const inviteCodeDurationInputs = Array.from(
    document.querySelectorAll('input[name="invite-code-duration"]'));
  // Host setting 「共有を停止したタブの扱い」 ('keep' default /
  // 'hide'). Null until the background state arrives.
  let stoppedTabVisibility = null;
  const stoppedTabVisibilityInputs = Array.from(document.querySelectorAll(
    'input[name="stopped-tab-visibility"]'));
  let lastPresenceSeq = 0;
  let presenceBaselineSet = false; // first state sets baseline, no replay
  let presenceToastTimer = null;
  let presenceEvents = [];

  function renderParticipantRoster(participants) {
    if (!participantRoster) return;
    participantRoster.textContent = '';
    for (const person of participants || []) {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'roster-color-dot';
      dot.style.background = person.color || '#757575';
      const name = document.createElement('span');
      name.textContent = person.name;
      const status = document.createElement('span');
      status.className = 'roster-status';
      status.textContent =
        window.MPShapes.rosterStatusLabel(person.status, false);
      li.append(dot, name, status);
      participantRoster.appendChild(li);
    }
    presenceEmpty.hidden = (participants || []).length > 0 ||
      presenceEvents.length > 0;
  }

  function renderPresence(events) {
    presenceEvents = events || [];
    if (!presenceBaselineSet) {
      presenceBaselineSet = true;
      const latest0 = presenceEvents[presenceEvents.length - 1];
      lastPresenceSeq = latest0 ? latest0.seq : 0;
    }
    presenceEmpty.hidden = presenceEvents.length > 0;
    presenceHistory.textContent = '';
    for (const ev of [...presenceEvents].reverse()) {
      const li = document.createElement('li');
      const time = document.createElement('span');
      time.className = 'presence-time';
      time.textContent = new Date(ev.at).toLocaleTimeString('ja-JP', {
        hour: '2-digit', minute: '2-digit',
      });
      const icon = ev.kind === 'joined' || ev.kind === 'rejoined'
        ? 'personAdd' : ev.kind === 'left' ? 'close' : 'disconnect';
      li.insertAdjacentHTML('afterbegin',
        window.MPIcons ? window.MPIcons.svg(icon) : '');
      li.append(time, document.createTextNode(
        ev.name + (window.MPShapes.presenceText(ev.kind, false))));
      presenceHistory.appendChild(li);
    }
    const latest = presenceEvents[presenceEvents.length - 1];
    if (!latest) return;
    if (latest.seq > lastPresenceSeq) {
      lastPresenceSeq = latest.seq;
      presenceToast.textContent =
        latest.name + (window.MPShapes.presenceText(latest.kind, false));
      presenceToast.hidden = false;
      clearTimeout(presenceToastTimer);
      presenceToastTimer = setTimeout(() => {
        presenceToast.hidden = true;
      }, 8000);
    }
  }
  const newManualButton = document.getElementById('new-manual-button');
  // The hand-off section is a fallback, not a normal route: it stays
  // hidden until the normal acceptance route fails.
  function revealManualSection() {
    const section = document.getElementById('manual-section');
    if (!section) return;
    section.hidden = false;
    const fold = document.getElementById('bottom-fold');
    if (fold) fold.open = true;
  }

  // Settings drawer: overlays from the right, so the screen and
  // its scroll position are exactly as they were on close.
  const settingsPanel = document.getElementById('settings-panel');
  const settingsScrim = document.getElementById('settings-scrim');
  const openSettingsButton = document.getElementById('open-settings');
  const closeSettingsButton = document.getElementById('close-settings');
  let settingsLastFocus = null;
  const settingsBackground = [
    document.querySelector('.topbar'), document.querySelector('main'),
  ].filter(Boolean);
  function openSettings() {
    settingsLastFocus = document.activeElement &&
        document.activeElement !== document.body
      ? document.activeElement : openSettingsButton;
    settingsPanel.classList.add('open');
    settingsScrim.classList.add('open');
    settingsPanel.setAttribute('aria-hidden', 'false');
    settingsPanel.removeAttribute('inert');
    for (const el of settingsBackground) el.inert = true;
    closeSettingsButton.focus();
  }
  function closeSettings() {
    settingsPanel.classList.remove('open');
    settingsScrim.classList.remove('open');
    settingsPanel.setAttribute('aria-hidden', 'true');
    settingsPanel.setAttribute('inert', '');
    for (const el of settingsBackground) el.inert = false;
    if (settingsLastFocus) settingsLastFocus.focus();
  }
  if (openSettingsButton) {
    openSettingsButton.addEventListener('click', openSettings);
    closeSettingsButton.addEventListener('click', closeSettings);
    settingsScrim.addEventListener('click', closeSettings);
    document.addEventListener('keydown', (event) => {
      if (!settingsPanel.classList.contains('open')) return;
      if (event.key === 'Escape') { closeSettings(); return; }
      if (event.key !== 'Tab') return;
      // Keep keyboard focus inside the drawer (aria-modal).
      const focusable = Array.from(settingsPanel.querySelectorAll(
        'button, input, select, textarea, a[href], [tabindex]'))
        .filter((el) => !el.disabled && el.checkVisibility());
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey &&
          document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    });
  }

  // Info buttons beside headings open their explanation below.
  document.querySelectorAll('[data-info-toggle]').forEach((button) => {
    const panel = document.getElementById(button.dataset.infoToggle);
    if (!panel) return;
    button.addEventListener('click', () => {
      const open = panel.hidden;
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    });
  });
  if (window.MPIcons) window.MPIcons.decorate(document);

  const peers = new Map();
  // Pages hidden from participants (from state broadcasts):
  // their screenshots must never go out, even in flight.
  let hiddenPageIds = new Set(); // peerId -> peer
  let peerSeq = 0;
  let port = null;

  // Pusher acceptance state. `acceptance` is null while closed; opening
  // it is the first moment anything talks to Pusher.
  const pusherStatus =
    document.getElementById('pusher-status-text');
  const pusherStatusIcon =
    document.getElementById('pusher-status-icon');
  const pusherDiagnostic = document.getElementById('pusher-diagnostic');
  const signalingConfigWarning =
    document.getElementById('signaling-config-warning');
  const pusherConfigComplete = !!(
    window.MPPusherSignaling &&
    window.MPPusherSignaling.isConfigComplete());
  const joinCodeDisplay = document.getElementById('join-code-display');
  const joinCodeEl = document.getElementById('join-code');
  const joinCodeExpiry = document.getElementById('join-code-expiry');
  const joinCodeCountdown =
    document.getElementById('join-code-countdown');
  const joinCodeExpiryNote =
    document.getElementById('join-code-expiry-note');
  const openAcceptanceButton =
    document.getElementById('open-acceptance-button');
  const reissueCodeButton = document.getElementById('reissue-code-button');
  const closeAcceptanceButton =
    document.getElementById('close-acceptance-button');
  const copyJoinCodeButton = document.getElementById('copy-join-code-button');
  const downloadParticipantButton =
    document.getElementById('download-participant-button');
  const copyInviteButton = document.getElementById('copy-invite-button');
  const copyInviteLinkButton =
    document.getElementById('copy-invite-link-button');
  const inviteStatus = document.getElementById('invite-status');
  // Copy results and Pusher errors must survive the once-a-second
  // re-render; otherwise the failure message vanishes before it is read.
  let inviteStatusHoldUntil = 0;
  let pusherStatusHoldUntil = 0;
  const invitePreview = document.getElementById('invite-preview');
  let acceptance = null; // {code, gate, client, joining: Map, timer}
  // Opening/reissuing are async endpoint calls. Without in-flight
  // guards, a double click (or the invite-link request racing the
  // button) created a second meeting whose code/index then disagreed
  // with the one on screen, and concurrent reissues could leave the
  // screen showing a code the endpoint had already replaced.
  let openingAcceptance = null;
  let reissuingCode = false;

  // Status line under the share frame. (Calls existed without a
  // definition, so these messages never showed; define it here.)
  function setSharedTabsStatus(text, isError) {
    if (!sharedTabsStatus) return;
    sharedTabsStatus.textContent = text || '';
    sharedTabsStatus.classList.toggle('error', !!isError);
  }

  function setHostStatus(text, detail) {
    const clean = String(text).replace(/^●\s*/, '');
    const active = /共有中|セッション中/.test(clean);
    hostStatus.innerHTML = (active && window.MPIcons
      ? window.MPIcons.svg('screenShare') : '') + '<span></span>';
    hostStatus.querySelector('span').textContent = clean;
    hostStatus.title = detail || clean;
  }

  // Shared tabs, one row per tab (the popup shows the same list).
  // A tab can have several explicitly shared page entries; the row
  // uses the explicit page the tab currently shows, or the latest
  // explicit page while the host is on an unshared page (Loop's page
  // list). Pages never explicitly shared have no entry at all.
  // Clicking a title brings that tab (and its window) to the front;
  // a closed tab is shown but cannot be clicked.
  async function stopOneSharedTab(page, activeCount) {
    // One press: stopping sharing is reversible (share again) and
    // the session/participants continue, so no confirm step. The
    // two-press confirm is only for ending the session, which
    // disconnects participants (real device 2026-12-27: the
    // armed first press read as "no reaction").
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'stop-sharing-tab', tabId: page.tabId,
      });
      if (res && res.state) renderSharedTabs(res.state);
      setSharedTabsStatus(res && res.ok
        ? (activeCount > 1
          ? 'このタブだけ共有を停止しました。' +
            (stoppedTabVisibility === 'hide'
              ? '参加者側の一覧と画面からも消えました。'
              : '') +
            '注釈は残っています。'
          : '共有を停止しました。セッションは続いていて、' +
            (stoppedTabVisibility === 'hide'
              ? '参加者側の一覧と画面からは消えました。'
              : '') +
            '注釈は残っています。')
        : '共有を停止できませんでした: ' + ((res && res.error) || '不明'),
        !(res && res.ok));
    } catch (e) {
      setSharedTabsStatus(
        '共有を停止できませんでした: ' + (e && e.message || e), true);
    }
  }

  async function stopAllSharedTabs(activeCount) {
    // One press, like stopOneSharedTab (reversible).
    try {
      const res = await chrome.runtime.sendMessage(
        { type: 'stop-all-sharing' });
      if (res && res.state) renderSharedTabs(res.state);
      setSharedTabsStatus(res && res.ok
        ? '全ての共有を停止しました。セッションは続いていて、' +
          '参加者は接続したままです。' +
          (stoppedTabVisibility === 'hide'
            ? 'タブは参加者側の一覧と画面から消えました。'
            : '') +
          '注釈は残っています。'
        : '共有を停止できませんでした: ' +
          ((res && res.error) || '不明'), !(res && res.ok));
    } catch (e) {
      setSharedTabsStatus(
        '共有を停止できませんでした: ' + (e && e.message || e), true);
    }
  }

  // 「非表示」/「表示」: the per-tab visibility toggle, offered
  // in both stopped-tab settings. On a shared tab 「非表示」
  // stops and hides in one press; on a stopped tab it just
  // removes it from the participant side, and 「表示」 brings
  // it back without resuming the share.
  async function toggleTabVisibility(page, hidden) {
    try {
      const res = await chrome.runtime.sendMessage({
        type: hidden
          ? 'show-tab-to-participants'
          : 'hide-tab-from-participants',
        pageId: page.pageId, tabId: page.tabId,
      });
      if (res && res.state) renderSharedTabs(res.state);
      setSharedTabsStatus(res && res.ok
        ? (hidden
          ? 'このタブを参加者側の一覧と画面に再び表示しました。' +
            '共有は再開していません。'
          : 'このタブを参加者側の一覧と画面から消しました。' +
            '注釈は保持され、「表示」で戻せます。')
        : (hidden ? '参加者側に表示できませんでした: '
          : '参加者側から消せませんでした: ') +
          ((res && res.error) || '不明'), !(res && res.ok));
    } catch (e) {
      setSharedTabsStatus(
        (hidden ? '参加者側に表示できませんでした: '
          : '参加者側から消せませんでした: ') +
          (e && e.message || e), true);
    }
  }

  function hideTabButton(page, active, hidden) {
    const button = document.createElement('button');
    button.className = 'hide-one-tab outlined';
    button.dataset.hidePageId = page.pageId;
    window.MPIcons.setButton(button,
      hidden ? 'visibility' : 'visibilityOff',
      window.MPShapes.hideTabButtonLabel(hidden));
    button.title = window.MPShapes.hideTabButtonTitle(active, hidden);
    button.setAttribute('aria-pressed', hidden ? 'true' : 'false');
    button.addEventListener('click',
      () => toggleTabVisibility(page, hidden));
    return button;
  }

  function sharedTabRow(page, active, activeCount) {
    const row = document.createElement('div');
    row.className = 'shared-tab-row' + (active ? '' : ' inactive');
    const button = document.createElement('button');
    button.className = 'shared-tab';
    button.dataset.pageId = page.pageId;
    button.dataset.tabId = String(page.tabId);
    button.disabled = !!page.tabClosed;
    button.title = page.tabClosed
      ? page.title + '\n' + page.url + '\n閉じたタブのため開けません（注釈は保持）'
      : page.title + '\n' + page.url + '\nクリックでこのタブを開きます';
    button.insertAdjacentHTML('afterbegin',
      window.MPIcons ? window.MPIcons.svg('tab') : '');
    const title = document.createElement('span');
    title.className = 'shared-tab-title';
    title.textContent = page.title || page.url;
    button.appendChild(title);
    const badges = window.MPShapes.sharedTabMarks(page, active)
      .map((text) => [text,
        text === '表示中' ? 'host-current'
          : (text === '閉じたタブ' || text === '共有停止済み')
            ? 'inactive-badge' : '']);
    for (const [text, cls] of badges) {
      const badge = document.createElement('span');
      badge.className = 'badge shared-tab-badge' + (cls ? ' ' + cls : '');
      if (text === '表示中' && window.MPIcons) {
        badge.insertAdjacentHTML('afterbegin',
          window.MPIcons.svg('visibility'));
      }
      badge.appendChild(document.createTextNode(text));
      button.appendChild(badge);
    }
    // No URL line under the title: Loop URLs are one huge token
    // and made each row many lines tall (real device 2026-12-23).
    // The URL stays in the button tooltip for identification.
    button.addEventListener('click', async () => {
      setSharedTabsStatus('', false);
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'focus-shared-tab',
          pageId: page.pageId,
          tabId: page.tabId,
          url: page.url,
          title: page.title,
        });
        if (!res || !res.ok) {
          setSharedTabsStatus(
            (res && res.error) ||
            'タブを開けませんでした。セッション画面を再読み込みして、もう一度選んでください。',
            true);
        }
      } catch (e) {
        setSharedTabsStatus(
          'タブを開けませんでした。セッション画面を再読み込みして、もう一度選んでください。',
          true);
      }
    });
    row.appendChild(button);

    if (active) {
      const stopButton = document.createElement('button');
      stopButton.className = 'stop-one-tab danger-outlined';
      stopButton.dataset.stopTabId = String(page.tabId);
      window.MPIcons.setButton(stopButton, 'screenShareOff',
        window.MPShapes.stopTabButtonLabel());
      stopButton.title =
        window.MPShapes.stopTabButtonTitle(activeCount);
      stopButton.addEventListener('click', () =>
        stopOneSharedTab(page, activeCount));
      row.appendChild(stopButton);
      row.appendChild(hideTabButton(page, true));
    }
    return row;
  }

  function renderSharedTabs(state) {
    lastSharedTabsState = state;
    // `tabShared` is the background's authoritative flag: the tab
    // still has an explicitly shared page in the session, even while
    // the host is on an unshared page in that tab. Stopped and
    // closed tabs remain known only so their annotations stay
    // visible/exportable; they must not look currently shared.
    const { active: activeRows } =
      window.MPShapes.classifySharedTabs(state.pages);
    if (!activeRows.length && !state.sessionActive) stopArmer.clear();

    stopAllSharingButton.disabled = activeRows.length === 0;
    stopAllSharingButton.title = activeRows.length
      ? '現在共有中のタブをすべて止めます。セッション・招待コード・' +
        '参加者の接続は維持されます'
      : '共有中のタブが無いため、止めるものはありません';
    window.MPIcons.setButton(stopAllSharingButton, 'screenShareOff',
      '全ての共有を停止');
    if (endSessionButton) {
      // Sharing alone is not a started session: nothing to end
      // until an invite code has been issued (2026-12-27).
      endSessionButton.disabled = !state.sessionStarted;
      endSessionButton.title = state.sessionStarted
        ? 'セッションを終了します。参加者は切断され、招待コードは' +
          '無効になります'
        : 'セッションを開始していないため、終了するものは' +
          'ありません（共有だけの状態です）';
      window.MPIcons.setButton(endSessionButton, 'stopCircle',
        stopArmer.isArmed('end')
          ? '本当にセッションを終了する？'
          : 'セッションを終了する');
      endSessionButton.classList.toggle('armed', stopArmer.isArmed('end'));
    }
    renderWindowList();
    // The invite status depends on sessionActive too (a session
    // whose new joins are closed still reads as in-session).
    renderAcceptance();
  }

  // One window list (layout v13): shared tabs are always visible
  // outside the fold; every other tab sits in that window's fold.
  // The list re-renders on every state broadcast, so the open
  // state must live outside the DOM or folds would snap shut.
  const openShareableWindows = new Set();
  let lastShareableTabs = [];

  function otherTabRow(tab, inactivePage, activePage, tabPages) {
    // A tab can hold several retained pages; the row shows one
    // representative, but hiding acts on the whole tab. The
    // button/badge therefore follow all of the tab's pages: if
    // any page is still visible to participants the button
    // stays, and the badge shows only when every page is hidden.
    const pagesOfTab = tabPages && tabPages.length
      ? tabPages : (inactivePage ? [inactivePage] : []);
    const visiblePage = pagesOfTab.find(
      (p) => !p.hiddenFromParticipants) || null;
    const allHidden = pagesOfTab.length > 0 && !visiblePage;
    const row = document.createElement('div');
    row.className = 'tab-row shareable-tab-row';
    const text = document.createElement('span');
    text.className = 'tab-text shareable-tab-text';
    const titleText = document.createElement(
      inactivePage ? 'button' : 'span');
    titleText.className = 'tab-title-text' +
      (inactivePage ? ' tab-title-button' : '');
    titleText.textContent = tab ? tab.title : inactivePage.title;
    if (inactivePage) {
      // A stopped tab can be shown again without resuming the
      // share (the old inactive row's title did this).
      const focusTabId = tab ? tab.tabId : inactivePage.tabId;
      const focusWindowId = tab ? tab.windowId : inactivePage.windowId;
      titleText.disabled = !tab || !!inactivePage.tabClosed;
      titleText.title = titleText.disabled
        ? '閉じたタブのため、表示できません（注釈は保持）'
        : 'このタブを表示します（共有は再開しません）';
      titleText.addEventListener('click', async () => {
        setSharedTabsStatus('', false);
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'focus-shared-tab',
            tabId: focusTabId, windowId: focusWindowId,
          });
          if (!res || !res.ok) {
            setSharedTabsStatus(
              'タブを表示できませんでした: ' +
                ((res && res.error) || '不明'), true);
          }
        } catch (e) {
          setSharedTabsStatus(
            'タブを表示できませんでした: ' +
              (e && e.message || e), true);
        }
      });
    }
    text.appendChild(titleText);
    const badges = [];
    if (tab && tab.windowFocused && tab.active) {
      badges.push(['表示中', 'host-current']);
    }
    if (inactivePage) {
      badges.push(['注釈は保持', 'inactive-badge']);
      if (inactivePage.objectCount) {
        badges.push(['注釈 ' + inactivePage.objectCount, '']);
      }
      if (inactivePage.tabClosed) badges.push(['閉じたタブ', 'inactive-badge']);
      if (allHidden) {
        badges.push(['参加者側では非表示', 'inactive-badge']);
      }
    } else if (tab && tab.tabHasSharedPage) {
      badges.push(['別ページを共有中', '']);
    }
    for (const [label, cls] of badges) {
      const badge = document.createElement('span');
      badge.className = 'badge' + (cls ? ' ' + cls : '');
      if (label === '表示中' && window.MPIcons) {
        badge.insertAdjacentHTML('afterbegin',
          window.MPIcons.svg('visibility'));
      }
      badge.appendChild(document.createTextNode(label));
      text.appendChild(badge);
    }
    text.title = tab ? tab.url : inactivePage.url;
    const button = document.createElement('button');
    button.className = 'tonal';
    if (!tab) {
      // The tab is gone (closed, or showing a page that cannot be
      // shared): its annotations stay, but there is nothing to
      // start from here.
      button.disabled = true;
      button.title = inactivePage.tabClosed
        ? '閉じたタブのため、共有を再開できません（注釈は保持）'
        : 'このタブで共有できるページを表示してから開始してください';
    } else {
      button.title = activePage
        ? 'このページも共有に追加します'
        : inactivePage
          ? 'このタブの共有を再開します（保持している注釈が戻ります）'
          : 'このタブの共有を開始します';
      button.addEventListener('click', async () => {
        // Starting a new meeting clears the ended meeting's
        // annotations (clean start). If they are still unsaved,
        // say so before they are gone.
        if (archiveUnsaved &&
            !(lastSharedTabsState && lastSharedTabsState.sessionActive) &&
            !window.confirm(
          '前回のセッションの注釈が未保存です。新しい共有を始めると' +
          '前回の注釈は引き継がれず、まっさらな状態で始まります。' +
          '再開・保存・破棄は右列の「セッション状態の保存」「以前のセッションを再開」ボックスで選べます。続けますか？')) {
          return;
        }
        button.disabled = true;
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'start-sharing', tabId: tab.tabId,
          });
          startSharingStatus.textContent = res && res.ok
            ? '「' + tab.title + '」の共有を開始しました。'
            : '共有を開始できませんでした: ' +
              ((res && res.error) || '不明');
          if (res && res.state) renderSharedTabs(res.state);
        } catch (e) {
          startSharingStatus.textContent =
            '共有を開始できませんでした: ' + (e && e.message || e);
        }
        renderShareableTabs();
      });
    }
    window.MPIcons.setButton(button, 'screenShare', '開始');
    row.appendChild(text);
    if (inactivePage && !activePage) {
      row.appendChild(hideTabButton(
        visiblePage || inactivePage, false, allHidden));
    }
    row.appendChild(button);
    return row;
  }

  function renderWindowList() {
    if (!shareableTabList) return;
    const state = lastSharedTabsState;
    const { active: activeRows, inactive: inactiveRows } = state
      ? window.MPShapes.classifySharedTabs(state.pages)
      : { active: [], inactive: [] };
    const activeByTab = new Map(activeRows.map((p) => [p.tabId, p]));
    const inactiveByTab = new Map(inactiveRows.map((p) => [p.tabId, p]));

    const windows = new Map();
    let order = 0;
    const windowFor = (windowId) => {
      if (!windows.has(windowId)) {
        windows.set(windowId, {
          windowId, order: order++, tabs: [], activePages: [],
          inactivePages: [], focused: false, type: 'normal',
          state: 'normal',
        });
      }
      return windows.get(windowId);
    };
    for (const tab of lastShareableTabs) {
      const win = windowFor(tab.windowId);
      win.tabs.push(tab);
      win.focused = win.focused || !!tab.windowFocused;
      win.type = tab.windowType || win.type;
      win.state = tab.windowState || win.state;
    }
    for (const page of activeRows) {
      windowFor(page.windowId).activePages.push(page);
    }
    for (const page of inactiveRows) {
      windowFor(page.windowId).inactivePages.push(page);
    }
    // Windows with a shared tab first, so a shared tab is never
    // pushed out of sight by many other windows.
    const sorted = Array.from(windows.values()).sort((a, b) =>
      Number(b.activePages.length > 0) -
        Number(a.activePages.length > 0) ||
      Number(b.focused) - Number(a.focused) ||
      a.order - b.order);

    shareableTabsEmpty.hidden = sorted.length > 0;
    shareableTabList.textContent = '';
    let windowIndex = 0;
    for (const win of sorted) {
      windowIndex++;
      const box = document.createElement('div');
      box.className = 'window-box shareable-window';
      const head = document.createElement('div');
      head.className = 'window-head';
      head.insertAdjacentHTML('afterbegin',
        window.MPIcons ? window.MPIcons.svg('window') : '');
      const name = document.createElement('span');
      name.className = 'window-name';
      name.textContent = win.type === 'app'
        ? 'PWAアプリウィンドウ' : 'ウィンドウ ' + windowIndex;
      head.appendChild(name);
      const headBadges = [];
      if (win.activePages.length) {
        headBadges.push(['共有中 ' + win.activePages.length, 'host-current']);
      }
      if (win.focused) headBadges.push(['表示中', '']);
      if (win.state === 'minimized') headBadges.push(['最小化中', '']);
      for (const [label, cls] of headBadges) {
        const badge = document.createElement('span');
        badge.className = 'badge' + (cls ? ' ' + cls : '');
        badge.textContent = label;
        head.appendChild(badge);
      }
      box.appendChild(head);

      for (const page of win.activePages) {
        box.appendChild(sharedTabRow(page, true, activeRows.length));
      }

      const otherRows = [];
      const mergedInactive = new Set();
      for (const tab of win.tabs) {
        const activePage = activeByTab.get(tab.tabId);
        // The shared tab itself is already shown above; a shared
        // tab showing an unshared page still offers that page here.
        if (activePage && tab.shared) continue;
        // Retained annotations belong to the page they were made
        // on: merge only when the tab still shows that page. A
        // tab that moved to another URL gets its own plain row,
        // and the retained page stays as a separate row below.
        const inactivePage = inactiveByTab.get(tab.tabId);
        const merged = inactivePage && inactivePage.url === tab.url
          ? inactivePage : null;
        if (merged) mergedInactive.add(merged.pageId);
        otherRows.push(otherTabRow(tab, merged, activePage,
          (state.pages || []).filter((p) => p.tabId === tab.tabId)));
      }
      for (const page of win.inactivePages) {
        if (!mergedInactive.has(page.pageId)) {
          otherRows.push(otherTabRow(null, page, null,
            (state.pages || []).filter((p) =>
              page.tabId >= 0 ? p.tabId === page.tabId
                : p.pageId === page.pageId)));
        }
      }
      if (otherRows.length) {
        const details = document.createElement('details');
        details.className = 'other-tabs';
        details.dataset.windowId = String(win.windowId);
        details.open = openShareableWindows.has(win.windowId);
        details.addEventListener('toggle', () => {
          if (details.open) openShareableWindows.add(win.windowId);
          else openShareableWindows.delete(win.windowId);
        });
        const summary = document.createElement('summary');
        summary.insertAdjacentHTML('afterbegin',
          window.MPIcons
            ? window.MPIcons.svg('chevronRight', 'fold-chevron') : '');
        summary.appendChild(document.createTextNode(
          (win.activePages.length ? '他のタブ（' : 'タブ（') +
          otherRows.length + '）を表示'));
        summary.title = '開くと、このウィンドウのタブが表示されます';
        details.appendChild(summary);
        for (const row of otherRows) details.appendChild(row);
        box.appendChild(details);
      }
      shareableTabList.appendChild(box);
    }
  }

  async function renderShareableTabs() {
    if (!shareableTabList) return;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'list-shareable-tabs',
      });
      lastShareableTabs = (res && res.tabs) || [];
    } catch (e) { /* background restarting; next state refresh retries */ }
    renderWindowList();
  }

  // --- session archive: save / record / resume -----------------------
  async function fetchArchive() {
    const res = await chrome.runtime.sendMessage({ type: 'get-archive' });
    if (!res || !res.ok) {
      throw new Error((res && res.error) || '保存ファイルを作れませんでした。');
    }
    // archiveRev identifies this exact snapshot: marking saved with
    // it must not cover a change that landed while saving.
    return { archive: res.archive, archiveRev: res.archiveRev };
  }

  async function renderAnnotationList() {
    if (!annotationList) return;
    let annotations = [];
    let pages = [];
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'list-annotations',
      });
      annotations = (res && res.annotations) || [];
      pages = (res && res.pages) || [];
    } catch (e) { /* background restarting */ }
    const titleByPage = new Map(pages.map((page) => [page.pageId, page.title]));
    annotationList.textContent = '';
    annotationListEmpty.hidden = annotations.length > 0;
    if (annotationListTitle) {
      annotationListTitle.textContent =
        '注釈一覧（' + annotations.length + '件）';
    }
    for (const obj of annotations) {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = !!obj.resolved;
      checkbox.title = '解決済みにする／戻す';
      checkbox.addEventListener('change', async () => {
        try {
          await chrome.runtime.sendMessage({
            type: 'host-resolve-object',
            id: obj.id, resolved: checkbox.checked,
          });
        } catch (e) { /* state broadcast resyncs */ }
      });
      const dot = document.createElement('span');
      dot.className = 'roster-color-dot';
      dot.style.background = obj.color || '#757575';
      const text = document.createElement('span');
      const typeLabel = window.MPArchive.typeLabel(obj);
      text.textContent =
        (obj.ownerName || '名前未定') + '・' + typeLabel +
        (obj.text ? '「' + obj.text + '」' : '') +
        '（' + (titleByPage.get(obj.pageId) || '') + '）' +
        (obj.carriedOver ? '［前回以前から引き継ぎ］' : '') +
        (obj.resolved
          ? '［解決済み: ' + (obj.resolvedBy || '') + '］' : '');
      label.append(checkbox, dot, text);
      li.appendChild(label);
      annotationList.appendChild(li);
    }
  }

  function renderArchive(state) {
    const archive = state.archive || {};
    archiveUnsaved = !!archive.unsaved;
    archiveObjectCount = archive.objectCount || 0;
    // The save/export box appears when sharing has stopped and
    // annotations remain. It stays after saving (with a saved
    // note) so the record HTML / PDF / Markdown exports remain
    // reachable; hiding the whole box on save stranded them
    // (reported 2026-12-23). While sharing, saving is not
    // offered: the meeting is still going.
    // Always-present box (0.5.5): state changes are shown by
    // wording and enable/disable, never by the box appearing,
    // so the layout does not jump.
    const ended = !state.sessionActive && archive.objectCount > 0;
    const canSave = !state.sharing && archive.objectCount > 0;
    archiveSaveBox.hidden = false;
    archiveSaveTitle.textContent = state.sharing
      ? 'セッション中（注釈 ' + archive.objectCount + ' 件）'
      : state.sessionActive
        ? 'セッション中・共有停止中（注釈 ' + archive.objectCount + ' 件）'
      : archive.objectCount === 0
        ? '注釈なし'
        : archive.interrupted
          ? '前回が途中で終了（注釈 ' + archive.objectCount + ' 件）'
          : archiveUnsaved
            ? '未保存（注釈 ' + archive.objectCount + ' 件）'
            : '保存済み（注釈 ' + archive.objectCount + ' 件）';
    archiveSaveNote.textContent = ended
      ? '再開・保存・破棄を選べます'
      : state.sharing
        ? '共有中は保存できません。全ての共有を停止すると保存できます'
        : state.sessionActive && archive.objectCount > 0
          ? '保存・書き出しができます。再開・破棄はセッション終了後です'
          : archive.objectCount === 0
            ? '注釈が無いため、保存するものはありません'
            : '';
    archiveSaveNote.title = archive.interrupted
      ? '共有していたタブやウィンドウが閉じた、または拡張が' +
        '再起動したため、停止の操作なしに終わりました。' +
        '前回のページを開いて「再開する」を押すと注釈を' +
        '引き継いで続けられます。選ばずに新しい共有を始めた' +
        '場合も、前回の注釈は引き継がれません。'
      : '保存すると画面・注釈・参加者の一覧を含む保存ファイルが' +
        'ダウンロードされ、次回読み込んで再開できます。' +
        '選ばずに新しい共有を始めた場合は引き継がれません。';
    const saveReason = state.sharing
      ? '共有中は保存できません。全ての共有を停止すると保存できます'
      : archive.objectCount === 0
        ? '注釈が無いため、保存するものはありません' : '';
    for (const [btn, what] of [
      [saveArchiveButton, '画面・注釈・参加者の一覧を保存します'],
      [exportRecordButton, '記録HTMLを書き出します'],
      [exportPdfButton, '記録を開き、印刷ダイアログからPDFに保存します'],
      [exportMarkdownButton, '注釈をMarkdownで書き出します'],
      [resumeSessionButton, '前回のページを開いた状態で押すと、注釈を引き継いで共有を再開します'],
      [discardSessionButton, '注釈を保存せずに消します'],
    ]) {
      const isResumeOrDiscard =
        btn === resumeSessionButton || btn === discardSessionButton;
      btn.disabled = isResumeOrDiscard ? !ended : !canSave;
      btn.title = (isResumeOrDiscard ? ended : canSave)
        ? what
        : isResumeOrDiscard && state.sessionActive
          ? 'セッション終了後に操作できます'
          : saveReason;
    }
    clearCarriedButton.disabled = !archive.carriedCount;
    clearCarriedButton.title = archive.carriedCount
      ? '前回以前から引き継いだ注釈をまとめて消します'
      : '引き継いだ注釈が無いため、消すものはありません';
    showResolvedCheckbox.checked = archive.showResolved !== false;
    renderAnnotationList();
  }

  saveArchiveButton.addEventListener('click', async () => {
    try {
      const { archive, archiveRev } = await fetchArchive();
      window.MPArchive.downloadBlob(
        new Blob([JSON.stringify(archive, null, 2)],
          { type: 'application/json' }),
        window.MPArchive.archiveFilename(archive, 'json'));
      const res = await chrome.runtime.sendMessage(
        { type: 'mark-archive-saved', archiveRev });
      // Apply the response state directly instead of relying only
      // on the port broadcast: if that broadcast is missed (relay
      // port dropped / worker restarted), archiveUnsaved stayed
      // true and the close warning appeared even after saving
      // (real-device report 2026-12-23).
      if (res && res.state) renderArchive(res.state);
      else if (!res || res.saved !== false) archiveUnsaved = false;
      archiveStatus.textContent = res && res.saved === false
        ? '保存中に注釈が変わりました。もう一度保存してください'
        : '保存しました';
    } catch (e) {
      archiveStatus.textContent =
        '保存できませんでした: ' + (e && e.message || e);
    }
  });

  resumeSessionButton.addEventListener('click', async () => {
    resumeSessionButton.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage(
        { type: 'resume-ended-session' });
      if (res && res.ok) {
        archiveStatus.textContent =
          'セッションを再開しました。注釈 ' + res.restoredCount +
          ' 件を引き継いでいます（「前回以前」の印が付きます）。' +
          (res.skippedPages && res.skippedPages.length
            ? '開かれていないページ（' + res.skippedPages.join('、') +
              '）の注釈は一覧に残しています。'
            : '');
        if (res.state) {
          renderSharedTabs(res.state);
          renderArchive(res.state);
        }
      } else {
        archiveStatus.textContent =
          (res && res.error) || '再開できませんでした。';
      }
    } catch (e) {
      archiveStatus.textContent =
        '再開できませんでした: ' + (e && e.message || e);
    }
    resumeSessionButton.disabled = false;
  });

  let armedDiscardSession = false;
  let armedDiscardSessionTimer = null;
  discardSessionButton.addEventListener('click', async () => {
    if (!armedDiscardSession) {
      armedDiscardSession = true;
      window.MPIcons.setButton(discardSessionButton, 'delete',
        '本当に破棄する？');
      discardSessionButton.classList.add('armed');
      archiveStatus.textContent =
        '残っている注釈を保存せずに消します。もう一度押すと破棄します。';
      clearTimeout(armedDiscardSessionTimer);
      armedDiscardSessionTimer = setTimeout(() => {
        armedDiscardSession = false;
        window.MPIcons.setButton(discardSessionButton, 'delete',
          '残っている注釈を破棄する');
        discardSessionButton.classList.remove('armed');
      }, 3000);
      return;
    }
    clearTimeout(armedDiscardSessionTimer);
    armedDiscardSession = false;
    window.MPIcons.setButton(discardSessionButton, 'delete',
      '残っている注釈を破棄する');
    discardSessionButton.classList.remove('armed');
    try {
      const res = await chrome.runtime.sendMessage(
        { type: 'discard-ended-session' });
      archiveStatus.textContent = res && res.ok
        ? '前回の注釈を破棄しました。次のセッションはまっさらな状態で始められます。'
        : '破棄できませんでした: ' + ((res && res.error) || '不明');
      if (res && res.state) {
        renderSharedTabs(res.state);
        renderArchive(res.state);
      }
    } catch (e) {
      archiveStatus.textContent =
        '破棄できませんでした: ' + (e && e.message || e);
    }
  });

  exportRecordButton.addEventListener('click', async () => {
    try {
      const { archive } = await fetchArchive();
      window.MPArchive.downloadBlob(
        new Blob([window.MPArchive.buildRecordHtml(archive)],
          { type: 'text/html' }),
        window.MPArchive.archiveFilename(archive, 'html'));
      archiveStatus.textContent =
        '記録HTMLを書き出しました。ブラウザでそのまま開けます。';
    } catch (e) {
      archiveStatus.textContent =
        '書き出せませんでした: ' + (e && e.message || e);
    }
  });

  exportPdfButton.addEventListener('click', async () => {
    try {
      const { archive } = await fetchArchive();
      const html = window.MPArchive.buildRecordHtml(archive,
        { autoPrint: true });
      const url = URL.createObjectURL(
        new Blob([html], { type: 'text/html' }));
      const win = window.open(url, '_blank');
      if (win) {
        // The record's inline auto-print script is blocked here:
        // a blob opened from an extension page inherits the
        // extension CSP (script-src 'self'), unlike the participant
        // page's https origin where it runs. Call print() from the
        // opener instead (same-origin blob), once it has loaded.
        let printed = false;
        const tryPrint = () => {
          if (printed || win.closed) return;
          try {
            if (win.document.readyState !== 'complete') return;
            printed = true;
            win.focus();
            win.print();
            archiveStatus.textContent =
              '記録を開きました。印刷ダイアログで「PDFに保存」を' +
              '選んでください。';
          } catch (e) { /* user can print manually with Ctrl+P */ }
        };
        const timer = setInterval(() => {
          tryPrint();
          if (printed || win.closed) clearInterval(timer);
        }, 200);
        setTimeout(() => clearInterval(timer), 10000);
        tryPrint();
      }
      if (!win) {
        window.MPArchive.downloadBlob(new Blob([html], { type: 'text/html' }),
          window.MPArchive.archiveFilename(archive, 'html'));
        archiveStatus.textContent =
          '新しいタブを開けなかったため、記録HTMLをダウンロード' +
          'しました。開いて印刷ダイアログからPDFに保存できます。';
      } else {
        archiveStatus.textContent =
          '記録を開きました。印刷ダイアログで「PDFに保存」を' +
          '選んでください。';
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      archiveStatus.textContent =
        'PDF用の記録を開けませんでした: ' + (e && e.message || e);
    }
  });

  exportMarkdownButton.addEventListener('click', async () => {
    try {
      const { archive } = await fetchArchive();
      window.MPArchive.downloadBlob(
        new Blob([window.MPArchive.buildMarkdown(archive)],
          { type: 'text/markdown' }),
        window.MPArchive.archiveFilename(archive, 'md'));
      archiveStatus.textContent =
        'Markdownのセッションメモを書き出しました。';
    } catch (e) {
      archiveStatus.textContent =
        '書き出せませんでした: ' + (e && e.message || e);
    }
  });

  if (importArchiveButton) {
    importArchiveButton.addEventListener('click', () => {
      importArchiveInput.click();
    });
  }
  importArchiveInput.addEventListener('change', async () => {
    const file = importArchiveInput.files && importArchiveInput.files[0];
    importArchiveInput.value = '';
    if (!file) return;
    if (importArchiveName) importArchiveName.textContent = file.name;
    try {
      const archive = JSON.parse(await file.text());
      const check = window.MPArchive.validateArchive(archive);
      if (!check.ok) throw new Error(check.error);
      const res = await chrome.runtime.sendMessage({
        type: 'import-archive', archive,
      });
      if (!res || !res.ok) {
        throw new Error((res && res.error) || '読み込めませんでした。');
      }
      let text = res.restoredCount
        ? '注釈 ' + res.restoredCount + ' 件を「' +
          res.restoredPages.join('」「') + '」へ復元しました。' +
          '「前回以前」の印が付いています。'
        : '復元できる注釈がありませんでした。';
      if (res.skippedPages && res.skippedPages.length) {
        text += ' 次のページは開かれていないため復元していません: ' +
          res.skippedPages.join('、') +
          '。対象ページを開いてから、もう一度読み込んでください。';
      }
      archiveStatus.textContent = text;
    } catch (e) {
      archiveStatus.textContent =
        '読み込めませんでした: ' + (e && e.message || e);
    }
  });

  clearCarriedButton.addEventListener('click', async () => {
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'clear-carried-objects',
      });
      archiveStatus.textContent = res && res.ok
        ? '引き継いだ注釈 ' + res.removed + ' 件を消しました。'
        : '消せませんでした。';
    } catch (e) {
      archiveStatus.textContent =
        '消せませんでした: ' + (e && e.message || e);
    }
  });

  showResolvedCheckbox.addEventListener('change', async () => {
    try {
      await chrome.runtime.sendMessage({
        type: 'set-show-resolved', show: showResolvedCheckbox.checked,
      });
    } catch (e) { /* state broadcast resyncs */ }
  });

  // Unsaved annotations live only in the background worker's memory;
  // warn before this page closes so the save is not forgotten.
  window.addEventListener('beforeunload', (event) => {
    if (!archiveUnsaved) return;
    event.preventDefault();
    event.returnValue = '';
  });

  function connectBackground() {
    port = chrome.runtime.connect({ name: 'host-relay' });
    port.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === 'remote-send') {
        const peer = peers.get(msg.peerId);
        if (peer) sendToPeer(peer, msg.msg);
      } else if (msg.type === 'meeting-ended') {
        // The whole meeting ended: close every participant channel
        // from that meeting and invalidate the join code, so nobody
        // silently rejoins the next meeting. Peers/acceptance
        // created after the end (explicitly for the next meeting)
        // are left alone. The sharing-ended message itself already
        // travelled over each channel just before this.
        endPeersForMeetingEnd(msg.endedAt || Date.now());
      } else if (msg.type === 'remote-leave') {
        const peer = peers.get(msg.peerId);
        if (peer) {
          peer.voluntaryLeave = true;
          setPeerStatus(peer, 'closed', '退席しました');
          setTimeout(() => {
            try { if (peer.dc) peer.dc.close(); } catch (e) {}
            try { peer.pc.close(); } catch (e) {}
          }, 300);
        }
      } else if (msg.type === 'invite-link-request') {
        // Asked from the sharing indicator on the shared page:
        // open acceptance if needed, wait briefly for the Pusher
        // subscription, and return the link to that page so the
        // host can copy it without leaving the shared window.
        (async () => {
          let link = buildInviteLink();
          if (!link) {
            await openAcceptance();
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
              link = buildInviteLink();
              if (link && acceptance && acceptance.diag.subscribed) break;
              if (!acceptance) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            link = buildInviteLink();
          }
          notifyBackground({
            type: 'invite-link-result',
            tabId: msg.tabId,
            link: link || null,
            error: link ? null
              : (pusherConfigComplete
                ? 'セッションを開始できませんでした。セッション画面の状態を' +
                  '確認して、もう一度お試しください。'
                : window.MPPusherSignaling.CONFIG_INCOMPLETE_MESSAGE),
          });
        })();
      } else if (msg.type === 'remote-peer-info') {
        const peer = peers.get(msg.peerId);
        if (peer && msg.name) {
          peer.name = msg.name;
          renderPeer(peer);
        }
      } else if (msg.type === 'state') {
        const s = msg.state;
        hiddenPageIds = new Set((s.pages || [])
          .filter((p) => p.hiddenFromParticipants)
          .map((p) => p.pageId));
        // Drop frames of newly hidden pages still waiting to go
        // out (Greptile review 2026-12-27).
        for (const peer of peers.values()) {
          if (peer.pendingScreenshots) {
            for (const pageId of peer.pendingScreenshots.keys()) {
              if (hiddenPageIds.has(pageId)) {
                peer.pendingScreenshots.delete(pageId);
              }
            }
          }
        }
        nameEntryMode = s.settings && s.settings.nameEntryMode || null;
        window.MPShapes.syncNameEntryInputs(
          nameEntryModeInputs, nameEntryMode);
        agentParticipation = s.settings
          ? s.settings.agentParticipation : null;
        window.MPShapes.syncAgentParticipationCheckbox(
          agentParticipationCheckbox, agentParticipation);
        inviteCodeDurationMinutes = s.settings
          ? s.settings.inviteCodeDurationMinutes : null;
        if (inviteCodeDurationMinutes != null &&
            inviteCodeDurationReadyResolve) {
          inviteCodeDurationReadyResolve();
          inviteCodeDurationReadyResolve = null;
        }
        window.MPShapes.syncInviteCodeDurationInputs(
          inviteCodeDurationInputs, inviteCodeDurationMinutes);
        stoppedTabVisibility = s.settings
          ? s.settings.stoppedTabVisibility : null;
        window.MPShapes.syncStoppedTabVisibilityInputs(
          stoppedTabVisibilityInputs, stoppedTabVisibility);
        applyInviteCodeDuration();
        renderAcceptance();
        // Another host page may have flipped it off: this page's
        // agent peers must disconnect too, not only the page
        // whose checkbox was touched.
        if (agentParticipation === false) disconnectAgentPeers();
        renderSharedTabs(s);
        renderArchive(s);
        renderShareableTabs();
        renderPresence(s.presenceEvents);
        participantCount = (s.participants || []).filter(
          (person) => person.status === 'connected').length;
        renderParticipantRoster(s.participants);
        const captureDiag = document.getElementById('capture-diagnostic');
        if (captureDiag && s.captureStats) {
          captureDiag.textContent =
            window.MPShapes.captureDiagnosticText(s.captureStats,
              { hostDetail: true });
        }
        captureWarning.hidden = false;
        captureWarning.textContent = s.captureWarning
          ? '⚠ 分割表示中は画面を送れません' : '';
        captureWarning.title = s.captureWarning || '';
        if (s.sharing) {
          setHostStatus('● 共有中（' +
            (s.sharedTabCount != null ? s.sharedTabCount
              : s.pages.filter((p) => p.shared).length) +
            'タブ・注釈 ' + s.objectCount + ' 件）',
            '招待コードを参加者へ伝えてください');
        } else if (s.sessionActive) {
          setHostStatus('セッション中・共有停止中（注釈 ' +
            s.objectCount + ' 件）',
            '参加者は接続したままです。タブを共有し直せます');
        } else if (s.archive && s.archive.interrupted &&
            s.archive.objectCount) {
          setHostStatus('前回が途中で終了（注釈 ' +
            s.archive.objectCount + ' 件）',
            '右列の「セッション状態の保存」「以前のセッションを再開」ボックスで再開・保存・破棄を選べます。選ばずに新しい共有を' +
            '始めても、前回の注釈は引き継がれません');
        } else if (s.pages && s.pages.length) {
          setHostStatus('セッションは終了（注釈 ' + s.objectCount + ' 件）',
            '共有を止めたタブと注釈は下の一覧に残っています');
        } else {
          setHostStatus('未共有',
            '共有したいタブで拡張アイコンから「共有開始」を' +
            '押してください（接続だけ先に済ませることもできます）');
        }
      }
    });
    port.onDisconnect.addListener(() => {
      // The relay to the background is gone (extension reload or
      // worker death). The data channels in this page would
      // otherwise keep participants looking connected to a stale
      // image, so end them explicitly. If this page's extension
      // context is still alive (worker restart), reconnect so the
      // restored leftover and its resume/save/discard choice show
      // here without a manual reload; after an extension reload
      // the context is invalid and only a reload can revive it.
      endAllPeers('interrupted');
      port = null;
      let contextAlive = false;
      try { contextAlive = !!(chrome.runtime && chrome.runtime.id); }
      catch (e) { contextAlive = false; }
      if (contextAlive && !pageGoingAway) {
        setHostStatus('拡張との接続が切れました。再接続しています…');
        setTimeout(connectBackground, 1000);
      } else {
        setHostStatus('拡張との接続が切れました。このページを再読み込みしてください。');
      }
    });
  }

  // Tell every connected participant the meeting is over, then
  // close the channels. Used when this page itself goes away
  // (closed/reloaded) or loses the background relay, so remote
  // participants land on the ended display at once instead of
  // waiting out a silent disconnect.
  function closePeerTransport(peer, delayMs) {
    const close = () => {
      try { if (peer.dc) peer.dc.close(); } catch (e) {}
      try { peer.pc.close(); } catch (e) {}
    };
    if (delayMs) setTimeout(close, delayMs);
    else close();
    if (peer.heartbeatTimer) clearInterval(peer.heartbeatTimer);
    peer.heartbeatTimer = null;
    clearPeerConnectWatch(peer);
  }

  // Whole-meeting end (background stopSharing): the participant
  // already received sharing-ended over the channel; now actually
  // close it (a short delay lets that message flush) and close
  // acceptance so the old code dies with the meeting. Rejoining
  // the next meeting takes a fresh code / manual exchange. This
  // is not the unexpected-drop path: a peer merely marked
  // disconnected during a meeting keeps its channel and revives.
  function endPeersForMeetingEnd(endedAt) {
    for (const peer of peers.values()) {
      if (peer.createdAt > endedAt) continue; // next meeting's peer
      if (peer.status === 'closed' && !peer.meetingEnded) {
        // Already left / was cut by hand: keep that record, but
        // make sure no transport lingers.
        closePeerTransport(peer, 0);
        continue;
      }
      peer.meetingEnded = true;
      setPeerStatus(peer, 'closed',
        'セッションが終了したため切断しました。再参加には新しい' +
        '招待コードが必要です。');
      closePeerTransport(peer, 300);
    }
    if (acceptance && acceptance.openedAt <= endedAt) {
      closeAcceptance('meeting-ended');
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent =
        'セッションを終了しました（旧招待コードは無効）。' +
        '次回は「セッションを開始する」で新しい招待コードを発行してください。';
      renderAcceptance();
    }
  }

  function endAllPeers(reason) {
    for (const peer of peers.values()) {
      if (peer.status !== 'closed') {
        peer.meetingEnded = true;
        try {
          if (peer.dc && peer.dc.readyState === 'open') {
            peer.send({ type: 'sharing-ended', reason });
          }
        } catch (e) { /* channel already gone */ }
        setPeerStatus(peer, 'closed',
          'セッションが終了したため切断しました。再参加には新しい' +
          '招待コードが必要です。');
      }
      closePeerTransport(peer, 0);
    }
    if (acceptance) closeAcceptance('closed');
  }
  let pageGoingAway = false;
  window.addEventListener('pagehide', () => {
    pageGoingAway = true;
    endAllPeers('host-page-closed');
  });

  function notifyBackground(msg) {
    if (port) {
      try { port.postMessage(msg); } catch (e) { /* page closing */ }
    }
  }

  for (const input of nameEntryModeInputs) {
    input.disabled = true;
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      // Optimistic: offers created right after the change already use
      // the new mode; the background broadcast confirms it.
      nameEntryMode = input.value;
      try {
        await chrome.runtime.sendMessage({
          type: 'set-name-entry-mode', mode: input.value,
        });
      } catch (e) { /* background will resync on reconnect */ }
    });
  }

  // 「エージェントの参加」 toggle. Flipping it off mid-meeting
  // disconnects connected agents at once (their annotations
  // stay) and refuses new agent joins; human participants are
  // unaffected. The reason rides the signal so the agent can
  // report why, instead of timing out in silence.
  function disconnectAgentPeers() {
    let count = 0;
    for (const peer of peers.values()) {
      if (!peer.signalOnly || peer.status === 'closed') continue;
      count++;
      sendSignal({
        kind: 'agent-event', to: peer.participantId,
        attemptId: peer.attemptId, event: 'agent-not-allowed',
      }, peer.codeUsed);
      clearInterval(peer.heartbeatTimer);
      peer.heartbeatTimer = null;
      setPeerStatus(peer, 'closed',
        '「エージェントの参加」をオフにしたため切断しました。' +
        '注釈は残っています。');
      notifyBackground({
        type: 'remote-close', peerId: peer.id,
        reason: 'disconnected',
      });
    }
    return count;
  }
  if (agentParticipationCheckbox) {
    agentParticipationCheckbox.disabled = true;
    agentParticipationCheckbox.addEventListener('change', async () => {
      const enabled = agentParticipationCheckbox.checked;
      // Optimistic, like the name-entry setting: joins arriving
      // right after the flip already see the new value.
      agentParticipation = enabled;
      if (!enabled) {
        const count = disconnectAgentPeers();
        pusherStatusHoldUntil = Date.now() + 10000;
        pusherStatus.textContent = count
          ? '「エージェントの参加」をオフにし、参加中の' +
            'エージェントを切断しました。'
          : '「エージェントの参加」をオフにしました。' +
            'エージェントの参加は受け付けません。';
        renderPusherDiagnostic();
      }
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'set-agent-participation', enabled,
        });
        if (res && !res.ok) {
          // Applied for this meeting, but not saved: say so,
          // instead of letting the stored value silently win
          // next time.
          pusherStatusHoldUntil = Date.now() + 10000;
          pusherStatus.textContent =
            '「エージェントの参加」の設定を保存できませんでした。' +
            '今回のセッションには適用されていますが、次回も同じに' +
            'するにはもう一度切り替えてください。';
          renderPusherDiagnostic();
        }
      } catch (e) { /* background will resync on reconnect */ }
    });
  }

  for (const input of inviteCodeDurationInputs) {
    input.disabled = true;
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      // Optimistic, like the other settings; the background
      // broadcast confirms it. The issued code's expiry follows
      // at once (within the server expiry).
      inviteCodeDurationMinutes = Number(input.value);
      applyInviteCodeDuration();
      renderAcceptance();
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'set-invite-code-duration',
          minutes: inviteCodeDurationMinutes,
        });
        if (res && !res.ok) {
          pusherStatusHoldUntil = Date.now() + 10000;
          pusherStatus.textContent =
            '「招待コードの持続期間」の設定を保存できませんでした。' +
            '今回のセッションには適用されていますが、次回も同じに' +
            'するにはもう一度選び直してください。';
          renderPusherDiagnostic();
        }
      } catch (e) { /* background will resync on reconnect */ }
    });
  }

  for (const input of stoppedTabVisibilityInputs) {
    input.disabled = true;
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      stoppedTabVisibility = input.value;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'set-stopped-tab-visibility', value: input.value,
        });
        if (res && !res.ok) {
          // Sync the radios from the background's confirmed
          // value so the display never disagrees with it.
          const confirmed = res.state && res.state.settings &&
            res.state.settings.stoppedTabVisibility;
          if (confirmed) {
            stoppedTabVisibility = confirmed;
            window.MPShapes.syncStoppedTabVisibilityInputs(
              stoppedTabVisibilityInputs, confirmed);
          }
          pusherStatusHoldUntil = Date.now() + 10000;
          pusherStatus.textContent =
            '「共有を停止したタブの扱い」の設定を保存できませんでした。' +
            '今回のセッションには適用されていますが、次回も同じに' +
            'するにはもう一度選び直してください。';
          renderPusherDiagnostic();
        }
      } catch (e) {
        // No answer: re-read the confirmed value instead of
        // leaving the radios on an unapplied choice.
        try {
          const res = await chrome.runtime.sendMessage(
            { type: 'get-state' });
          const confirmed = res && res.state && res.state.settings &&
            res.state.settings.stoppedTabVisibility;
          if (confirmed) {
            stoppedTabVisibility = confirmed;
            window.MPShapes.syncStoppedTabVisibilityInputs(
              stoppedTabVisibilityInputs, confirmed);
          }
        } catch (e2) { /* next state broadcast resyncs */ }
      }
    });
  }

  // Screenshots are downscaled/recompressed before they enter the data
  // channel; frames are dropped while the channel is backed up so latency
  // stays bounded. The local participant page still gets the original.
  const downscaleCanvas = document.createElement('canvas');
  async function shrinkScreenshot(msg) {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = msg.dataUrl;
    });
    // The cap follows the captured CSS width (screenshot-transport.js):
    // a fixed 1600px cap shrank fullscreen captures below the device
    // pixels participants paint them across, so text blurred only
    // when the host window was large. At or under the cap the frame
    // goes as captured: re-encoding it anyway only added a third
    // JPEG generation of blur.
    const target = window.MPScreenshotTransport.transportSize(
      img.naturalWidth, img.naturalHeight, msg.viewport);
    if (target.width >= img.naturalWidth &&
        target.height >= img.naturalHeight) return msg.dataUrl;
    downscaleCanvas.width = target.width;
    downscaleCanvas.height = target.height;
    downscaleCanvas.getContext('2d')
      .drawImage(img, 0, 0, downscaleCanvas.width, downscaleCanvas.height);
    return downscaleCanvas.toDataURL('image/jpeg', SCREENSHOT_JPEG_QUALITY);
  }

  // One shrink per frame, shared by every peer: with several
  // participants the same image used to be decoded, scaled and
  // re-encoded once per participant on the host PC.
  let shrinkCacheSeq = null;
  let shrinkCachePromise = null;
  function shrinkFrame(msg) {
    if (typeof msg.frameSeq === 'number' &&
        shrinkCacheSeq === msg.frameSeq && shrinkCachePromise) {
      return shrinkCachePromise;
    }
    shrinkCacheSeq = typeof msg.frameSeq === 'number'
      ? msg.frameSeq : null;
    shrinkCachePromise = shrinkScreenshot(msg);
    return shrinkCachePromise;
  }

  async function sendToPeer(peer, msg) {
    if (peer.signalOnly) {
      // An agent participant has no data channel: the background's
      // sync/screenshot/state traffic for it is reduced to the few
      // small events it waits on (annotation accepted/rejected,
      // page list changes, meeting end). Everything else is dropped
      // here so a screenshot can never enter the signaling channel.
      if (!msg || peer.status === 'closed') return;
      if (msg.type === 'object-upsert' && msg.object &&
          msg.object.ownerId === peer.participantId) {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId,
          event: 'object-accepted', id: msg.object.id,
        }, peer.codeUsed);
      } else if (msg.type === 'object-rejected') {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId,
          event: 'object-rejected', id: msg.id,
        }, peer.codeUsed);
      } else if (msg.type === 'state' && msg.state) {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId, event: 'pages',
          pages: window.MPAgentProtocol.summarizePages(
            msg.state.pages),
        }, peer.codeUsed);
      } else if (msg.type === 'sharing-ended') {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId, event: 'sharing-ended',
        }, peer.codeUsed);
      }
      return;
    }
    if (!peer.dc || peer.dc.readyState !== 'open') return;
    if (msg.type === 'screenshot') {
      peer.frameSeq = (peer.frameSeq || 0) + 1;
      const frameSeq = peer.frameSeq;
      // A page hidden from participants must not send its
      // image, even if the frame was captured before the hide
      // and only reached here afterwards.
      if (hiddenPageIds.has(msg.pageId)) {
        if (peer.pendingScreenshots &&
            peer.pendingScreenshots.get(msg.pageId)?.msg === msg) {
          peer.pendingScreenshots.delete(msg.pageId);
        }
        return;
      }
      if (peer.shrinking || peer.dc.bufferedAmount > BACKPRESSURE_LIMIT) {
        // Keep only the newest frame per page for when the
        // channel drains: dropping it outright left a participant
        // on an older image after a scroll ended while their
        // channel was backed up, with nothing newer ever coming
        // on a static page. Per page, so re-showing a hidden
        // stopped tab cannot lose its last image to another
        // page's frame (HeyDeer review 2026-12-27).
        if (!peer.pendingScreenshots) {
          peer.pendingScreenshots = new Map();
        }
        peer.pendingScreenshots.set(msg.pageId, { msg, seq: frameSeq });
        return;
      }
      peer.shrinking = true;
      try {
        const dataUrl = await shrinkFrame(msg);
        // The hide may have landed while shrinking.
        if (hiddenPageIds.has(msg.pageId)) {
          if (peer.pendingScreenshots &&
              peer.pendingScreenshots.get(msg.pageId)?.msg === msg) {
            peer.pendingScreenshots.delete(msg.pageId);
          }
          return;
        }
        if (peer.dc.readyState === 'open' &&
            peer.dc.bufferedAmount <= BACKPRESSURE_LIMIT) {
          peer.send({ ...msg, dataUrl });
          // A frame still pending for this page from before
          // this one would roll the participant back to a stale
          // image if flushed later; one that arrived while this
          // frame was shrinking is newer and stays (HeyDeer
          // review 2026-12-27).
          const pending = peer.pendingScreenshots &&
            peer.pendingScreenshots.get(msg.pageId);
          if (pending && pending.seq < frameSeq) {
            peer.pendingScreenshots.delete(msg.pageId);
          }
        } else if (peer.dc.readyState === 'open') {
          if (!peer.pendingScreenshots) {
            peer.pendingScreenshots = new Map();
          }
          peer.pendingScreenshots.set(msg.pageId, { msg, seq: frameSeq });
        }
      } catch (e) { /* drop the frame */ } finally {
        peer.shrinking = false;
      }
      return;
    }
    peer.send(msg);
  }

  // Flush backed-up latest frames once their channels drain.
  setInterval(() => {
    for (const peer of peers.values()) {
      if (peer.pendingScreenshots && peer.pendingScreenshots.size &&
          !peer.shrinking &&
          peer.dc && peer.dc.readyState === 'open' &&
          peer.dc.bufferedAmount <= BACKPRESSURE_LIMIT) {
        const [pageId, pending] =
          peer.pendingScreenshots.entries().next().value;
        peer.pendingScreenshots.delete(pageId);
        sendToPeer(peer, pending.msg);
      }
    }
  }, 400);

  function setPeerStatus(peer, status, text) {
    peer.status = status;
    peer.statusText = text;
    renderPeer(peer);
    notifyBackground({
      type: 'remote-peer-status',
      peerId: peer.id,
      status,
      name: peer.name || null,
      method: peer.method,
    });
  }

  function renderPeer(peer) {
    peer.titleEl.textContent =
      '参加者 ' + peer.seq + (peer.name ? '（' + peer.name + '）' : '') +
      '［' + (peer.signalOnly
        ? 'エージェント（画面は送りません）'
        : peer.method === 'pusher'
          ? '招待コード' : '手渡し（予備）') + '］';
    peer.statusEl.textContent = '状態: ' + peer.statusText;
    peer.statusEl.classList.toggle('connected', peer.status === 'connected');
    if (peer.diagEl) {
      peer.diagEl.hidden = !peer.diagText;
      peer.diagEl.textContent = peer.diagText
        ? '情報: ' + peer.diagText : '';
    }
    if (peer.connectButton) {
      peer.connectButton.disabled = peer.status !== 'waiting-offer';
    }
    peer.disconnectButton.disabled =
      peer.status === 'closed' || peer.status === 'disconnected';
  }

  // A stuck ICE check used to show "接続中…" forever on both sides.
  // Show the stage (states, candidate kinds, selected pair; no IP
  // addresses) and give up with a next action after a bounded wait.
  const CONNECT_TIMEOUT_MS = 25000;
  async function updatePeerDiagnostic(peer) {
    try {
      peer.diagText =
        await window.MPWebRTC.connectionDiagnostic(peer.pc, peer.dc);
    } catch (e) { /* keep previous */ }
    if (peer.titleEl) renderPeer(peer);
  }
  function clearPeerConnectWatch(peer) {
    if (peer.connectTimer != null) {
      clearTimeout(peer.connectTimer);
      peer.connectTimer = null;
    }
    if (peer.diagTimer != null) {
      clearInterval(peer.diagTimer);
      peer.diagTimer = null;
    }
  }
  function startPeerConnectWatch(peer) {
    if (peer.connectTimer != null) return;
    updatePeerDiagnostic(peer);
    peer.diagTimer = setInterval(() => updatePeerDiagnostic(peer), 2000);
    peer.connectTimer = setTimeout(async () => {
      peer.connectTimer = null;
      if (peer.dc && peer.dc.readyState === 'open') return;
      await updatePeerDiagnostic(peer);
      clearPeerConnectWatch(peer);
      setPeerStatus(peer, 'disconnected',
        '直接接続を確立できませんでした（接続情報の交換は完了し、' +
        'ブラウザ同士の直接通信の段階で止まりました）。' +
        '同じネットワークにつながっているか、VPNやファイアウォールが' +
        '端末同士の通信を止めていないか確認して、参加者に新しい' +
        '招待リンクで入り直してもらってください。' +
        '下の「セッション情報」も確認してください。');
      notifyBackground({ type: 'remote-close', peerId: peer.id });
      try { peer.pc.close(); } catch (e) { /* already closed */ }
    }, CONNECT_TIMEOUT_MS);
  }

  function createPeer(method, presetName, options) {
    const seq = ++peerSeq;
    const id = 'remote-' + seq + '-' + Math.random().toString(36).slice(2, 8);
    // Signal-only (agent) peers never create a peer connection:
    // annotations arrive over the encrypted signaling channel and
    // are relayed to the background exactly like data-channel
    // messages, so ownership/colour/page rules stay in one place.
    const signalOnly = !!(options && options.signalOnly);
    const pc = signalOnly
      ? null : new RTCPeerConnection({ iceServers: window.MPWebRTC.iceServers() });
    // The participant creates the offer and the data channel. A public
    // https participant page only gets mDNS (.local) candidates, while
    // this extension page gets real IP candidates. The ICE controlling
    // side nominates the candidate pair, so the participant (which can
    // reach the host's IP candidates) must be the controlling side;
    // with the host controlling, checks succeeded on the participant
    // side but no pair was ever nominated and DTLS never started.
    const peer = {
      id, seq, pc, dc: null, method, signalOnly,
      name: presetName || null,
      status: 'creating',
      statusText: '参加者の接続情報を待っています…',
      shrinking: false,
      lastSeenAt: null,
      voluntaryLeave: false,
      meetingEnded: false,
      createdAt: Date.now(),
      heartbeatTimer: null,
      send: window.MPWebRTC.createSender((text) => {
        if (peer.dc && peer.dc.readyState === 'open') peer.dc.send(text);
      }),
    };
    peers.set(id, peer);
    buildPeerCard(peer);

    // A peer marked disconnected for heartbeat silence (hidden tab
    // timers throttled) or a transient ICE drop may still hold an
    // open data channel. When it speaks again, revive it: tell the
    // background the peer is back and ask the participant to say
    // hello again so presence/viewing are re-registered and the
    // screen re-syncs, instead of stranding a live participant
    // whose messages the background no longer routes.
    const revivePeer = () => {
      if (peer.status !== 'disconnected' || peer.voluntaryLeave ||
          peer.meetingEnded ||
          !peer.dc || peer.dc.readyState !== 'open') {
        return false;
      }
      peer.lastSeenAt = Date.now();
      setPeerStatus(peer, 'connected', '接続中');
      notifyBackground({ type: 'remote-open', peerId: id });
      startHeartbeatWatch();
      try { peer.send({ type: 'rehello-request' }); } catch (e) {}
      return true;
    };
    const receive = window.MPWebRTC.createReceiver((msg) => {
      if (peer.meetingEnded || peer.status === 'closed') return;
      peer.lastSeenAt = Date.now();
      revivePeer();
      notifyBackground({ type: 'remote-message', peerId: id, msg });
    });
    if (pc) pc.addEventListener('datachannel', (e) => {
      peer.dc = e.channel;
      peer.dc.addEventListener('message', (ev) => receive(ev.data));
      peer.dc.addEventListener('open', onDcOpen);
      peer.dc.addEventListener('close', onGone);
      updatePeerDiagnostic(peer);
    });
    const startHeartbeatWatch = () => {
      // Participants heartbeat every 2 seconds. Seven seconds of
      // silence means the browser/tab closed or the network dropped
      // without a leave message; report 切断 then instead of
      // waiting only for WebRTC ICE timers. A voluntary leave sets
      // voluntaryLeave first and is reported as 退席. Silence can
      // also be a hidden tab's throttled timers, so this is a
      // report, not a teardown: the channel stays open and
      // revivePeer brings the participant back when it speaks.
      clearInterval(peer.heartbeatTimer);
      peer.heartbeatTimer = setInterval(() => {
        if (peer.status !== 'connected' || peer.voluntaryLeave ||
            peer.meetingEnded) return;
        if (peer.lastSeenAt && Date.now() - peer.lastSeenAt > 7000) {
          onGone();
        }
      }, 1000);
    };
    const onDcOpen = () => {
      if (peer.meetingEnded || peer.status === 'closed') {
        closePeerTransport(peer, 0);
        return;
      }
      clearPeerConnectWatch(peer);
      peer.lastSeenAt = Date.now();
      updatePeerDiagnostic(peer);
      setPeerStatus(peer, 'connected', '接続中');
      notifyBackground({ type: 'remote-open', peerId: id });
      startHeartbeatWatch();
    };
    const onGone = () => {
      if (peer.status === 'closed') return;
      clearPeerConnectWatch(peer);
      clearInterval(peer.heartbeatTimer);
      peer.heartbeatTimer = null;
      updatePeerDiagnostic(peer);
      if (peer.meetingEnded) {
        setPeerStatus(peer, 'closed',
          'セッションが終了したため切断しました。再参加には新しい' +
          '招待コードが必要です。');
        return;
      }
      if (peer.voluntaryLeave) {
        setPeerStatus(peer, 'closed', '退席しました');
        notifyBackground({
          type: 'remote-close', peerId: id, reason: 'left',
        });
        return;
      }
      setPeerStatus(peer, 'disconnected',
        '切断されました（ブラウザやタブを閉じたか、ネットワーク' +
        '切断の可能性があります）。参加者の画面が戻れば自動で' +
        '再接続します。戻らない場合は、新しい接続申込コードを作って' +
        '参加者へ送り直してください。');
      notifyBackground({
        type: 'remote-close', peerId: id, reason: 'disconnected',
      });
    };
    if (pc) pc.addEventListener('connectionstatechange', () => {
      updatePeerDiagnostic(peer);
      if (pc.connectionState === 'failed' ||
          pc.connectionState === 'closed') {
        onGone();
      } else if (pc.connectionState === 'connected') {
        // ICE 'disconnected' is often transient (Wi-Fi roam, brief
        // network loss) and recovers on its own; only failed/closed
        // end the peer above. A recovered connection revives a peer
        // that heartbeat silence had marked disconnected.
        revivePeer();
      } else if (pc.connectionState === 'connecting' &&
                 peer.status === 'waiting-offer') {
        setPeerStatus(peer, 'connecting',
          '参加者の応答を受け付けました。直接接続を確立しています…');
        startPeerConnectWatch(peer);
      }
    });
    if (pc) pc.addEventListener('iceconnectionstatechange', () => {
      updatePeerDiagnostic(peer);
    });

    return peer;
  }

  async function makeAnswerCode(peer, offerDesc) {
    await peer.pc.setRemoteDescription(offerDesc);
    await peer.pc.setLocalDescription(await peer.pc.createAnswer());
    await window.MPWebRTC.waitIceComplete(peer.pc, 10000);
    return window.MPWebRTC.encodeCode(peer.pc.localDescription);
  }

  function createManualPeer() {
    const peer = createPeer('manual');
    setPeerStatus(peer, 'waiting-offer',
      '接続申込コード待ち（参加者が作った接続申込コードを貼ってください）');
    return peer;
  }

  async function acceptOfferCode(peer, code) {
    const desc = await window.MPWebRTC.decodeCode(code);
    if (desc.type !== 'offer') {
      throw new Error('これは接続申込コードではありません（参加者ページが出した接続申込コードを貼ってください）');
    }
    const approvalCode = await makeAnswerCode(peer, desc);
    setPeerStatus(peer, 'connecting',
      '接続承認コードを作りました。参加者へ送り返してください。' +
      '直接接続を確立しています…');
    startPeerConnectWatch(peer);
    return approvalCode;
  }

  async function acceptOffer(peer) {
    const code = peer.requestEl.value.trim();
    if (!code) return;
    if (peer.meetingEnded || peer.status === 'closed') {
      setPeerStatus(peer, 'closed',
        'この枠はセッション終了で閉じました。「参加者を受け付ける枠を' +
        '作る」で新しい枠を作ってください。');
      return;
    }
    try {
      // Accepting the participant's request code here is the host's
      // approval to join.
      peer.approvalEl.value = await acceptOfferCode(peer, code);
    } catch (e) {
      setPeerStatus(peer, 'waiting-offer',
        '接続申込コード待ち（接続申込コードを受け付けられませんでした: ' +
        (e && e.message || e) + '）');
    }
  }


  function buildPeerCard(peer) {
    const card = document.createElement('section');
    card.className = 'peer';
    card.dataset.peerId = peer.id;

    const title = document.createElement('h2');
    const status = document.createElement('p');
    status.className = 'peer-status';
    const diag = document.createElement('p');
    diag.className = 'note peer-diagnostic';
    diag.hidden = true;

    const requestLabel = document.createElement('label');
    requestLabel.textContent = '接続申込コード（参加者から受け取って貼る）';
    const request = document.createElement('textarea');
    request.rows = 3;
    request.placeholder = 'GB1. で始まるコードを貼ってください';
    request.className = 'request-code';

    const approvalLabel = document.createElement('label');
    approvalLabel.textContent = '接続承認コード（参加者へ送り返す）';
    const approval = document.createElement('textarea');
    approval.rows = 3;
    approval.className = 'approval-code';
    approval.readOnly = true;

    const row = document.createElement('div');
    row.className = 'row';
    const copyButton = document.createElement('button');
      copyButton.className = 'outlined';
    window.MPIcons.setButton(copyButton, 'copy', '接続承認コードをコピー');
    copyButton.title = '接続承認コードをコピーします';
    copyButton.addEventListener('click', async () => {
      const ok = await window.MPShapes.copyText(approval.value, () => approval.select());
      window.MPShapes.flashCopyResult(copyButton, ok, '接続承認コードをコピー', window.MPIcons.setButton);
      if (!ok) {
        approval.focus();
        approval.select();
        setPeerStatus(peer, peer.status,
          'コピーできませんでした。選択した接続承認コードを' +
          'Ctrl+Cでコピーしてください。');
      }
    });
    const connectButton = document.createElement('button');
      connectButton.className = 'filled';
    window.MPIcons.setButton(connectButton, 'accept',
      '接続承認コードを作る（参加を承認）');
    connectButton.title = '接続申込コードを受け付けて接続承認コードを作ります';
    connectButton.addEventListener('click', () => acceptOffer(peer));
    const disconnectButton = document.createElement('button');
      disconnectButton.className = 'danger-outlined';
    window.MPIcons.setButton(disconnectButton, 'disconnect', '切断する');
    disconnectButton.title = 'この参加者との接続を切断します';
    disconnectButton.addEventListener('click', () => {
      clearPeerConnectWatch(peer);
      setPeerStatus(peer, 'closed', '切断しました');
      notifyBackground({
        type: 'remote-close', peerId: peer.id, reason: 'disconnected',
      });
      try { if (peer.dc) peer.dc.close(); } catch (e) { /* already closed */ }
      try { peer.pc.close(); } catch (e) { /* already closed */ }
      renderPeer(peer);
    });
    if (peer.method === 'manual') {
      row.append(copyButton, connectButton, disconnectButton);
      card.append(title, status, diag, requestLabel, request, approvalLabel, approval, row);
      peer.requestEl = request;
      peer.approvalEl = approval;
      peer.connectButton = connectButton;
    } else {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = peer.signalOnly
        ? 'エージェントの参加です。画面は送らず、注釈だけを' +
          '受け付けます。'
        : '招待コードで自動的につながります。';
      row.append(disconnectButton);
      card.append(title, status, diag, note, row);
    }
    peerList.appendChild(card);

    peer.cardEl = card;
    peer.titleEl = title;
    peer.statusEl = status;
    peer.diagEl = diag;
    peer.disconnectButton = disconnectButton;
    renderPeer(peer);
  }

  // --- Pusher acceptance --------------------------------------------------
  // Opening acceptance is the first moment anything talks to Pusher.
  // The code lives for the configured duration (default 5
  // minutes); the host can close acceptance or reissue
  // a fresh code at any time (late joiners use the current code). While
  // acceptance is closed there is no Pusher client at all, so a code
  // alone cannot join. The code's short life is the qualification: a
  // valid join request immediately gets its own peer connection and
  // offer, without waiting for the host to approve anyone.
  const PARTICIPANT_PAGE_URL =
    (window.GHOST_BAND_CONFIG &&
      window.GHOST_BAND_CONFIG.participantPageUrl) ||
    'https://masanori-satake.github.io/Ghost-Band/';
  // The invitation the host can paste to participants as-is. It must
  // say which page to open and where to type the code; the code alone
  // is not enough (a participant has no way to know the page exists).
  // Returns null while no code is issued or the code has expired.
  function buildInviteLink() {
    if (!acceptance || acceptance.gate.isExpired()) return null;
    return PARTICIPANT_PAGE_URL + '?meeting=' +
      encodeURIComponent(acceptance.meetingId) +
      '&code=' + acceptance.code;
  }

  function buildInviteText() {
    if (!acceptance || acceptance.gate.isExpired()) return null;
    const expiresAt = new Date(acceptance.gate.expiresAt);
    const hh = String(expiresAt.getHours()).padStart(2, '0');
    const mm = String(expiresAt.getMinutes()).padStart(2, '0');
    const remainMin = Math.max(1,
      Math.ceil((acceptance.gate.expiresAt - Date.now()) / 60000));
    return 'セッションの共有画面に参加してください。\n' +
      '次の招待リンクをChromeで開いてください（招待コード入力は不要です。' +
      '拡張のインストールも不要です）:\n' +
      buildInviteLink() + '\n' +
      'リンクが開けない場合は、参加者ページ ' + PARTICIPANT_PAGE_URL +
      ' を開いて、ページ上部の「招待コードで接続」に6桁の招待コード ' +
      acceptance.code + ' を入力してください。' +
      '（URLが開けない環境では、ホストから送られた ' +
      'participant-standalone.html をChromeで開いてください）。\n' +
      '招待コードの有効期限は ' + hh + ':' + mm + ' まで' +
      '（あと約' + remainMin + '分）です。' +
      '期限が切れたら、ホストに新しい招待リンクを送ってもらってください。';
  }

  function renderInvite() {
    const text = buildInviteText();
    copyInviteButton.disabled = !text;
    if (copyInviteLinkButton) copyInviteLinkButton.disabled = !text;
    if (Date.now() < inviteStatusHoldUntil) {
      invitePreview.value = text || '';
      return;
    }
    if (text) {
      inviteStatus.textContent = '';
      invitePreview.value = text;
    } else if (acceptance) {
      inviteStatus.textContent = acceptance.autoReissueFailed
        ? '招待コードを自動で再発行できませんでした'
        : '招待コードを自動で再発行しています…';
      invitePreview.value = '';
    } else {
      inviteStatus.textContent = '';
      invitePreview.value = '';
    }
  }

  // The participant page is hosted at PARTICIPANT_PAGE_URL; the file
  // download stays as a fallback for environments that cannot open it.
  async function downloadParticipantPage() {
    const url = (typeof chrome !== 'undefined' && chrome.runtime &&
        chrome.runtime.getURL)
      ? chrome.runtime.getURL('src/participant/participant-standalone.html')
      : 'src/participant/participant-standalone.html';
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('参加者ページを取得できませんでした (' +
        response.status + ')');
    }
    // The bundled file carries placeholder settings; swap in this
    // host's current settings so the handed-over file can join.
    const html = window.MPPusherSignaling.injectConfigIntoStandalone(
      await response.text(), window.GHOST_BAND_CONFIG);
    const blob = new Blob([html], { type: 'text/html' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'participant-standalone.html';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  }

  downloadParticipantButton.addEventListener('click', async () => {
    try {
      await downloadParticipantPage();
      window.MPIcons.setButton(downloadParticipantButton, 'check',
        'ダウンロードしました（参加者へ送ってください）');
      setTimeout(() => {
        window.MPIcons.setButton(downloadParticipantButton, 'download',
          '参加者ページのファイルをダウンロード');
      }, 3000);
    } catch (e) {
      inviteStatus.textContent =
        '参加者ページのファイルをダウンロードできませんでした: ' +
        (e && e.message || e);
    }
  });
  copyInviteButton.addEventListener('click', async () => {
    const text = buildInviteText();
    if (!text) return;
    const ok = await window.MPShapes.copyText(
      text, () => invitePreview.select());
    window.MPShapes.flashCopyResult(copyInviteButton, ok, '招待文をコピー', window.MPIcons.setButton);
    inviteStatusHoldUntil = Date.now() + 10000;
    inviteStatus.textContent = ok
      ? '招待文をコピーしました'
      : 'コピーできませんでした（Ctrl+Cでコピーしてください）';
    if (!ok) {
      invitePreview.focus();
      invitePreview.select();
    }
  });

  if (copyInviteLinkButton) {
    copyInviteLinkButton.addEventListener('click', async () => {
      const link = buildInviteLink();
      if (!link) return;
      const ok = await window.MPShapes.copyText(link, () => {
        invitePreview.value = link;
        invitePreview.select();
      });
      window.MPShapes.flashCopyResult(copyInviteLinkButton, ok, '招待リンクをコピー', window.MPIcons.setButton);
      inviteStatusHoldUntil = Date.now() + 10000;
      inviteStatus.textContent = ok
        ? '招待リンクをコピーしました（有効期限は ' +
          new Date(acceptance.gate.expiresAt)
            .toLocaleTimeString('ja-JP',
              { hour: '2-digit', minute: '2-digit' }) + ' まで）'
        : 'コピーできませんでした（Ctrl+Cでコピーしてください）';
      if (!ok) {
        invitePreview.value = link;
        invitePreview.focus();
        invitePreview.select();
      }
    });
  }

  function timeText(at) {
    return at ? new Date(at).toLocaleTimeString('ja-JP') : 'なし';
  }
  // Shows whether join requests arrived and whether answers went
  // out, so a stuck join can be split into participant-side,
  // Pusher, or host-side from the two screens.
  function renderPusherDiagnostic() {
    if (!pusherDiagnostic) return;
    if (!acceptance) {
      pusherDiagnostic.hidden = !pusherDiagnostic.textContent;
      return;
    }
    const d = acceptance.diag;
    pusherDiagnostic.textContent = '情報: Pusher=' +
      (d.subscribed ? '接続済み' : '未接続') +
      ' / 設定=' + (d.fingerprint || '?') +
      ' / 受け取った信号=' + (d.rawReceived || 0) + '件' +
      ' / 参加申し込み=' + d.joinRequests + '件（最終 ' +
      timeText(d.lastJoinRequestAt) + '）' +
      ' / 応答を作った回数=' + (d.offersCreated || 0) + '件' +
      ' / 応答を送った回数=' + d.offersSent + '件（試行' +
      (d.offerSendAttempts || 0) + '回、最終 ' +
      timeText(d.lastOfferSentAt) +
      (d.lastOfferBytes ? '、' + d.lastOfferBytes + 'バイト' : '') + '）' +
      ' / 参加者接続情報=' + d.answersReceived + '件' +
      ' / 復号失敗=' + (d.decryptErrors || 0) + '件' +
      (d.unknownSignals
        ? ' / 対象外の信号=' + d.unknownSignals + '件（最終 ' +
          (d.lastUnknownKind || '?') + '）' : '') +
      (d.lastError ? ' / 最終エラー: ' + d.lastError : '');
    pusherDiagnostic.hidden = false;
  }

  function renderAcceptance() {
    const open = !!acceptance;
    if (signalingConfigWarning) {
      signalingConfigWarning.hidden = pusherConfigComplete;
    }
    const codeExpired = open && acceptance.gate.isExpired();
    const codeUi = window.MPInviteCode.inviteCodeUiState({
      open,
      expired: codeExpired,
      autoReissueFailed: !!(acceptance && acceptance.autoReissueFailed),
      participantLimitReached: open && participantCount >= 32,
    });
    openAcceptanceButton.disabled = open || !pusherConfigComplete;
    reissueCodeButton.hidden = !codeUi.showReissueButton;
    reissueCodeButton.disabled = !codeUi.showReissueButton ||
      !pusherConfigComplete;
    closeAcceptanceButton.disabled = !open;
    copyJoinCodeButton.disabled = !codeUi.copyEnabled;
    openAcceptanceButton.title = open
      ? 'セッションは既に開始しています。招待リンクをコピーして送ってください'
      : !pusherConfigComplete
        ? '接続設定が未完了のため、セッションを開始できません'
        : '招待コードを発行してセッションを開始します';
    reissueCodeButton.title = codeUi.participantLimitReached &&
        !codeExpired
      ? '参加者が上限（32人）に達しています。再発行すると' +
        '新しい招待コードで参加を受け付けられます'
      : '自動で再発行できなかった招待コードを発行し直します';
    closeAcceptanceButton.title = open
      ? '新しい参加を締め切ります（参加中の人はそのままです。セッションは続きます）'
      : '新しい参加は既に締め切られています';
    copyJoinCodeButton.title = codeUi.copyEnabled
      ? '6桁の招待コードをコピーします'
      : open
        ? '有効な招待コードが無いためコピーできません'
        : 'セッションを開始すると、招待コードをコピーできます';
    joinCodeDisplay.hidden = false;
    joinCodeDisplay.classList.toggle('slot-empty', !open);
    if (pusherStatusIcon) {
      pusherStatusIcon.hidden = !(open ||
        (lastSharedTabsState && lastSharedTabsState.sessionStarted));
    }
    if (!open) {
      if (Date.now() >= pusherStatusHoldUntil) {
        pusherStatus.textContent = !pusherConfigComplete
          ? 'セッションを開始できません（設定未完了）'
          : lastSharedTabsState && lastSharedTabsState.sessionStarted
            ? 'セッション中です（新しい参加は締め切られています）'
            : 'セッションは開始していません';
      }
      joinCodeEl.textContent = '';
      joinCodeCountdown.textContent = '';
      joinCodeCountdown.className = '';
      joinCodeExpiryNote.textContent = '';
      renderInvite();
      return;
    }
    joinCodeEl.textContent = acceptance.code;
    const remainMs = acceptance.gate.expiresAt - Date.now();
    if (remainMs <= 0) {
      if (Date.now() >= pusherStatusHoldUntil) {
        pusherStatus.textContent =
          (acceptance.autoReissueFailed
            ? 'セッション中です（招待コードを再発行できませんでした）'
            : 'セッション中です（招待コードを自動で再発行しています…）') +
          (agentParticipation === false
            ? '（エージェントの参加はオフ）' : '');
        pusherStatus.title =
          '接続済みの参加者はそのまま使えます';
      }
      joinCodeCountdown.textContent = acceptance.autoReissueFailed
        ? '期限切れ' : '再発行中…';
      joinCodeCountdown.className = 'failed';
      joinCodeExpiryNote.textContent = acceptance.autoReissueFailed
        ? '「招待コードを再発行」を押してください'
        : '自動で新しい招待コードに替わります';
    } else {
      if (Date.now() >= pusherStatusHoldUntil) {
        pusherStatus.textContent = (acceptance.diag.subscribed
            ? 'セッション中です（申し込み ' + acceptance.diag.joinRequests +
              '件）'
            : 'セッションを開始しています…') +
          (agentParticipation === false
            ? '（エージェントの参加はオフ）' : '');
      }
      // Remaining time from the effective expiry (issuedAt +
      // the configured duration, capped by the server expiry;
      // see effectiveInviteExpiry). Tabular digits in a fixed
      // width chip; under 30s only the colour softens to pale
      // yellow, no blinking and no red (layout v13).
      const remaining =
        window.MPInviteCode.formatInviteRemaining(remainMs);
      joinCodeCountdown.textContent = remaining.text;
      joinCodeCountdown.className = remaining.soon ? 'soon' : '';
      joinCodeExpiryNote.textContent =
        '期限が切れたら自動で替わります';
    }
    renderPusherDiagnostic();
    renderInvite();
  }

  function notifyAcceptance() {
    notifyBackground({
      type: 'join-acceptance',
      acceptance: acceptance && !acceptance.gate.isExpired()
        ? { open: true, code: acceptance.code,
            expiresAt: acceptance.gate.expiresAt }
        : { open: false, code: null, expiresAt: null },
    });
  }

  async function sendSignal(payload, explicitCode) {
    if (!acceptance || !acceptance.client) return false;
    const current = acceptance;
    if (payload.kind === 'answer') {
      acceptance.diag.offerSendAttempts =
        (acceptance.diag.offerSendAttempts || 0) + 1;
      renderPusherDiagnostic();
    }
    try {
      // Existing participants hold the code they joined with; after
      // a reissue, replies to them must stay encrypted under it.
      // Join replies are different: the requester holds the code its
      // request decrypted under (matchedCode), which may be the new
      // code while an existing peer with the same participantId
      // still holds the old one. Callers pass that code explicitly;
      // encrypting under the peer's code left the requester unable
      // to decrypt the reply and waiting in silence.
      let codeOverride = explicitCode || null;
      if (!codeOverride && payload.to) {
        const peer = Array.from(peers.values()).find(
          (p) => p.participantId === payload.to);
        if (peer && peer.codeUsed) codeOverride = peer.codeUsed;
      }
      const bytes = await acceptance.client.send(payload, codeOverride);
      if (acceptance !== current) return false;
      if (payload.kind === 'answer') {
        acceptance.diag.offersSent++;
        acceptance.diag.lastOfferSentAt = Date.now();
        acceptance.diag.lastOfferBytes = bytes || 0;
      }
      renderPusherDiagnostic();
      return true;
    } catch (e) {
      if (acceptance !== current) return false;
      acceptance.diag.lastError = window.MPPusherSignaling.detailText({
        type: (e && e.code) || 'send-error', stage: 'sending',
        message: e && e.message,
      });
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent =
        '参加者への接続情報の送信に失敗しました。' +
        'ネットワークを確認して、セッションを開始し直してください。' +
        '下の「セッション情報」も確認してください。';
      renderPusherDiagnostic();
      return false;
    }
  }

  // Signal-only agent peers heartbeat over the signaling channel.
  // Silence past the bound means the agent process died without
  // leaving; report it disconnected like a dropped browser instead
  // of holding the roster slot forever. Annotations stay.
  function startSignalHeartbeatWatch(peer) {
    clearInterval(peer.heartbeatTimer);
    peer.heartbeatTimer = setInterval(() => {
      if (peer.status !== 'connected' || peer.voluntaryLeave ||
          peer.meetingEnded) return;
      if (peer.lastSeenAt && Date.now() - peer.lastSeenAt > 35000) {
        clearInterval(peer.heartbeatTimer);
        peer.heartbeatTimer = null;
        setPeerStatus(peer, 'disconnected',
          'エージェントからの信号が途絶えたため切断として' +
          '扱いました。注釈は残っています。');
        notifyBackground({
          type: 'remote-close', peerId: peer.id,
          reason: 'disconnected',
        });
      }
    }, 5000);
  }

  // The page list riding with an agent's join-accepted must be
  // current: lastSharedTabsState only updates on state
  // broadcasts, and a host page that missed one (frozen/discarded
  // background tab, worker restart) acked with an empty list, so
  // the agent failed with "対象ページが共有ページ一覧に
  // ありません。共有中: " and only a retry worked (real device
  // 2026-12-26, several times). Fetch fresh state at ack time;
  // fall back to the cached list if the worker does not answer.
  async function freshAgentPages() {
    try {
      const res = await chrome.runtime.sendMessage(
        { type: 'get-state' });
      if (res && res.ok && res.state) {
        renderSharedTabs(res.state);
        return window.MPAgentProtocol.summarizePages(
          res.state.pages);
      }
    } catch (e) { /* fall through to the cached list */ }
    return window.MPAgentProtocol.summarizePages(
      lastSharedTabsState && lastSharedTabsState.pages);
  }

  function handleAgentSignal(payload, matchedCode) {
    const peer = Array.from(peers.values()).find(
      (p) => p.signalOnly && p.method === 'pusher' &&
        p.participantId === payload.participantId &&
        p.attemptId === payload.attemptId);
    if (!peer || peer.meetingEnded || peer.status === 'closed') return;
    peer.lastSeenAt = Date.now();
    if (payload.kind === 'agent-heartbeat') return;
    if (payload.kind === 'agent-page-info') {
      // Page-info hand-over: the agent asks for the target
      // page's visible text because it may not be able to open
      // the page itself (permissioned pages). The host answers
      // from its own tab, only while 「エージェントの参加」
      // is on, in chunks that fit the signaling payload cap.
      // No record of the text is kept (host decision
      // 2026-12-26).
      const requestId = String(payload.requestId || '');
      const pageId = String(payload.pageId || '');
      const deny = (reason) => sendSignal({
        kind: 'agent-page-info-result', to: peer.participantId,
        attemptId: peer.attemptId, requestId, error: reason,
      }, matchedCode);
      if (!requestId || !pageId) return;
      if (agentParticipation === false) {
        deny('agent-not-allowed');
        return;
      }
      chrome.runtime.sendMessage({
        type: 'get-page-info', pageId,
      }).then(async (res) => {
        if (!res || !res.ok || !res.info) {
          deny((res && res.error) || 'page-unavailable');
          return;
        }
        // The host may have flipped the setting off while the
        // text was being read; do not hand it over then.
        if (agentParticipation === false) {
          deny('agent-not-allowed');
          return;
        }
        const info = res.info;
        const chunks = window.MPAgentProtocol
          .chunkPageInfoText(info.text);
        // Seq 0 carries only the meta (title/url/links), text
        // chunks follow from seq 1: meta plus a full text chunk
        // could exceed the 10240-byte signaling payload cap
        // after encryption, and that chunk would never arrive.
        const total = chunks.length + 1;
        for (let seq = 0; seq < total; seq++) {
          // Re-check before every chunk: flipping the setting
          // off (or the peer closing) mid-stream stops the
          // hand-over instead of sending the rest.
          if (agentParticipation === false ||
              peer.status === 'closed' || peer.meetingEnded) {
            return;
          }
          await sendSignal({
            kind: 'agent-page-info-result',
            to: peer.participantId, attemptId: peer.attemptId,
            requestId, seq, total,
            text: seq === 0 ? '' : chunks[seq - 1],
            ...(seq === 0 ? {
              title: String(info.title || '').slice(0, 200),
              url: String(info.url || '').slice(0, 500),
              totalChars: info.totalChars,
              truncated: !!info.truncated,
              links: (() => {
                const kept = [];
                let size = 0;
                for (const link of (info.links || [])) {
                  size += String(link.text || '').length +
                    String(link.href || '').length;
                  if (size > 1500 || kept.length >= 50) break;
                  kept.push(link);
                }
                return kept;
              })(),
            } : {}),
          }, matchedCode);
        }
      }).catch(() => deny('page-unavailable'));
      return;
    }
    if (payload.kind === 'agent-leave') {
      peer.voluntaryLeave = true;
      clearInterval(peer.heartbeatTimer);
      peer.heartbeatTimer = null;
      setPeerStatus(peer, 'closed', '退席しました（エージェント）');
      notifyBackground({
        type: 'remote-close', peerId: peer.id, reason: 'left',
      });
      return;
    }
    // agent-annotations: ownership is stamped from the joined
    // identity, never from the wire. Each object then goes through
    // the same background path as a data-channel upsert, so page
    // acceptance, generation and archive rules apply unchanged.
    // Acceptance/rejection comes back via sendToPeer as agent-event.
    const identity = {
      ownerId: peer.participantId,
      name: peer.name,
      color: peer.color ||
        (peer.identityAssignment && peer.identityAssignment.color),
    };
    const rawObjects = Array.isArray(payload.objects)
      ? payload.objects : [];
    // Quote-anchored objects carry no coordinates: search the
    // target page and anchor only on an unambiguous in-view
    // match. Ambiguous / missing / off-view quotes are reported
    // back with candidates, never guessed. A symbol may name a
    // target word inside the quote (several occurrences may be
    // picked); a wrapped line/marker expands to one object per
    // visual line. Expansions are announced with quote-anchored
    // so the agent can await each object's own accept/reject.
    for (const raw of rawObjects) {
      if (!raw || (!raw.quote && !raw.all)) continue;
      const protocol = window.MPAgentProtocol;
      // Page-wide word pickup ({target, all:true}, no quote)
      // shares this search path: the word itself is the needle
      // and every in-view occurrence gets a symbol.
      const request = raw.all
        ? protocol.sanitizeWordRequest(raw, identity)
        : protocol.sanitizeQuoteRequest(raw, identity);
      if (!request) {
        // A target word that is not inside the quote gets its
        // own reason, not a bare rejection.
        const targetMissing = !raw.all && raw.target &&
          !protocol.normalizeQuoteText(raw.quote).includes(
            protocol.normalizeQuoteText(raw.target));
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId,
          event: targetMissing
            ? 'quote-target-not-found' : 'object-rejected',
          id: String(raw.id || ''),
          ...(targetMissing
            ? { reason: 'target-not-in-quote' } : {}),
        }, matchedCode);
        continue;
      }
      // A re-sent request whose acknowledgement was lost: replay
      // the original expansion instead of searching again. A
      // fresh search could derive different ids (the retry batch
      // reserves fewer ids) and overwrite a sibling, or report
      // quote-not-in-view for an annotation already placed.
      const prior = peer.agentAnchored &&
        peer.agentAnchored.get(request.id);
      if (prior) {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId, event: 'quote-anchored',
          id: request.id,
          objectIds: prior.objects.map((o) => o.id),
          ...(prior.partial ? { partial: true } : {}),
          ...(prior.extra || {}),
        }, matchedCode);
        for (const object of prior.objects) {
          notifyBackground({
            type: 'remote-message', peerId: peer.id,
            msg: { type: 'object-upsert', object },
          });
        }
        continue;
      }
      // Same request still searching: do not start a second
      // search. It would reserve fewer ids than the first batch
      // and could derive an id that overwrites a sibling, leaving
      // the first expansion as a duplicate. The in-flight search
      // replies; if that ack is lost, the next retry replays the
      // cached expansion above.
      if (!peer.agentQuoteInFlight) {
        peer.agentQuoteInFlight = new Set();
      }
      if (peer.agentQuoteInFlight.has(request.id)) continue;
      peer.agentQuoteInFlight.add(request.id);
      chrome.runtime.sendMessage({
        type: 'find-quote',
        pageId: request.pageId,
        quote: request.all ? request.target : request.quote,
        target: request.all ? '' : (request.target || ''),
        limit: request.all ? 100 : 20, all: !!request.all,
      }).then((res) => {
        const matches = res && res.ok ? res.matches : null;
        const total = res && Number.isInteger(res.total)
          ? res.total : (matches ? matches.length : 0);
        const reply = (event, extra) => sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId, event, id: request.id,
          ...extra,
        }, matchedCode);
        const candidatesOf = (list) => list.map((m, i) => ({
          index: i + 1, x: m.x, y: m.y, inView: m.inView,
          context: m.context,
          ...(request.target
            ? { targetCount: (m.targets || []).length } : {}),
        }));
        if (!matches) {
          reply(request.all ? 'word-not-found' : 'quote-not-found',
            { reason: 'page-unavailable' });
          return;
        }
        if (request.all) {
          const placed = protocol.wordObjectsFromMatches(
            request, matches, identity, {
              total,
              inViewTotal: res && Number.isInteger(res.inViewTotal)
                ? res.inViewTotal : undefined,
              reservedIds: rawObjects
                .map((raw) => raw && String(raw.id || ''))
                .filter(Boolean),
            });
          const counts = {
            target: request.target,
            total: placed.total,
            inViewCount: placed.inViewCount,
            placedCount: placed.objects.length,
            outOfViewCount: placed.outOfViewCount,
            // Positions for a scroll + retry, capped so the
            // signaling payload stays small.
            candidates: placed.outOfView.slice(0, 20),
            ...(placed.partial ? { partial: true } : {}),
          };
          if (placed.error) {
            reply('word-' + placed.error, counts);
            return;
          }
          if (!peer.agentAnchored) peer.agentAnchored = new Map();
          peer.agentAnchored.set(request.id, {
            objects: placed.objects,
            partial: !!placed.partial,
            extra: counts,
          });
          reply('quote-anchored', {
            objectIds: placed.objects.map((o) => o.id),
            ...counts,
          });
          for (const object of placed.objects) {
            notifyBackground({
              type: 'remote-message', peerId: peer.id,
              msg: { type: 'object-upsert', object },
            });
          }
          return;
        }
        if (matches.length === 0) {
          reply('quote-not-found', {});
          return;
        }
        const chosen = request.occurrence
          ? matches[request.occurrence - 1] : null;
        if (request.occurrence && !chosen) {
          reply('quote-not-found', {
            reason: 'occurrence-out-of-range',
            candidates: candidatesOf(matches),
          });
          return;
        }
        if (!chosen && matches.length > 1) {
          reply('quote-ambiguous', {
            candidates: candidatesOf(matches),
          });
          return;
        }
        const match = chosen || matches[0];
        if (!match) {
          reply('quote-not-found', {
            reason: 'occurrence-out-of-range',
            candidates: candidatesOf(matches),
          });
          return;
        }
        const anchored = protocol.quoteObjectsFromMatch(
          request, match, identity, {
            reservedIds: rawObjects
              .map((raw) => raw && String(raw.id || ''))
              .filter(Boolean),
          });
        if (anchored.error === 'target-not-found') {
          reply('quote-target-not-found', {
            reason: 'target-occurrence-out-of-range',
            targetCount: anchored.targetCount,
            targetOccurrence: anchored.targetOccurrence,
            candidates: candidatesOf(matches),
          });
          return;
        }
        if (anchored.error || !anchored.objects.length) {
          reply('quote-not-in-view', {
            candidates: candidatesOf(matches),
            ...(anchored.targetOccurrence
              ? { targetOccurrence: anchored.targetOccurrence }
              : {}),
          });
          return;
        }
        if (!peer.agentAnchored) peer.agentAnchored = new Map();
        peer.agentAnchored.set(request.id, {
          objects: anchored.objects,
          partial: !!anchored.partial,
        });
        if (anchored.objects.length > 1 ||
            anchored.objects[0].id !== request.id ||
            anchored.partial) {
          reply('quote-anchored', {
            objectIds: anchored.objects.map((o) => o.id),
            ...(anchored.partial ? { partial: true } : {}),
          });
        }
        for (const object of anchored.objects) {
          notifyBackground({
            type: 'remote-message', peerId: peer.id,
            msg: { type: 'object-upsert', object },
          });
        }
      }).catch(() => {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId,
          event: request.all ? 'word-not-found' : 'quote-not-found',
          id: request.id,
          reason: 'page-unavailable',
        }, matchedCode);
      }).finally(() => {
        peer.agentQuoteInFlight.delete(request.id);
      });
    }
    const objects = window.MPAgentProtocol.sanitizeAgentObjects(
      rawObjects.filter((raw) => raw && !raw.quote && !raw.all),
      identity);
    const acceptedIds = new Set(objects.map((o) => o.id));
    for (const raw of rawObjects) {
      if (raw && !raw.quote && !raw.all && raw.id &&
          !acceptedIds.has(String(raw.id))) {
        sendSignal({
          kind: 'agent-event', to: peer.participantId,
          attemptId: peer.attemptId,
          event: 'object-rejected', id: String(raw.id),
        }, matchedCode);
      }
    }
    for (const object of objects) {
      notifyBackground({
        type: 'remote-message', peerId: peer.id,
        msg: { type: 'object-upsert', object },
      });
    }
  }

  async function onSignal(payload, matchedCode) {
    if (!acceptance || !payload || !payload.kind) return;
    // Acceptance opened for a meeting that has since ended: the
    // code died with that meeting. (Acceptance opened after the
    // end, for the next meeting, has openedAt after sessionEndedAt
    // and is unaffected.)
    const endedAt = lastSharedTabsState && !lastSharedTabsState.sharing &&
      lastSharedTabsState.phase === 'ended' &&
      lastSharedTabsState.archive &&
      lastSharedTabsState.archive.sessionEndedAt;
    if (endedAt && acceptance.openedAt <= endedAt) {
      // Tell the requester why before closing: closing silently
      // left it retrying until its own timeout, blaming the code.
      if (payload.kind === 'join-request' &&
          payload.participantId && payload.attemptId) {
        const endedAcceptance = acceptance;
        await sendSignal({
          kind: 'join-rejected',
          to: String(payload.participantId),
          attemptId: String(payload.attemptId),
          reason: 'meeting-ended',
        }, matchedCode);
        // The host may have reopened acceptance while the reject
        // was encrypting; only close the ended one.
        if (acceptance !== endedAcceptance) return;
      }
      closeAcceptance('meeting-ended');
      return;
    }
    const isJoinRequest = payload.kind === 'join-request';
    if (isJoinRequest) {
      acceptance.diag.joinRequests++;
      acceptance.diag.lastJoinRequestAt = Date.now();
      pusherStatusHoldUntil = Date.now() + 10000;
      pusherStatus.textContent =
        '参加申し込みが届きました。参加者の名前確認を待っています…';
      renderPusherDiagnostic();
      const participantId = String(payload.participantId || '');
      const attemptId = String(payload.attemptId || '');
      if (!participantId || !attemptId) return;
      const verdict = acceptance.gate.check(participantId + ':' + attemptId);
      if (!verdict.ok) {
        sendSignal({
          kind: 'join-rejected', to: participantId, attemptId,
          reason: verdict.reason,
        }, matchedCode);
        if (verdict.reason === 'attempts') {
          pusherStatus.textContent =
            '参加の試行回数が上限に達したため、この招待コードでは' +
            '参加の受け付けを止めました。招待コードを再発行してください。';
        }
        renderAcceptance();
        return;
      }
      // Knowing the short-lived code is the qualification. The host
      // only acknowledges and sends the name-entry mode; the
      // participant confirms their name, then creates the offer.
      // The participant must be the ICE controlling side (see
      // createPeer), so the host never creates an offer here.
      //
      // Peer bookkeeping happens synchronously, before the async
      // color reservation below: two join requests from the same
      // participant arriving together (retry + new attempt, or a
      // double submit) must not both find "no existing peer" while
      // awaiting the reservation and create two peers for one
      // person, leaving a stale card and a split connection.
      const existing = Array.from(peers.values()).find(
        (p) => p.method === 'pusher' &&
          p.participantId === participantId &&
          p.status !== 'closed' && p.status !== 'disconnected');
      const incomingSignalOnly = payload.transport === 'signal' &&
        payload.participantKind === 'agent';
      if (incomingSignalOnly && agentParticipation === false) {
        // Host setting 「エージェントの参加」 is off: refuse
        // with the reason, never silence. Humans are unaffected.
        pusherStatus.textContent =
          'エージェントの参加申し込みが届きましたが、' +
          '「エージェントの参加」がオフのため受け付けませんでした。';
        renderPusherDiagnostic();
        sendSignal({
          kind: 'join-rejected', to: participantId, attemptId,
          reason: 'agent-not-allowed',
        }, matchedCode);
        return;
      }
      if (existing) {
        if (payload.name && existing.name !== payload.name) {
          existing.name = String(payload.name).slice(0, 40);
          renderPeer(existing);
        }
        const peerAction = window.MPAgentProtocol.existingPeerAction(
          existing,
          { attemptId, signalOnly: incomingSignalOnly });
        if (peerAction === 'ack') {
          // Re-send of the same attempt: acknowledge again (the
          // participant retries until the acknowledgement arrives).
          // The assignment may still be in flight from the first
          // request; that acknowledgement carries it.
          sendSignal({
            kind: 'join-accepted', to: participantId, attemptId,
            nameEntryMode: nameEntryMode || 'default',
            identityAssignment: existing.identityAssignment || null,
            pages: existing.signalOnly
              ? await freshAgentPages() : undefined,
          }, matchedCode);
          return;
        }
        if (peerAction === 'reject-already-joined') {
          // Same participantId means the same browser profile (the
          // identity lives in localStorage), e.g. an agent joining
          // from the host's own Chrome while that Chrome's
          // participant tab is already in. Keeping the existing
          // connection is right, but staying silent left the new
          // tab retrying for two minutes and then blaming the code
          // expiry. Reject explicitly so it can say what to do.
          // A connected agent peer is exempt (existingPeerAction):
          // the same agent rejoining replaces its stale peer.
          pusherStatus.textContent =
            '接続済みの参加者と同じブラウザから新しい参加申し込みが' +
            '届きました。既存の接続を維持し、新しい申し込みは' +
            '受け付けませんでした。';
          renderPusherDiagnostic();
          sendSignal({
            kind: 'join-rejected', to: participantId, attemptId,
            reason: 'already-joined',
          }, matchedCode);
          return;
        }
        // Same participant, new attempt: replace the stale peer.
        pusherStatus.textContent =
          '同じ参加者の新しい参加申し込みが届きました。' +
          '古い接続を作り直します…';
        clearPeerConnectWatch(existing);
        clearInterval(existing.heartbeatTimer);
        existing.heartbeatTimer = null;
        peers.delete(existing.id);
        if (existing.cardEl) existing.cardEl.remove();
        try {
          if (existing.pc) existing.pc.close();
        } catch (e) { /* already closed */ }
        notifyBackground({
          type: 'remote-close', peerId: existing.id,
        });
      }
      for (const old of Array.from(peers.values())) {
        if (old.method === 'pusher' &&
            old.participantId === participantId &&
            (old.status === 'closed' || old.status === 'disconnected')) {
          peers.delete(old.id);
          if (old.cardEl) old.cardEl.remove();
        }
      }
      const signalOnly = incomingSignalOnly;
      const peer = createPeer('pusher',
        String(payload.name || '名前入力中').slice(0, 40),
        { signalOnly });
      peer.codeUsed = matchedCode || acceptance.code;
      peer.participantId = participantId;
      peer.attemptId = attemptId;
      setPeerStatus(peer, 'waiting-offer', signalOnly
        ? 'エージェントの名前と色を確定しています…'
        : '参加者の名前確認と接続情報を待っています…');
      // Reserve the participant's unique color before acknowledging,
      // so the assignment rides with the acknowledgement and the
      // name gate shows the real color and default name. Agent
      // participants claim through the same path (kind: 'agent').
      // The background serializes reservations, so simultaneous
      // joiners cannot be handed the same color.
      let identityAssignment = null;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'reserve-participant-color',
          claim: {
            ownerId: participantId,
            preferredColor: payload.preferredColor,
            name: payload.nameCustom ? payload.preferredName : null,
            kind: payload.participantKind || null,
            method: 'pusher',
          },
        });
        if (res && res.ok) identityAssignment = res.assignment;
      } catch (e) { /* hello still assigns authoritatively */ }
      // A newer attempt may have replaced this peer while the
      // reservation was in flight; only the current peer is acked.
      if (peers.get(peer.id) !== peer) return;
      if (signalOnly && (agentParticipation === false ||
          peer.status === 'closed')) {
        // The setting flipped off while the colour reservation
        // was in flight (the peer may already have been closed
        // by the disconnect sweep, but it is still in `peers`,
        // so the identity check above does not stop this join).
        peers.delete(peer.id);
        if (peer.cardEl) peer.cardEl.remove();
        sendSignal({
          kind: 'join-rejected', to: participantId, attemptId,
          reason: 'agent-not-allowed',
        }, matchedCode);
        return;
      }
      peer.identityAssignment = identityAssignment;
      if (signalOnly) {
        // No name gate and no offer: the name in the request is
        // final ("<participant>のエージェント"), the reserved
        // colour is authoritative, and hello is relayed to the
        // background now so presence, roster and annotation
        // ownership work exactly like a browser participant.
        peer.name = String(payload.name || 'エージェント').slice(0, 40);
        peer.color = identityAssignment && identityAssignment.color;
        peer.lastSeenAt = Date.now();
        notifyBackground({ type: 'remote-open', peerId: peer.id });
        notifyBackground({
          type: 'remote-message', peerId: peer.id,
          msg: {
            type: 'hello',
            identity: {
              ownerId: participantId,
              name: peer.name,
              color: peer.color,
              kind: 'agent',
              nameCustom: true,
            },
          },
        });
        setPeerStatus(peer, 'connected',
          '接続中（エージェント（画面は送りません））');
        startSignalHeartbeatWatch(peer);
        pusherStatus.textContent =
          'エージェント「' + peer.name + '」が参加しました。';
        renderPusherDiagnostic();
      }
      sendSignal({
        kind: 'join-accepted', to: participantId, attemptId,
        nameEntryMode: nameEntryMode || 'default',
        identityAssignment,
        pages: signalOnly ? await freshAgentPages() : undefined,
      }, matchedCode);
    } else if (payload.kind === 'agent-annotations' ||
        payload.kind === 'agent-heartbeat' ||
        payload.kind === 'agent-page-info' ||
        payload.kind === 'agent-leave') {
      handleAgentSignal(payload, matchedCode);
    } else if (payload.kind !== 'offer') {
      // Never drop a signal silently: an unrecognised kind is
      // exactly how the join-request overwrite hid.
      acceptance.diag.unknownSignals =
        (acceptance.diag.unknownSignals || 0) + 1;
      acceptance.diag.lastUnknownKind = String(payload.kind).slice(0, 30);
      renderPusherDiagnostic();
    }
    if (payload.kind === 'offer') {
      acceptance.diag.answersReceived++;
      acceptance.diag.lastAnswerAt = Date.now();
      pusherStatusHoldUntil = Date.now() + 10000;
      pusherStatus.textContent =
        '参加者の接続情報が届きました。接続しています…';
      renderPusherDiagnostic();
      const peer = Array.from(peers.values()).find(
        (p) => p.method === 'pusher' &&
          p.participantId === payload.participantId &&
          p.attemptId === payload.attemptId);
      if (!peer || peer.meetingEnded || peer.status === 'closed') {
        pusherStatus.textContent =
          '参加者の接続情報が届きましたが、対応する接続がありません。' +
          '参加者に新しい招待リンクで入り直してもらってください。';
        renderPusherDiagnostic();
        return;
      }
      if (payload.name) {
        peer.name = String(payload.name).slice(0, 40);
        renderPeer(peer);
      }
      if (peer.answerCode) {
        // Duplicate offer (the participant retries until the answer
        // arrives): send the same answer again.
        sendSignal({
          kind: 'answer', to: peer.participantId,
          attemptId: peer.attemptId, answerCode: peer.answerCode,
        });
        return;
      }
      if (peer.answering) return;
      peer.answering = true;
      try {
        const desc = await window.MPWebRTC.decodeCode(payload.offerCode);
        if (desc.type !== 'offer') {
          throw new Error('接続情報の形式が違います');
        }
        peer.answerCode = await Promise.race([
          makeAnswerCode(peer, desc),
          new Promise((_, reject) => setTimeout(
            () => reject(new Error(
              '接続情報の作成が時間内に終わりませんでした')), 20000)),
        ]);
        acceptance.diag.offersCreated =
          (acceptance.diag.offersCreated || 0) + 1;
        setPeerStatus(peer, 'connecting',
          '接続情報を送信し、直接接続を確立しています…');
        startPeerConnectWatch(peer);
        await sendSignal({
          kind: 'answer', to: peer.participantId,
          attemptId: peer.attemptId, answerCode: peer.answerCode,
        });
        pusherStatus.textContent =
          '応答（接続情報）を送信しました。直接接続を確立しています…';
        renderPusherDiagnostic();
      } catch (e) {
        setPeerStatus(peer, 'disconnected',
          '接続情報を受け付けられませんでした: ' +
          (e && e.message || e));
      } finally {
        peer.answering = false;
      }
    }
  }

  // While acceptance is open, tell the channel every 15 seconds
  // that the host is here. A participant who receives these but
  // whose join request never arrives splits the fault by
  // direction; a participant who receives none while the host is
  // subscribed points at different Pusher settings/channel.
  function sendPresence() {
    if (!acceptance || !acceptance.client) return;
    // Presence is a join diagnostic for people holding the current
    // code. Sending it under every code ever issued made each
    // joiner count the copies encrypted under codes it does not
    // hold as decrypt failures, which read as a broken meeting.
    // Participants who joined under an old code are already on the
    // data channel and do not need presence.
    acceptance.client.send(
      { kind: 'host-presence' }, acceptance.code).then(() => {
      if (acceptance) {
        acceptance.diag.presenceSent =
          (acceptance.diag.presenceSent || 0) + 1;
      }
    }).catch(() => {});
  }

  async function openAcceptance() {
    if (acceptance) return acceptance;
    if (openingAcceptance) return openingAcceptance;
    openingAcceptance = openAcceptanceOnce();
    try {
      return await openingAcceptance;
    } finally {
      openingAcceptance = null;
    }
  }

  // One signaling client for an open acceptance. If the socket
  // dies while acceptance is open (network drop, hidden-tab timer
  // throttling starving the heartbeat), reconnect with the same
  // meeting/code/token instead of leaving a dead acceptance that
  // silently swallows join requests until their timeout: the
  // code still verifies at the endpoint, so from the joiner's
  // side it looked like the host simply never answered
  // (2026-12-26 agent rejoin). Reconnects are capped; after the
  // cap the status text tells the host to reopen acceptance.
  const MAX_ACCEPTANCE_RECONNECTS = 5;
  function scheduleAcceptanceReconnect(current) {
    if (acceptance !== current || current.reconnectTimer ||
        current.reconnecting) return;
    if (current.reconnectAttempts >= MAX_ACCEPTANCE_RECONNECTS) {
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent =
        'Pusherとの接続が切れました。ネットワークを確認し、' +
        'セッションを開始し直してください。下の「セッション情報」も' +
        '確認してください。';
      renderPusherDiagnostic();
      return;
    }
    current.reconnectAttempts++;
    const delay = Math.min(2000 * current.reconnectAttempts, 10000);
    pusherStatusHoldUntil = Date.now() + delay + 10000;
    pusherStatus.textContent =
      'Pusherとの接続が切れました。再接続しています…';
    renderPusherDiagnostic();
    current.reconnectTimer = setTimeout(async () => {
      current.reconnectTimer = null;
      if (acceptance !== current) return;
      current.reconnecting = true;
      try {
        const client = await makeAcceptanceClient(current);
        if (acceptance !== current) { client.close(); return; }
        const previous = current.client;
        current.client = client;
        if (previous && previous !== client) previous.close();
        for (const code of current.codes) {
          client.addCode(code, code === current.code);
        }
        current.diag.fingerprint =
          window.MPPusherSignaling.configFingerprint(
            null, client.channel);
        renderPusherDiagnostic();
      } catch (e) {
        current.reconnecting = false;
        scheduleAcceptanceReconnect(current);
        return;
      }
      current.reconnecting = false;
    }, delay);
  }

  async function makeAcceptanceClient(current) {
    let client = null;
    client = await window.MPPusherSignaling.createClient({
      meetingId: current.meetingId,
      channel: current.channel,
      code: current.code,
      token: current.hostToken,
      selfId: window.MPPusherSignaling.randomId('host-'),
      onRawEvent: () => {
        if (acceptance !== current) return;
        current.diag.rawReceived =
          (current.diag.rawReceived || 0) + 1;
        renderPusherDiagnostic();
      },
      onDecryptError: () => {
        if (acceptance !== current) return;
        current.diag.decryptErrors =
          (current.diag.decryptErrors || 0) + 1;
        renderPusherDiagnostic();
      },
      onMessage: onSignal,
      onStatus: (detail) => {
        if (acceptance !== current) return;
        // A late fatal notice from a replaced socket must not
        // schedule another reconnect over the healthy client.
        if (detail && detail.fatal && client &&
            current.client && current.client !== client) return;
        const type = detail && detail.type;
        if (type === 'subscribed') {
          current.diag.subscribed = true;
          current.reconnectAttempts = 0;
          renderAcceptance();
          sendPresence();
          return;
        }
        current.diag.lastError = window.MPPusherSignaling.detailText(detail);
        if (type === 'auth-error' || type === 'subscription-error') {
          current.diag.subscribed = false;
          pusherStatusHoldUntil = Date.now() + 60000;
          pusherStatus.textContent =
            '認証に失敗しました。ネットワークを確認して、' +
            'セッションを開始し直してください。繰り返す場合は、下の' +
            '「予備（手渡し）」を使ってください。' +
            '下の「セッション情報」も確認してください。';
          revealManualSection();
        } else if (type === 'client-events-disabled') {
          pusherStatusHoldUntil = Date.now() + 60000;
          pusherStatus.textContent =
            'Pusher側でクライアントイベントが無効なため、参加者と' +
            '接続情報を交換できません。Pusherダッシュボードの' +
            'App Settingsで「Enable client events」を有効にして、' +
            'セッションを開始し直してください。';
        } else if (type === 'payload-too-large' ||
            type === 'pusher-error') {
          pusherStatusHoldUntil = Date.now() + 10000;
          pusherStatus.textContent =
            'Pusherでエラーがありました。接続は続いています。' +
            '下の「セッション情報」を確認してください。';
        } else if (detail && detail.fatal) {
          current.diag.subscribed = false;
          scheduleAcceptanceReconnect(current);
        }
        renderPusherDiagnostic();
      },
    });
    return client;
  }

  function currentInviteCodeDurationMinutes() {
    return window.MPInviteCode.normalizeInviteCodeDurationMinutes(
      inviteCodeDurationMinutes);
  }

  // A duration change applies to the issued code too, bounded by
  // the server expiry: shortening makes the auto-reissuer replace
  // the code sooner; lengthening cannot extend past what the
  // endpoint issued (the next reissue carries the new duration).
  function applyInviteCodeDuration() {
    if (!acceptance || inviteCodeDurationMinutes == null) return;
    const expiresAt = window.MPInviteCode.effectiveInviteExpiry(
      acceptance.serverExpiresAt, acceptance.issuedAt,
      inviteCodeDurationMinutes);
    if (expiresAt !== acceptance.gate.expiresAt) {
      // Same code: keep the gate (attempt history / lock).
      acceptance.gate.setExpiresAt(expiresAt);
      notifyAcceptance();
    }
  }

  async function openAcceptanceOnce() {
    if (acceptance) return acceptance;
    // Issue with the saved duration, not the default: when this
    // page was auto-opened from the shared tab, the invite
    // request can arrive before the first state broadcast.
    if (inviteCodeDurationMinutes == null) {
      await Promise.race([
        inviteCodeDurationReady,
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    if (!pusherConfigComplete) {
      pusherStatusHoldUntil = Date.now() + 60000;
      renderAcceptance();
      pusherStatus.textContent =
        window.MPPusherSignaling.CONFIG_INCOMPLETE_MESSAGE;
      return null;
    }
    // The auth endpoint issues the meetingId, code, and host token;
    // the secret never reaches this page.
    let meeting;
    try {
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent = 'セッションを開始しています…';
      meeting = await window.MPPusherSignaling.createMeeting({
        codeTtlMinutes: currentInviteCodeDurationMinutes(),
      });
    } catch (e) {
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent = e && e.code === 'rate_limited'
        ? 'セッションの作成が上限に達しました。しばらく待ってから' +
          '開き直してください。急ぐ場合は、下に表示した「予備（手渡し）」を' +
          '使ってください。'
        : '認証サーバーに届かないため、セッションを開始できませんでした。' +
          'ネットワークを確認して開き直してください。' +
          '繰り返す場合は、下に表示した「予備（手渡し）」を使ってください。';
      revealManualSection();
      renderAcceptance();
      return null;
    }
    const issuedAt = Date.now();
    const serverExpiresAt = Date.parse(meeting.expiresAt) || null;
    const expiresAt = window.MPInviteCode.effectiveInviteExpiry(
      serverExpiresAt, issuedAt,
      currentInviteCodeDurationMinutes());
    const gate = window.MPPusherSignaling.createJoinGate({ expiresAt });
    acceptance = {
      meetingId: meeting.meetingId,
      hostToken: meeting.hostToken,
      channel: meeting.channel,
      code: meeting.code, codes: [meeting.code],
      gate, issuedAt, serverExpiresAt,
      client: null, joining: new Map(), timer: null,
      reconnectAttempts: 0, reconnectTimer: null,
      autoReissueFailed: false,
      openedAt: Date.now(),
      diag: {
        subscribed: false, joinRequests: 0, lastJoinRequestAt: 0,
        offersSent: 0, lastOfferSentAt: 0, offersCreated: 0,
        offerSendAttempts: 0, lastOfferBytes: 0, decryptErrors: 0,
        answersReceived: 0, lastAnswerAt: 0, lastError: '',
        fingerprint: '', rawReceived: 0, presenceSent: 0,
      },
    };
    renderAcceptance();
    try {
      acceptance.client = await makeAcceptanceClient(acceptance);
    } catch (e) {
      const closing = acceptance;
      acceptance = null;
      window.MPPusherSignaling.closeMeeting(
        closing.meetingId, closing.hostToken).catch(() => {});
      renderAcceptance();
      pusherStatus.textContent =
        'Pusherに接続できませんでした: ' + (e && e.message || e);
      return null;
    }
    acceptance.diag.fingerprint =
      window.MPPusherSignaling.configFingerprint(
        null, acceptance.client && acceptance.client.channel);
    renderPusherDiagnostic();
    const started = acceptance;
    let tick = 0;
    acceptance.timer = setInterval(() => {
      tick++;
      if (tick % 15 === 0) sendPresence();
      renderAcceptance();
      if (acceptance === started && started.gate.isExpired()) {
        // Notify the expiry once per code, not every second:
        // each notify rebroadcasts state and rebuilds lists.
        const expiryKey = started.meetingId + ':' + started.gate.expiresAt;
        if (started.expiryNotifiedKey !== expiryKey) {
          started.expiryNotifiedKey = expiryKey;
          notifyAcceptance();
        }
        autoReissuer.maybeAutoReissue({
          key: started.meetingId + ':' + started.gate.expiresAt,
          expired: true,
          acceptance: started,
        }).then((result) => {
          if (result === 'failed' && acceptance === started) {
            started.autoReissueFailed = true;
            renderAcceptance();
          }
        });
      }
    }, 1000);
    renderAcceptance();
    notifyAcceptance();
    return acceptance;
  }

  function closeAcceptance(reason) {
    if (!acceptance) return;
    const closing = acceptance;
    acceptance = null;
    clearInterval(closing.timer);
    clearTimeout(closing.reconnectTimer);
    closing.reconnectTimer = null;
    // Stop new joins and re-authentication at the endpoint too.
    // Failure must not block ending the meeting locally.
    window.MPPusherSignaling.closeMeeting(
      closing.meetingId, closing.hostToken).catch(() => {});
    for (const peer of peers.values()) {
      if (!closing.client || peer.method !== 'pusher' ||
          peer.status === 'connected') {
        continue;
      }
      closing.client.send({
        kind: 'join-rejected', to: peer.participantId,
        attemptId: peer.attemptId, reason: reason || 'closed',
      }, peer.codeUsed || closing.code).catch(() => {});
    }
    if (closing.client) {
      setTimeout(() => closing.client.close(), 300);
    }
    renderAcceptance();
    notifyAcceptance();
  }

  const autoReissuer = window.MPInviteCode.createAutoReissuer({
    reissue: (session) => reissueCode(session.acceptance),
    isCurrent: (session) => acceptance === session.acceptance,
  });

  async function reissueCode(expected) {
    if (expected && acceptance !== expected) return false;
    if (!acceptance) { await openAcceptance(); return false; }
    if (reissuingCode) return false;
    reissuingCode = true;
    try {
      return await reissueCodeOnce(acceptance);
    } finally {
      reissuingCode = false;
    }
  }

  async function reissueCodeOnce(current) {
    let result;
    try {
      result = await window.MPPusherSignaling.reissueMeetingCode(
        current.meetingId, current.hostToken, {
          codeTtlMinutes: currentInviteCodeDurationMinutes(),
        });
    } catch (e) {
      if (acceptance !== current) return false;
      current.autoReissueFailed = true;
      pusherStatusHoldUntil = Date.now() + 60000;
      pusherStatus.textContent =
        '招待コードを再発行できませんでした。ネットワークを確認して、' +
        '「招待コードを再発行」をもう一度押してください。繰り返す場合は、' +
        '下に表示した「予備（手渡し）」を使ってください。';
      revealManualSection();
      renderAcceptance();
      return false;
    }
    if (acceptance !== current) return false;
    current.autoReissueFailed = false;
    // Old code is invalid at the endpoint immediately; signals from
    // participants who already joined still decrypt under it.
    current.code = result.code;
    if (!current.codes.includes(result.code)) {
      current.codes.push(result.code);
    }
    if (current.client) current.client.addCode(result.code, true);
    current.issuedAt = Date.now();
    current.serverExpiresAt = Date.parse(result.expiresAt) || null;
    const expiresAt = window.MPInviteCode.effectiveInviteExpiry(
      current.serverExpiresAt, current.issuedAt,
      currentInviteCodeDurationMinutes());
    current.gate = window.MPPusherSignaling.createJoinGate({ expiresAt });
    pusherStatusHoldUntil = 0;
    renderAcceptance();
    notifyAcceptance();
    return true;
  }

  openAcceptanceButton.addEventListener('click', () => { openAcceptance(); });
  reissueCodeButton.addEventListener('click', () => { reissueCode(); });
  closeAcceptanceButton.addEventListener('click', () => {
    closeAcceptance('closed');
  });
  copyJoinCodeButton.addEventListener('click', async () => {
    if (!acceptance || acceptance.gate.isExpired()) return;
    const selectCode = () => {
      const range = document.createRange();
      range.selectNodeContents(joinCodeEl);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const ok = await window.MPShapes.copyText(acceptance.code, selectCode);
    window.MPShapes.flashCopyResult(copyJoinCodeButton, ok, '招待コードをコピー', window.MPIcons.setButton);
    if (!ok) {
      selectCode();
      pusherStatusHoldUntil = Date.now() + 10000;
      pusherStatus.textContent =
        '招待コードをコピーできませんでした。選択した6桁を' +
        'Ctrl+Cでコピーするか、そのまま参加者へ伝えてください。';
    }
  });
  renderAcceptance();

  newManualButton.addEventListener('click', () => { createManualPeer(); });

  // Exposed for automated checks.
  window.MPHost = {
    createManualPeer,
    acceptOffer,
    openAcceptance,
    closeAcceptance,
    reissueCode,
    getAcceptance: () => acceptance ? {
      open: true,
      meetingId: acceptance.meetingId,
      code: acceptance.code,
      expiresAt: acceptance.gate.expiresAt,
      attempts: acceptance.gate.attempts,
      diag: { ...acceptance.diag },
      joining: [],
    } : { open: false },
    getNameEntryMode: () => nameEntryMode,
    isPusherConfigComplete: () => pusherConfigComplete,
    buildInviteText,
    buildInviteLink,
    getPresenceEvents: () => presenceEvents,
    notifyBackground,
    getSharedTabsText: () => shareableTabList.textContent,
    getPresenceText: () => presenceHistory.textContent,
    getPresenceToast: () => presenceToast.hidden ? '' : presenceToast.textContent,
    getPeers: () => Array.from(peers.values()).map((p) => ({
      id: p.id, status: p.status, name: p.name, method: p.method,
      participantId: p.participantId || null,
      requestCode: p.requestEl ? p.requestEl.value : '',
    })),
  };

  stopAllSharingButton.addEventListener('click', () => {
    const rows = lastSharedTabsState
      ? window.MPShapes.classifySharedTabs(
          lastSharedTabsState.pages).active
      : [];
    if (rows.length) stopAllSharedTabs(rows.length);
  });
  if (endSessionButton) {
    endSessionButton.addEventListener('click', async () => {
      if (!stopArmer.press('end')) {
        setSharedTabsStatus(
          'セッションを終了します。参加者は切断され、招待コードは' +
          '無効になります。もう一度押すと終了します。', false);
        if (lastSharedTabsState) renderSharedTabs(lastSharedTabsState);
        return;
      }
      try {
        const res = await chrome.runtime.sendMessage(
          { type: 'end-session' });
        if (res && res.state) renderSharedTabs(res.state);
        setSharedTabsStatus(res && res.ok
          ? 'セッションを終了しました。注釈は残っています。'
          : 'セッションを終了できませんでした: ' +
            ((res && res.error) || '不明'), !(res && res.ok));
      } catch (e) {
        setSharedTabsStatus(
          'セッションを終了できませんでした: ' +
          (e && e.message || e), true);
      }
    });
  }

  connectBackground();
})();
