// Ghost-Band Prototype - participant page.
// Shows the host screenshot and lets the participant annotate it.
(function () {
  'use strict';

  const POINTER_HOLD_MS = window.MPShapes.POINTER_HOLD_MS;
  // Automated checks may shorten the grace period via the query string;
  // normal use always waits the full 30 seconds.
  const graceParam = Number(
    new URLSearchParams(location.search).get('disconnectGraceMs'));
  const DISCONNECT_GRACE_MS =
    graceParam >= 100 && graceParam < 30000 ? graceParam : 30000;
  const connectTimeoutParam = Number(
    new URLSearchParams(location.search).get('connectTimeoutMs'));
  const CONNECT_TIMEOUT_MS =
    connectTimeoutParam >= 100 && connectTimeoutParam < 25000
      ? connectTimeoutParam : 25000;
  const IDENTITY_KEY = 'meeting-pointer-identity';
  // Participant zoom: 100% fits the whole shared image into the
  // available stage area (aspect preserved); enlarging to 300%
  // scrolls inside the stage container. See MPShapes.fitStageSize.
  const MIN_ZOOM = 1;
  const MAX_ZOOM = 3;
  const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3];

  // Color + animal auto-assigned names. The palette and assignment
  // rules are shared with the host (participant-identity.js): the
  // host assigns a color nobody else in the meeting is using, and
  // the default name follows the assigned color. A name typed by
  // the participant (nameCustom) is never rewritten by assignment.
  const PALETTE = window.MPIdentity.PALETTE;

  function loadIdentity() {
    try {
      const saved = JSON.parse(localStorage.getItem(IDENTITY_KEY) || 'null');
      if (saved && saved.ownerId && saved.name && saved.color) {
        saved.nameCustom = saved.nameCustom === true;
        saved.kind = saved.kind === 'agent' ? 'agent' : 'human';
        return saved;
      }
    } catch (e) { /* fall through */ }
    const pick = PALETTE[Math.floor(Math.random() * PALETTE.length)];
    const identity = {
      // Long enough that two participants (or two annotations) in a
      // big meeting cannot collide into the same identity/object:
      // a collision would merge two people into one roster entry
      // with edit rights over each other's annotations.
      ownerId: 'p-' + (window.crypto && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) +
          Math.random().toString(36).slice(2)),
      name: pick.name,
      color: pick.color,
      nameCustom: false,
      kind: 'human',
    };
    try {
      localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
    } catch (e) { /* identity still applies for this page */ }
    return identity;
  }

  function saveIdentity() {
    try {
      localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
    } catch (e) { /* identity still applies for this page */ }
  }

  const identity = loadIdentity();
  let currentColor = identity.color;
  let currentSymbol = 'star';
  let currentLineStyle = 'solid';
  let currentLineArrow = 'none';
  let tool = 'pointer';
  const objects = new Map(); // id -> object (viewport-relative coords, per page)
  // Annotation generation as last reported by the host. Clearing all
  // annotations or starting a new meeting bumps it; an upsert created
  // under an older generation (still in flight while the host
  // cleared) is rejected instead of resurrecting after the clear.
  let objectGeneration = null;
  // Ids deleted in this generation, with the delete's revision, so a
  // stale upsert arriving after the delete cannot resurrect locally.
  const deletedObjectRevs = new Map();
  const pages = new Map(); // pageId -> shared page info from the host
  const screenshots = new Map(); // pageId -> last screenshot dataUrl
  let currentPageId = null; // page the host is presenting
  let hostDisplayStatus = 'none'; // 'presenting' | 'unshared' | 'none'
  let viewingPageId = null; // page shown here (follows host unless pinned)
  let followMode = true;
  let selectedId = null; // own annotation selected for edit/delete
  let inspectedOtherId = null; // someone else's annotation, view-only
  let sharing = false;
  let sessionWaiting = false; // session alive, no shared tab
  // idle: not started yet, active: sharing, ended: host stopped normally,
  // disconnected: transport lost and waiting, lost: grace period elapsed,
  // left: this participant disconnected on purpose.
  let sessionStatus = 'idle';
  let disconnectTimer = null;
  // Meeting epoch this page joined for, and whether the person
  // explicitly started a (re)join. After a meeting ends or this
  // participant leaves, host messages must not silently revive
  // the page into a later meeting: only an explicit join with a
  // fresh code / manual exchange (or the same-Chrome rejoin
  // button) clears the barrier. An unexpected drop during a
  // meeting is different: sessionStatus stays disconnected/lost
  // with the same epoch, and recovery remains automatic.
  let currentMeetingEpoch = null;
  let explicitJoinPending = false;
  let rejoinPreparedEpoch = null;
  // Last message of any kind from the host (screenshot, state,
  // host-heartbeat). A data channel can stay nominally open after
  // the host Chrome exits or the host page freezes; without this
  // the stale still image would keep looking live.
  let lastHostMessageAt = 0;
  // Screenshot frames actually received here, for diagnostics:
  // host "sent" vs participant "received" splits a frozen image
  // into capture-side vs delivery-side.
  let receivedFrames = 0;
  // Object ids whose rects rode the latest applied screenshot:
  // proves that frame was captured with those annotations on
  // the host canvas (used by automated checks).
  let lastScreenshotRectIds = [];
  let lastFrameAt = null;
  let lastFrameSeq = null;
  let lastEndedReason = null;
  let pointerPoints = []; // {x, y, t} relative coords, local trail
  let pointerEndedAt = null; // null while dragging
  // Other participants' pointer trails, relayed live. Screenshots no
  // longer contain the host overlay, so this is how everyone sees
  // everyone else's pointer without a delayed baked-in copy.
  let remotePointerTrails = []; // {ownerId, pageId, color, points, endedAt}
  let rafId = null;

  const stageShell = document.getElementById('stage-shell');
  const stageWrap = document.getElementById('stage-wrap');
  const stage = document.getElementById('stage');
  const img = document.getElementById('screenshot');
  const zoomOutButton = document.getElementById('zoom-out-button');
  const zoomResetButton = document.getElementById('zoom-reset-button');
  const zoomInButton = document.getElementById('zoom-in-button');
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');
  const placeholder = document.getElementById('placeholder');
  const statusText = document.getElementById('status-text');
  const sessionBanner = document.getElementById('session-banner');
  const sessionBannerTitle = document.getElementById('session-banner-title');
  const sessionBannerDetail = document.getElementById('session-banner-detail');
  const hiddenBanner = document.getElementById('hidden-banner');
  const annotationsBanner = document.getElementById('annotations-banner');
  const pageBar = document.getElementById('page-bar');
  const pageList = document.getElementById('page-list');
  const followButton = document.getElementById('follow-button');
  const followStatus = document.getElementById('follow-status');
  const agentRequestButton = document.getElementById('agent-request-button');
  const nameInput = document.getElementById('name-input');
  const colorSwatch = document.getElementById('color-swatch');
  const colorInput = document.getElementById('color-input');
  const deleteButton = document.getElementById('delete-button');
  const resolveButton = document.getElementById('resolve-button');
  const selectionStatus = document.getElementById('selection-status');
  const annotationOptions = document.getElementById('annotation-options');
  const symbolOptions = document.getElementById('symbol-options');
  const symbolPickerButton =
    document.getElementById('symbol-picker-button');
  const symbolPalette = document.getElementById('symbol-palette');
  const lineOptions = document.getElementById('line-options');
  const lineStyleSelect = document.getElementById('line-style-select');
  const lineArrowSelect = document.getElementById('line-arrow-select');
  const symbolToolButton = document.getElementById('symbol-tool-button');
  const symbolToolMenuButton =
    document.getElementById('symbol-tool-menu-button');
  const symbolToolMenu = document.getElementById('symbol-tool-menu');
  const lineToolButton = document.getElementById('line-tool-button');
  const lineToolMenuButton =
    document.getElementById('line-tool-menu-button');
  const lineToolMenu = document.getElementById('line-tool-menu');
  const lineToolStyleSelect =
    document.getElementById('line-tool-style-select');
  const lineToolArrowSelect =
    document.getElementById('line-tool-arrow-select');
  const stickyEditor = document.getElementById('sticky-editor');
  const viewerToggleButton =
    document.getElementById('viewer-toggle-button');
  const viewerPanel = document.getElementById('viewer-panel');
  const viewerChips = document.getElementById('viewer-chips');
  let editingStickyId = null;
  // Viewer chips: who is looking at the page shown here, by name and
  // color. A per-person viewport frame was dropped because
  // participants can only see the host's current tab range, so a frame
  // only meant something while zoomed in. Only which page each
  // participant is viewing is synced, never scroll or zoom.
  // Independent of the annotation layer's temporary hiding.
  let showViewers = true;
  let showResolved = true;
  let viewingState = []; // [{ownerId, name, color, pageId, followMode}]
  const screenshotViewports = new Map(); // pageId -> host size at capture
  let ownViewing = null; // last viewing page sent to the host
  let zoom = MIN_ZOOM;
  // Zoom and scroll are this participant's own viewing state, kept per
  // shared page so switching tabs (or follow/pin) does not lose them.
  const pageViewStates = new Map(); // pageId -> {zoom, scrollLeft, scrollTop}
  let viewingSendTimer = null;
  let lastViewingSignature = '';

  // Name gate: the participant confirms their name before the host
  // screen can become visible. The host setting decides the starting
  // state: 'default' prefills the auto-assigned (or saved) name so
  // Enter is enough; 'blank' starts empty and requires typing. The
  // color is assigned either way and stays fixed for this identity.
  // Until the mode is known (extension page waiting for the first
  // state sync) the gate waits with its controls disabled. The
  // standalone page learns the mode from the host's offer, so its
  // gate appears after the join code / invite code and before the
  // WebRTC answer is created.
  const nameGate = document.getElementById('name-gate');
  const nameGateCard = document.getElementById('name-gate-card');
  const nameGateHelp = document.getElementById('name-gate-help');
  const nameGateSwatch = document.getElementById('name-gate-swatch');
  const nameGateInput = document.getElementById('name-gate-input');
  const nameGateError = document.getElementById('name-gate-error');
  const nameGateButton = document.getElementById('name-gate-button');
  let nameEntryMode = null; // 'default' | 'blank' | null (unknown yet)
  let nameConfirmed = false;
  // The host assigns this participant's unique color before the name
  // gate opens (Pusher acknowledgement, or an identity-claim reply on
  // the local/manual routes), so the swatch and default name shown
  // at the gate are the ones that will actually be used.
  let identityAssignmentKnown = false;
  let assignedDefaultName = null;
  let nameGateDirty = false; // participant typed into the gate field
  let nameGatePromise = null;
  let nameGateResolve = null;

  nameInput.value = identity.name;
  colorSwatch.style.background = identity.color;
  colorSwatch.title = 'あなたの色（ホストがセッションの中で重ならないよう割り振ります）';
  colorInput.value = identity.color;
  nameGateSwatch.style.background = identity.color;
  nameGateSwatch.title = colorSwatch.title;
  if (window.MPIcons) window.MPIcons.decorate(document);

  function applyIdentityAssignment(assignment) {
    if (!assignment || assignment.ownerId !== identity.ownerId) return;
    const color = window.MPIdentity.normalizeColor(assignment.color);
    if (!color) return;
    const previousColor = identity.color;
    identity.color = color;
    assignedDefaultName = assignment.defaultName || assignedDefaultName;
    identityAssignmentKnown = true;
    if (!identity.nameCustom && !nameGateDirty && !nameConfirmed &&
        assignedDefaultName) {
      identity.name = assignedDefaultName;
      nameInput.value = identity.name;
      if (nameEntryMode === 'default') {
        nameGateInput.value = identity.name;
      }
    }
    if (currentColor === previousColor || !selectedId) {
      currentColor = color;
      colorInput.value = color;
    }
    colorSwatch.style.background = color;
    nameGateSwatch.style.background = color;
    saveIdentity();
    renderNameGate();
    draw();
  }

  function normalizeNameEntryMode(mode) {
    return window.MPIdentity.normalizeNameEntryMode(mode, null);
  }

  function renderNameGate() {
    nameGate.hidden = nameConfirmed;
    if (nameConfirmed) return;
    const waiting = !nameEntryMode || !identityAssignmentKnown;
    nameGateInput.disabled = waiting;
    nameGateHelp.textContent = waiting
      ? 'ホストからあなたの色の割り振りを確認しています…'
      : nameEntryMode === 'blank'
        ? 'ホストの画面が見える前に、名前を入力してください。' +
          '左の色があなたの色です（セッションの中で重ならないよう' +
          'ホストが割り振りました）。'
        : '名前が入っています。そのままでよければEnterで入れます。' +
          '書き換えても構いません。左の色があなたの色です' +
          '（セッションの中で重ならないようホストが割り振りました）。';
    nameGateButton.disabled = waiting ||
      (nameEntryMode === 'blank' && !nameGateInput.value.trim());
  }

  // Show (or update) the gate and resolve once the name is confirmed.
  // A mode change from the host applies to people who have not joined
  // yet, but never overwrites a name they already typed.
  function showNameGate(mode) {
    if (nameConfirmed) return Promise.resolve(identity.name);
    const nextMode = normalizeNameEntryMode(mode);
    if (nextMode && nextMode !== nameEntryMode) {
      nameEntryMode = nextMode;
      if (!nameGateDirty) {
        nameGateInput.value = nameEntryMode === 'blank' ? '' : identity.name;
        nameGateError.hidden = true;
      }
    }
    renderNameGate();
    if (!nameGatePromise) {
      nameGatePromise = new Promise((resolve) => {
        nameGateResolve = resolve;
      });
    }
    if (nameEntryMode) {
      setTimeout(() => {
        nameGateInput.focus();
        nameGateInput.select();
      }, 0);
    }
    return nameGatePromise;
  }

  function confirmNameGate() {
    if (nameConfirmed || !nameEntryMode) return false;
    const name = nameGateInput.value.trim();
    if (!name) {
      nameGateError.textContent = '名前を入力してください。';
      nameGateError.hidden = false;
      renderNameGate();
      nameGateInput.focus();
      return false;
    }
    identity.name = name;
    identity.nameCustom = name !== assignedDefaultName;
    nameInput.value = name;
    saveIdentity();
    for (const obj of objects.values()) {
      if (obj.ownerId === identity.ownerId) obj.ownerName = name;
    }
    nameConfirmed = true;
    nameGateDirty = false;
    // A (re)join is a new presence: the host dropped our viewing
    // entry when we left/disconnected, so it must be sent again even
    // if the page we look at is the same as before. Without this the
    // viewer chips never showed the rejoined participant.
    lastViewingSignature = '';
    renderNameGate();
    updateLeaveButton();
    // Introduce ourselves now that the name is settled. On the
    // extension page the port may already be connected (hello was
    // held back); on the network routes the data channel opens
    // after this and hello goes out then.
    if (port) {
      try { port.postMessage({ type: 'hello', identity }); } catch (e) {}
    }
    if (dataChannel && dataChannel.readyState === 'open') {
      send({ type: 'hello', identity });
    }
    if (nameGateResolve) nameGateResolve(name);
    nameGatePromise = null;
    nameGateResolve = null;
    draw();
    return true;
  }

  nameGateInput.addEventListener('input', () => {
    nameGateDirty = true;
    nameGateError.hidden = true;
    renderNameGate();
  });
  nameGateCard.addEventListener('submit', (e) => {
    e.preventDefault();
    confirmNameGate();
  });

  // The extension participant page is part of the host's own Chrome,
  // so the gate is up from the start and the first state sync brings
  // the mode. The standalone page has no host yet: its gate appears
  // when the host's offer arrives, before answering it.
  if (location.protocol === 'chrome-extension:') {
    showNameGate(null);
  }

  // --- connection -------------------------------------------------------
  // Two transports with the same message shape: the extension port (same
  // Chrome) and a WebRTC data channel to the host page (another PC).
  // Signaling for the latter is either the Pusher rendezvous with a
  // 6-digit join code (primary) or a hand-exchanged connection code
  // (fallback). Nothing connects to Pusher until the participant enters
  // the full 6-digit code (typing or pasting it starts the join).
  let port = null;
  let peerConnection = null;
  let dataChannel = null;
  let rtcSend = null;
  let localConnected = false;
  let intentionalRtcDisconnect = false;

  const connectPanel = document.getElementById('connect-panel');
  const connectStatus = document.getElementById('connect-status');
  const approvalCodeInput = document.getElementById('approval-code');
  const requestCodeOutput = document.getElementById('request-code');
  const makeRequestButton = document.getElementById('make-request-button');
  const copyRequestButton = document.getElementById('copy-request-button');
  const disconnectButton = document.getElementById('disconnect-button');
  const rejoinLocalButton =
    document.getElementById('rejoin-local-button');
  let intentionalLocalLeave = false;
  const joinCodeInputs = Array.from(
    document.querySelectorAll('.join-digit-input'));
  const joinPusherButton = document.getElementById('join-pusher-button');
  const pusherJoinStatus = document.getElementById('pusher-join-status');
  const pusherDiagnostic = document.getElementById('pusher-diagnostic');
  let pusherSendCount = 0;
  let pusherRawReceived = 0;
  let pusherHostPresence = 0;
  let pusherFingerprint = '';
  const signalingConfigWarning =
    document.getElementById('signaling-config-warning');
  const pusherConfigComplete = !!(
    window.MPPusherSignaling &&
    window.MPPusherSignaling.isConfigComplete());
  const joinCodeHint = document.getElementById('join-code-hint');
  const rosterBar = document.getElementById('roster-bar');
  const rosterList = document.getElementById('roster-list');
  const presenceNotice = document.getElementById('presence-notice');
  let lastPresenceSeq = 0;
  let presenceBaselineSet = false; // first sync sets baseline; no replay
  let presenceNoticeTimer = null;
  let presenceNoticeTexts = []; // recent notices, shown together
  let lastPresenceEvents = [];
  let joinedVia = null; // 'pusher' | 'manual' | null
  let joinedCode = null; // code this participant joined with (Pusher)
  let inviteMeetingId = null; // meetingId from the invite link, if any
  let joinAcceptance = { open: false, code: null, expiresAt: null };
  let participants = []; // roster synced from the host
  let sessionStartedAt = null; // first sync time, for exports
  let pusherClient = null;
  let pusherAttemptId = null;
  let pusherRetryTimer = null;
  let pusherWaitTimer = null;
  let pusherJoinBusy = false; // join request / connection in progress
  let pusherOfferAttemptId = null; // attempt whose offer is being handled
  let rtcConnectTimer = null;
  let rtcDiagTimer = null;
  let signalReceivedCount = 0;
  let signalDecryptErrorCount = 0;
  let signalFilteredCount = 0;
  let lastSignalKind = '';
  let lastAutoJoinCode = null; // code already auto-submitted once

  // The connection panel stays open while unconnected, connecting, or
  // in an error state, so the reason and the next step are visible.
  // Once normally connected it disappears entirely: the connection
  // status itself lives in the top toolbar next to the sharing
  // status, so the panel summary row would only take height from
  // the shared screen. Disconnects and errors bring it back.
  let connectPanelConnected = false;
  function setConnectStatus(text, connected) {
    connectStatus.textContent = text;
    connectStatus.classList.toggle('connected', !!connected);
    if (connected && !connectPanelConnected) {
      connectPanel.open = false;
      connectPanel.hidden = true;
    } else if (!connected) {
      connectPanel.hidden = false;
      connectPanel.open = true;
    }
    connectPanelConnected = !!connected;
  }

  // Usage help floats over the stage: only the button is visible in
  // normal use, the text appears on demand and closes with the ✕,
  // the button again, or Escape. It never takes layout height, so
  // the shared screen keeps the space and annotation is only
  // covered while the help is explicitly open.
  const hintButton = document.getElementById('hint-button');
  const hintPanel = document.getElementById('hint');
  const hintCloseButton = document.getElementById('hint-close-button');
  function setHintOpen(open) {
    if (!hintPanel || !hintButton) return;
    hintPanel.hidden = !open;
    hintButton.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (hintButton && hintPanel) {
    hintButton.addEventListener('click', () => {
      setHintOpen(hintPanel.hidden);
    });
    if (hintCloseButton) {
      hintCloseButton.addEventListener('click', () => setHintOpen(false));
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !hintPanel.hidden) setHintOpen(false);
    });
  }

  function hasTransport() {
    return localConnected ||
      !!(dataChannel && dataChannel.readyState === 'open');
  }

  function clearDisconnectTimer() {
    if (disconnectTimer != null) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
  }

  function isEndedBarrier() {
    return (sessionStatus === 'ended' || sessionStatus === 'left') &&
      !explicitJoinPending;
  }

  // Start of an explicit (re)join: fresh join code, manual code
  // exchange, same-Chrome rejoin button, or first opening of the
  // same-Chrome participant page. This is the only way past the
  // ended/left barrier. The name gate applies again after an end.
  function beginExplicitJoin() {
    explicitJoinPending = true;
    rejoinPreparedEpoch = null;
    if (sessionStatus === 'ended' || sessionStatus === 'left') {
      nameConfirmed = false;
      nameEntryMode = null;
      identityAssignmentKnown = false;
      assignedDefaultName = null;
      nameGateDirty = false;
      nameGate.hidden = true;
    }
  }

  function cancelExplicitJoin() {
    explicitJoinPending = false;
  }

  // The meeting ended and the host disconnected this page. Keep
  // the last still image and annotations for export, but make
  // rejoining a fresh explicit act: old code/manual codes are
  // cleared, the code inputs are usable again, and no transport
  // is left that could revive into the next meeting. The connect
  // panel is not reopened (that would push the stage down); its
  // summary line carries the next step and stays clickable.
  function prepareForRejoinAfterEnd(force) {
    // A late transport-close event must not wipe a new code the
    // participant already typed for rejoining.
    if (!force && (explicitJoinPending ||
        rejoinPreparedEpoch === currentMeetingEpoch)) {
      return;
    }
    rejoinPreparedEpoch = currentMeetingEpoch;
    explicitJoinPending = false;
    joinedCode = null;
    joinAcceptance = { open: false, code: null, expiresAt: null };
    lastAutoJoinCode = null;
    joinCodeInputs.forEach((input) => { input.value = ''; });
    showJoinCodeHint('');
    closePusherClient();
    pusherOfferAttemptId = null;
    if (requestCodeOutput) requestCodeOutput.value = '';
    if (approvalCodeInput) approvalCodeInput.value = '';
    if (copyRequestButton) copyRequestButton.disabled = true;
    nameGate.hidden = true;
    nameConfirmed = false;
    if (rejoinLocalButton) {
      rejoinLocalButton.hidden =
        location.protocol !== 'chrome-extension:';
    }
    connectStatus.textContent =
      'ホストがセッションを終了しました。再参加は新しい招待コードで';
    connectStatus.classList.remove('connected');
    connectPanelConnected = false;
  }

  // One place owns the session banner so normal end, transport loss, and
  // giving up after the grace period never overwrite each other confusingly.
  // In particular, a data-channel close after the host already announced a
  // normal end must not turn that end into an abnormal disconnect.
  function setSessionStatus(status, detail) {
    sessionStatus = status;
    // The toolbar button follows the session state: 退出する
    // while the meeting is live, 閉じる once it has ended, so a
    // finished meeting never still offers to leave it
    // (real device 2026-12-23).
    if (typeof disconnectButton !== 'undefined' && disconnectButton) {
      updateLeaveButton();
    }
    if (status !== 'disconnected') clearDisconnectTimer();
    const copy = {
      ended: [
        lastEndedReason === 'shared-tab-closed'
          ? '共有していたタブが閉じたため、セッションが終わりました'
          : lastEndedReason === 'host-page-closed'
            ? 'ホストのセッション画面が閉じたため、セッションが終わりました'
            : lastEndedReason && lastEndedReason !== 'host-stopped'
              ? 'ホスト側でセッションが終わりました'
              : 'ホストがセッションを終了しました',
        '最後の静止画を表示しています。保存もできます。再参加には新しい招待コードが' +
        '必要です。保存したら閉じて大丈夫です',
      ],
      disconnected: [
        'ホストとの接続が切れました',
        '再接続を確認中です。最後の静止画を表示しています。保存もできます',
      ],
      lost: [
        'ホストとの接続が切れました',
        '最後の静止画を表示しています。保存もできます。再参加は新しい招待コードで',
      ],
      left: [
        'セッションから退出しました',
        '最後の静止画を表示しています。保存もできます。再参加には新しい招待コードが' +
        '必要です',
      ],
    }[status];
    if (!copy) {
      sessionBanner.hidden = true;
      sessionBanner.className = '';
      sessionBannerTitle.textContent = '';
      sessionBannerDetail.textContent = '';
    } else {
      sessionBanner.hidden = false;
      sessionBanner.className = status;
      sessionBannerTitle.textContent = copy[0];
      sessionBannerDetail.textContent = detail || copy[1];
      sessionBanner.title = copy[1];
      closeStickyEditor(false);
      drag = null;
      pointerPoints = [];
      remotePointerTrails = [];
      selectedId = null;
      updateDeleteButton();
    }
    // Ending, disconnecting, or leaving updates the connection
    // summary wording only (0.5.5): reopening the panel pushed
    // the stage down by its full height. The overlay banner and
    // the toolbar status carry the reason; the panel summary
    // stays clickable for rejoining by hand.
    if (status === 'ended' || status === 'disconnected' ||
        status === 'lost' || status === 'left') {
      connectStatus.textContent = copy ? copy[0] : '未接続';
      connectStatus.classList.remove('connected');
      connectPanelConnected = false;
    } else if (status === 'active' && hasTransport() &&
        !connectPanelConnected) {
      setConnectStatus(localConnected
        ? '接続中（同じChrome）'
        : (joinedVia === 'manual'
          ? '接続中（手渡し）'
          : '接続中'), true);
    }
    updateStatus();
    draw();
  }

  function markDisconnected(detail, force) {
    if (sessionStatus === 'ended' || sessionStatus === 'left' ||
        (!force && hasTransport())) {
      return;
    }
    if (sessionStatus !== 'disconnected') {
      setSessionStatus('disconnected', detail);
    }
    clearDisconnectTimer();
    disconnectTimer = setTimeout(() => {
      disconnectTimer = null;
      if (sessionStatus === 'disconnected' &&
          (!hasTransport() ||
           Date.now() - lastHostMessageAt > DISCONNECT_GRACE_MS)) {
        setSessionStatus('lost');
      }
    }, DISCONNECT_GRACE_MS);
  }

  function connect(explicit) {
    if (explicit) beginExplicitJoin();
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.connect ||
        location.protocol !== 'chrome-extension:') {
      // Standalone single-file page: WebRTC is the only way in.
      connectPanel.open = true;
      placeholder.textContent =
        '招待コードを入力してください';
      setConnectStatus('未接続');
      statusText.textContent = '未接続';
      return;
    }
    intentionalLocalLeave = false;
    if (rejoinLocalButton) rejoinLocalButton.hidden = true;
    port = chrome.runtime.connect({ name: 'participant' });
    localConnected = true;
    setConnectStatus('接続中（同じChrome）', true);
    // Claim the unique color first; hello waits until the name gate
    // is confirmed, so the roster never shows a name the participant
    // has not settled on, and the host syncs the screen only after
    // hello. The gate overlay covers the page meanwhile.
    lastViewingSignature = '';
    try {
      port.postMessage(nameConfirmed
        ? { type: 'hello', identity }
        : { type: 'identity-claim', identity });
    } catch (e) {}
    port.onMessage.addListener(handleMessage);
    port.onDisconnect.addListener(() => {
      localConnected = false;
      port = null;
      updateLeaveButton();
      if (intentionalLocalLeave) return;
      // The host disconnected this page because the meeting
      // ended (or this participant left): do not auto-reconnect.
      // Recovery auto-reconnect is only for an unexpected drop
      // during a meeting (active/disconnected, same epoch).
      if (sessionStatus === 'ended' || sessionStatus === 'left') {
        if (rejoinLocalButton) rejoinLocalButton.hidden = false;
        updateLeaveButton();
        return;
      }
      if (sessionStatus === 'active') {
        markDisconnected(
          '拡張との接続が切れました。再接続を待っています。' +
          '表示中の画面は、最後に受け取った静止画です。' +
          Math.max(1, Math.round(DISCONNECT_GRACE_MS / 1000)) +
          '秒以内に戻らなければ、共有は終了したものとして扱います。' +
          '注釈は変更できませんが、PDF・PNG・Markdown保存はできます。');
      }
      setTimeout(() => connect(false), 1000);
    });
  }

  function send(msg) {
    // Stamp the generation this annotation was created/edited under,
    // so the host can reject it if a clear-all or a new meeting has
    // superseded it while it was in flight.
    if (msg && msg.type === 'object-upsert' && msg.object &&
        typeof objectGeneration === 'number') {
      msg = {
        ...msg,
        object: { ...msg.object, generation: objectGeneration },
      };
    }
    if (dataChannel && dataChannel.readyState === 'open' && rtcSend) {
      rtcSend(msg);
    } else if (port) {
      try { port.postMessage(msg); } catch (e) { /* reconnecting */ }
    }
  }

  async function updateRtcDiagnostic(extra) {
    if (!peerConnection) return;
    try {
      showPusherDiagnostic(
        (extra ? extra + ' / ' : '') +
        await window.MPWebRTC.connectionDiagnostic(peerConnection, dataChannel) +
        ' / 受け取った信号=' + signalReceivedCount + '件' +
        (lastSignalKind ? '（最終=' + lastSignalKind + '）' : '') +
        ' / 復号失敗=' + signalDecryptErrorCount + '件' +
        ' / 対象外=' + signalFilteredCount + '件');
    } catch (e) { /* keep previous */ }
  }
  function clearRtcConnectWatch() {
    if (rtcConnectTimer != null) {
      clearTimeout(rtcConnectTimer);
      rtcConnectTimer = null;
    }
    if (rtcDiagTimer != null) {
      clearInterval(rtcDiagTimer);
      rtcDiagTimer = null;
    }
  }
  function startRtcConnectWatch(method) {
    clearRtcConnectWatch();
    updateRtcDiagnostic('接続情報交換中');
    rtcDiagTimer = setInterval(() => updateRtcDiagnostic(), 2000);
    // Manual route: the host may take a while to paste the answer.
    const timeoutMs = method === 'pusher' ? CONNECT_TIMEOUT_MS : 90000;
    rtcConnectTimer = setTimeout(async () => {
      rtcConnectTimer = null;
      if (dataChannel && dataChannel.readyState === 'open') return;
      await updateRtcDiagnostic('直接接続タイムアウト');
      clearRtcConnectWatch();
      const text =
        '直接接続を確立できませんでした（接続情報の交換は完了し、' +
        'ブラウザ同士の直接通信の段階で止まりました）。' +
        '同じネットワークにつながっているか、VPNやファイアウォールが' +
        '端末同士の通信を止めていないか確認して、ホストから新しい' +
        '招待リンクをもらって入り直してください。' +
        '下の「セッション情報」を開いて、その内容をホストに伝えてください。';
      pusherJoinStatus.textContent = text;
      setConnectStatus('未接続（直接接続を確立できませんでした）');
      if (peerConnection) {
        try { peerConnection.close(); } catch (e) { /* closed */ }
        peerConnection = null;
      }
      closePusherClient();
      resetJoinCodeEntry();
    }, timeoutMs);
  }

  // Shared by both signaling routes: create the offer and the data
  // channel. The participant must be the ICE controlling side: this
  // page (public https) only gets mDNS (.local) candidates, while the
  // host extension page gets real IP candidates, and the controlling
  // side nominates the candidate pair. With the host controlling,
  // checks succeeded here but no pair was nominated and DTLS never
  // started. Returns the offer code; the manual route shows it for
  // copy/paste, the Pusher route sends it through Pusher.
  async function makeOfferCode(method) {
    intentionalRtcDisconnect = false;
    if (peerConnection) {
      try { peerConnection.close(); } catch (e) { /* already closed */ }
    }
    peerConnection = new RTCPeerConnection({ iceServers: window.MPWebRTC.iceServers() });
    const pc = peerConnection;
    const receive = window.MPWebRTC.createReceiver(handleMessage);
    {
      dataChannel = peerConnection.createDataChannel('meeting-pointer');
      const dc = dataChannel;
      rtcSend = window.MPWebRTC.createSender((text) => {
        if (dataChannel.readyState === 'open') dataChannel.send(text);
      });
      dataChannel.addEventListener('message', (ev) => receive(ev.data));
      dataChannel.addEventListener('open', () => {
        if (pc !== peerConnection || dc !== dataChannel) return;
        if (isEndedBarrier()) {
          // A channel from the ended meeting opening late must
          // not revive this page into a later meeting.
          try { dc.close(); } catch (e) {}
          try { pc.close(); } catch (e) {}
          return;
        }
        clearRtcConnectWatch();
        // The join code is single-use. Once connected, drop ?code=
        // from the URL by history replacement (no reload), so a
        // later reload or bookmark of this page does not carry a
        // dead code around.
        try {
          const url = new URL(location.href);
          if (url.searchParams.has('code') ||
              url.searchParams.has('meeting')) {
            url.searchParams.delete('code');
            url.searchParams.delete('meeting');
            history.replaceState(null, '', url.toString());
          }
        } catch (e) { /* non-URL page; nothing to clean */ }
        updateRtcDiagnostic('接続完了');
        clearDisconnectTimer();
        if (explicitJoinPending) {
          // Sync decides active vs waiting-for-sharing; opening
          // the channel alone is not yet being in the meeting.
          if (sessionStatus !== 'active') setSessionStatus('idle');
        } else if (sessionStatus === 'disconnected' ||
            sessionStatus === 'lost') {
          // Unexpected-drop recovery within the same meeting.
          setSessionStatus(sharing ? 'active' : 'idle');
        }
        joinedVia = method;
        setConnectStatus(method === 'pusher'
          ? '接続中' : '接続中（手渡し）', true);
        if (method === 'pusher') {
          pusherJoinStatus.textContent =
            '接続しました。現在の共有ページ・注釈・参加者一覧を同期しています。';
          stopPusherWaiting();
        }
        updateLeaveButton();
        if (nameConfirmed) {
          lastViewingSignature = '';
          send({ type: 'hello', identity });
        } else {
          // Manual route: the host assigns the color and reports its
          // name-entry mode, then the gate opens; hello follows.
          setConnectStatus('接続しました。名前を確認してください。');
          send({ type: 'identity-claim', identity });
        }
      });
      dataChannel.addEventListener('close', () => {
        if (pc !== peerConnection || dc !== dataChannel) return;
        clearRtcConnectWatch();
        if (dc === dataChannel) {
          dataChannel = null;
          rtcSend = null;
        }
        updateLeaveButton();
        if (intentionalRtcDisconnect) {
          setPusherJoinBusy(false);
          setConnectStatus('退出しました。再参加するには、ホストに新しい招待コードを出してもらってください。');
        } else if (sessionStatus === 'ended') {
          prepareForRejoinAfterEnd(false);
        } else if (!explicitJoinPending) {
          setPusherJoinBusy(false);
          setConnectStatus('切断されました。再接続を待っています。');
          if (sessionStatus === 'active' || sharing) markDisconnected();
        }
      });
    }
    peerConnection.addEventListener('connectionstatechange', () => {
      if (pc !== peerConnection) return;
      updateRtcDiagnostic();
      const st = pc.connectionState;
      if (st === 'connecting') {
        setConnectStatus('接続中…');
      } else if (st === 'failed' || st === 'disconnected') {
        if (st === 'failed') {
          clearRtcConnectWatch();
          setPusherJoinBusy(false);
          if (!intentionalRtcDisconnect && sessionStatus !== 'ended' &&
              !(dataChannel && dataChannel.readyState === 'open')) {
            pusherJoinStatus.textContent =
              '直接接続を確立できませんでした。同じネットワークに' +
              'つながっているか、VPNやファイアウォールが端末同士の' +
              '通信を止めていないか確認して、ホストから新しい' +
              '招待リンクをもらって入り直してください。' +
              '下の「セッション情報」を開いて、その内容をホストに伝えてください。';
            setConnectStatus('未接続（直接接続を確立できませんでした）');
            closePusherClient();
            resetJoinCodeEntry();
            return;
          }
        }
        if (!intentionalRtcDisconnect && sessionStatus !== 'ended' &&
            sessionStatus !== 'left' && !explicitJoinPending) {
          setConnectStatus('切断されました。再接続を待っています。');
          if (sessionStatus === 'active' || sharing) markDisconnected();
        }
      } else if (st === 'connected') {
        if (isEndedBarrier()) return;
        clearDisconnectTimer();
        if (!explicitJoinPending &&
            (sessionStatus === 'disconnected' ||
             sessionStatus === 'lost')) {
          setSessionStatus(sharing ? 'active' : 'idle');
        }
      }
    });
    await peerConnection.setLocalDescription(
      await peerConnection.createOffer());
    await window.MPWebRTC.waitIceComplete(peerConnection, 10000);
    return window.MPWebRTC.encodeCode(peerConnection.localDescription);
  }

  async function acceptAnswerDesc(answer) {
    if (!peerConnection) {
      throw new Error('接続の準備ができていません。もう一度参加してください。');
    }
    if (peerConnection.remoteDescription) return; // duplicate answer
    await peerConnection.setRemoteDescription(answer);
  }

  async function makeManualOfferCode() {
    try {
      // The name gate waits until the data channel is open: only
      // then can the host assign this participant's unique color and
      // report its name-entry mode, so the gate shows the real
      // color and default name. The host syncs nothing before hello.
      identityAssignmentKnown = false;
      setConnectStatus('接続申込コードを作成中…（手渡し（予備））');
      requestCodeOutput.value = await makeOfferCode('manual');
      startRtcConnectWatch('manual');
      copyRequestButton.disabled = false;
      setConnectStatus(
        '接続承認コード待ち（接続申込コードをホストへ送り、接続承認コードを受け取ってください）');
    } catch (e) {
      setConnectStatus('未接続（' + (e && e.message || e) + '）');
    }
  }

  async function joinWithApprovalCode() {
    const code = approvalCodeInput.value.trim();
    if (!code) {
      setConnectStatus('未接続（ホストから受け取った接続承認コードを貼ってください）');
      return;
    }
    try {
      const answer = await window.MPWebRTC.decodeCode(code);
      if (answer.type !== 'answer') {
        throw new Error('これは接続承認コードではありません（ホストが出した接続承認コードを貼ってください）');
      }
      await acceptAnswerDesc(answer);
      setConnectStatus('接続中…（手渡し（予備））');
    } catch (e) {
      setConnectStatus('未接続（' + (e && e.message || e) + '）');
    }
  }

  // --- Pusher join ---------------------------------------------------------
  function stopPusherWaiting() {
    if (pusherRetryTimer != null) {
      clearInterval(pusherRetryTimer);
      pusherRetryTimer = null;
    }
    if (pusherWaitTimer != null) {
      clearTimeout(pusherWaitTimer);
      pusherWaitTimer = null;
    }
  }

  function joinCodeValue() {
    return joinCodeInputs.map((input) => input.value).join('');
  }

  function setPusherJoinBusy(busy) {
    pusherJoinBusy = busy;
    const blocked = busy || !pusherConfigComplete;
    joinPusherButton.disabled = blocked;
    joinCodeInputs.forEach((input) => { input.disabled = blocked; });
  }

  function applyPusherConfigState() {
    if (signalingConfigWarning) {
      signalingConfigWarning.hidden = pusherConfigComplete;
    }
    if (!pusherConfigComplete) {
      const rescue = document.getElementById('pusher-config-rescue-link');
      if (rescue) {
        const code = joinCodeValue();
        const pageUrl = (window.GHOST_BAND_CONFIG &&
          window.GHOST_BAND_CONFIG.participantPageUrl) ||
          'https://masanori-satake.github.io/Ghost-Band/';
        rescue.href = pageUrl + (/^\d{6}$/.test(code) && inviteMeetingId
          ? '?meeting=' + encodeURIComponent(inviteMeetingId) +
            '&code=' + code
          : '');
      }
    }
    if (!pusherConfigComplete) {
      connectPanel.open = true;
      revealManualConnectPanel();
      pusherJoinStatus.textContent =
        window.MPPusherSignaling.CONFIG_INCOMPLETE_MESSAGE;
      setConnectStatus('未接続（この参加者ページでは参加できません）');
    }
    setPusherJoinBusy(pusherJoinBusy);
  }
  applyPusherConfigState();

  // Like QuickLog-Solo's PWA entry, a failed attempt clears the boxes
  // and returns focus to the first one, ready to type the code again.
  function resetJoinCodeEntry() {
    cancelExplicitJoin();
    lastAutoJoinCode = null;
    joinCodeInputs.forEach((input) => { input.value = ''; });
    if (joinCodeInputs[0]) joinCodeInputs[0].focus();
  }

  // keepJoinBusy is for the successful signaling path: the Pusher client
  // goes away but the join is still connecting/connected, so the code
  // input stays locked until disconnect or failure.
  function closePusherClient(keepJoinBusy) {
    stopPusherWaiting();
    if (pusherClient) {
      try { pusherClient.close(); } catch (e) { /* already closed */ }
      pusherClient = null;
    }
    pusherAttemptId = null;
    if (!keepJoinBusy) setPusherJoinBusy(false);
  }

  // Raw browser errors ("Failed to fetch") tell the participant
  // nothing. Translate the known shapes into a next action.
  // The hand-off path is insurance, not a normal route: it stays
  // hidden until the normal route fails, then appears as guidance.
  function revealManualConnectPanel() {
    const manual = document.getElementById('manual-connect-panel');
    if (!manual) return;
    manual.hidden = false;
    manual.open = true;
  }

  function friendlyJoinError(e) {
    const message = String(e && e.message || e || '');
    if (e && e.code === 'join_failed') {
      // Deliberately indistinguishable: wrong code, expired,
      // locked, or no such meeting all read the same.
      return '参加できませんでした。招待コードが合っているか、' +
        '期限が切れていないか確認して、もう一度入力してください。' +
        '繰り返す場合は、ホストに新しい招待リンクをもらってください。';
    }
    if (e && e.code === 'rate_limited') {
      return '参加の試行回数が上限に達しました。しばらく待ってから' +
        'もう一度試すか、ホストに伝えてください。';
    }
    if (e && e.code === 'endpoint_unreachable') {
      return '認証サーバーに届かないため、招待コードで参加できません' +
        'でした。ネットワークを確認して、もう一度試してください。' +
        '繰り返す場合は、下に表示した「手渡し（予備）」を使ってください。';
    }
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      return 'ホストへ接続情報を送れませんでした。' +
        'ネットワーク接続を確認して、もう一度招待コードを入力してください。' +
        '繰り返す場合は、ホストに伝えてください。';
    }
    if (/この参加者ページでは、まだ参加できません/.test(message)) return message;
    if (e && e.code === 'payload-too-large') return message;
    if (e && e.code === 'send-timeout') {
      return 'Pusherへの接続が完了せず、参加申し込みを送れませんでした。' +
        'ネットワークを確認して、もう一度参加してください。' +
        '繰り返す場合は、下の「セッション情報」を開いて、その内容をホストに伝えてください。';
    }
    if (/参加手続きが中断/.test(message)) return message;
    if ((e && e.code === 'no-ice-candidates') ||
        /接続候補を取得できません/.test(message)) {
      // The code and the host were fine; this browser could not
      // produce WebRTC candidates for the direct connection.
      // Blaming the code here sent people re-typing a correct code.
      return 'ホストのセッションは確認できましたが、このブラウザで' +
        '直接接続の候補を取得できませんでした。ネットワークや' +
        'ブラウザの設定を確認するか、別のブラウザから参加して' +
        'ください。繰り返す場合は、下の「セッション情報」をホストに' +
        '伝えてください。';
    }
    return '接続できませんでした。招待コードが合っているか確認して、' +
      'もう一度入力してください。繰り返す場合は、ホストに伝えてください。';
  }
  // One-line diagnostic under the join status: enough to tell apart
  // auth failure, never-connected, dropped-after-subscribing and
  // payload problems from a screenshot, without raw English alone.
  function showPusherDiagnostic(text) {
    if (!pusherDiagnostic) return;
    // Always append the non-secret settings fingerprint and the
    // raw/presence counts: comparing this line with the host's
    // diagnostic separates "different Pusher app/channel" from
    // "same channel but delivery failing" (2026-12-22 real device:
    // both sides subscribed/sent, nothing arrived).
    const suffix = (pusherFingerprint
      ? ' / 設定=' + pusherFingerprint : '') +
      ' / 受け取った信号=' + pusherRawReceived + '件' +
      ' / ホストの応答信号=' + pusherHostPresence + '件';
    pusherDiagnostic.textContent = text ? '情報: ' + text + suffix : '';
    pusherDiagnostic.hidden = !text;
  }
  function showJoinCodeHint(text) {
    if (!joinCodeHint) return;
    joinCodeHint.textContent = text;
    joinCodeHint.hidden = !text;
  }
  const IME_HINT =
    '日本語入力がONになっています。日本語入力をOFFにして、' +
    '半角数字で入力してください。';

  async function joinWithPusherCode() {
    if (pusherJoinBusy) return; // never submit twice
    if (!pusherConfigComplete) {
      applyPusherConfigState();
      return;
    }
    const code = joinCodeValue();
    if (!/^\d{6}$/.test(code)) {
      pusherJoinStatus.textContent = '招待コードは6桁の数字です。';
      return;
    }
    beginExplicitJoin();
    closePusherClient();
    setPusherJoinBusy(true);
    joinedCode = code;
    pusherAttemptId = window.MPPusherSignaling.randomId('a-');
    signalReceivedCount = 0;
    signalDecryptErrorCount = 0;
    signalFilteredCount = 0;
    pusherRawReceived = 0;
    pusherHostPresence = 0;
    pusherFingerprint = '';
    lastSignalKind = '';
    pusherJoinStatus.textContent = 'ホストへ接続しています…';
    setConnectStatus('接続中…（招待コード）');
    const attemptId = pusherAttemptId;
    let acknowledged = false;
    try {
      // Verify the code at the auth endpoint first; it returns the
      // meeting, channel, and a short-lived participant token.
      const joined = await window.MPPusherSignaling.joinMeeting(
        code, inviteMeetingId);
      if (pusherAttemptId !== attemptId) return;
      pusherClient = await window.MPPusherSignaling.createClient({
        meetingId: joined.meetingId,
        channel: joined.channel,
        code,
        token: joined.participantToken,
        selfId: identity.ownerId,
        onStatus: (detail) => {
          const type = detail && detail.type;
          showPusherDiagnostic(window.MPPusherSignaling.detailText(detail) +
            ' / 申し込み送信=' + pusherSendCount + '回');
          if (type === 'subscribed') {
            if (!acknowledged) {
              pusherJoinStatus.textContent =
                'Pusherに接続しました。ホストへ参加申し込みを' +
                '送っています…';
            }
            return;
          }
          if (dataChannel && dataChannel.readyState === 'open') return;
          if (type === 'auth-error' || type === 'subscription-error') {
            pusherJoinStatus.textContent =
              '認証に失敗しました。ページを再読み込みし、ホストから' +
              '新しい招待リンクをもらって開き直してください。' +
              '繰り返す場合は、下に表示した「手渡し（予備）」を使うか、' +
              '「セッション情報」をホストに伝えてください。';
            setConnectStatus('未接続');
            revealManualConnectPanel();
            closePusherClient();
            resetJoinCodeEntry();
          } else if (type === 'client-events-disabled') {
            pusherJoinStatus.textContent =
              '接続情報を交換できませんでした。ホスト側のPusher設定' +
              '（クライアントイベントの有効化）が必要です。' +
              'ホストに伝えてください。';
            setConnectStatus('未接続');
            closePusherClient();
            resetJoinCodeEntry();
          } else if (type === 'payload-too-large' ||
              type === 'pusher-error') {
            // Non-fatal: the socket stays usable. Keep waiting and
            // leave the diagnostic line for the host to see.
            if (!acknowledged) {
              pusherJoinStatus.textContent =
                'Pusherでエラーがありました。接続は続いているため、' +
                'このまま少し待ってください。進まない場合は、下の' +
                '「セッション情報」をホストに伝えてください。';
            }
          } else if (detail && detail.fatal) {
            pusherJoinStatus.textContent =
              detail.stage === 'subscribed'
                ? 'Pusherとの接続が切れました。ネットワークを確認して、' +
                  'もう一度参加してください。繰り返す場合は、下の' +
                  '「セッション情報」をホストに伝えてください。'
                : 'Pusherに接続できませんでした。ネットワークや' +
                  'プロキシ、広告ブロックがWebSocketを止めていないか' +
                  '確認して、もう一度参加してください。繰り返す' +
                  '場合は、下の「セッション情報」を開いて、その内容をホストに伝えてください。';
            setConnectStatus('未接続');
            closePusherClient();
            resetJoinCodeEntry();
          }
        },
        onRawEvent: () => { pusherRawReceived++; },
        onDecryptError: () => {
          // Never drop silently: a host offer that cannot be
          // decrypted looks exactly like "no response" otherwise.
          signalDecryptErrorCount++;
          showPusherDiagnostic(
            '参加申し込み送信=' + pusherSendCount + '回 / ' +
            'ホスト応答=' + (acknowledged ? 'あり' : '待ち') +
            ' / 受け取った信号=' + signalReceivedCount + '件' +
            ' / 復号失敗=' + signalDecryptErrorCount + '件' +
            ' / 対象外=' + signalFilteredCount + '件');
        },
        onMessage: async (payload) => {
          if (payload && payload.kind === 'host-presence') {
            pusherHostPresence++;
            if (!acknowledged) {
              showPusherDiagnostic(
                '参加申し込み送信=' + pusherSendCount + '回 / ' +
                'ホスト応答=待ち / 受け取った信号=' + signalReceivedCount +
                '件 / 復号失敗=' + signalDecryptErrorCount + '件' +
                ' / 対象外=' + signalFilteredCount + '件');
            }
            return;
          }
          signalReceivedCount++;
          lastSignalKind = String(payload && payload.kind || '不明');
          if (!payload || payload.to !== identity.ownerId ||
              payload.attemptId !== attemptId) {
            signalFilteredCount++;
            showPusherDiagnostic(
              '参加申し込み送信=' + pusherSendCount + '回 / ' +
              'ホスト応答=' + (acknowledged ? 'あり' : '待ち') +
              ' / 受け取った信号=' + signalReceivedCount + '件' +
              '（最終=' + lastSignalKind + '）' +
              ' / 復号失敗=' + signalDecryptErrorCount + '件' +
              ' / 対象外=' + signalFilteredCount + '件' +
              '（宛先一致=' +
              (payload && payload.to === identity.ownerId ? 'はい' : 'いいえ') +
              '、試行一致=' +
              (payload && payload.attemptId === attemptId ? 'はい' : 'いいえ') +
              '）');
            return;
          }
          if (payload.kind === 'join-rejected') {
            pusherJoinStatus.textContent =
              window.MPShapes.JOIN_REJECT_TEXT[payload.reason] || '参加できませんでした。';
            setConnectStatus('未接続');
            closePusherClient();
            resetJoinCodeEntry();
          } else if (payload.kind === 'join-accepted') {
            if (pusherOfferAttemptId === attemptId) {
              // Acknowledgement re-sent while the name gate is up:
              // only a mode change matters, and only before typing.
              if (payload.identityAssignment) {
                applyIdentityAssignment(payload.identityAssignment);
              }
              if (!nameConfirmed) showNameGate(payload.nameEntryMode);
              return;
            }
            pusherOfferAttemptId = attemptId;
            acknowledged = true;
            if (payload.identityAssignment) {
              applyIdentityAssignment(payload.identityAssignment);
            } else {
              // The host could not reserve a color (its background
              // worker did not answer). The name gate must not stay
              // disabled forever waiting for an assignment that is
              // not coming; hello after connecting assigns the color
              // authoritatively and the sync updates it.
              identityAssignmentKnown = true;
              renderNameGate();
            }
            stopPusherWaiting();
            setConnectStatus('接続中…（招待コード）');
            showPusherDiagnostic(
              'ホスト応答=あり（セッション確認） / 申し込み送信=' +
              pusherSendCount + '回 / 受け取った信号=' +
              signalReceivedCount + '件');
            try {
              // The host's name-entry mode rides with the
              // acknowledgement. Confirm the name before creating the
              // offer, so the connection (and the host screen) only
              // exists after that. The participant creates the offer
              // because it must be the ICE controlling side.
              pusherJoinStatus.textContent = nameConfirmed
                ? 'ホストと接続しています…（名前: ' + identity.name + '）'
                : '名前を確認してください。確定すると接続が始まります。';
              await showNameGate(payload.nameEntryMode);
              if (!pusherClient || pusherAttemptId !== attemptId) {
                throw new Error('参加手続きが中断されました。もう一度参加してください。');
              }
              pusherJoinStatus.textContent =
                'ホストと接続しています…（名前: ' + identity.name + '）';
              const offerCode = await makeOfferCode('pusher');
              const sendOffer = () => {
                if (!pusherClient || pusherAttemptId !== attemptId ||
                    (peerConnection && peerConnection.remoteDescription)) {
                  return;
                }
                pusherClient.send({
                  kind: 'offer',
                  participantId: identity.ownerId,
                  attemptId,
                  offerCode,
                  name: identity.name,
                  color: identity.color,
                }).then((bytes) => {
                  pusherJoinStatus.textContent =
                    '接続情報を送信しました（' + bytes + 'バイト）。' +
                    'ホストの応答を待っています…';
                }).catch(() => { /* retry timer sends again */ });
              };
              sendOffer();
              // Pusher keeps no history: re-send the offer until the
              // host's answer arrives.
              pusherRetryTimer = setInterval(sendOffer, 5000);
              startRtcConnectWatch('pusher');
            } catch (e) {
              pusherJoinStatus.textContent = friendlyJoinError(e);
              showPusherDiagnostic(
                'ホスト応答=あり（セッション確認） / 接続準備で失敗: ' +
                String(e && e.message || e).slice(0, 120));
              setConnectStatus('未接続');
              closePusherClient();
              resetJoinCodeEntry();
            }
          } else if (payload.kind === 'answer') {
            try {
              const answer =
                await window.MPWebRTC.decodeCode(payload.answerCode);
              if (answer.type !== 'answer') {
                throw new Error('接続情報の形式が違います');
              }
              await acceptAnswerDesc(answer);
              stopPusherWaiting();
              pusherJoinStatus.textContent =
                'ホストの応答を受け取りました。直接接続を確立しています…';
              updateRtcDiagnostic('ホスト応答受信');
              setTimeout(() => closePusherClient(true), 5000);
            } catch (e) {
              // Keep re-sending the offer so the host sends the answer
              // again, instead of dropping it silently.
              pusherJoinStatus.textContent =
                'ホストの応答を受け取りましたが、接続情報を読み取れませんでした。' +
                '応答の再送を待っています。進まない場合は、下の「セッション情報」を' +
                'ホストに伝えてください。';
              showPusherDiagnostic(
                'ホスト応答=受信したが復号失敗 / 受け取った信号=' +
                signalReceivedCount + '件 / 復号失敗=' +
                signalDecryptErrorCount + '件');
            }
          }
        },
      });
    } catch (e) {
      pusherJoinStatus.textContent = friendlyJoinError(e);
      if (e && e.code === 'endpoint_unreachable') {
        revealManualConnectPanel();
      }
      setConnectStatus('未接続');
      setPusherJoinBusy(false);
      resetJoinCodeEntry();
      return;
    }
    pusherSendCount = 0;
    pusherFingerprint = window.MPPusherSignaling.configFingerprint(
      null, pusherClient && pusherClient.channel);
    const sendRequest = () => {
      if (!pusherClient || acknowledged) return;
      pusherClient.send({
        kind: 'join-request',
        participantId: identity.ownerId,
        attemptId,
        // The name is confirmed after the host acknowledges, so
        // an unconfirmed default is never sent as if it were settled.
        name: nameConfirmed ? identity.name : '',
        // Identity claim for unique-color assignment. The host
        // reserves the color before acknowledging, so the name gate
        // shows the assigned color and matching default name. A
        // custom name is sent only as a claim hint, never rewritten.
        preferredColor: identity.color,
        preferredName: identity.nameCustom ? identity.name : '',
        nameCustom: !!identity.nameCustom,
        // NOT `kind`: that field is the signal kind ('join-request'
        // above). A second `kind` key here silently overwrote it
        // with 'human', and the host dropped every join request as
        // an unknown signal (real device 2026-12-22: both sides
        // subscribed, participant sent, host received nothing it
        // recognised).
        participantKind: identity.kind || 'human',
      }).then(() => {
        pusherSendCount++;
        showPusherDiagnostic(
          '参加申し込み送信=' + pusherSendCount + '回 / ' +
          'ホスト応答=' + (acknowledged ? 'あり' : '待ち') +
          ' / 受け取った信号=' + signalReceivedCount + '件' +
          (lastSignalKind ? '（最終=' + lastSignalKind + '）' : '') +
          ' / 復号失敗=' + signalDecryptErrorCount + '件' +
          ' / 対象外=' + signalFilteredCount + '件');
        if (!acknowledged && pusherClient) {
          pusherJoinStatus.textContent =
            '参加申し込みを送信しました（' + pusherSendCount +
            '回目）。ホストの応答を待っています…';
        }
      }).catch((e) => {
        // A fatal socket error already put its own message up and
        // closed the client; the queued send rejecting afterwards
        // must not overwrite it with a generic one.
        if (acknowledged || !pusherClient ||
            pusherAttemptId !== attemptId) return;
        pusherJoinStatus.textContent = friendlyJoinError(e);
        showPusherDiagnostic(window.MPPusherSignaling.detailText({
          type: (e && e.code) || 'send-error',
          stage: 'sending',
          message: e && e.message,
        }) + ' / 申し込み送信=' + pusherSendCount + '回');
      });
    };
    sendRequest();
    // Pusher keeps no history: re-send until the host acknowledges, in
    // case the host opened acceptance after this page connected.
    pusherRetryTimer = setInterval(sendRequest, 5000);
    pusherWaitTimer = setTimeout(() => {
      if (!acknowledged) {
        pusherJoinStatus.textContent =
          'ホストから応答がありません。招待リンクの期限が' +
          '切れていないか、ホストがセッションを開始しているかを確認してください。' +
          '期限切れの場合は、ホストに新しい招待リンクをもらってください。';
        setConnectStatus('未接続');
        closePusherClient();
        resetJoinCodeEntry();
      }
    }, 120000);
  }

  // Six digit boxes, following QuickLog-Solo's PWA code entry: typing
  // advances focus, Backspace on an empty box steps back, arrows move,
  // focus selects, and a pasted code (spaces/hyphens included) fills
  // the boxes from the first one. Six digits auto-start the join,
  // without Enter or the button. A code that already auto-submitted
  // does not fire again until the entry drops below six digits, so a
  // failure cannot loop; failures clear the boxes for a fresh entry.
  function maybeAutoJoin() {
    if (!pusherConfigComplete) {
      applyPusherConfigState();
      return;
    }
    const code = joinCodeValue();
    if (code.length < 6) {
      lastAutoJoinCode = null;
      return;
    }
    if (!pusherJoinBusy && code !== lastAutoJoinCode) {
      lastAutoJoinCode = code;
      joinWithPusherCode();
    }
  }

  function fillJoinCodeBoxes(digits) {
    digits.split('').forEach((digit, i) => {
      if (joinCodeInputs[i]) joinCodeInputs[i].value = digit;
    });
    if (digits.length === 6) {
      maybeAutoJoin();
    } else if (digits.length > 0 && joinCodeInputs[digits.length]) {
      joinCodeInputs[digits.length].focus();
      joinCodeInputs[digits.length].select();
    }
  }

  joinPusherButton.addEventListener('click', joinWithPusherCode);
  joinCodeInputs.forEach((input, idx) => {
    input.addEventListener('compositionstart', () => {
      showJoinCodeHint(IME_HINT);
    });
    input.addEventListener('compositionend', () => {
      // Whatever was composed is not a half-width digit.
      input.value = input.value.replace(/\D/g, '').slice(-1);
      showJoinCodeHint(IME_HINT);
    });
    input.addEventListener('input', (e) => {
      if (e.isComposing) {
        showJoinCodeHint(IME_HINT);
        return;
      }
      const original = input.value;
      // Full-width digits are converted, with a notice, instead of
      // silently vanishing.
      const halfWidth = original.replace(/[０-９]/g,
        (ch) => String(ch.charCodeAt(0) - 0xFF10));
      if (/[^0-9\s-]/.test(halfWidth)) {
        showJoinCodeHint(IME_HINT);
      } else if (halfWidth !== original) {
        showJoinCodeHint(
          '全角数字を半角に直しました。次からは半角数字で' +
          '入力してください。');
      } else if (halfWidth) {
        showJoinCodeHint('');
      }
      const raw = halfWidth.replace(/\D/g, '');
      if (raw.length > 1) {
        fillJoinCodeBoxes(raw.slice(0, 6));
        return;
      }
      input.value = raw ? raw.slice(-1) : '';
      if (input.value && idx < joinCodeInputs.length - 1) {
        joinCodeInputs[idx + 1].focus();
        joinCodeInputs[idx + 1].select();
      }
      maybeAutoJoin();
    });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.key === 'Process' || e.keyCode === 229) {
        showJoinCodeHint(IME_HINT);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        joinCodeInputs[idx - 1].focus();
        joinCodeInputs[idx - 1].select();
      } else if (e.key === 'ArrowRight' &&
                 idx < joinCodeInputs.length - 1) {
        e.preventDefault();
        joinCodeInputs[idx + 1].focus();
        joinCodeInputs[idx + 1].select();
      } else if (e.key === 'Backspace' && !input.value && idx > 0) {
        joinCodeInputs[idx - 1].focus();
      } else if (e.key === 'Enter') {
        joinWithPusherCode();
      }
    });
    input.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData) &&
        (e.clipboardData || window.clipboardData).getData('text') || '';
      const digits = text.replace(/[０-９]/g,
        (ch) => String(ch.charCodeAt(0) - 0xFF10))
        .replace(/\D/g, '').slice(0, 6);
      if (!digits) {
        showJoinCodeHint(
          '貼り付けた内容に数字がありませんでした。' +
          '6桁の招待コードを貼り付けてください。');
        return;
      }
      showJoinCodeHint('');
      fillJoinCodeBoxes(digits);
    });
    input.addEventListener('focus', () => { input.select(); });
  });

  makeRequestButton.addEventListener('click', makeManualOfferCode);
  const acceptApprovalButton =
    document.getElementById('accept-approval-button');
  if (acceptApprovalButton) {
    acceptApprovalButton.addEventListener('click', joinWithApprovalCode);
  }
  copyRequestButton.addEventListener('click', async () => {
    const ok = await window.MPShapes.copyText(
      requestCodeOutput.value, () => {
        requestCodeOutput.focus();
        requestCodeOutput.select();
      });
    window.MPShapes.flashCopyResult(copyRequestButton, ok,
      '接続申込コードをコピー', window.MPIcons.setButton);
    showCopyToast(ok
      ? '接続申込コードをコピーしました。ホストへ送ってください。'
      : 'コピーできませんでした。選択した接続申込コードを' +
        'Ctrl+Cでコピーして、ホストへ送ってください。');
    if (!ok) {
      requestCodeOutput.focus();
      requestCodeOutput.select();
    }
  });
  function updateLeaveButton() {
    // 退出する stays in the toolbar, visible while watching the
    // shared screen, instead of inside the folded connection panel.
    // Once the meeting is over (host stopped, connection lost for
    // good, or already left) there is nothing to leave: the
    // button becomes 閉じる / 退出済み so the display matches
    // the state instead of offering to leave a finished meeting.
    if (sessionStatus === 'ended' || sessionStatus === 'lost') {
      window.MPIcons.setButton(disconnectButton, 'close', '閉じる');
      disconnectButton.setAttribute('aria-label', '閉じる');
      disconnectButton.disabled = false;
      disconnectButton.title =
        'セッションは終了しています。保存したら、このタブを閉じます';
    } else if (sessionStatus === 'left') {
      window.MPIcons.setButton(disconnectButton, 'check', '退出済み');
      disconnectButton.setAttribute('aria-label', '退出済み');
      disconnectButton.disabled = true;
      disconnectButton.title = '既にセッションから退出しています';
    } else {
      window.MPIcons.setButton(disconnectButton, 'disconnect', '退出する');
      disconnectButton.setAttribute('aria-label', '退出する');
      disconnectButton.disabled = !(nameConfirmed && hasTransport());
      disconnectButton.title = disconnectButton.disabled
        ? 'まだセッションに参加していません'
        : 'セッションから退出します（注釈は残り、' +
          'PDF・PNG・Markdown保存はできます）';
    }
  }

  disconnectButton.addEventListener('click', async () => {
    if (disconnectButton.disabled) return;
    if (sessionStatus === 'ended' || sessionStatus === 'lost') {
      // Meeting already over: just close. Browsers only let a
      // page close itself in some cases, so say what to do when
      // the tab stays open.
      window.close();
      setConnectStatus(
        'セッションは終了しています。保存したら、このタブを' +
        '閉じて大丈夫です。');
      return;
    }
    disconnectButton.disabled = true;
    const wasLocal = localConnected && !dataChannel;
    const hadLocalPort = !!port;
    // Tell the host this is a voluntary leave before closing the
    // transport, so it is recorded as 退席 rather than a browser
    // close / network drop (切断). This page can hold both
    // transports at once (extension page that also joined by code):
    // leave on both, or the surviving local connection keeps this
    // person "connected" on the roster after they left, and its
    // state broadcasts resurrect the left display here.
    try { send({ type: 'leave' }); } catch (e) {}
    if (port && dataChannel) {
      try { port.postMessage({ type: 'leave' }); } catch (e) {}
    }
    lastViewingSignature = '';
    await new Promise((resolve) => setTimeout(resolve, 350));
    intentionalRtcDisconnect = true;
    explicitJoinPending = false;
    closePusherClient();
    lastAutoJoinCode = null;
    joinedCode = null;
    joinAcceptance = { open: false, code: null, expiresAt: null };
    joinCodeInputs.forEach((input) => { input.value = ''; });
    showJoinCodeHint('');
    if (requestCodeOutput) requestCodeOutput.value = '';
    if (approvalCodeInput) approvalCodeInput.value = '';
    if (copyRequestButton) copyRequestButton.disabled = true;
    if (dataChannel) {
      try { dataChannel.close(); } catch (e) { /* already closed */ }
    }
    if (peerConnection) {
      try { peerConnection.close(); } catch (e) { /* already closed */ }
    }
    dataChannel = null;
    rtcSend = null;
    if (port) {
      intentionalLocalLeave = true;
      try { port.disconnect(); } catch (e) { /* already gone */ }
      port = null;
      localConnected = false;
    }
    sharing = false;
    currentPageId = null;
    hostDisplayStatus = 'none';
    setSessionStatus('left');
    setConnectStatus(
      '退出しました。再参加するには、ホストに新しい招待コードを' +
      '出してもらってください。');
    if (rejoinLocalButton) {
      rejoinLocalButton.hidden = !(wasLocal || hadLocalPort);
    }
    // Joining again is a new join: the name gate applies again under
    // whatever mode the host has set by then. The gate itself stays
    // hidden until the next connection, so the last still image and
    // export buttons remain reachable.
    nameConfirmed = false;
    nameEntryMode = null;
    identityAssignmentKnown = false;
    assignedDefaultName = null;
    nameGateDirty = false;
    nameGate.hidden = true;
    renderPageBar();
    renderViewers();
    updateLeaveButton();
    updateStatus();
    draw();
  });

  if (rejoinLocalButton) {
    rejoinLocalButton.addEventListener('click', () => {
      rejoinLocalButton.hidden = true;
      connect(true);
    });
  }

  // Heartbeat: lets the host tell a silent network drop from a live
  // participant within seconds, instead of waiting for WebRTC ICE
  // timers alone. It carries no screen or annotation data. Timers
  // in a hidden tab are throttled hard, so coming back to this tab
  // heartbeats at once; the host revives a connection it had marked
  // disconnected for silence instead of stranding this participant.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && nameConfirmed &&
        hasTransport() && sessionStatus !== 'left' &&
        sessionStatus !== 'ended') {
      try { send({ type: 'heartbeat' }); } catch (e) {}
    }
  });
  setInterval(() => {
    if (nameConfirmed && hasTransport() && sessionStatus !== 'left' &&
        sessionStatus !== 'ended') {
      try { send({ type: 'heartbeat' }); } catch (e) {}
    }
    // Host heartbeat arrives about every 5 seconds while sharing.
    // Fifteen silent seconds means the host is gone or frozen even
    // if the transport still looks open; fall to disconnected and
    // then, after the grace period, to lost (ended treatment).
    if (sessionStatus === 'active' && sharing && lastHostMessageAt &&
        Date.now() - lastHostMessageAt > 15000) {
      markDisconnected(
        'ホストからの応答が止まりました。再接続を待っています。' +
        '表示中の画面は、最後に受け取った静止画です。' +
        '注釈は変更できませんが、PDF・PNG・Markdown保存はできます。',
        true);
    }
  }, 2000);

  function clampZoom(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return MIN_ZOOM;
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, n));
  }

  // 100% means the captured area's real CSS size, measured from the
  // actual bitmap (captureCssWidth/Height). That can differ from the
  // host innerWidth/innerHeight by a classic scrollbar or rounding;
  // using innerWidth then stretches the image to a slightly different
  // aspect and shifts annotations away from the pointed place. The
  // captured image itself may be resized for transport, so its
  // natural size is only the fallback when the host size is unknown.
  function screenshotBaseSize() {
    const viewport = viewingPageId
      ? screenshotViewports.get(viewingPageId) : null;
    const width = viewport && viewport.captureCssWidth > 0
      ? viewport.captureCssWidth
      : viewport && viewport.innerWidth > 0
        ? viewport.innerWidth
        : (img.naturalWidth || 1280);
    let height = viewport && viewport.captureCssHeight > 0
      ? viewport.captureCssHeight
      : viewport && viewport.innerHeight > 0
        ? viewport.innerHeight
        : (img.naturalHeight || 800);
    // Keep the image's aspect if only one host dimension is known.
    if (img.naturalWidth > 0 && img.naturalHeight > 0 &&
        !(viewport && viewport.captureCssWidth > 0 &&
          viewport.captureCssHeight > 0) &&
        !(viewport && viewport.innerWidth > 0 &&
          viewport.innerHeight > 0)) {
      height = width * img.naturalHeight / img.naturalWidth;
    }
    return { w: Math.max(1, width), h: Math.max(1, height) };
  }

  function updateZoomControls() {
    window.MPIcons.setButton(zoomResetButton, 'zoomReset',
      Math.round(zoom * 100) + '%');
    zoomOutButton.disabled = zoom <= MIN_ZOOM + 0.0001;
    zoomInButton.disabled = zoom >= MAX_ZOOM - 0.0001;
  }

  function savePageViewState(pageId) {
    if (!pageId) return;
    pageViewStates.set(pageId, {
      zoom,
      scrollLeft: stageWrap.scrollLeft,
      scrollTop: stageWrap.scrollTop,
    });
  }

  // Size the stage to fit the wrap at zoom 1 (see fitStageSize).
  // Annotation coordinates stay in 0-1 screenshot-relative units,
  // so relPos()/toPx() keep mapping correctly at any zoom or
  // scroll position. The wrap padding is 8px per side in CSS.
  function layoutStage(anchor) {
    const oldRect = stage.getBoundingClientRect();
    const wrapRect = stageWrap.getBoundingClientRect();
    let anchorRel = null;
    let anchorClient = null;
    if (anchor && oldRect.width > 0 && oldRect.height > 0) {
      anchorClient = anchor;
      anchorRel = {
        x: Math.min(1, Math.max(0,
          (anchor.x - oldRect.left) / oldRect.width)),
        y: Math.min(1, Math.max(0,
          (anchor.y - oldRect.top) / oldRect.height)),
      };
    }
    const base = screenshotBaseSize();
    const fitted = window.MPShapes.fitStageSize(base, {
      w: stageWrap.clientWidth - 16,
      h: stageWrap.clientHeight - 16,
    }, zoom);
    if (!anchorRel && oldRect.width > 0 &&
        (Math.abs(oldRect.width - fitted.w) > 1 ||
         Math.abs(oldRect.height - fitted.h) > 1)) {
      // Host viewport size changed: keep the same relative centre.
      anchorClient = {
        x: wrapRect.left + stageWrap.clientWidth / 2,
        y: wrapRect.top + stageWrap.clientHeight / 2,
      };
      anchorRel = {
        x: Math.min(1, Math.max(0,
          (anchorClient.x - oldRect.left) / oldRect.width)),
        y: Math.min(1, Math.max(0,
          (anchorClient.y - oldRect.top) / oldRect.height)),
      };
    }
    stage.style.width = fitted.w + 'px';
    stage.style.height = fitted.h + 'px';
    stage.style.aspectRatio = 'auto';
    updateZoomControls();
    resizeCanvas();
    if (anchorRel && anchorClient) {
      const rect = stage.getBoundingClientRect();
      stageWrap.scrollLeft +=
        rect.left + anchorRel.x * rect.width - anchorClient.x;
      stageWrap.scrollTop +=
        rect.top + anchorRel.y * rect.height - anchorClient.y;
    }
    if (editingStickyId != null) {
      const obj = objects.get(editingStickyId);
      if (obj) positionStickyEditor(obj);
    }
  }

  function setZoom(nextZoom, anchor) {
    const clamped = clampZoom(nextZoom);
    if (Math.abs(clamped - zoom) < 0.0001) {
      zoom = clamped;
      updateZoomControls();
      return zoom;
    }
    zoom = clamped;
    layoutStage(anchor || {
      x: stageWrap.getBoundingClientRect().left + stageWrap.clientWidth / 2,
      y: stageWrap.getBoundingClientRect().top + stageWrap.clientHeight / 2,
    });
    return zoom;
  }

  function stepZoom(direction) {
    const next = direction > 0
      ? ZOOM_STEPS.find((step) => step > zoom + 0.0001)
      : [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.0001);
    setZoom(next == null ? (direction > 0 ? MAX_ZOOM : MIN_ZOOM) : next);
  }

  zoomOutButton.addEventListener('click', () => stepZoom(-1));
  zoomInButton.addEventListener('click', () => stepZoom(1));
  zoomResetButton.addEventListener('click', () => setZoom(MIN_ZOOM));
  // Ctrl+wheel is also what trackpad pinch gestures send. Plain wheel
  // keeps scrolling the stage container.
  stageWrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0015);
    setZoom(zoom * factor, { x: e.clientX, y: e.clientY });
  }, { passive: false });

  // Tell the host which shared page is shown here, so every screen can
  // show name chips for the people looking at it. Sent on tab switch,
  // follow/pin change, and state sync; deduplicated by signature.
  function scheduleViewingSend(immediate) {
    const sendNow = () => {
      viewingSendTimer = null;
      // Before the name gate is confirmed, hello has not registered
      // this participant yet, so the host would drop a viewing
      // message. Do not mark it as sent; the state sync after hello
      // sends it then, so the host viewer panel shows the participant
      // instead of staying on 「まだ参加者はいません」.
      if (!nameConfirmed || !viewingPageId || !hasTransport()) return;
      const msg = {
        type: 'viewing',
        pageId: viewingPageId,
        followMode,
      };
      const signature = JSON.stringify(msg);
      if (!immediate && signature === lastViewingSignature) return;
      lastViewingSignature = signature;
      ownViewing = msg;
      send(msg);
    };
    if (immediate) {
      if (viewingSendTimer != null) clearTimeout(viewingSendTimer);
      sendNow();
    } else if (viewingSendTimer == null) {
      viewingSendTimer = setTimeout(sendNow, 80);
    }
  }

  function viewerChip(ownerId, name, color, elsewhere) {
    const chip = document.createElement('span');
    chip.className = 'mp-viewer-chip' + (elsewhere ? ' elsewhere' : '');
    chip.dataset.ownerId = ownerId;
    chip.dataset.name = name;
    chip.dataset.elsewhere = elsewhere ? '1' : '';
    const dot = document.createElement('span');
    dot.className = 'viewer-dot';
    dot.style.background = color || '#e53935';
    const label = document.createElement('span');
    label.className = 'viewer-name';
    label.textContent = name;
    chip.append(dot, label);
    return chip;
  }

  function renderViewers() {
    if (!viewerPanel || !viewerChips) return;
    viewerToggleButton.classList.toggle('active', showViewers);
    window.MPIcons.setButton(viewerToggleButton,
      showViewers ? 'group' : 'visibilityOff', '見ている人');
    viewerPanel.hidden = !showViewers || !viewingPageId;
    if (viewerPanel.hidden) return;
    viewerChips.textContent = '';
    // Host first: whether the host is presenting this page right now.
    const hostPageId = effectiveHostPageId();
    if (hostPageId && hostPageId === viewingPageId) {
      viewerChips.appendChild(
        viewerChip('host', 'ホストが表示中', '#ffb59d', false));
    } else if (hostPageId) {
      viewerChips.appendChild(
        viewerChip('host', 'ホストは別タブ', '#ffb59d', true));
    } else if (sharing && hostDisplayStatus === 'unshared') {
      // The host moved inside the tab to a page that was never
      // explicitly shared. That page is not sent to participants;
      // say so instead of leaving the last page marked ホストが表示中.
      viewerChips.appendChild(viewerChip(
        'host', 'ホストは別ページ（未共有）', '#ffb59d', true));
    } else if (sharing) {
      // No shared tab is active in a focused, non-minimized window:
      // the host is looking elsewhere (another tab/app, or every
      // shared window is minimized). Say so instead of leaving the
      // last tab marked ホストが表示中.
      viewerChips.appendChild(viewerChip(
        'host', 'ホストは共有タブを表示していません', '#ffb59d', true));
    }
    const { here, elsewhere } = window.MPShapes.viewerGroups(
      viewingState, viewingPageId, identity.ownerId);
    for (const entry of here) {
      viewerChips.appendChild(
        viewerChip(entry.ownerId, entry.name, entry.color, false));
    }
    for (const entry of elsewhere) {
      viewerChips.appendChild(viewerChip(
        entry.ownerId, entry.name + '（別タブ）', entry.color, true));
    }
    if (!viewerChips.children.length) {
      const empty = document.createElement('span');
      empty.textContent = 'まだいません';
      empty.style.opacity = '0.7';
      viewerChips.appendChild(empty);
    }
    viewerPanel.dataset.viewerCount = String(here.length);
    viewerPanel.dataset.elsewhereCount = String(elsewhere.length);
    viewerPanel.dataset.viewerNames =
      here.map((entry) => entry.name).join('、');
    viewerPanel.dataset.hostHere =
      hostPageId && hostPageId === viewingPageId ? '1' : '';
    viewerPanel.dataset.hostDisplay = sharing
      ? (hostPageId ? 'presenting' : hostDisplayStatus) : '';
  }

  viewerToggleButton.addEventListener('click', () => {
    showViewers = !showViewers;
    renderViewers();
  });

  function viewingPage() {
    return viewingPageId ? pages.get(viewingPageId) : null;
  }

  function canAnnotate() {
    const page = viewingPage();
    // A page the host navigated away from inside the same tab (Loop
    // page list, SPA route) keeps its annotations and still image,
    // but new annotations wait until the host returns to it.
    return !!(sharing && sessionStatus === 'active' && hasTransport() &&
      page && page.annotationsEnabled && !page.tabClosed &&
      !page.shareStopped && !page.navigatedAway &&
      page.isTabCurrent !== false);
  }

  function handleMessage(msg) {
    if (!msg || !msg.type) return;
    // Ended/left barrier: after the whole meeting ended (or this
    // participant left), a delayed sharing=true state, screenshot
    // or object from a surviving transport must not revive this
    // page into a later meeting. Only an explicit join with a
    // fresh code / manual exchange clears the barrier. A genuine
    // sharing-ended still applies so the ended display and the
    // export data stay correct.
    if (isEndedBarrier() && msg.type !== 'sharing-ended') return;
    const msgEpoch = typeof msg.meetingEpoch === 'number'
      ? msg.meetingEpoch
      : (msg.state && typeof msg.state.meetingEpoch === 'number'
        ? msg.state.meetingEpoch : null);
    lastHostMessageAt = Date.now();
    if ((sessionStatus === 'disconnected' || sessionStatus === 'lost') &&
        sharing && msg.type !== 'sharing-ended' &&
        (msgEpoch == null || currentMeetingEpoch == null ||
         msgEpoch === currentMeetingEpoch)) {
      // The host came back within the same meeting
      // (heartbeat/state/screenshot): the stale warning clears
      // instead of sticking after recovery. A different epoch is
      // a later meeting and is handled as an end below, never as
      // recovery.
      setSessionStatus('active');
    }
    if (msg.type === 'host-heartbeat') {
      if (msgEpoch != null && currentMeetingEpoch != null &&
          msgEpoch !== currentMeetingEpoch && !explicitJoinPending) {
        if (sessionStatus === 'active' ||
            sessionStatus === 'disconnected' ||
            sessionStatus === 'lost') {
          // This page missed the end and the host already started
          // a later meeting: it is ended, not recovered.
          sharing = false;
          currentPageId = null;
          hostDisplayStatus = 'none';
          setSessionStatus('ended');
          prepareForRejoinAfterEnd(true);
          updateStatus();
        }
        return;
      }
      // Self-heal the display judgement: if a state broadcast was
      // missed, this corrects a stale ホストは共有タブを表示して
      // いません (or a stale ホストが表示中) within seconds.
      if (sharing && typeof msg.hostDisplayStatus === 'string' &&
          (msg.hostDisplayStatus !== hostDisplayStatus ||
           (msg.currentPageId || null) !== currentPageId)) {
        hostDisplayStatus = msg.hostDisplayStatus;
        currentPageId = msg.currentPageId || null;
        const hostPageId = effectiveHostPageId();
        if (followMode && hostPageId && viewingPageId !== hostPageId) {
          setViewingPage(hostPageId);
        }
        renderPageBar();
        updateStatus();
        draw();
      }
      return;
    }
    if (msg.type === 'rehello-request') {
      if (msgEpoch != null && currentMeetingEpoch != null &&
          msgEpoch !== currentMeetingEpoch && !explicitJoinPending) {
        return;
      }
      // The host page marked this connection disconnected (heartbeat
      // silence while this tab was hidden, or a transient ICE drop)
      // and it has come back: introduce ourselves again so the host
      // re-registers presence and re-syncs, instead of this page
      // looking connected while the host has forgotten it.
      if (nameConfirmed) {
        lastViewingSignature = '';
        send({ type: 'hello', identity });
      }
      return;
    }
    if (msg.type === 'identity-assignment') {
      applyIdentityAssignment(msg.assignment);
      if (!nameConfirmed && msg.settings &&
          msg.settings.nameEntryMode) {
        showNameGate(msg.settings.nameEntryMode);
      }
    } else if (msg.type === 'screenshot') {
      // A frame delayed on the host side can arrive after its
      // page was hidden from participants (removed from the
      // list): never store or show an unlisted page's image
      // (Greptile review 2026-12-27).
      if (msg.pageId && !pages.has(msg.pageId)) return;
      receivedFrames++;
      lastFrameAt = Date.now();
      // A frame delayed on the host side (shrinking for the data
      // channel) can arrive after newer annotation messages, and in
      // principle after a newer frame: never apply an older frame
      // over a newer one. frameSeq restarts with the host worker,
      // so sync / sharing-ended reset the baseline below.
      if (typeof msg.frameSeq === 'number' && lastFrameSeq != null &&
          msg.frameSeq <= lastFrameSeq) {
        return;
      }
      if (typeof msg.frameSeq === 'number') lastFrameSeq = msg.frameSeq;
      lastScreenshotRectIds = msg.rects ? Object.keys(msg.rects) : [];
      if (msg.pageId) {
        screenshots.set(msg.pageId, msg.dataUrl);
        if (msg.viewport) screenshotViewports.set(msg.pageId, msg.viewport);
        // Image and annotation positions from the same capture
        // moment, applied together: while capture is paused the
        // annotations stay where the last image shows them, so
        // they never drift over a stale image or expose the
        // subtraction fill underneath (2026-12-23). A rect captured
        // before an annotation's latest change (someone moved it
        // while this frame was being shrunk/sent) must not move it
        // back: the rect carries the revision it was captured at.
        if (msg.rects && !drag) {
          for (const [id, rect] of Object.entries(msg.rects)) {
            const obj = objects.get(id);
            if (!obj || obj.pageId !== msg.pageId) continue;
            if (typeof rect.rev === 'number' &&
                typeof obj.rev === 'number' && rect.rev < obj.rev) {
              continue;
            }
            const { rev, ...position } = rect;
            Object.assign(obj, position);
          }
        }
      }
      if (!msg.pageId || msg.pageId === viewingPageId) showScreenshot();
      draw();
      renderViewers();
      scheduleViewingSend(false);
    } else if (msg.type === 'viewing-state') {
      viewingState = msg.viewing || viewingState;
      renderViewers();
    } else if (msg.type === 'sync') {
      // Decide from the state first: a waiting explicit rejoin and
      // an ended page keep their last still image/annotations for
      // export, so a non-sharing sync must not clear them, and a
      // later meeting's sync must not replace them without an
      // explicit join.
      if (msg.state && !applyState(msg.state)) return;
      if (!msg.state || (!msg.state.sharing &&
          msg.state.phase !== 'waiting')) return;
      if (!sessionStartedAt) sessionStartedAt = Date.now();
      if (typeof msg.generation === 'number') {
        objectGeneration = msg.generation;
      }
      deletedObjectRevs.clear();
      lastFrameSeq = null;
      objects.clear();
      for (const obj of msg.objects || []) objects.set(obj.id, obj);
      draw();
    } else if (msg.type === 'state') {
      applyState(msg.state);
    } else if (msg.type === 'sharing-ended') {
      const endedEpoch = msgEpoch;
      if (explicitJoinPending && sessionStatus === 'ended' &&
          endedEpoch != null && endedEpoch === currentMeetingEpoch) {
        // Duplicate of the end this page already handled, arriving
        // after the participant started rejoining: do not cancel
        // the new join.
        return;
      }
      lastEndedReason = msg.reason || null;
      if (endedEpoch != null) currentMeetingEpoch = endedEpoch;
      sharing = false;
      currentPageId = null;
      hostDisplayStatus = 'none';
      lastFrameSeq = null;
      setSessionStatus('ended');
      if (msg.state) applyState(msg.state, { fromSharingEnded: true });
      prepareForRejoinAfterEnd(true);
      updateStatus();
      updateLeaveButton();
    } else if (msg.type === 'object-upsert' && msg.object) {
      // Ignore copies that are older than what is already here: an
      // upsert from before a clear-all / previous meeting, a stale
      // revision overtaken by a newer change, or a move that lost
      // the race with a delete.
      const incoming = msg.object;
      const generation = typeof msg.generation === 'number'
        ? msg.generation : incoming.generation;
      if (typeof generation === 'number' &&
          typeof objectGeneration === 'number' &&
          generation < objectGeneration) {
        return;
      }
      const existing = objects.get(incoming.id);
      if (existing && typeof incoming.rev === 'number' &&
          typeof existing.rev === 'number' &&
          incoming.rev < existing.rev) {
        return;
      }
      const deletedRev = deletedObjectRevs.get(incoming.id);
      if (deletedRev != null &&
          (typeof incoming.rev !== 'number' ||
            incoming.rev <= deletedRev)) {
        return;
      }
      deletedObjectRevs.delete(incoming.id);
      if (drag && drag.id === incoming.id &&
          (drag.kind === 'move' || drag.kind === 'resize') &&
          incoming.ownerId === identity.ownerId && existing) {
        // Echo of a throttled drag send: its geometry is already
        // behind the pointer, so applying it would snap the
        // annotation back between pointermoves. Keep the local
        // geometry, adopt only the revision.
        existing.rev = incoming.rev;
        existing.generation = incoming.generation;
        return;
      }
      objects.set(incoming.id, incoming);
      draw();
    } else if (msg.type === 'object-delete') {
      const existing = objects.get(msg.id);
      deletedObjectRevs.set(msg.id,
        typeof msg.rev === 'number' ? msg.rev
          : (existing && typeof existing.rev === 'number'
            ? existing.rev : 0));
      objects.delete(msg.id);
      if (selectedId === msg.id) selectedId = null;
      if (inspectedOtherId === msg.id) inspectedOtherId = null;
      if (drag && drag.id === msg.id) drag = null;
      if (editingStickyId === msg.id) closeStickyEditor(false);
      updateSelectionUi();
      draw();
    } else if (msg.type === 'object-rejected') {
      // The host does not accept this annotation (comments off,
      // page stopped, cleared meanwhile, deleted meanwhile, ...):
      // drop the local copy so this screen agrees with everyone.
      const existing = objects.get(msg.id);
      if (existing && typeof existing.rev === 'number') {
        deletedObjectRevs.set(msg.id, existing.rev);
      }
      objects.delete(msg.id);
      if (selectedId === msg.id) selectedId = null;
      if (inspectedOtherId === msg.id) inspectedOtherId = null;
      if (drag && drag.id === msg.id) drag = null;
      if (editingStickyId === msg.id) closeStickyEditor(false);
      updateSelectionUi();
      draw();
    } else if (msg.type === 'identity') {
      for (const obj of objects.values()) {
        if (obj.ownerId === msg.ownerId) obj.ownerName = msg.name;
      }
      draw();
    } else if (msg.type === 'clear-objects') {
      if (typeof msg.generation === 'number') {
        objectGeneration = msg.generation;
      }
      for (const obj of objects.values()) {
        deletedObjectRevs.set(obj.id,
          typeof obj.rev === 'number' ? obj.rev : 0);
      }
      objects.clear();
      selectedId = null;
      inspectedOtherId = null;
      if (drag && drag.kind === 'pointer') endLocalPointer();
      drag = null;
      if (editingStickyId != null) closeStickyEditor(false);
      updateSelectionUi();
      draw();
    } else if (msg.type === 'pointer') {
      if (!msg.ownerId || msg.ownerId === identity.ownerId) return;
      const now = Date.now();
      let trail = remotePointerTrails.find(
        (t) => t.ownerId === msg.ownerId && t.pageId === msg.pageId);
      if (!trail) {
        trail = {
          ownerId: msg.ownerId, pageId: msg.pageId,
          color: msg.color, points: [],
        };
        remotePointerTrails.push(trail);
      }
      trail.color = msg.color || trail.color;
      // A new drag replaces the previous trail; the end signal
      // starts the hold countdown on arrival (sender clock skew
      // must not eat it, same rule as the host overlay).
      if (trail.endedAt != null && msg.points && msg.points.length) {
        trail.points = [];
        trail.endedAt = null;
      }
      trail.points = window.MPShapes.trimPointerPoints(trail.points.concat(
        window.MPShapes.normalizePointerPoints(msg.points, now)));
      if (msg.ended) trail.endedAt = now;
      if (rafId == null) rafId = requestAnimationFrame(animatePointer);
      draw();
    }
  }

  function showScreenshot() {
    const dataUrl = viewingPageId ? screenshots.get(viewingPageId) : null;
    if (dataUrl) {
      if (img.src !== dataUrl) img.src = dataUrl;
      img.classList.add('loaded');
      placeholder.style.display = 'none';
    } else {
      img.classList.remove('loaded');
      placeholder.style.display = 'flex';
      const page = viewingPage();
      placeholder.textContent = page
        ? '「' + page.title + '」の画面を待っています…'
        : '共有待ち';
    }
    layoutStage();
  }

  function setViewingPage(pageId) {
    if (viewingPageId === pageId) return;
    closeStickyEditor(true);
    savePageViewState(viewingPageId);
    if (drag && drag.kind === 'pointer') endLocalPointer();
    drag = null;
    selectedId = null;
    inspectedOtherId = null;
    pointerPoints = [];
    viewingPageId = pageId;
    const viewState = pageViewStates.get(pageId);
    zoom = clampZoom(viewState ? viewState.zoom : MIN_ZOOM);
    updateDeleteButton();
    showScreenshot();
    stageWrap.scrollLeft = viewState ? viewState.scrollLeft : 0;
    stageWrap.scrollTop = viewState ? viewState.scrollTop : 0;
    draw();
    renderViewers();
    scheduleViewingSend(true);
  }

  // The only page that may carry the ホストが表示中 mark. Stopping one
  // tab, stopping all tabs, the meeting ending, or this participant
  // leaving all clear it, even if a stale state still names a page.
  function effectiveHostPageId() {
    if (!sharing || sessionStatus === 'left' ||
        sessionStatus === 'ended' ||
        hostDisplayStatus !== 'presenting' || !currentPageId) {
      return null;
    }
    const page = pages.get(currentPageId);
    if (!page || !page.shared || page.shareStopped || page.tabClosed) {
      return null;
    }
    return currentPageId;
  }

  function hostIsPresenting() {
    return !!effectiveHostPageId();
  }

  function renderPageBar() {
    pageBar.hidden = false;
    const presenting = hostIsPresenting();
    // Following needs a tab the host is actually presenting. While
    // the host displays no shared tab (another app/tab, minimized
    // window, or sharing ended) the button is disabled with the
    // reason beside it. A participant who was following stays on
    // the last viewed tab in a waiting state and resumes following
    // automatically when the host presents a shared tab again;
    // pinning another tab meanwhile cancels that intent.
    // State table (real device 2026-12-23: the button stayed
    // enabled while host and participant already showed the same
    // page, so it read as out of sync with the host):
    //   presenting + same page      -> disabled, already following
    //                                  (or already on that page)
    //   presenting + different page -> enabled, jump + follow
    //   unshared / not presenting   -> disabled, reason in title
    //   ended / left                -> disabled
    const sameAsHost = presenting &&
      viewingPageId === effectiveHostPageId();
    // The state table itself lives in host-display.js so unit
    // tests pin every combination (2026-12-26).
    const follow = window.MPHostDisplay.followButtonState({
      sharing,
      presenting,
      sameAsHost,
      followMode,
      hostDisplayStatus,
    });
    followButton.disabled = follow.disabled;
    followButton.classList.toggle('active', follow.active);
    followButton.classList.toggle('waiting', follow.waiting);
    window.MPIcons.setButton(followButton, 'follow', follow.label);
    followButton.title = presenting
      ? (sameAsHost
        ? (followMode
          ? 'ホストと同じページを表示して追従しています'
          : 'ホストと同じページを表示しています。' +
            'ホストが別の共有ページへ移ると追従できます')
        : 'ホストが表示しているページに追従します')
      : (sharing
        ? (hostDisplayStatus === 'unshared'
          ? (followMode
            ? 'ホストは未共有のページを表示しています。ホストがそのページを共有するか、共有ページへ戻ると追従を再開します'
            : 'ホストは未共有のページを表示しています。ホストがそのページを共有するか、共有ページへ戻ったら、追従ボタンで切り替えられます')
          : 'ホストが共有タブを表示していないため、追従できません')
        : sessionWaiting
          ? 'ホストが共有を停止中のため、追従できません'
          : 'セッションが終了しているため、追従できません');
    followStatus.textContent = follow.statusText;
    followStatus.title = presenting ? ''
      : '最後の共有ページに留まっています。ホストが戻ると追従を再開します';
    followStatus.hidden = false;
    pageList.textContent = '';
    for (const page of pages.values()) {
      const isHostCurrent = page.pageId === effectiveHostPageId();
      const isViewing = page.pageId === viewingPageId;
      const button = document.createElement('button');
      button.dataset.pageId = page.pageId;
      button.className = 'page-tab';
      button.title = page.title + '\n' + page.url +
        '\nクリックでこのページを表示します';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(isViewing));
      button.classList.toggle('viewing', isViewing);
      button.classList.toggle('host-current', isHostCurrent);
      button.classList.toggle('annotations-disabled', !page.annotationsEnabled);
      button.classList.toggle('tab-closed', !!page.tabClosed);
      button.classList.toggle('share-stopped', !!page.shareStopped);
      button.classList.toggle('navigated-away', !!page.navigatedAway);
      button.classList.toggle('same-tab-page', (page.tabPageCount || 1) > 1);
      button.insertAdjacentHTML('afterbegin',
        window.MPIcons ? window.MPIcons.svg('tab') : '');
      if (isHostCurrent) {
        const dot = document.createElement('span');
        dot.className = 'tab-host-dot';
        dot.setAttribute('aria-hidden', 'true');
        button.appendChild(dot);
      }
      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = page.title;
      button.appendChild(title);
      if (isHostCurrent) {
        const label = document.createElement('span');
        label.className = 'tab-host-label';
        label.textContent = 'ホストが表示中';
        button.appendChild(label);
      }
      if (page.objectCount) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge tab-count';
        badge.textContent = '注釈' + page.objectCount;
        button.appendChild(badge);
      }
      if (!page.annotationsEnabled) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge';
        badge.textContent = '注釈受付停止';
        button.appendChild(badge);
      }
      if (page.tabClosed) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge';
        badge.textContent = '閉じたタブ';
        button.appendChild(badge);
      }
      if (page.shareStopped && !page.tabClosed) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge';
        badge.textContent = '共有停止済み';
        button.appendChild(badge);
      }
      if (page.navigatedAway && !page.tabClosed && !page.shareStopped) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge';
        badge.textContent = 'ホストは別ページ';
        button.appendChild(badge);
      }
      // Several app pages inside one browser tab (Loop's page list)
      // sit next to each other in this list; name the grouping so
      // they do not read as separate browser tabs.
      if ((page.tabPageCount || 1) > 1) {
        const badge = document.createElement('span');
        badge.className = 'tab-badge tab-group';
        badge.textContent = '同じタブ' + (page.tabGroupIndex || '') +
          '・ページ' + (page.tabPageIndex || '') + '/' + page.tabPageCount;
        button.appendChild(badge);
      }
      const marks = [];
      if ((page.tabPageCount || 1) > 1) {
        marks.push('同じタブ' + (page.tabGroupIndex || '') +
          'のページ' + (page.tabPageIndex || '') + '/' + page.tabPageCount);
      }
      if (isHostCurrent) marks.push('ホストが表示中');
      if (isViewing) marks.push('表示中');
      if (!page.annotationsEnabled) marks.push('注釈受付停止');
      if (page.tabClosed) marks.push('閉じたタブ');
      if (page.shareStopped && !page.tabClosed) marks.push('共有停止済み');
      if (page.navigatedAway && !page.tabClosed && !page.shareStopped) {
        marks.push('ホストは別ページ');
      }
      button.title = page.title + '\n' + page.url +
        (marks.length ? '\n' + marks.join('・') : '');
      button.setAttribute('aria-label',
        page.title + (marks.length ? '（' + marks.join('・') + '）' : ''));
      button.addEventListener('click', () => {
        // Pin to this page: keep annotating it even if the host moves on.
        followMode = false;
        setViewingPage(page.pageId);
        renderPageBar();
        updateStatus();
      });
      // Copy-URL button beside the tab title (host idea
      // 2026-12-27): icon only, so the tab strip stays compact.
      // It copies this page's URL without switching the viewed
      // page. Shown for every listed tab — sharing, stopped
      // (kept visible), closed, navigated away, and after the
      // session ends — because the URL is already visible in
      // the tab tooltip; a tab hidden from participants is not
      // listed at all, so nothing leaks. Without an http(s)
      // URL the button stays, disabled, so the strip does not
      // shift between tabs.
      const wrap = document.createElement('div');
      // The wrap carries the tab surface (background, frame,
      // state colours) so title and copy symbol read as one
      // tab, not two (real-device feedback 2026-12-27).
      wrap.className = 'page-tab-wrap' +
        (isViewing ? ' viewing' : '') +
        (isHostCurrent ? ' host-current' : '') +
        ((page.tabPageCount || 1) > 1 ? ' same-tab-page' : '');
      const copyButton = document.createElement('button');
      copyButton.className = 'tab-copy-url';
      copyButton.dataset.copyPageId = page.pageId;
      const copyable = /^https?:\/\//.test(page.url || '');
      copyButton.disabled = !copyable;
      copyButton.title = copyable
        ? 'このページのURLをコピーします'
        : 'コピーできるURLがありません';
      copyButton.setAttribute('aria-label',
        (page.title || 'このページ') + 'のURLをコピー');
      copyButton.innerHTML =
        window.MPIcons ? window.MPIcons.svg('copy') : '';
      copyButton.addEventListener('click', async () => {
        const ok = await window.MPShapes.copyText(page.url);
        copyButton.innerHTML = window.MPIcons
          ? window.MPIcons.svg(ok ? 'check' : 'copy') : '';
        copyButton.title = ok
          ? 'URLをコピーしました'
          : 'コピーできませんでした。タブのホバーでURLを確認できます';
        showCopyToast(ok
          ? 'URLをコピーしました。'
          : 'コピーできませんでした。ブラウザのクリップボード許可を確認してください。');
        clearTimeout(copyButton._copyFlashTimer);
        copyButton._copyFlashTimer = setTimeout(() => {
          // The strip re-renders on state changes; only restore
          // if this button is still the one on screen.
          if (copyButton.isConnected) {
            copyButton.innerHTML = window.MPIcons
              ? window.MPIcons.svg('copy') : '';
            copyButton.title = 'このページのURLをコピーします';
          }
        }, 1600);
      });
      wrap.append(button, copyButton);
      pageList.appendChild(wrap);
    }
  }

  function updateStatus() {
    const page = viewingPage();
    const annotate = canAnnotate();
    annotationsBanner.hidden = !(page &&
      (!page.annotationsEnabled || page.tabClosed || page.shareStopped ||
        page.navigatedAway));
    if (page && page.navigatedAway && !page.tabClosed &&
        !page.shareStopped && sessionStatus === 'active') {
      // navigatedAway also fires when the host shows another
      // shared page in the same tab; only call it unshared
      // when the host display status says so. And only promise
      // an automatic switch while following: a pinned page
      // stays put until the follow button is pressed.
      annotationsBanner.textContent =
        hostDisplayStatus === 'unshared'
          ? 'ホストは未共有のページへ移動しました' +
            '（このページには注釈できません。保存はできます。ホストが新しい' +
            'ページを共有すると、' +
            (followMode ? 'そちらが表示されます'
              : '追従ボタンでそちらへ切り替えられます') + '）'
          : 'ホストは別ページへ移動しました' +
            '（このページには注釈できません。保存はできます）';
    } else if (page && page.shareStopped && !page.tabClosed &&
        sessionStatus === 'active') {
      annotationsBanner.textContent = sessionWaiting
        ? 'ホストが共有を停止しています。セッションは続いていて、次の共有を待っています（このページには注釈できません。保存はできます）'
        : '共有が停止しています。このページには注釈できません。保存はできます';
    } else if (page && page.tabClosed) {
      annotationsBanner.textContent = '閉じたタブです。このページには注釈できません。保存はできます';
    } else {
      annotationsBanner.textContent = 'このページは注釈を受け付けていません';
    }
    agentRequestButton.disabled = !annotate;
    agentRequestButton.title = annotate
      ? 'エージェントとのチャットに貼る依頼文の雛形をコピー'
      : '今は注釈できないため、エージェントへの依頼も作れません';
    document.querySelectorAll('.tool').forEach((button) => {
      button.disabled = !annotate;
      if (!button.dataset.baseTitle) button.dataset.baseTitle = button.title;
      button.title = annotate ? button.dataset.baseTitle
        : button.dataset.baseTitle + '（今は注釈できません）';
    });
    colorInput.disabled = !annotate;
    canvas.style.cursor = !annotate ? 'default'
      : tool === 'select' ? 'default' : 'crosshair';
    if (!annotate && (selectedId || inspectedOtherId) && !drag) {
      selectedId = null;
      inspectedOtherId = null;
      draw();
    }
    if (!annotate) updateDeleteButton();
    if (sessionStatus === 'ended') {
      statusText.textContent = '終了（保存できます）';
    } else if (sessionStatus === 'disconnected') {
      statusText.textContent = '切断（再接続待ち）';
    } else if (sessionStatus === 'lost') {
      statusText.textContent = '切断（終了扱い）';
    } else if (sessionStatus === 'left') {
      statusText.textContent = '退出済み（保存できます）';
    } else if (sessionWaiting) {
      statusText.textContent = 'ホストが共有を停止中（次の共有を待っています）';
    } else if (!sharing) {
      statusText.textContent = pages.size ? '終了（保存できます）' : '共有待ち';
    } else if (page) {
      statusText.textContent = '● 共有中' +
        (followMode
          ? (effectiveHostPageId() ? '（追従中）' : '（追従待機）')
          : '（このページに固定）') +
        (!effectiveHostPageId() ? '（最後の画面）' : '');
      statusText.title = page.title;
    } else {
      statusText.textContent = '共有中';
    }
  }

  // Capture state for セッション情報: why the still image is not
  // updating, and how many frames were dropped/repaired. Lets a
  // frozen image be split into host-not-presenting vs mismatch
  // drops from the participant side alone.
  function renderCaptureDiagnostic(stats) {
    const el = document.getElementById('capture-diagnostic');
    if (!el || !stats) return;
    el.textContent = window.MPShapes.captureDiagnosticText(stats, {
      hostPrefix: true,
      extra: '／受け取った回数 ' + receivedFrames + '回' +
        '／最後に受け取った時刻 ' + (lastFrameAt
          ? new Date(lastFrameAt).toLocaleTimeString('ja-JP')
          : 'まだ'),
    });
  }

  function applyState(state, options) {
    if (!state) return false;
    const fromSharingEnded = !!(options && options.fromSharingEnded);
    const epoch = typeof state.meetingEpoch === 'number'
      ? state.meetingEpoch : null;
    if (!fromSharingEnded && isEndedBarrier()) return false;
    if (state.sharing && !explicitJoinPending && !fromSharingEnded &&
        epoch != null && epoch !== currentMeetingEpoch) {
      // Sharing state from a later meeting over a transport that
      // survived the end (or whose end this page missed): never
      // revive automatically. Rejoining needs a fresh code.
      if (sessionStatus === 'active' ||
          sessionStatus === 'disconnected' ||
          sessionStatus === 'lost') {
        sharing = false;
        currentPageId = null;
        hostDisplayStatus = 'none';
        setSessionStatus('ended');
        prepareForRejoinAfterEnd(true);
        updateStatus();
        updateLeaveButton();
      }
      return false;
    }
    if (!state.sharing && !explicitJoinPending && epoch != null &&
        currentMeetingEpoch != null && epoch < currentMeetingEpoch) {
      return false; // stale state from an earlier meeting
    }
    const waitingSession = !!state.sessionActive && !state.sharing &&
      state.phase === 'waiting';
    if (explicitJoinPending && !state.sharing && !waitingSession) {
      // Explicitly joined and waiting for the next sharing (or
      // for the name gate): update only the join-facing fields.
      // The ended meeting's pages/annotations/roster stay on
      // screen for export until the new meeting actually starts.
      if (epoch != null) currentMeetingEpoch = epoch;
      sharing = false;
      currentPageId = null;
      hostDisplayStatus = 'none';
      if (!nameConfirmed && state.settings &&
          state.settings.nameEntryMode) {
        showNameGate(state.settings.nameEntryMode);
      }
      joinAcceptance = state.joinAcceptance ||
        { open: false, code: null, expiresAt: null };
      // Joined a session that has not shared yet: the stage
      // says 共有待ち, not the invite-code prompt. Display
      // only — explicitJoinPending stays until the first
      // share advances the meeting epoch (HeyDeer review
      // 2026-12-27).
      if (joinAcceptance.open || state.sessionActive) {
        placeholder.textContent = '共有待ち';
      }
      if (sessionStatus !== 'idle') setSessionStatus('idle');
      updateStatus();
      updateLeaveButton();
      draw();
      return true;
    }
    if (epoch != null) currentMeetingEpoch = epoch;
    if (typeof state.objectGeneration === 'number') {
      objectGeneration = state.objectGeneration;
    }
    if (state.archive) {
      showResolved = state.archive.showResolved !== false;
    }
    sharing = state.sharing;
    sessionWaiting = waitingSession;
    if (state.endedReason) lastEndedReason = state.endedReason;
    let becameEnded = false;
    if (sharing || waitingSession) {
      explicitJoinPending = false;
      rejoinPreparedEpoch = null;
      if (sessionStatus !== 'active') setSessionStatus('active');
    } else if (state.phase === 'ended' ||
        state.endedReason === 'host-stopped') {
      if (sessionStatus !== 'ended') setSessionStatus('ended');
      becameEnded = true;
    } else if (sessionStatus === 'active' ||
        sessionStatus === 'disconnected' ||
        sessionStatus === 'lost') {
      // Sharing stopped without an ended phase (including a
      // sanitized waiting state after this page reconnected to a
      // host whose meeting already ended): this page is ended,
      // with its still image/annotations kept for export.
      setSessionStatus(pages.size ? 'ended' : 'idle');
      becameEnded = sessionStatus === 'ended';
    }
    renderCaptureDiagnostic(state.captureStats);
    hiddenBanner.hidden = state.overlayVisible;
    // Host name-entry setting: applies until this participant has
    // confirmed a name; afterwards changes are for the next joiner.
    if (!nameConfirmed && state.settings &&
        state.settings.nameEntryMode) {
      showNameGate(state.settings.nameEntryMode);
    }
    joinAcceptance = state.joinAcceptance ||
      { open: false, code: null, expiresAt: null };
    participants = state.participants || [];
    renderRoster();
    lastPresenceEvents = state.presenceEvents || [];
    renderPresenceNotice(state.presenceEvents);
    if (!state.pagesWithheld) {
      pages.clear();
      for (const page of state.pages || []) pages.set(page.pageId, page);
    }
    // A page that left the list — hidden from participants when
    // sharing stopped, or removed by 「参加者側からも消す」 —
    // leaves this screen completely: its annotations and last
    // image are dropped here too, so they cannot surface in
    // the export either. The host keeps them; sharing the tab
    // again syncs them back.
    if (!state.pagesWithheld) {
      for (const [id, obj] of objects) {
        if (!pages.has(obj.pageId)) objects.delete(id);
      }
      for (const pageId of screenshots.keys()) {
        if (!pages.has(pageId)) screenshots.delete(pageId);
      }
    }
    currentPageId = state.currentPageId || null;
    hostDisplayStatus = state.hostDisplayStatus ||
      (currentPageId ? 'presenting' : 'none');
    if (!sharing) {
      currentPageId = null;
      hostDisplayStatus = 'none';
    }
    const hostPageId = effectiveHostPageId();
    if (followMode && hostPageId) {
      setViewingPage(hostPageId);
    } else if (!viewingPageId || !pages.has(viewingPageId)) {
      setViewingPage(hostPageId || (pages.keys().next().value ?? null));
    }
    if (state.viewing) viewingState = state.viewing;
    renderPageBar();
    showScreenshot();
    updateStatus();
    updateLeaveButton();
    draw();
    renderViewers();
    scheduleViewingSend(false);
    if (becameEnded) {
      prepareForRejoinAfterEnd(true);
      updateStatus();
      updateLeaveButton();
    }
    return true;
  }

  // Join/leave/rejoin of other people, as a short notice. The roster
  // itself is re-rendered from the synced state, one entry per person.
  function renderPresenceNotice(events) {
    if (!presenceBaselineSet) {
      presenceBaselineSet = true;
      const latest0 = events && events[events.length - 1];
      lastPresenceSeq = latest0 ? latest0.seq : 0;
      return;
    }
    if (!events || !events.length) return;
    const fresh = events.filter((ev) => ev.seq > lastPresenceSeq);
    if (!fresh.length) return;
    lastPresenceSeq = fresh[fresh.length - 1].seq;
    // Several people joining/leaving at once each broadcast their
    // own state; showing only the latest event hid everyone else.
    // Accumulate the recent notices and show them together.
    for (const ev of fresh) {
      if (ev.ownerId === identity.ownerId) continue;
      const text = window.MPShapes.presenceText(ev.kind, true);
      if (text) presenceNoticeTexts.push(ev.name + text);
    }
    if (!presenceNoticeTexts.length) return;
    presenceNoticeTexts = presenceNoticeTexts.slice(-4);
    presenceNotice.textContent = presenceNoticeTexts.join(' / ');
    presenceNotice.hidden = false;
    clearTimeout(presenceNoticeTimer);
    presenceNoticeTimer = setTimeout(() => {
      presenceNotice.hidden = true;
      presenceNoticeTexts = [];
    }, 8000);
  }

  function renderRoster() {
    rosterBar.hidden = false;
    rosterList.textContent = '';
    participants.forEach((person, index) => {
      if (index) rosterList.appendChild(document.createTextNode('、'));
      const dot = document.createElement('span');
      dot.className = 'roster-color-dot';
      dot.style.background = person.color || '#757575';
      dot.title = 'この参加者の色';
      const status =
        window.MPShapes.rosterStatusLabel(person.status, true);
      rosterList.append(dot, document.createTextNode(
        person.name + status +
        (person.ownerId === identity.ownerId ? '（あなた）' : '')));
    });
  }

  followButton.addEventListener('click', () => {
    if (!hostIsPresenting()) return;
    followMode = true;
    if (effectiveHostPageId()) setViewingPage(effectiveHostPageId());
    renderPageBar();
    updateStatus();
    scheduleViewingSend(true);
  });

  // --- drawing ----------------------------------------------------------
  function stageSize() {
    const r = stage.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  function resizeCanvas() {
    const { w, h } = stageSize();
    // Cap the backing store: at 300% on a large host viewport, a full
    // device-pixel canvas would be tens of megapixels. Drawing still
    // uses CSS-pixel coordinates through the transform.
    const maxSide = 8192;
    const maxPixels = 24 * 1000 * 1000;
    let scale = window.devicePixelRatio || 1;
    scale = Math.min(scale, maxSide / Math.max(1, w),
      maxSide / Math.max(1, h),
      Math.sqrt(maxPixels / Math.max(1, w * h)));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    draw();
  }

  function toPx(rect) {
    const { w, h } = stageSize();
    return { x: rect.x * w, y: rect.y * h, w: rect.w * w, h: rect.h * h };
  }

  function draw() {
    const { w, h } = stageSize();
    ctx.clearRect(0, 0, w, h);
    const visible = Array.from(objects.values()).filter((obj) =>
      obj.pageId === viewingPageId &&
      !(obj.resolved && !showResolved));
    // One name label per grouped annotation (a wrapped quote's
    // lines), not one per line over the text.
    const bearers = window.MPShapes.labelBearerIds(visible);
    for (const obj of visible) {
      window.MPShapes.drawObject(ctx, obj, toPx(obj), {
        label: bearers.has(obj.id),
        canvasW: w,
        selected: obj.id === selectedId,
        selectedOther: obj.id === inspectedOtherId,
        hideStickyText: obj.id === editingStickyId,
      });
    }
    const now = Date.now();
    if (!window.MPShapes.pointerTrailAlive(
      pointerPoints, pointerEndedAt, now)) pointerPoints = [];
    const pxPoints = pointerPoints.map((p) => ({ x: p.x * w, y: p.y * h, t: p.t }));
    window.MPShapes.drawPointer(ctx, pxPoints, identity.color);
    remotePointerTrails = remotePointerTrails.filter((trail) =>
      window.MPShapes.pointerTrailAlive(trail.points, trail.endedAt, now));
    for (const trail of remotePointerTrails) {
      if (trail.pageId !== viewingPageId) continue;
      const remotePx = trail.points.map(
        (p) => ({ x: p.x * w, y: p.y * h, t: p.t }));
      window.MPShapes.drawPointer(ctx, remotePx, trail.color);
    }
  }

  function animatePointer() {
    draw();
    const now = Date.now();
    const alive = window.MPShapes.pointerTrailAlive(
      pointerPoints, pointerEndedAt, now) ||
      remotePointerTrails.some((trail) =>
        window.MPShapes.pointerTrailAlive(trail.points, trail.endedAt, now));
    if (alive) {
      rafId = requestAnimationFrame(animatePointer);
    } else {
      rafId = null;
      draw();
    }
  }

  img.addEventListener('load', () => layoutStage());
  window.addEventListener('resize', () => {
    layoutStage();
  });
  // Toolbar wrapping, the connect panel folding, or the roster
  // changing height all resize the stage area without a window
  // resize; refit then too. Guarded by size change so the stage
  // resize itself cannot loop (scrollbar-gutter is stable).
  if (typeof ResizeObserver !== 'undefined') {
    let lastWrapSize = '';
    new ResizeObserver(() => {
      const size = stageWrap.clientWidth + 'x' +
        stageWrap.clientHeight;
      if (size === lastWrapSize) return;
      lastWrapSize = size;
      layoutStage();
    }).observe(stageWrap);
  }

  // --- identity ---------------------------------------------------------
  nameInput.addEventListener('change', () => {
    const name = nameInput.value.trim() || identity.name;
    identity.name = name;
    identity.nameCustom = name !== assignedDefaultName;
    nameInput.value = name;
    saveIdentity();
    for (const obj of objects.values()) {
      if (obj.ownerId === identity.ownerId) obj.ownerName = name;
    }
    send({ type: 'identity', ownerId: identity.ownerId, name });
    draw();
  });

  // The color picker fires 'input' continuously while dragging.
  // Sending every step floods every other participant with upserts
  // plus a full state broadcast each; coalesce to a trailing send
  // (the local color still updates instantly, and 'change' sends
  // the final value).
  let colorSendTimer = null;
  function sendSelectedColor() {
    const selected = selectedId && objects.get(selectedId);
    if (selected && selected.ownerId === identity.ownerId) {
      selected.color = currentColor;
      send({ type: 'object-upsert', object: selected });
    }
  }
  colorInput.addEventListener('input', () => {
    if (!canAnnotate()) return;
    currentColor = colorInput.value;
    const selected = selectedId && objects.get(selectedId);
    if (selected && selected.ownerId === identity.ownerId) {
      selected.color = currentColor;
      draw();
      if (colorSendTimer == null) {
        colorSendTimer = setTimeout(() => {
          colorSendTimer = null;
          sendSelectedColor();
        }, 150);
      }
    }
  });
  colorInput.addEventListener('change', () => {
    if (colorSendTimer != null) {
      clearTimeout(colorSendTimer);
      colorSendTimer = null;
    }
    if (canAnnotate()) sendSelectedColor();
  });

  // --- tools ------------------------------------------------------------
  function setTool(next) {
    tool = next;
    document.querySelectorAll('.tool').forEach((b) =>
      b.classList.toggle('active', b.dataset.tool === next));
  }
  document.querySelectorAll('.tool').forEach((button) => {
    button.addEventListener('click', () => {
      setTool(button.dataset.tool);
      if (tool !== 'select') {
        selectedId = null;
        inspectedOtherId = null;
        updateSelectionUi();
        draw();
      } else {
        updateSelectionUi();
      }
    });
  });

  function updateSelectionUi() {
    const selected = selectedId && objects.get(selectedId);
    const other = inspectedOtherId && objects.get(inspectedOtherId);
    const ownSelected = !!(selected &&
      selected.ownerId === identity.ownerId);
    deleteButton.disabled = !(canAnnotate() && ownSelected);
    resolveButton.disabled = !(canAnnotate() && ownSelected);
    const resolveLabel = ownSelected && selected.resolved
      ? '未解決に戻す' : '解決済みにする';
    window.MPIcons.setButton(resolveButton, 'check', resolveLabel);
    resolveButton.setAttribute('aria-label', resolveLabel);
    resolveButton.classList.toggle('is-resolved',
      !!(ownSelected && selected.resolved));
    resolveButton.title = ownSelected
      ? (selected.resolved
        ? '選択中の自分の注釈を未解決に戻します'
        : '選択中の自分の注釈を解決済みにします（薄く表示されます）')
      : '解決済みにするには、選択ツールで自分の注釈を選んでください';
    const isSymbol = ownSelected && selected.type === 'symbol';
    const isLine = ownSelected && selected.type === 'line';
    // Only the selected annotation's own options show. Showing
    // symbol and line controls together overflowed the guide
    // group and slid under the zoom controls, so the line selects
    // could not be reached (real device 2026-12-26).
    annotationOptions.classList.toggle('visible',
      !!(canAnnotate() && (isSymbol || isLine)));
    symbolOptions.hidden = !isSymbol;
    lineOptions.hidden = !isLine;
    if (!isSymbol) setSymbolPaletteOpen(false);
    symbolPickerButton.disabled = !(canAnnotate() && isSymbol);
    if (isSymbol) renderSymbolPicker(selected.symbol);
    lineStyleSelect.disabled = !(canAnnotate() && isLine);
    lineArrowSelect.disabled = !(canAnnotate() && isLine);
    if (isLine) {
      lineStyleSelect.value = selected.lineStyle || 'solid';
      lineArrowSelect.value = selected.arrow || 'none';
    }
    if (ownSelected && canAnnotate()) {
      selectionStatus.textContent = '自分の注釈を選択中';
      deleteButton.title = '選択中の自分の注釈を削除します（Deleteキーでも可）';
    } else if (other) {
      selectionStatus.textContent =
        (other.ownerName || '他の参加者') + 'さんの注釈（操作不可）';
      deleteButton.title =
        '他人の注釈は削除できません。選択ツールで自分の注釈を選んでください';
    } else if (!canAnnotate()) {
      selectionStatus.textContent = '注釈不可';
      deleteButton.title = 'いまは注釈できないため削除もできません';
    } else {
      selectionStatus.textContent = '';
      deleteButton.title =
        '削除するには、選択ツールで自分の注釈を選んでください';
    }
  }

  function updateDeleteButton() {
    updateSelectionUi();
  }

  function deleteSelected() {
    const selected = selectedId && objects.get(selectedId);
    if (!canAnnotate() || !selected ||
        selected.ownerId !== identity.ownerId) return;
    objects.delete(selectedId);
    send({ type: 'object-delete', id: selectedId });
    selectedId = null;
    inspectedOtherId = null;
    updateSelectionUi();
    selectionStatus.textContent = '削除しました';
    draw();
  }

  deleteButton.addEventListener('click', deleteSelected);
  resolveButton.addEventListener('click', () => {
    const selected = selectedId && objects.get(selectedId);
    if (!canAnnotate() || !selected ||
        selected.ownerId !== identity.ownerId) return;
    const resolved = !selected.resolved;
    selected.resolved = resolved;
    selected.resolvedBy = resolved ? identity.name : null;
    selected.resolvedAt = resolved ? Date.now() : null;
    send({ type: 'object-resolve', id: selected.id, resolved });
    updateSelectionUi();
    selectionStatus.textContent = resolved
      ? '解決済みにしました' : '未解決に戻しました';
    draw();
  });
  function updateSelectedAnnotation(patch) {
    const selected = selectedId && objects.get(selectedId);
    if (!canAnnotate() || !selected ||
        selected.ownerId !== identity.ownerId) return;
    Object.assign(selected, patch);
    send({ type: 'object-upsert', object: selected });
    updateSelectionUi();
    draw();
  }
  // Symbol picker: one button showing the current glyph, opening
  // a palette grid. Eleven kinds as always-visible buttons would
  // overflow the toolbar; the palette floats over the stage and
  // closes on pick, outside click, or Escape.
  function symbolSvg(kind) {
    const fill = kind.mode === 'stroke'
      ? 'fill="none"'
      : 'fill="currentColor" fill-opacity="' +
        (kind.fillAlpha || 0.85) + '" fill-rule="evenodd"';
    return '<svg viewBox="0 0 100 100" aria-hidden="true" ' +
      'focusable="false"><path d="' + kind.path + '" ' + fill +
      ' stroke="currentColor" stroke-width="' +
      (kind.mode === 'stroke' ? 12 : 6) +
      '" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function renderSymbolPicker(symbolId) {
    const kind = window.MPShapes.symbolKind(symbolId);
    symbolPickerButton.innerHTML = symbolSvg(kind) +
      '<span aria-hidden="true">▾</span>';
    symbolPickerButton.title = '記号を切り替えます（現在: ' +
      kind.label + '）';
    symbolPalette.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('active', b.dataset.symbol === kind.id));
  }
  function setSymbolPaletteOpen(open) {
    symbolPalette.hidden = !open;
    symbolPickerButton.setAttribute('aria-expanded',
      open ? 'true' : 'false');
  }
  // Tool presets: the symbol/line tool buttons show the preset
  // they will place, and their ▾ menus choose it beforehand, so
  // the same symbol/line can be placed repeatedly without going
  // through select-and-change each time (2026-12-26). Changing a
  // placed annotation also updates the preset, as before.
  const LINE_STYLE_LABELS = { solid: '実線', dashed: '破線',
    dotted: '点線' };
  const LINE_ARROW_LABELS = { none: '矢印なし', end: '片方矢印',
    both: '両方矢印' };
  function linePresetSvg() {
    const dash = currentLineStyle === 'dashed'
      ? ' stroke-dasharray="14 8"'
      : currentLineStyle === 'dotted'
        ? ' stroke-dasharray="2 10" stroke-linecap="round"' : '';
    const head = (x, dir) => '<path d="M' + x + ' 50 L' +
      (x - dir * 18) + ' 38 M' + x + ' 50 L' + (x - dir * 18) +
      ' 62" fill="none" stroke="currentColor" stroke-width="9" ' +
      'stroke-linecap="round"/>';
    return '<svg viewBox="0 0 100 100" aria-hidden="true" ' +
      'focusable="false"><path d="M12 50 H88" fill="none" ' +
      'stroke="currentColor" stroke-width="9" ' +
      'stroke-linecap="round"' + dash + '/>' +
      (currentLineArrow === 'end' || currentLineArrow === 'both'
        ? head(88, 1) : '') +
      (currentLineArrow === 'both' ? head(12, -1) : '') + '</svg>';
  }
  function renderToolPresets() {
    const kind = window.MPShapes.symbolKind(currentSymbol);
    symbolToolButton.innerHTML = symbolSvg(kind);
    symbolToolButton.title = '記号を配置（現在: ' + kind.label +
      '。クリックまたはドラッグで置きます。連続して置けます）';
    symbolToolButton.setAttribute('aria-label',
      '記号を配置（現在: ' + kind.label + '）');
    symbolToolMenu.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('active', b.dataset.symbol === kind.id));
    lineToolButton.innerHTML = linePresetSvg();
    const lineLabel = LINE_STYLE_LABELS[currentLineStyle] + '・' +
      LINE_ARROW_LABELS[currentLineArrow];
    lineToolButton.title = '線を引く（現在: ' + lineLabel +
      '。ドラッグで引きます。連続して引けます）';
    lineToolButton.setAttribute('aria-label',
      '線を引く（現在: ' + lineLabel + '）');
    lineToolStyleSelect.value = currentLineStyle;
    lineToolArrowSelect.value = currentLineArrow;
  }
  function setToolMenuOpen(menu, button, open) {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function closeToolMenus() {
    setToolMenuOpen(symbolToolMenu, symbolToolMenuButton, false);
    setToolMenuOpen(lineToolMenu, lineToolMenuButton, false);
  }
  for (const kind of window.MPShapes.SYMBOLS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'option-button symbol-choice';
    button.dataset.symbol = kind.id;
    button.title = kind.label + 'を配置します';
    button.setAttribute('aria-label', kind.label + 'を配置する');
    button.innerHTML = symbolSvg(kind);
    button.addEventListener('click', () => {
      currentSymbol = kind.id;
      renderToolPresets();
      closeToolMenus();
      setTool('symbol');
      selectedId = null;
      inspectedOtherId = null;
      updateSelectionUi();
      draw();
    });
    symbolToolMenu.appendChild(button);
  }
  symbolToolMenuButton.addEventListener('click', () => {
    const open = symbolToolMenu.hidden;
    closeToolMenus();
    setToolMenuOpen(symbolToolMenu, symbolToolMenuButton, open);
  });
  lineToolMenuButton.addEventListener('click', () => {
    const open = lineToolMenu.hidden;
    closeToolMenus();
    setToolMenuOpen(lineToolMenu, lineToolMenuButton, open);
  });
  lineToolStyleSelect.addEventListener('change', () => {
    currentLineStyle = lineToolStyleSelect.value;
    renderToolPresets();
    setTool('line');
  });
  lineToolArrowSelect.addEventListener('change', () => {
    currentLineArrow = lineToolArrowSelect.value;
    renderToolPresets();
    setTool('line');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.tool-split')) closeToolMenus();
  });
  renderToolPresets();
  for (const kind of window.MPShapes.SYMBOLS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'option-button symbol-choice';
    button.dataset.symbol = kind.id;
    button.title = kind.label + 'に切り替えます';
    button.setAttribute('aria-label', kind.label + 'に切り替える');
    button.innerHTML = symbolSvg(kind);
    button.addEventListener('click', () => {
      currentSymbol = kind.id;
      renderToolPresets();
      setSymbolPaletteOpen(false);
      updateSelectedAnnotation({ symbol: kind.id });
    });
    symbolPalette.appendChild(button);
  }
  symbolPickerButton.addEventListener('click', () => {
    setSymbolPaletteOpen(symbolPalette.hidden);
  });
  document.addEventListener('click', (e) => {
    if (!symbolPalette.hidden &&
        !symbolOptions.contains(e.target)) {
      setSymbolPaletteOpen(false);
    }
  });
  lineStyleSelect.addEventListener('change', () => {
    currentLineStyle = lineStyleSelect.value;
    renderToolPresets();
    updateSelectedAnnotation({ lineStyle: currentLineStyle });
  });
  lineArrowSelect.addEventListener('change', () => {
    currentLineArrow = lineArrowSelect.value;
    renderToolPresets();
    updateSelectedAnnotation({ arrow: currentLineArrow });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' &&
        (!symbolToolMenu.hidden || !lineToolMenu.hidden)) {
      closeToolMenus();
      return;
    }
    if (e.key === 'Escape' && !symbolPalette.hidden) {
      setSymbolPaletteOpen(false);
      return;
    }
    if (e.key === 'Escape' && document.activeElement !== stickyEditor &&
        !/SELECT/.test(document.activeElement &&
          document.activeElement.tagName || '') &&
        (selectedId || inspectedOtherId)) {
      selectedId = null;
      inspectedOtherId = null;
      updateSelectionUi();
      draw();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') &&
        document.activeElement !== nameInput &&
        document.activeElement !== stickyEditor &&
        !/SELECT|INPUT/.test(document.activeElement &&
          document.activeElement.tagName || '')) {
      deleteSelected();
    }
  });

  // --- sticky note text editing -----------------------------------------
  function positionStickyEditor(obj) {
    // The editor overlays only the sticky body, at exactly the
    // sticky's size. It used to cover the whole sticky with a
    // minimum 140x90 box, its own border, background and shadow,
    // so the canvas sticky peeked out behind it and the pair
    // looked like two overlapping stickies (2026-12-26).
    const { w, h } = stageSize();
    const rect = toPx(obj);
    const headerH = window.MPShapes.stickyHeaderH(rect);
    stickyEditor.style.left = rect.x + 'px';
    stickyEditor.style.top = (rect.y + headerH) + 'px';
    stickyEditor.style.width = rect.w + 'px';
    stickyEditor.style.height = Math.max(0, rect.h - headerH) + 'px';
    stickyEditor.style.fontSize =
      Math.max(11, Math.min(16, rect.w / 13)) + 'px';
  }

  function openStickyEditor(obj) {
    if (!obj || obj.type !== 'sticky' || obj.ownerId !== identity.ownerId) return;
    editingStickyId = obj.id;
    positionStickyEditor(obj);
    stickyEditor.value = obj.text || '';
    stickyEditor.hidden = false;
    draw();
    stickyEditor.focus();
    stickyEditor.setSelectionRange(stickyEditor.value.length, stickyEditor.value.length);
  }

  function closeStickyEditor(save) {
    if (editingStickyId == null) return;
    const obj = objects.get(editingStickyId);
    editingStickyId = null;
    stickyEditor.hidden = true;
    if (obj && save && canAnnotate()) {
      obj.text = stickyEditor.value;
      send({ type: 'object-upsert', object: obj });
    }
    // Editing done: move to the select tool so the handles that
    // remain on the sticky can be cleared by clicking empty space
    // (with the sticky tool still active, an empty click would
    // create another sticky and the selection looked stuck).
    if (obj && selectedId === obj.id) setTool('select');
    updateSelectionUi();
    draw();
  }

  stickyEditor.addEventListener('blur', () => closeStickyEditor(true));
  stickyEditor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      closeStickyEditor(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeStickyEditor(false);
    }
    e.stopPropagation();
  });

  canvas.addEventListener('dblclick', (e) => {
    if (!canAnnotate()) return;
    const hit = hitTest(relPos(e));
    if (hit && hit.type === 'sticky') openStickyEditor(hit);
  });

  // --- pointer interaction ----------------------------------------------
  let drag = null; // {kind, id?, startX, startY, orig}
  const activePointers = new Map(); // pointerId -> {x, y}
  let pinch = null; // {distance, zoom}
  let spaceDown = false;
  let pointerBatch = [];
  let pointerSendTimer = null;
  let dragSendTimer = null;
  let dragLastSentAt = 0;

  // Send move/resize geometry while dragging (throttled, trailing),
  // not only on release: the host screenshot subtracts the
  // annotation at the host's known position, so a position frozen
  // at the drag start exposes the subtraction fill -- the
  // owner-name label afterimage at 300% zoom (2026-12-26).
  function scheduleDragSend(obj) {
    const now = Date.now();
    if (window.MPShapes.dragSendDue(dragLastSentAt, now)) {
      dragLastSentAt = now;
      send({ type: 'object-upsert', object: obj });
      return;
    }
    if (dragSendTimer != null) return;
    dragSendTimer = setTimeout(() => {
      dragSendTimer = null;
      if (!drag || (drag.kind !== 'move' && drag.kind !== 'resize')) return;
      const current = objects.get(drag.id);
      if (!current) return;
      dragLastSentAt = Date.now();
      send({ type: 'object-upsert', object: current });
    }, window.MPShapes.DRAG_SEND_INTERVAL_MS - (now - dragLastSentAt));
  }

  function relPos(e) {
    const r = stage.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  }

  function hitTest(pos) {
    const list = Array.from(objects.values())
      .filter((obj) => obj.pageId === viewingPageId)
      .reverse();
    const { w, h } = stageSize();
    for (const obj of list) {
      if (obj.type === 'line') {
        const p = window.MPShapes.lineEndpoints(obj,
          { x: obj.x * w, y: obj.y * h, w: obj.w * w, h: obj.h * h });
        const px = pos.x * w; const py = pos.y * h;
        const dx = p.x2 - p.x1; const dy = p.y2 - p.y1;
        const len2 = dx * dx + dy * dy || 1;
        const t = Math.min(1, Math.max(0,
          ((px - p.x1) * dx + (py - p.y1) * dy) / len2));
        if (Math.hypot(px - (p.x1 + t * dx),
            py - (p.y1 + t * dy)) <= 12) return obj;
        continue;
      }
      if (pos.x >= obj.x && pos.x <= obj.x + obj.w &&
          pos.y >= obj.y && pos.y <= obj.y + obj.h) {
        return obj;
      }
    }
    return null;
  }

  // Four corner handles, drawn at a constant 14 CSS px. The hit
  // tolerance is in screen pixels too, so handles stay grabbable at
  // 100%-300% zoom. Returns 'nw' | 'ne' | 'sw' | 'se' | null.
  function resizeHandleAt(obj, pos) {
    const { w, h } = stageSize();
    if (obj.type === 'line') {
      const p = window.MPShapes.lineEndpoints(obj,
        { x: obj.x * w, y: obj.y * h, w: obj.w * w, h: obj.h * h });
      for (const [name, cx, cy] of
        [['p1', p.x1, p.y1], ['p2', p.x2, p.y2]]) {
        if (Math.abs(pos.x * w - cx) <= 14 &&
            Math.abs(pos.y * h - cy) <= 14) return name;
      }
      return null;
    }
    const corners = [
      ['nw', obj.x, obj.y],
      ['ne', obj.x + obj.w, obj.y],
      ['sw', obj.x, obj.y + obj.h],
      ['se', obj.x + obj.w, obj.y + obj.h],
    ];
    for (const [name, cx, cy] of corners) {
      if (Math.abs(pos.x - cx) * w <= 14 &&
          Math.abs(pos.y - cy) * h <= 14) {
        return name;
      }
    }
    return null;
  }

  function selectionCursor(pos) {
    if (tool !== 'select' || !canAnnotate()) return '';
    const selected = selectedId && objects.get(selectedId);
    if (selected && selected.ownerId === identity.ownerId) {
      const handle = resizeHandleAt(selected, pos);
      if (handle === 'p1' || handle === 'p2') return 'move';
      if (handle === 'nw' || handle === 'se') return 'nwse-resize';
      if (handle === 'ne' || handle === 'sw') return 'nesw-resize';
    }
    const hit = hitTest(pos);
    if (!hit) return 'default';
    return hit.ownerId === identity.ownerId ? 'move' : 'not-allowed';
  }

  function flushPointer(ended) {
    if (pointerBatch.length === 0 && !ended) return;
    send({
      type: 'pointer',
      pageId: viewingPageId,
      ownerId: identity.ownerId,
      ownerName: identity.name,
      color: identity.color,
      points: pointerBatch,
      ended: !!ended,
    });
    pointerBatch = [];
  }

  function endLocalPointer() {
    if (pointerSendTimer != null) {
      clearTimeout(pointerSendTimer);
      pointerSendTimer = null;
    }
    pointerEndedAt = Date.now();
    flushPointer(true);
    if (rafId == null) rafId = requestAnimationFrame(animatePointer);
  }

  canvas.addEventListener('contextmenu', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.repeat &&
        !/INPUT|TEXTAREA|BUTTON|SELECT/.test(
          document.activeElement && document.activeElement.tagName || '')) {
      spaceDown = true;
      canvas.style.cursor = 'grab';
      e.preventDefault();
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false;
      canvas.style.cursor = '';
    }
  });

  // Clicking the dark area outside the host image clears the
  // selection: that is where people naturally click to deselect,
  // without first switching to the select tool
  // (real device 2026-12-23).
  // The wrap has rounded corners, so a click in the very corner
  // lands on the shell behind it; both count as the dark area.
  stageShell.addEventListener('pointerdown', (e) => {
    if (e.target !== stageWrap && e.target !== stageShell) return;
    if (selectedId || inspectedOtherId) {
      selectedId = null;
      inspectedOtherId = null;
      updateSelectionUi();
      draw();
    }
  });

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) {
      // Second finger: abandon any annotation drag and pinch-zoom.
      if (drag && drag.kind === 'create') objects.delete(drag.id);
      if (drag && drag.kind === 'pointer') endLocalPointer();
      const [a, b] = Array.from(activePointers.values());
      pinch = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        zoom,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
      };
      drag = { kind: 'pinch' };
      draw();
      return;
    }
    if (e.button === 1 || e.altKey || spaceDown) {
      drag = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startScrollLeft: stageWrap.scrollLeft,
        startScrollTop: stageWrap.scrollTop,
      };
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }
    if (!canAnnotate()) {
      // Selection is an editing state: when annotation becomes
      // impossible (host looking elsewhere, comments off, meeting
      // ended) the handles must not stay on screen with no way to
      // clear them -- the tool buttons are disabled then too
      // (real device 2026-12-23: sticky handles stuck).
      if (selectedId || inspectedOtherId) {
        selectedId = null;
        inspectedOtherId = null;
        updateSelectionUi();
        draw();
      }
      return;
    }
    const pos = relPos(e);
    if (tool === 'pointer') {
      drag = { kind: 'pointer' };
      pointerPoints = [];
      pointerEndedAt = null;
      const point = { x: pos.x, y: pos.y, t: Date.now() };
      pointerPoints.push(point);
      pointerBatch.push(point);
      flushPointer();
      if (rafId == null) rafId = requestAnimationFrame(animatePointer);
    } else if (tool === 'select') {
      const selected = selectedId && objects.get(selectedId);
      const handle = selected && selected.ownerId === identity.ownerId
        ? resizeHandleAt(selected, pos) : null;
      const hit = handle ? selected : hitTest(pos);
      if (hit && hit.ownerId === identity.ownerId) {
        selectedId = hit.id;
        inspectedOtherId = null;
        colorInput.value = hit.color;
        currentColor = hit.color;
        drag = {
          kind: handle ? 'resize' : 'move',
          handle,
          id: hit.id,
          startX: pos.x,
          startY: pos.y,
          orig: { ...hit },
        };
        canvas.style.cursor = handle
          ? selectionCursor(pos) : 'move';
      } else if (hit) {
        // Someone else's annotation: show whose it is and that it
        // cannot be moved, resized, or deleted here.
        selectedId = null;
        inspectedOtherId = hit.id;
        drag = null;
        canvas.style.cursor = 'not-allowed';
      } else {
        selectedId = null;
        inspectedOtherId = null;
        drag = null;
        canvas.style.cursor = 'default';
      }
      updateSelectionUi();
      draw();
    } else {
      // Shape creation by drag; symbols also accept a simple click.
      const page = viewingPage();
      const obj = {
        id: 'o-' + (window.crypto && crypto.randomUUID
          ? crypto.randomUUID()
          : Math.random().toString(36).slice(2) +
            Math.random().toString(36).slice(2)),
        pageId: viewingPageId,
        pageUrl: page ? page.url : '',
        pageTitle: page ? page.title : '',
        ownerId: identity.ownerId,
        ownerName: identity.name,
        createdAt: Date.now(),
        type: tool,
        x: pos.x,
        y: pos.y,
        w: 0.001,
        h: 0.001,
        color: currentColor,
        text: tool === 'sticky' ? '' : undefined,
        symbol: tool === 'symbol' ? currentSymbol : undefined,
        lineStyle: tool === 'line' ? currentLineStyle : undefined,
        arrow: tool === 'line' ? currentLineArrow : undefined,
        fx1: tool === 'line' ? 0 : undefined,
        fy1: tool === 'line' ? 0 : undefined,
        fx2: tool === 'line' ? 1 : undefined,
        fy2: tool === 'line' ? 1 : undefined,
      };
      objects.set(obj.id, obj);
      drag = { kind: 'create', id: obj.id, startX: pos.x, startY: pos.y };
      draw();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (!drag) {
      if (tool === 'select' && canAnnotate()) {
        canvas.style.cursor = selectionCursor(relPos(e));
      }
      return;
    }
    if (drag.kind === 'pinch' && pinch && activePointers.size >= 2) {
      const [a, b] = Array.from(activePointers.values());
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      if (pinch.distance > 0 && distance > 0) {
        setZoom(pinch.zoom * distance / pinch.distance,
          { x: midX, y: midY });
      }
      stageWrap.scrollLeft -= midX - pinch.midX;
      stageWrap.scrollTop -= midY - pinch.midY;
      pinch.midX = midX;
      pinch.midY = midY;
      return;
    }
    if (drag.kind === 'pan') {
      stageWrap.scrollLeft =
        drag.startScrollLeft - (e.clientX - drag.startClientX);
      stageWrap.scrollTop =
        drag.startScrollTop - (e.clientY - drag.startClientY);
      return;
    }
    const pos = relPos(e);
    if (drag.kind === 'pointer') {
      const point = { x: pos.x, y: pos.y, t: Date.now() };
      pointerPoints.push(point);
      pointerPoints = window.MPShapes.trimPointerPoints(pointerPoints);
      pointerBatch.push(point);
      if (pointerSendTimer == null) {
        pointerSendTimer = setTimeout(() => {
          pointerSendTimer = null;
          flushPointer();
        }, 50);
      }
      if (rafId == null) rafId = requestAnimationFrame(animatePointer);
      draw();
    } else if (drag.kind === 'create') {
      const obj = objects.get(drag.id);
      if (!obj) return;
      if (obj.type === 'symbol') {
        const { w, h } = stageSize();
        const sidePx = Math.max(Math.abs(pos.x - drag.startX) * w,
          Math.abs(pos.y - drag.startY) * h);
        const size = window.MPShapes.symbolSize(sidePx, w, h);
        obj.x = pos.x >= drag.startX ? drag.startX : drag.startX - size.w;
        obj.y = pos.y >= drag.startY ? drag.startY : drag.startY - size.h;
        obj.w = size.w;
        obj.h = size.h;
      } else if (obj.type === 'line') {
        obj.x = Math.min(drag.startX, pos.x);
        obj.y = Math.min(drag.startY, pos.y);
        obj.w = Math.max(0.001, Math.abs(pos.x - drag.startX));
        obj.h = Math.max(0.001, Math.abs(pos.y - drag.startY));
        obj.fx1 = drag.startX <= pos.x ? 0 : 1;
        obj.fy1 = drag.startY <= pos.y ? 0 : 1;
        obj.fx2 = 1 - obj.fx1;
        obj.fy2 = 1 - obj.fy1;
      } else {
        obj.x = Math.min(drag.startX, pos.x);
        obj.y = Math.min(drag.startY, pos.y);
        obj.w = Math.abs(pos.x - drag.startX);
        obj.h = Math.abs(pos.y - drag.startY);
      }
      draw();
    } else if (drag.kind === 'move') {
      const obj = objects.get(drag.id);
      if (!obj) return;
      obj.x = Math.min(1 - obj.w, Math.max(0,
        drag.orig.x + (pos.x - drag.startX)));
      obj.y = Math.min(1 - obj.h, Math.max(0,
        drag.orig.y + (pos.y - drag.startY)));
      draw();
      scheduleDragSend(obj);
    } else if (drag.kind === 'resize') {
      const obj = objects.get(drag.id);
      if (!obj) return;
      if (obj.type === 'line' &&
          (drag.handle === 'p1' || drag.handle === 'p2')) {
        const o = drag.orig;
        const fixed = drag.handle === 'p1'
          ? { x: o.x + (o.fx2 || 0) * o.w, y: o.y + (o.fy2 || 0) * o.h }
          : { x: o.x + (o.fx1 || 0) * o.w, y: o.y + (o.fy1 || 0) * o.h };
        const moved = {
          x: Math.min(1, Math.max(0, pos.x)),
          y: Math.min(1, Math.max(0, pos.y)),
        };
        const a = drag.handle === 'p1' ? moved : fixed;
        const b = drag.handle === 'p1' ? fixed : moved;
        obj.x = Math.min(a.x, b.x);
        obj.y = Math.min(a.y, b.y);
        obj.w = Math.max(0.001, Math.abs(b.x - a.x));
        obj.h = Math.max(0.001, Math.abs(b.y - a.y));
        obj.fx1 = a.x <= b.x ? 0 : 1;
        obj.fy1 = a.y <= b.y ? 0 : 1;
        obj.fx2 = 1 - obj.fx1;
        obj.fy2 = 1 - obj.fy1;
        draw();
        scheduleDragSend(obj);
        return;
      }
      if (obj.type === 'symbol') {
        const { w, h } = stageSize();
        const o = drag.orig;
        const anchorX = drag.handle.includes('w') ? o.x + o.w : o.x;
        const anchorY = drag.handle.includes('n') ? o.y + o.h : o.y;
        const sidePx = Math.max(24,
          Math.abs(pos.x - anchorX) * w,
          Math.abs(pos.y - anchorY) * h);
        const size = window.MPShapes.symbolSize(sidePx, w, h);
        obj.w = size.w;
        obj.h = size.h;
        obj.x = Math.min(1 - obj.w, Math.max(0,
          drag.handle.includes('w') ? anchorX - obj.w : anchorX));
        obj.y = Math.min(1 - obj.h, Math.max(0,
          drag.handle.includes('n') ? anchorY - obj.h : anchorY));
        draw();
        scheduleDragSend(obj);
        return;
      }
      // The opposite corner stays anchored. Minimum size is in
      // screen pixels (sticky notes keep room for their header), so
      // an annotation cannot be shrunk past grabbable at any zoom.
      const { w, h } = stageSize();
      const minW = (obj.type === 'sticky' ? 90 : 24) / Math.max(1, w);
      const minH = (obj.type === 'sticky' ? 64 : 24) / Math.max(1, h);
      const left = drag.orig.x;
      const top = drag.orig.y;
      const right = drag.orig.x + drag.orig.w;
      const bottom = drag.orig.y + drag.orig.h;
      let x1 = left;
      let y1 = top;
      let x2 = right;
      let y2 = bottom;
      if (drag.handle.includes('w')) x1 = Math.min(pos.x, right - minW);
      if (drag.handle.includes('e')) x2 = Math.max(pos.x, left + minW);
      if (drag.handle.includes('n')) y1 = Math.min(pos.y, bottom - minH);
      if (drag.handle.includes('s')) y2 = Math.max(pos.y, top + minH);
      obj.x = Math.max(0, x1);
      obj.y = Math.max(0, y1);
      obj.w = Math.min(1, x2) - obj.x;
      obj.h = Math.min(1, y2) - obj.y;
      draw();
      scheduleDragSend(obj);
    }
  });

  function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (drag && drag.kind === 'pinch') {
      if (activePointers.size < 2) pinch = null;
      // Keep swallowing the remaining finger until it lifts, so it
      // does not turn into an annotation drag.
      if (activePointers.size === 0) drag = null;
      return true;
    }
    if (drag && drag.kind === 'pan') {
      drag = null;
      canvas.style.cursor = spaceDown ? 'grab' : '';
      return true;
    }
    return false;
  }

  canvas.addEventListener('pointercancel', (e) => {
    if (dragSendTimer != null) {
      clearTimeout(dragSendTimer);
      dragSendTimer = null;
    }
    if (!endPointer(e) && drag) {
      if (drag.kind === 'pointer') endLocalPointer();
      if (drag.kind === 'create') objects.delete(drag.id);
      if (drag.kind === 'move' || drag.kind === 'resize') {
        // Live drag sends may have moved the host copy already;
        // send the final geometry so both sides agree.
        const obj = objects.get(drag.id);
        if (obj) send({ type: 'object-upsert', object: obj });
      }
      drag = null;
      draw();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (dragSendTimer != null) {
      clearTimeout(dragSendTimer);
      dragSendTimer = null;
    }
    if (endPointer(e)) return;
    if (!drag) return;
    if (drag.kind === 'pointer') {
      endLocalPointer();
    } else if (drag.kind === 'create') {
      const obj = objects.get(drag.id);
      const endPos = relPos(e);
      const stage = stageSize();
      if (obj && !window.MPShapes.meetsMinDrag(obj.type,
          (endPos.x - drag.startX) * stage.w,
          (endPos.y - drag.startY) * stage.h)) {
        // A click (or near-click) with a drag tool places nothing:
        // rect/ellipse/marker/line need a deliberate range.
        objects.delete(drag.id);
      } else if (obj) {
        if (obj.w < 0.01 && obj.h < 0.01) {
          // Simple click: default size centered on the click.
          const size = obj.type === 'marker' ? { w: 0.18, h: 0.035 }
            : obj.type === 'sticky' ? { w: 0.22, h: 0.2 }
            : obj.type === 'symbol'
              ? window.MPShapes.symbolSize(56, stage.w, stage.h)
              : { w: 0.055, h: 0.09 };
          obj.x = obj.type === 'sticky'
            ? Math.min(drag.startX, 1 - size.w)
            : Math.max(0, drag.startX - size.w / 2);
          obj.y = obj.type === 'sticky'
            ? Math.min(drag.startY, 1 - size.h)
            : Math.max(0, drag.startY - size.h / 2);
          obj.w = size.w;
          obj.h = size.h;
        }
        if (obj.type === 'sticky') {
          obj.w = Math.max(obj.w, 0.12);
          obj.h = Math.max(obj.h, 0.1);
        }
        send({ type: 'object-upsert', object: obj });
        if (obj.type === 'sticky') {
          selectedId = obj.id;
          inspectedOtherId = null;
          updateSelectionUi();
          openStickyEditor(obj);
        } else if (obj.type === 'symbol' || obj.type === 'line') {
          // Stay on the placing tool so the same preset can be
          // placed repeatedly; the placed annotation stays
          // selected, so its options (symbol/line switch) show.
          selectedId = obj.id;
          inspectedOtherId = null;
          updateSelectionUi();
        }
      }
    } else if (drag.kind === 'move' || drag.kind === 'resize') {
      const obj = objects.get(drag.id);
      if (obj) send({ type: 'object-upsert', object: obj });
    }
    drag = null;
    draw();
  });

  // --- agent request ------------------------------------------------------
  // Builds the text to paste into a chat with an agent. The agent joins as
  // "<participant name>のエージェント" so everyone can tell whose agent it is.
  // The agent joins with the current 6-digit join code (Pusher route), so
  // the text carries the code the host currently has open; if acceptance
  // is closed or the code is unknown here, it says to ask the host.
  function currentJoinCode() {
    if (joinAcceptance.open && joinAcceptance.code &&
        (!joinAcceptance.expiresAt || joinAcceptance.expiresAt > Date.now())) {
      return joinAcceptance.code;
    }
    return joinedCode;
  }

  function buildAgentRequestText() {
    const name = nameInput.value.trim() || identity.name;
    const page = viewingPage();
    const code = currentJoinCode();
    return [
      'Ghost-Bandスキルを使って、次のセッションに参加してください。',
      '招待コード: ' + (code ||
        '（ホストに現在の招待コードを確認してください）'),
      '表示名: ' + name + 'のエージェント',
      '対象ページ: ' + (page ? page.title : '（未共有）'),
      '対象URL: ' + (page ? page.url : ''),
      'ページID: ' + (page ? page.pageId : ''),
      '注釈は対象ページに置いてください。' +
        '依頼の間にホストが別のタブへ切り替えても、元のページに置かれます。',
      '依頼: ',
    ].join('\n');
  }

  const copyToast = document.getElementById('copy-toast');
  let copyToastTimer = null;
  function showCopyToast(message) {
    copyToast.textContent = message;
    copyToast.hidden = false;
    if (copyToastTimer != null) clearTimeout(copyToastTimer);
    copyToastTimer = setTimeout(() => { copyToast.hidden = true; }, 4000);
  }

  agentRequestButton.addEventListener('click', async () => {
    const text = buildAgentRequestText();
    const ok = await window.MPShapes.copyText(text);
    showCopyToast(ok
      ? 'コピーしました。エージェントとのチャットに貼り付けて、「依頼: 」の後に依頼文を書いてください。'
      : 'コピーできませんでした。ブラウザのクリップボード許可を確認してください。');
  });

  // Exposed for automated checks.
  window.MPParticipant = {
    buildAgentRequestText,
    buildExportArchive,
    // For automated checks: deliver a host message as if it arrived
    // over the transport (out-of-order arrival checks).
    _handleMessage: handleMessage,
    getState: () => ({
      sharing,
      sessionWaiting,
      sessionStatus,
      sessionBannerHidden: sessionBanner.hidden,
      sessionBannerTitle: sessionBannerTitle.textContent,
      sessionBannerDetail: sessionBannerDetail.textContent,
      annotationsBannerHidden: annotationsBanner.hidden,
      annotationsBannerText: annotationsBanner.textContent,
      statusText: statusText.textContent,
      followMode,
      currentPageId,
      effectiveHostPageId: effectiveHostPageId(),
      hostDisplayStatus,
      viewingPageId,
      pages: Array.from(pages.values()),
      objects: Array.from(objects.values()),
      screenshotPageIds: Array.from(screenshots.keys()),
      objectGeneration,
      remotePointerTrails: remotePointerTrails.map((trail) => ({
        ownerId: trail.ownerId, pageId: trail.pageId,
        color: trail.color, points: trail.points.length,
      })),
      canAnnotate: canAnnotate(),
      connectStatus: connectStatus.textContent,
      pusherJoinStatus: pusherJoinStatus.textContent,
      pusherDiagnostic: pusherDiagnostic && !pusherDiagnostic.hidden
        ? pusherDiagnostic.textContent : '',
      joinedVia,
      joinedCode,
      joinAcceptance,
      participants,
      rosterText: rosterList.textContent,
      presenceNoticeText: presenceNotice.hidden
        ? '' : presenceNotice.textContent,
      presenceEvents: lastPresenceEvents,
      viewingState,
      ownViewing,
      zoom,
      zoomLabel: Math.round(zoom * 100) + '%',
      zoomOutDisabled: zoomOutButton.disabled,
      zoomInDisabled: zoomInButton.disabled,
      screenshotBaseSize: screenshotBaseSize(),
      lastFrameSeq,
      stageSize: stageSize(),
      stageScroll: {
        left: stageWrap.scrollLeft, top: stageWrap.scrollTop,
        clientWidth: stageWrap.clientWidth,
        clientHeight: stageWrap.clientHeight,
        scrollWidth: stageWrap.scrollWidth,
        scrollHeight: stageWrap.scrollHeight,
      },
      showViewers,
      viewerPanelHidden: viewerPanel.hidden,
      viewerChips: Array.from(
        viewerChips.querySelectorAll('.mp-viewer-chip')).map((el) => ({
          ownerId: el.dataset.ownerId, name: el.dataset.name,
          elsewhere: !!el.dataset.elsewhere,
        })),
      identity: { ...identity },
      nameEntryMode,
      nameConfirmed,
      nameGateHidden: nameGate.hidden,
      nameGateValue: nameGateInput.value,
      nameGateButtonDisabled: nameGateButton.disabled,
      identityAssignmentKnown,
      assignedDefaultName,
      selectedId,
      receivedFrames,
      lastScreenshotRectIds,
      lastFrameAt,
      lastFrameSeq,
      tool,
      inspectedOtherId,
      selectionStatus: selectionStatus.textContent,
      deleteDisabled: deleteButton.disabled,
      deleteTitle: deleteButton.title,
      requestCode: requestCodeOutput.value,
      rtcConnected: !!(dataChannel && dataChannel.readyState === 'open'),
    }),
    joinWithApprovalCode,
    joinWithPusherCode,
    setZoom,
  };

  // --- session export ---------------------------------------------------
  function timestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }

  // Archive-shaped snapshot of what this participant can see, so
  // the record HTML / Markdown builders in archive.js are shared
  // with the host. The resume archive itself stays host-side;
  // participants get purpose-based exports only (PDF / PNG /
  // Markdown), not the JSON archive.
  function buildExportArchive() {
    const pageList = Array.from(pages.values()).map((page) => ({
      pageId: page.pageId,
      url: page.url || '',
      canonicalUrl: page.url || '',
      title: page.title || '',
      screenshot: screenshots.get(page.pageId) || null,
    }));
    const known = new Set(pageList.map((page) => page.pageId));
    for (const obj of objects.values()) {
      if (!known.has(obj.pageId)) {
        known.add(obj.pageId);
        pageList.push({
          pageId: obj.pageId,
          url: obj.pageUrl || '',
          canonicalUrl: obj.pageUrl || '',
          title: obj.pageTitle || '',
          screenshot: screenshots.get(obj.pageId) || null,
        });
      }
    }
    return {
      format: window.MPArchive.FORMAT,
      version: window.MPArchive.VERSION,
      startedAt: sessionStartedAt,
      endedAt: Date.now(),
      pages: pageList,
      annotations: Array.from(objects.values())
        .map((obj) => window.MPArchive.archiveAnnotation(obj)),
      participants: participants.map((person) => ({
        ownerId: person.ownerId, name: person.name,
        color: person.color, kind: person.kind || 'human',
        method: person.method || '', events: person.events || [],
      })),
    };
  }

  document.getElementById('export-pdf-button')
    .addEventListener('click', () => {
      const archive = buildExportArchive();
      const html = window.MPArchive.buildRecordHtml(archive,
        { autoPrint: true });
      const url = URL.createObjectURL(
        new Blob([html], { type: 'text/html' }));
      const win = window.open(url, '_blank');
      if (!win) {
        // Popup blocked: fall back to downloading the record HTML,
        // which prints to PDF the same way once opened.
        window.MPArchive.downloadBlob(new Blob([html], { type: 'text/html' }),
          window.MPArchive.archiveFilename(archive, 'html'));
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });

  document.getElementById('export-markdown-button')
    .addEventListener('click', () => {
      const archive = buildExportArchive();
      window.MPArchive.downloadBlob(
        new Blob([window.MPArchive.buildMarkdown(archive)],
          { type: 'text/markdown' }),
        window.MPArchive.archiveFilename(archive, 'md'));
    });

  document.getElementById('export-png-button').addEventListener('click', () => {
    const w = img.naturalWidth || 1280;
    const h = img.naturalHeight || 800;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const octx = out.getContext('2d');
    octx.fillStyle = '#102027';
    octx.fillRect(0, 0, w, h);
    if (img.classList.contains('loaded')) octx.drawImage(img, 0, 0, w, h);
    const visible = Array.from(objects.values())
      .filter((obj) => obj.pageId === viewingPageId);
    const bearers = window.MPShapes.labelBearerIds(visible);
    for (const obj of visible) {
      window.MPShapes.drawObject(octx, obj, {
        x: obj.x * w, y: obj.y * h, w: obj.w * w, h: obj.h * h,
      }, { label: bearers.has(obj.id), canvasW: w });
    }
    out.toBlob((blob) => {
      if (blob) window.MPArchive.downloadBlob(blob, 'ghost-band-' + timestamp() + '.png');
    }, 'image/png');
  });

  connect(true);
  layoutStage();

  // Invite link: ?meeting=...&code=123456 fills the boxes and
  // starts the join, so the participant only clicks the link. A
  // code alone in the URL does not auto-join (hand-typed entry is
  // the route for a bare code). The name gate still appears
  // before the shared screen. The code lives 10 minutes, so a
  // link left in chat history is useless after that.
  (function joinFromQueryCode() {
    let code = '';
    try {
      const params = new URLSearchParams(location.search);
      code = params.get('code') || '';
      inviteMeetingId = params.get('meeting') || null;
    } catch (e) { /* no query */ }
    code = code.replace(/\D/g, '');
    if (!code) return;
    connectPanel.open = true;
    if (code.length !== 6) {
      showJoinCodeHint(
        '招待リンクの招待コードが6桁ではありません。' +
        'ホストに新しい招待リンクをもらうか、招待コードを手で入力してください。');
      return;
    }
    if (!inviteMeetingId) {
      // Bare ?code= no longer auto-joins: fill the boxes and let
      // the participant press 参加する (or retype), same as a
      // hand-delivered code.
      code.split('').forEach((digit, i) => {
        if (joinCodeInputs[i]) joinCodeInputs[i].value = digit;
      });
      lastAutoJoinCode = code;
      pusherJoinStatus.textContent =
        '招待コードが入っています。「参加する」を押してください。';
      return;
    }
    fillJoinCodeBoxes(code);
    pusherJoinStatus.textContent = pusherConfigComplete
      ? '招待リンクの招待コードで接続しています…'
      : window.MPPusherSignaling.CONFIG_INCOMPLETE_MESSAGE;
  })();
})();
