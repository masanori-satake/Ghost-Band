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
  const nextStep = document.getElementById('next-step');
  const captureWarning = document.getElementById('capture-warning');
  const toggleButton = document.getElementById('toggle-button');
  const clearButton = document.getElementById('clear-button');
  const nameEntryModeInputs = Array.from(
    document.querySelectorAll('input[name="name-entry-mode"]'));
  const agentParticipationCheckbox = document.getElementById(
    'agent-participation-checkbox');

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

  async function stopOneTab(page) {
    if (!stopArmer.press('tab:' + page.tabId)) {
      if (lastState) render(lastState);
      status.textContent = 'もう一度押すと停止します';
      return;
    }
    await call({ type: 'stop-sharing-tab', tabId: page.tabId });
  }

  async function stopAllTabs() {
    if (!stopArmer.press('all')) {
      if (lastState) render(lastState);
      status.textContent =
        'もう一度押すと全ての共有を停止します（セッションは続きます）';
      return;
    }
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
      const marks =
        window.MPShapes.sharedTabMarks(page, isActive);
      text.textContent =
        (isActive && page.isCurrent ? '▶ ' : '') + page.title +
        (marks.length ? '（' + marks.join('、') + '）' : '');
      text.title = page.url;
      li.appendChild(text);
      if (isActive) {
        const armed = stopArmer.isArmed('tab:' + page.tabId);
        const button = document.createElement('button');
        button.className =
          'stop-one-tab danger-outlined' + (armed ? ' armed' : '');
        button.dataset.stopTabId = String(page.tabId);
        window.MPIcons.setButton(button, 'stop',
          window.MPShapes.stopTabButtonLabel(armed, active.length));
        button.title =
          window.MPShapes.stopTabButtonTitle(active.length);
        button.addEventListener('click', () => stopOneTab(page));
        li.appendChild(button);
      }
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
    if (nextStep) {
      const stage = window.MPShapes.nextStepStage({
        sharing: state.sharing,
        sessionActive: !!state.sessionActive,
        archiveUnsaved: !!(state.archive && state.archive.unsaved),
        archiveObjectCount:
          (state.archive && state.archive.objectCount) || 0,
        invited: connected.length > 0,
      });
      nextStep.textContent = stage === 'waiting'
        ? 'セッション中（共有停止中。共有し直せます）'
        : stage === 'resume'
        ? '次にすること: 招待で再開・保存・破棄'
        : stage === 'start'
          ? '次にすること: 共有開始'
        : stage === 'meeting'
          ? 'セッション中'
          : '次にすること: 招待リンクを送る';
      nextStep.title = state.sessionActive && !state.sharing
        ? '参加者は接続したままです。共有し直すと新しい招待コード' +
          'なしで同じ参加者が見られます'
        : !state.sharing &&
            state.archive && state.archive.objectCount
          ? '「招待（セッション画面）」で前回のセッションの再開・保存・破棄を' +
            '選ぶか、このまま新しい共有を始めてください' +
            '（前回の注釈は引き継がれません）'
          : '';
    }
    captureWarning.hidden = false;
    captureWarning.textContent = state.captureWarning
      ? '⚠ 分割表示中は画面を送れません' : '';
    captureWarning.title = state.captureWarning || '';
    stopAllButton.disabled = active.length === 0;
    stopAllButton.title = active.length
      ? '現在共有中のタブをすべて止めます。セッション・参加者の接続は維持されます'
      : '共有中のタブが無いため、止めるものはありません';
    window.MPIcons.setButton(stopAllButton, 'stop',
      stopArmer.isArmed('all')
        ? '本当に全て停止？'
        : '全ての共有を停止');
    stopAllButton.classList.toggle('armed', stopArmer.isArmed('all'));
    stopButton.disabled = !state.sessionActive;
    stopButton.title = state.sessionActive
      ? 'セッションを終了します。参加者は切断され、招待コードは無効になります'
      : 'セッションが始まっていないため、終了するものはありません';
    window.MPIcons.setButton(stopButton, 'close', stopArmer.isArmed('end')
      ? '本当に終了？'
      : 'セッション終了');
    stopButton.classList.toggle('armed', stopArmer.isArmed('end'));
    toggleButton.disabled = !state.sharing;
    toggleButton.title = state.sharing
      ? '共有タブ上の注釈を表示／非表示します'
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
    await call({ type: 'start-sharing', tabId: tab.id });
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
    if (lastState && lastState.sessionActive) endSession();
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
