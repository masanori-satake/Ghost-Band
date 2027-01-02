// Ghost-Band Prototype - popup.
(function () {
  'use strict';

  const status = document.getElementById('status');
  if (window.MPIcons) window.MPIcons.decorate(document);
  const pageList = document.getElementById('page-list');
  const inactivePageList = document.getElementById('inactive-page-list');
  const activeTabsHeading = document.getElementById('active-tabs-heading');
  const inactiveTabsHeading =
    document.getElementById('inactive-tabs-heading');
  const activeTabsEmpty = document.getElementById('active-tabs-empty');
  const inactiveTabsEmpty = document.getElementById('inactive-tabs-empty');
  const startButton = document.getElementById('start-button');
  const annotationsButton = document.getElementById('annotations-button');
  const stopButton = document.getElementById('stop-button');
  const stopAllButton = document.getElementById('stop-all-button');
  const participantButton = document.getElementById('participant-button');
  const hostButton = document.getElementById('host-button');
  const remoteStatus = document.getElementById('remote-status');
  const captureWarning = document.getElementById('capture-warning');
  const toggleButton = document.getElementById('toggle-button');
  const clearButton = document.getElementById('clear-button');
  const nameEntryModeInputs = Array.from(
    document.querySelectorAll('input[name="name-entry-mode"]'));
  const agentParticipationCheckbox = document.getElementById(
    'agent-participation-checkbox');
  const inviteCodeDurationInputs = Array.from(
    document.querySelectorAll('input[name="invite-code-duration"]'));
  const stoppedTabVisibilityInputs = Array.from(document.querySelectorAll(
    'input[name="stopped-tab-visibility"]'));

  let activeTab = null;
  let lastState = null;
  const stopArmer = window.MPShapes.createStopArmer(() => {
    if (lastState) render(lastState);
  });

  function pageForActiveTab(state) {
    if (!state || !activeTab) return null;
    const candidates = (state.pages || []).filter(
      (page) => page.tabId === activeTab.id && !page.tabClosed);
    // The page now shown in this tab, and only while it is shared:
    // a stopped tab, or an app page the host navigated away from
    // inside the same tab, must not read as "this tab is shared".
    return candidates.find((page) => page.isTabCurrent && page.shared) ||
      null;
  }

  // One press: stopping sharing is reversible and the session
  // continues. Two-press confirm is only for ending the session.
  async function stopOneTab(page) {
    await call({ type: 'stop-sharing-tab', tabId: page.tabId });
  }

  async function toggleTabVisibility(page, hidden) {
    await call({
      type: hidden
        ? 'show-tab-to-participants'
        : 'hide-tab-from-participants',
      pageId: page.pageId, tabId: page.tabId,
    });
  }

  async function stopAllTabs() {
    await call({ type: 'stop-all-sharing' });
  }

  async function endSession() {
    if (!stopArmer.press('end')) {
      if (lastState) render(lastState);
      status.textContent =
        'もう一度押すとセッションを終了します（参加者は切断されます）';
      return;
    }
    await call({ type: 'end-session' });
  }

  function render(state) {
    if (!state) return;
    lastState = state;
    const activePage = pageForActiveTab(state);
    if (state.sessionActive && !state.sharing) {
      status.textContent =
        'セッション中・共有停止中（注釈 ' + state.objectCount + ' 件）';
    } else if (!state.sharing) {
      status.textContent = state.archive && state.archive.interrupted &&
          state.archive.objectCount
        ? '前回が途中で終了（注釈 ' + state.archive.objectCount + ' 件）'
        : state.pages && state.pages.length
          ? 'セッションは終了（注釈 ' + state.objectCount + ' 件）'
          : '未共有';
    } else {
      status.textContent =
        '● 共有中（' + (state.sharedTabCount != null
          ? state.sharedTabCount
          : state.pages.filter((p) => p.shared).length) + 'タブ・注釈 ' +
        state.objectCount + ' 件' +
        (state.overlayVisible ? '' : '・注釈非表示') + '）';
    }
    // tabShared: the tab still has an explicitly shared page, even
    // while the host is on an unshared page in that tab.
    const { active, inactive } =
      window.MPShapes.classifySharedTabs(state.pages);
    if (!active.length && !state.sessionActive) stopArmer.clear();
    activeTabsHeading.textContent = '共有中（' + active.length + '）';
    inactiveTabsHeading.textContent =
      '共有していないタブ（' + inactive.length + '）';
    activeTabsEmpty.hidden = active.length > 0;
    inactiveTabsEmpty.hidden = inactive.length > 0;
    pageList.textContent = '';
    inactivePageList.textContent = '';

    const appendRow = (page, isActive) => {
      const li = document.createElement('li');
      li.className = 'tab-row' + (isActive ? '' : ' inactive');
      const text = document.createElement('span');
      text.className = 'tab-row-text';
      // 「参加者側では非表示」 only when every page of the tab
      // is hidden; a visible sibling page means the tab is
      // still on the participant side.
      const anyVisiblePage = (state.pages || []).some(
        (p) => (page.tabId >= 0 ? p.tabId === page.tabId
            : p.pageId === page.pageId) &&
          !p.hiddenFromParticipants);
      const marks = window.MPShapes.sharedTabMarks(page, isActive)
        .filter((mark) =>
          mark !== '参加者側では非表示' || !anyVisiblePage);
      text.textContent =
        page.title +
        (marks.length ? '（' + marks.join('、') + '）' : '');
      text.title = page.url;
      li.appendChild(text);
      if (isActive) {
        const button = document.createElement('button');
        button.className = 'stop-one-tab danger-outlined';
        button.dataset.stopTabId = String(page.tabId);
        window.MPIcons.setButton(button, 'screenShareOff',
          window.MPShapes.stopTabButtonLabel());
        button.title =
          window.MPShapes.stopTabButtonTitle(active.length);
        button.addEventListener('click', () => stopOneTab(page));
        li.appendChild(button);
      }
      // Visibility acts on the whole tab: 「非表示」 while any
      // page of this tab is still visible to participants, and
      // 「表示」 once every page is hidden.
      const visiblePage = (state.pages || []).find(
        (p) => (page.tabId >= 0 ? p.tabId === page.tabId
            : p.pageId === page.pageId) &&
          !p.hiddenFromParticipants);
      const allHidden = !visiblePage;
      const hideButton = document.createElement('button');
      hideButton.className = 'hide-one-tab outlined';
      hideButton.dataset.hidePageId =
        (visiblePage || page).pageId;
      window.MPIcons.setButton(hideButton,
        allHidden ? 'visibility' : 'visibilityOff',
        window.MPShapes.hideTabButtonLabel(allHidden));
      hideButton.title =
        window.MPShapes.hideTabButtonTitle(isActive, allHidden);
      hideButton.setAttribute('aria-pressed',
        allHidden ? 'true' : 'false');
      hideButton.addEventListener('click',
        () => toggleTabVisibility(visiblePage || page, allHidden));
      li.appendChild(hideButton);
      (isActive ? pageList : inactivePageList).appendChild(li);
    };
    for (const page of active) appendRow(page, true);
    for (const page of inactive) appendRow(page, false);

    window.MPIcons.setButton(startButton, 'screenShare', !state.sharing
      ? '共有開始'
      : activePage
        ? 'このタブは共有中'
        : 'このタブを共有に追加');
    startButton.disabled = !!(state.sharing && activePage);
    startButton.title = startButton.disabled
      ? 'このタブは既に共有中です'
      : 'このタブの共有を開始します';
    annotationsButton.disabled = !activePage;
    annotationsButton.title = activePage
      ? 'このタブの注釈受付を切り替えます'
      : 'このタブは共有中ではないため、注釈受付を切り替えられません';
    window.MPIcons.setButton(annotationsButton,
      activePage && !activePage.annotationsEnabled ? 'comment' : 'commentOff',
      activePage
        ? (activePage.annotationsEnabled
          ? '注釈受付停止'
          : '注釈受付再開')
        : '注釈受付');
    const remote = state.remote || { hostPageOpen: false, peers: [] };
    const connected = remote.peers.filter((peer) => peer.status === 'connected');
    remoteStatus.textContent = !remote.hostPageOpen
      ? 'セッション画面: 閉じています'
      : 'セッション画面: 開いています（接続 ' + connected.length + ' 人）';
    remoteStatus.title = connected.length
      ? '接続中: ' +
        connected.map((peer) => peer.name || '名前未定').join('、')
      : '';
    captureWarning.hidden = false;
    captureWarning.textContent = state.captureWarning
      ? '⚠ 分割表示中は画面を送れません' : '';
    captureWarning.title = state.captureWarning || '';
    stopAllButton.disabled = active.length === 0;
    stopAllButton.title = active.length
      ? '現在共有中のタブをすべて止めます。セッション・参加者の接続は維持されます'
      : '共有中のタブが無いため、止めるものはありません';
    window.MPIcons.setButton(stopAllButton, 'stop', '全ての共有を停止');
    stopButton.disabled = !state.sessionStarted;
    stopButton.title = state.sessionStarted
      ? 'セッションを終了します。参加者は切断され、招待コードは無効になります'
      : 'セッションを開始していないため、終了するものはありません（共有だけの状態です）';
    window.MPIcons.setButton(stopButton, 'close', stopArmer.isArmed('end')
      ? '本当に終了？'
      : 'セッション終了');
    stopButton.classList.toggle('armed', stopArmer.isArmed('end'));
    toggleButton.disabled = !state.sharing;
    // Same action wording as the shared tab's bar button, so a
    // toggle on either surface reads the same on the other.
    window.MPIcons.setButton(toggleButton, 'visibility',
      state.overlayVisible ? '注釈を非表示' : '注釈を表示');
    toggleButton.title = state.sharing
      ? '共有タブ上の注釈を表示／非表示します' +
        '（共有タブ上のバー、Alt+Shift+Hと同じ切り替えです）'
      : '共有が始まると、注釈を表示／非表示できます';
    clearButton.disabled = state.objectCount === 0;
    clearButton.title = state.objectCount
      ? 'すべての注釈を消します'
      : '注釈が無いため、消すものはありません';
    const nameEntryMode = state.settings && state.settings.nameEntryMode;
    window.MPShapes.syncNameEntryInputs(nameEntryModeInputs, nameEntryMode);
    window.MPShapes.syncAgentParticipationCheckbox(
      agentParticipationCheckbox,
      state.settings ? state.settings.agentParticipation : null);
    window.MPShapes.syncInviteCodeDurationInputs(
      inviteCodeDurationInputs,
      state.settings ? state.settings.inviteCodeDurationMinutes
        : null);
    window.MPShapes.syncStoppedTabVisibilityInputs(
      stoppedTabVisibilityInputs,
      state.settings ? state.settings.stoppedTabVisibility
        : null);
  }

  async function call(msg) {
    const res = await chrome.runtime.sendMessage(msg);
    if (res && res.state) render(res.state);
    if (res && res.ok) {
      // rendered above
    } else {
      status.textContent = 'エラー: ' + ((res && res.error) || '不明');
    }
    return res;
  }

  startButton.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    activeTab = tab;
    if (!/^https?:/.test(tab.url || '')) {
      status.textContent = 'このページは共有できません';
      status.title = 'chrome:// などは共有できません。通常のウェブページで試してください';
      return;
    }
    await call({ type: 'start-sharing', tabId: tab.id, withSession: true });
  });
  annotationsButton.addEventListener('click', async () => {
    const page = pageForActiveTab(lastState);
    if (page) await call({ type: 'toggle-annotations', pageId: page.pageId });
  });
  stopAllButton.addEventListener('click', () => {
    const count = lastState
      ? window.MPShapes.classifySharedTabs(lastState.pages)
          .active.length
      : 0;
    if (count) stopAllTabs();
  });
  stopButton.addEventListener('click', () => {
    if (lastState && lastState.sessionStarted) endSession();
  });
  participantButton.addEventListener('click', () => call({ type: 'open-participant' }));
  hostButton.addEventListener('click', () => call({ type: 'open-host' }));
  toggleButton.addEventListener('click', () => call({ type: 'toggle-overlay' }));
  clearButton.addEventListener('click', () => call({ type: 'clear-objects' }));
  for (const input of nameEntryModeInputs) {
    input.addEventListener('change', () => {
      if (input.checked) {
        call({ type: 'set-name-entry-mode', mode: input.value });
      }
    });
  }
  for (const input of inviteCodeDurationInputs) {
    input.disabled = true;
    input.addEventListener('change', () => {
      if (input.checked) {
        call({
          type: 'set-invite-code-duration',
          minutes: Number(input.value),
        });
      }
    });
  }
  for (const input of stoppedTabVisibilityInputs) {
    input.disabled = true;
    input.addEventListener('change', () => {
      if (input.checked) {
        call({
          type: 'set-stopped-tab-visibility', value: input.value,
        });
      }
    });
  }
  if (agentParticipationCheckbox) {
    agentParticipationCheckbox.disabled = true;
    agentParticipationCheckbox.addEventListener('change', () => {
      // Sending only: the host page disconnects connected agents
      // when it sees the broadcast; with no host page open there
      // are no agent connections to disconnect.
      call({
        type: 'set-agent-participation',
        enabled: agentParticipationCheckbox.checked,
      });
    });
  }

  (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    await call({ type: 'get-state' });
  })();
})();
