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
  const commentsButton = document.getElementById('comments-button');
  const stopButton = document.getElementById('stop-button');
  const participantButton = document.getElementById('participant-button');
  const hostButton = document.getElementById('host-button');
  const remoteStatus = document.getElementById('remote-status');
  const nextStep = document.getElementById('next-step');
  const captureWarning = document.getElementById('capture-warning');
  const toggleButton = document.getElementById('toggle-button');
  const clearButton = document.getElementById('clear-button');
  const nameEntryModeInputs = Array.from(
    document.querySelectorAll('input[name="name-entry-mode"]'));

  let activeTab = null;
  let lastState = null;
  let armedStopTabId = null;
  let armedStopTabTimer = null;
  let armedStopAll = false;
  let armedStopAllTimer = null;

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

  function clearArmedStopTab() {
    armedStopTabId = null;
    clearTimeout(armedStopTabTimer);
    armedStopTabTimer = null;
  }

  function clearArmedStopAll() {
    armedStopAll = false;
    clearTimeout(armedStopAllTimer);
    armedStopAllTimer = null;
  }

  function activeRows(state) {
    const byTab = new Map();
    for (const page of (state && state.pages) || []) {
      const prev = byTab.get(page.tabId);
      if (!prev || page.isTabCurrent ||
          (!prev.isTabCurrent && page.tabShared)) {
        byTab.set(page.tabId, page);
      }
    }
    return Array.from(byTab.values());
  }

  async function stopOneTab(page, activeCount) {
    if (armedStopTabId !== page.tabId) {
      clearArmedStopAll();
      armedStopTabId = page.tabId;
      clearTimeout(armedStopTabTimer);
      armedStopTabTimer = setTimeout(() => {
        clearArmedStopTab();
        if (lastState) render(lastState);
      }, 3000);
      if (lastState) render(lastState);
      status.textContent = 'もう一度押すと停止します';
      return;
    }
    clearArmedStopTab();
    await call({ type: 'stop-sharing-tab', tabId: page.tabId });
  }

  async function stopAllTabs(activeCount) {
    if (!armedStopAll) {
      clearArmedStopTab();
      armedStopAll = true;
      clearTimeout(armedStopAllTimer);
      armedStopAllTimer = setTimeout(() => {
        clearArmedStopAll();
        if (lastState) render(lastState);
      }, 3000);
      if (lastState) render(lastState);
      status.textContent = 'もう一度押すと共有を終了します';
      return;
    }
    clearArmedStopAll();
    await call({ type: 'stop-sharing' });
  }

  function render(state) {
    if (!state) return;
    lastState = state;
    const activePage = pageForActiveTab(state);
    if (!state.sharing) {
      status.textContent = state.archive && state.archive.interrupted &&
          state.archive.objectCount
        ? '前回が途中で終了（注釈 ' + state.archive.objectCount + ' 件）'
        : state.pages && state.pages.length
          ? '共有は終了（注釈 ' + state.objectCount + ' 件）'
          : '未共有';
    } else {
      status.textContent =
        '● 共有中（' + (state.sharedTabCount != null
          ? state.sharedTabCount
          : state.pages.filter((p) => p.shared).length) + 'タブ・注釈 ' +
        state.objectCount + ' 件' +
        (state.overlayVisible ? '' : '・注釈非表示') + '）';
    }
    const rows = activeRows(state);
    // tabShared: the tab still has an explicitly shared page, even
    // while the host is on an unshared page in that tab.
    const active = rows.filter((page) => page.tabShared && !page.tabClosed);
    const inactive = rows.filter((page) => !page.tabShared || page.tabClosed);
    if (armedStopTabId != null &&
        !active.some((page) => page.tabId === armedStopTabId)) {
      clearArmedStopTab();
    }
    if (!active.length) clearArmedStopAll();
    activeTabsHeading.textContent = '共有中（' + active.length + '）';
    inactiveTabsHeading.textContent =
      '共有外（' + inactive.length + '）';
    activeTabsEmpty.hidden = active.length > 0;
    inactiveTabsEmpty.hidden = inactive.length > 0;
    pageList.textContent = '';
    inactivePageList.textContent = '';

    const appendRow = (page, isActive) => {
      const li = document.createElement('li');
      li.className = 'tab-row' + (isActive ? '' : ' inactive');
      const text = document.createElement('span');
      text.className = 'tab-row-text';
      const marks = [];
      if (isActive && page.isCurrent) marks.push('ホスト表示中');
      if (page.objectCount) marks.push('注釈' + page.objectCount);
      if (isActive && !page.commentsEnabled) marks.push('コメント不可');
      if (page.tabClosed) marks.push('閉じたタブ');
      else if (!isActive) marks.push('共有停止済み');
      else if (page.navigatedAway) marks.push('ホストは別ページ（未共有）');
      if (isActive && page.split) marks.push('分割表示');
      if ((page.tabPageCount || 1) > 1) {
        marks.push('同じタブ内ページ' + page.tabPageCount + '件');
      }
      text.textContent =
        (isActive && page.isCurrent ? '▶ ' : '') + page.title +
        (marks.length ? '（' + marks.join('、') + '）' : '');
      text.title = page.url;
      li.appendChild(text);
      if (isActive) {
        const armed = armedStopTabId === page.tabId;
        const button = document.createElement('button');
        button.className =
          'stop-one-tab danger-outlined' + (armed ? ' armed' : '');
        button.dataset.stopTabId = String(page.tabId);
        window.MPIcons.setButton(button, 'stop', armed
          ? (active.length > 1
            ? '本当にこのタブだけ停止？'
            : '本当に共有を終了？')
          : (active.length > 1 ? 'このタブだけ停止' : 'このタブの共有を停止'));
        button.title = active.length > 1
          ? '他のタブの共有は続けたまま、このタブだけ止めます'
          : '最後の共有タブなので、共有全体が終了します';
        button.addEventListener('click', () => stopOneTab(page, active.length));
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
    commentsButton.disabled = !activePage;
    commentsButton.title = activePage
      ? 'このタブのコメント受付を切り替えます'
      : 'このタブは共有中ではないため、コメント受付を切り替えられません';
    window.MPIcons.setButton(commentsButton,
      activePage && !activePage.commentsEnabled ? 'comment' : 'commentOff',
      activePage
        ? (activePage.commentsEnabled
          ? 'コメント受付を止める'
          : 'コメント受付を再開')
        : 'コメント受付 切替');
    const remote = state.remote || { hostPageOpen: false, peers: [] };
    const connected = remote.peers.filter((peer) => peer.status === 'connected');
    remoteStatus.textContent = !remote.hostPageOpen
      ? '受付: 閉'
      : '受付: 開（接続 ' + connected.length + ' 人）';
    remoteStatus.title = connected.length
      ? '接続中: ' +
        connected.map((peer) => peer.name || '名前未定').join('、')
      : '';
    if (nextStep) {
      nextStep.textContent = !state.sharing &&
          state.archive && state.archive.objectCount
        ? '次: 招待（受付画面）で再開・保存・破棄'
        : !state.sharing
          ? '次: 共有開始'
        : connected.length
          ? '会議中（終了は全タブの共有を停止）'
          : '次: 招待リンクを送る';
      nextStep.title = !state.sharing &&
          state.archive && state.archive.objectCount
        ? '「招待（受付画面）」で前回の会議の再開・保存・破棄を' +
          '選ぶか、このまま新しい共有を始めてください' +
          '（前回の注釈は引き継がれません）'
        : '';
    }
    captureWarning.hidden = false;
    captureWarning.textContent = state.captureWarning
      ? '⚠ 分割表示中は画面を送れません' : '';
    captureWarning.title = state.captureWarning || '';
    stopButton.disabled = active.length === 0;
    stopButton.title = active.length
      ? '現在共有中のタブをすべて止めて共有を終了します'
      : '共有中のタブが無いため、止めるものはありません';
    window.MPIcons.setButton(stopButton, 'stop', armedStopAll
      ? '本当に全タブの共有を停止？'
      : '全タブの共有を停止');
    stopButton.classList.toggle('armed', armedStopAll);
    toggleButton.disabled = !state.sharing;
    toggleButton.title = state.sharing
      ? '共有タブ上の注釈を表示／非表示します'
      : '共有が始まると、注釈を表示／非表示できます';
    clearButton.disabled = state.objectCount === 0;
    clearButton.title = state.objectCount
      ? 'すべての注釈を消します'
      : '注釈が無いため、消すものはありません';
    const nameEntryMode = state.settings && state.settings.nameEntryMode;
    for (const input of nameEntryModeInputs) {
      input.checked = input.value === nameEntryMode;
      input.disabled = !nameEntryMode;
    }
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
  commentsButton.addEventListener('click', async () => {
    const page = pageForActiveTab(lastState);
    if (page) await call({ type: 'toggle-comments', pageId: page.pageId });
  });
  stopButton.addEventListener('click', () => {
    const count = activeRows(lastState)
      .filter((page) => page.tabShared && !page.tabClosed).length;
    if (count) stopAllTabs(count);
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

  (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    await call({ type: 'get-state' });
  })();
})();
