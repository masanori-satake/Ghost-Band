// Ghost-Band Prototype - background service worker.
// Relays between host tabs (content scripts) and participant pages.
// The host can share several tabs and switch between them while presenting.
// Annotations are kept per page (tab + URL), so switching away and back
// restores them. Only pages the host explicitly shared (button,
// Alt+Shift+M, context menu, popup, host-page list) ever become shared
// pages: navigating inside a shared tab (Loop's page list) to another
// page does not add that page, and its title/screen are never sent. Remote participants join over WebRTC data channels held by
// the host page (src/host/host.html); here they are relayed like local participants.
'use strict';

// Participant color assignment rules (palette, overflow colors).
importScripts('../lib/participant-identity.js');
// Host display judgement (which shared page is being presented).
importScripts('../lib/host-display.js');
// Shared shape constants, incl. the subtraction alpha rules.
importScripts('../lib/shapes.js');
// Save-file (archive) conversion and validation, shared with the
// host / participant pages.
importScripts('../lib/archive.js');
// Agent participation rules (setting default, page-info caps).
importScripts('../lib/agent-protocol.js');
// Serialized context-menu creation (duplicate-id guard).
importScripts('../lib/context-menu.js');
// Invite-code duration setting rules (5/10/30/60 minutes).
importScripts('../lib/invite-code.js');

const state = {
  sharing: false,
  // A session outlives sharing: stopping every tab keeps the
  // session, its invite code and participant connections alive
  // (phase 'waiting'); only ending the session disconnects
  // participants and invalidates the code (host decision
  // 2026-12-26).
  sessionActive: false,
  // True only after the host actually started a session (invite
  // code issued). Sharing alone does not set it: in the
  // sharing-only state there is no session to end, so the
  // end-session buttons stay disabled (real device 2026-12-27).
  sessionStarted: false,
  // Incremented every time sharing starts after an end. Participants
  // carry the epoch they joined for; a connection from an ended
  // meeting can never silently become part of the next one.
  meetingEpoch: 0,
  // idle: never started, active: sharing, waiting: session alive
  // with no shared tab, ended: host ended the session.
  // Participants use this to tell a normal end from a lost connection.
  phase: 'idle',
  endedReason: null,
  paused: false,
  overlayVisible: true,
  currentPageId: null, // page the host is currently presenting
  // 'presenting' while an explicitly shared page is the active tab
  // of a non-minimized window (focus not required; see
  // host-display.js). 'unshared' while the focused
  // tab has shared pages but currently shows a page that was never
  // explicitly shared (Loop page list). Otherwise 'none': the host
  // may be looking at another tab/app, or every shared window may be
  // minimized, so no tab may carry the ホストが表示中 mark.
  hostDisplayStatus: 'none',
  // Pusher join acceptance as reported by the host page. The current
  // code is shared with connected participants so their agent-request
  // text can carry a code that is still valid for a late join.
  joinAcceptance: { open: false, code: null, expiresAt: null },
  // Split view is not supported: sharing a split tab is refused, and
  // if a shared tab becomes split, screenshots pause with this warning
  // so the partner pane can never leak to participants.
  captureWarning: null,
  // Capture pipeline counters, shown in diagnostics so a frozen
  // participant image can be split into "frames dropped here" vs
  // "frames sent but not displayed" from the host page alone.
  captureStats: {
    sent: 0, droppedMismatch: 0, repairedMismatch: 0,
    droppedSnapshotTimeout: 0, acceptedWithoutSnapshot: 0,
    lastMismatchRatio: 0, lastSentAt: null,
    // Why capture is currently not sending (null while sending):
    // 'not-presenting' | 'split' | 'mismatch' | 'snapshot-timeout'
    // | 'error'. Shown in diagnostics with the counters above.
    pausedReason: null, consecutiveDrops: 0, lastFrameSeq: 0,
    // Granular split of 'not-presenting' so a frozen participant
    // image can be told apart from the diagnostic alone:
    // 'window-unfocused' | 'window-minimized' | 'tab-not-active'
    // | 'unshared-page' | 'no-shared-tab' | null.
    notPresentingReason: null,
    // How long the last capture tick took, and how often a tick
    // had to be abandoned by the watchdog (a hung capture must
    // never freeze the participant image for good, 2026-12-23).
    lastCaptureMs: null, watchdogResets: 0,
    subtractTimeouts: 0,
    // Frames captured but not sent because image and annotation
    // rects were identical to the last sent frame (static page).
    skippedUnchanged: 0,
  },
  // Host setting for how the next participant confirms their name
  // before the host screen becomes visible: 'default' prefills the
  // auto-assigned (or saved) name so Enter is enough, 'blank' starts
  // empty and requires typing a name. Null until storage has loaded,
  // so a participant page can wait instead of guessing the mode.
  // agentParticipation: host setting 「エージェントの参加」.
  // Default on until release (host decision 2026-12-26); null
  // until storage has loaded, like nameEntryMode. Off refuses
  // agent joins and page-info hand-over; human participants are
  // unaffected. Persisted like nameEntryMode, so the choice
  // carries to the next meeting, and it can be flipped mid-
  // meeting from the host page.
  settings: {
    nameEntryMode: null, agentParticipation: null,
    // 「招待コードの持続期間」 in minutes (5/10/30/60, default
    // 5; host decision 2026-12-27). Null until storage loads.
    inviteCodeDurationMinutes: null,
    // 「共有を停止したタブの扱い」: 'keep' (default) leaves a
    // stopped tab visible to participants with its last image
    // and annotations; 'hide' removes it from the participant
    // list and screen when sharing stops. Annotations stay on
    // the host either way (host decision 2026-12-27). Null
    // until storage loads.
    stoppedTabVisibility: null,
  },
  // Session archive bookkeeping. startedAt is when sharing first
  // began in this worker's life (or an archive was resumed);
  // unsavedArchive is true while annotations exist that no saved
  // archive covers yet, so the host page can offer the save button
  // after sharing stops and warn before closing.
  sessionStartedAt: null,
  sessionEndedAt: null,
  unsavedArchive: false,
  // True when the meeting ended without the normal stop operation
  // (last shared tab/window closed, worker/extension restart), and
  // when the ended session came back from the session snapshot.
  // The leftover is a choice, never a trap: the host can resume it,
  // save it, discard it, or simply start the next meeting, which
  // always starts clean (host decision 2026-12-23).
  sessionInterrupted: false,
  restoredFromSnapshot: false,
  showResolved: true,
};

const SETTINGS_KEY = 'meetingPointerSettings';
let settingsLoadPromise = null;

function normalizeNameEntryMode(mode) {
  return MPIdentity.normalizeNameEntryMode(mode);
}

function loadSettings() {
  if (!settingsLoadPromise) {
    settingsLoadPromise = (async () => {
      try {
        const saved = await chrome.storage.local.get(SETTINGS_KEY);
        const settings = saved && saved[SETTINGS_KEY];
        state.settings.nameEntryMode = normalizeNameEntryMode(
          settings && settings.nameEntryMode);
        state.settings.agentParticipation =
          MPAgentProtocol.normalizeAgentParticipation(
            settings && settings.agentParticipation);
        state.settings.inviteCodeDurationMinutes =
          MPInviteCode.normalizeInviteCodeDurationMinutes(
            settings && settings.inviteCodeDurationMinutes);
        state.settings.stoppedTabVisibility =
          MPShapes.normalizeStoppedTabVisibility(
            settings && settings.stoppedTabVisibility);
      } catch (e) {
        state.settings.nameEntryMode = 'default';
        state.settings.agentParticipation = true;
        state.settings.inviteCodeDurationMinutes =
          MPInviteCode.DEFAULT_INVITE_CODE_DURATION_MINUTES;
        state.settings.stoppedTabVisibility = 'keep';
      }
      broadcastState();
      return state.settings;
    })();
  }
  return settingsLoadPromise;
}

async function persistSettings() {
  try {
    await chrome.storage.local.set({
      [SETTINGS_KEY]: { ...state.settings },
    });
    return true;
  } catch (e) {
    // The setting still applies for this worker's life, but the
    // caller must not report success: a stored "on" would come
    // back next load after the host turned it off.
    return false;
  }
}

async function setNameEntryMode(mode) {
  await loadSettings();
  state.settings.nameEntryMode = normalizeNameEntryMode(mode);
  await persistSettings();
  broadcastState();
  return state.settings;
}

async function setInviteCodeDurationMinutes(minutes) {
  await loadSettings();
  state.settings.inviteCodeDurationMinutes =
    MPInviteCode.normalizeInviteCodeDurationMinutes(minutes);
  const persisted = await persistSettings();
  broadcastState();
  return { settings: state.settings, persisted };
}

async function setStoppedTabVisibility(value) {
  await loadSettings();
  state.settings.stoppedTabVisibility =
    MPShapes.normalizeStoppedTabVisibility(value);
  const persisted = await persistSettings();
  broadcastState();
  return { settings: state.settings, persisted };
}

async function setAgentParticipation(enabled) {
  await loadSettings();
  state.settings.agentParticipation =
    MPAgentProtocol.normalizeAgentParticipation(enabled);
  const persisted = await persistSettings();
  broadcastState();
  return { settings: state.settings, persisted };
}

loadSettings();

// pageId -> {pageId, tabId, windowId, url, canonicalUrl, title,
//             annotationsEnabled, tabClosed, shareStopped, explicitShared,
//             lastScreenshot, splitViewId, firstSeenSeq, tabGroupIndex}
// One browser tab can hold several page entries, but only pages the
// host explicitly shared get an entry. Navigating inside the tab
// (Loop's page list) to a page that was never explicitly shared adds
// nothing: that page's title and screen stay on the host side. The
// explicitly shared page the tab currently shows is live; other
// explicit entries are kept so returning to them restores sharing
// and annotations.
const pages = new Map();
let pageSeq = 0;
let tabGroupSeq = 0;
const tabGroupIndexByTab = new Map(); // tabId -> 1-based group number
// object id -> object (viewport-relative coords, with pageId/pageUrl/pageTitle)
const objects = new Map();
// tabId -> port (host content script), tabId -> pageId (page now in that tab)
const hostPorts = new Map();
const hostTabPage = new Map();
// Tabs with shared pages that currently show a never-shared page.
// Tracked only to suspend the overlay / show the launcher once per
// transition; the unshared page itself is never registered.
const hostTabOnUnsharedPage = new Set();
// Tabs currently being shared. Pages are kept after a tab's sharing
// stops (annotations stay exportable), so this set — not the pages
// map — says what is live. Stopping one tab of several keeps the
// session going; stopping the last one ends sharing entirely.
const sharedTabs = new Set();
const participantPorts = new Set();
// Ports that completed the identity claim + name gate (hello). Only
// they receive screenshots and annotations; a port still at the name
// gate receives state only, so the host screen cannot leak before
// the participant has settled their name.
const greetedParticipantPorts = new Set();
// local participant port -> identity (for the participant roster)
const localParticipants = new Map();
// peerId -> virtual participant port (postMessage routes via the host page)
const remoteParticipants = new Map();
// Peer ids closed by a meeting end. A late revive/open for one of
// these must never recreate a participant without a fresh code.
const meetingEndedPeerIds = new Set();
// peerId -> {status, name} as reported by the host page
const remotePeerInfo = new Map();
// Presence registry, keyed by ownerId (the identity a participant page
// keeps in localStorage). A person who drops and rejoins from the same
// browser presents the same ownerId, so they are recognised as the same
// person: one roster entry, a "rejoined" event, and their earlier
// objects (which carry that ownerId) are theirs to edit again. A
// different browser or PC has a different ownerId and is a different
// person. Entries are kept for the life of the worker so a rejoin is
// recognised even after every connection has closed.
// ownerId -> {ownerId, name, color, method, sources: Set<sourceKey>,
//             everJoined, lastSeenAt}
const knownParticipants = new Map();
// sourceKey (one connection) -> ownerId
const participantSources = new Map();
// sourceKey -> meeting epoch this connection joined for. A hello
// while sharing joins the current epoch; a hello while idle/ended
// joins the next epoch (explicitly waiting for the next meeting).
const participantSourceEpochs = new Map();
// Sources that sent an explicit leave before closing. This is how a
// voluntary 退席 is told apart from a browser/tab close or a network
// drop, which simply makes the transport disappear.
const voluntaryLeaveSources = new Set();
let localSourceSeq = 0;
// Recent join/leave/rejoin events, newest last. Synced in the state so
// the host page can show a history and participant pages a notice.
const presenceEvents = [];
// Uncapped copy for the session archive roster.
const archivePresenceEvents = [];
let presenceSeq = 0;
// Who is looking at which shared page. Participants can only see the
// host's current tab range, so a per-person viewport frame would only
// mean something while zoomed in; instead each screen shows name chips
// for the people looking at that page. Only the page each participant
// is viewing is synced, never their scroll or zoom.
// ownerId -> {ownerId, name, color, pageId, followMode, updatedAt}
const participantViewing = new Map();
let viewingBroadcastTimer = null;

// --- multi-participant race guards -----------------------------------
// With several participants, messages from different people (and from
// one person's second connection) interleave arbitrarily, and a
// screenshot delayed by host-side shrinking can arrive after newer
// annotation messages. Three counters keep every screen converging
// on the same state instead of whichever message landed last:
// - objectRevSeq: a revision stamped on every accepted annotation
//   change. Receivers ignore an upsert/rect older than what they
//   already have, so a delayed copy cannot move an annotation back.
// - objectGeneration: bumped when all annotations are cleared and
//   when a new meeting starts clean. An upsert created under an
//   older generation (still in flight while the host cleared, or
//   left over from the previous meeting on the same page) is
//   rejected instead of resurrecting after the clear.
// - deletedObjectRevs: tombstones, so a stale move from the owner's
//   other connection cannot resurrect an annotation after a delete.
// archiveRev plays the same role for saving: a change that lands
// while the host is saving must not be marked saved by that save.
let objectRevSeq = 0;
let objectGeneration = 1;
let archiveRev = 0;
const deletedObjectRevs = new Map(); // object id -> delete revision

function touchArchive() {
  state.unsavedArchive = true;
  archiveRev++;
}

function rememberDeletedObject(id, rev) {
  deletedObjectRevs.delete(id);
  deletedObjectRevs.set(id, rev);
  // Bounded: ids are never reused for a new annotation, so forgetting
  // the oldest tombstones only reopens a very old race window.
  while (deletedObjectRevs.size > 2000) {
    deletedObjectRevs.delete(deletedObjectRevs.keys().next().value);
  }
}

// --- unique participant colors --------------------------------------
// The host assigns each participant a color nobody else in the
// meeting is using. "In use" covers people currently connected,
// people who left annotations behind, and live reservations from
// participants still at the name gate. The same ownerId (same
// browser, or a future agent participant rejoining) always gets its
// color back. Reservations from people who never actually join
// expire after ten minutes so an abandoned join cannot hold a color
// for the whole meeting.
const COLOR_RESERVATION_MS = 10 * 60 * 1000;

function usedParticipantColors(exceptOwnerId) {
  const used = new Set();
  const now = Date.now();
  for (const person of knownParticipants.values()) {
    if (person.ownerId === exceptOwnerId || !person.color) continue;
    const reservationLive = person.everJoined ||
      (person.reservedUntil && person.reservedUntil > now);
    if (reservationLive) used.add(person.color);
  }
  // Annotations whose owner is not in the registry (for example an
  // agent participant from an earlier phase) still hold their color.
  for (const obj of objects.values()) {
    if (!obj.ownerId || obj.ownerId === exceptOwnerId) continue;
    if (knownParticipants.has(obj.ownerId)) continue;
    const color = MPIdentity.normalizeColor(obj.color);
    if (color) used.add(color);
  }
  return used;
}

function reserveParticipantColor(claim) {
  if (!claim || !claim.ownerId) return null;
  const ownerId = String(claim.ownerId).slice(0, 80);
  let person = knownParticipants.get(ownerId);
  if (person && person.color) {
    if (!person.everJoined) {
      person.reservedUntil = Date.now() + COLOR_RESERVATION_MS;
    }
    if (claim.kind) person.kind = claim.kind === 'agent' ? 'agent' : 'human';
    return {
      ownerId,
      color: person.color,
      defaultName: person.defaultName || null,
      kind: person.kind || 'human',
    };
  }
  const used = usedParticipantColors(ownerId);
  const assignment = MPIdentity.chooseAssignment(
    claim.preferredColor || claim.color, used, knownParticipants.size);
  if (!person) {
    person = {
      ownerId,
      name: claim.name || assignment.defaultName || '名前未定',
      color: assignment.color,
      defaultName: assignment.defaultName,
      kind: claim.kind === 'agent' ? 'agent' : 'human',
      method: claim.method || null,
      sources: new Set(),
      everJoined: false,
      lastSeenAt: null,
      reservedUntil: Date.now() + COLOR_RESERVATION_MS,
    };
    knownParticipants.set(ownerId, person);
  } else {
    person.color = assignment.color;
    person.defaultName = assignment.defaultName;
    person.reservedUntil = Date.now() + COLOR_RESERVATION_MS;
  }
  return {
    ownerId,
    color: person.color,
    defaultName: person.defaultName,
    kind: person.kind || 'human',
  };
}

function recordPresence(kind, person) {
  presenceEvents.push({
    seq: ++presenceSeq,
    kind, // joined | rejoined | left | disconnected | meeting-ended
    ownerId: person.ownerId,
    name: person.name,
    color: person.color,
    at: Date.now(),
  });
  archivePresenceEvents.push(presenceEvents[presenceEvents.length - 1]);
  if (presenceEvents.length > 50) presenceEvents.splice(0, presenceEvents.length - 50);
}

function registerPresence(sourceKey, identity, method) {
  if (!sourceKey || !identity || !identity.ownerId) return null;
  const ownerId = String(identity.ownerId);
  const previousOwner = participantSources.get(sourceKey);
  if (previousOwner === ownerId) {
    // Same connection introducing itself again: refresh, no event.
    // The assigned color is authoritative; a claimed color never
    // overwrites it.
    const person = knownParticipants.get(ownerId);
    if (person) {
      person.name = identity.name || person.name;
      person.lastSeenAt = Date.now();
    }
    return person;
  }
  if (previousOwner) unregisterPresence(sourceKey);
  // Reserve first so even a hello without a prior claim (older page,
  // agent participant) is assigned a color nobody else is using.
  reserveParticipantColor({
    ownerId,
    preferredColor: identity.color,
    name: identity.name,
    kind: identity.kind,
    method,
  });
  let person = knownParticipants.get(ownerId);
  const wasKnown = !!person && person.everJoined;
  const wasConnected = !!person && person.sources.size > 0;
  person.name = identity.name || person.name;
  person.method = method || person.method;
  person.sources.add(sourceKey);
  participantSourceEpochs.set(sourceKey,
    (state.phase === 'active' || state.phase === 'waiting')
      ? state.meetingEpoch : state.meetingEpoch + 1);
  person.presenceStatus = 'connected';
  person.presenceEpoch = participantSourceEpochs.get(sourceKey);
  person.lastSeenAt = Date.now();
  participantSources.set(sourceKey, ownerId);
  if (!wasConnected) {
    recordPresence(wasKnown ? 'rejoined' : 'joined', person);
  }
  person.everJoined = true;
  return person;
}

function unregisterPresence(sourceKey, reason) {
  const voluntary = reason === 'left' ||
    voluntaryLeaveSources.has(sourceKey);
  voluntaryLeaveSources.delete(sourceKey);
  const ownerId = participantSources.get(sourceKey);
  participantSourceEpochs.delete(sourceKey);
  if (!ownerId) return null;
  participantSources.delete(sourceKey);
  const person = knownParticipants.get(ownerId);
  if (!person) return null;
  person.sources.delete(sourceKey);
  person.lastSeenAt = Date.now();
  if (person.sources.size === 0 && person.everJoined) {
    // 'left' only for the explicit 退出する button. A closed
    // browser/tab or a lost network is 'disconnected'. When the
    // whole meeting ends the host disconnects everyone on purpose:
    // that is 'meeting-ended', never confused with a network drop,
    // and it is recorded once even though the ended state was
    // already broadcast with the event before transports closed.
    const status = reason === 'meeting-ended' ||
        person.presenceStatus === 'meeting-ended'
      ? 'meeting-ended'
      : voluntary ? 'left' : 'disconnected';
    const alreadyRecorded = status === 'meeting-ended' &&
      person.meetingEndedRecordedEpoch === state.meetingEpoch;
    person.presenceStatus = status;
    person.presenceEpoch = state.meetingEpoch;
    if (!alreadyRecorded) recordPresence(status, person);
    if (status === 'meeting-ended') {
      person.meetingEndedRecordedEpoch = state.meetingEpoch;
    }
  }
  return person;
}

// Before the ended state goes out, mark everyone still connected as
// disconnected by the meeting end (not by a network drop) so the
// roster, history and archive all carry that distinction. Sources
// stay registered until the sharing-ended message and the state
// broadcast have been delivered; disconnectAllParticipants then
// closes the transports without recording the event a second time.
function markParticipantsMeetingEnded() {
  for (const person of knownParticipants.values()) {
    if (!person.everJoined || person.sources.size === 0) continue;
    person.presenceStatus = 'meeting-ended';
    person.presenceEpoch = state.meetingEpoch;
    if (person.meetingEndedRecordedEpoch !== state.meetingEpoch) {
      recordPresence('meeting-ended', person);
      person.meetingEndedRecordedEpoch = state.meetingEpoch;
    }
  }
}

function senderEpochIsCurrent(port) {
  return !!port && participantSourceEpochs.get(port._mpSourceKey) ===
    state.meetingEpoch;
}

function senderOwnerId(port) {
  return port && port._mpSourceKey
    ? participantSources.get(port._mpSourceKey) || null
    : null;
}
// Host pages (reception) relay remote participants' data channels.
// More than one host page can be open at once (the popup button, a
// duplicated tab): each remote peer belongs to the relay page that
// holds its data channel, and traffic for that peer must go only to
// that page. Closing one host page must not drop participants whose
// channels live in another.
const hostRelayPorts = new Set();
const remotePeerRelay = new Map(); // peerId -> relay port
const joinAcceptanceByRelay = new Map(); // relay port -> acceptance

function refreshJoinAcceptance() {
  let current = { open: false, code: null, expiresAt: null };
  for (const acceptance of joinAcceptanceByRelay.values()) {
    if (acceptance && acceptance.open) current = acceptance;
  }
  state.joinAcceptance = current;
}

function sendToRelayForPeer(peerId, msg) {
  const port = remotePeerRelay.get(peerId);
  if (port) {
    try { port.postMessage(msg); } catch (e) { /* page gone */ }
  }
}

// One relay page, for requests only one page should act on (invite
// link): prefer a page whose acceptance is already open.
function sendToOneRelay(msg) {
  let fallback = null;
  for (const port of hostRelayPorts) {
    if (!fallback) fallback = port;
    const acceptance = joinAcceptanceByRelay.get(port);
    if (acceptance && acceptance.open) {
      try { port.postMessage(msg); } catch (e) { /* page gone */ }
      return true;
    }
  }
  if (fallback) {
    try { fallback.postMessage(msg); } catch (e) { /* page gone */ }
    return true;
  }
  return false;
}
let captureTimer = null;
// Tabs that asked for an invite link from the shared screen while
// no host page was open; the request is forwarded as soon as the
// host page (opened inactive, so the shared window keeps focus)
// connects.
const pendingInviteTabIds = new Set();
// Launcher starts waiting for the host page's invite-link result,
// keyed by tabId. While a resolver is registered the result goes
// to the launcher flow (which shares first, then shows the panel)
// instead of straight to the tab.
const pendingInviteResolvers = new Map();
// Invite panels waiting for the shared tab's overlay port to
// register (the first share injects it; the panel result must
// not be dropped just because the port is not there yet).
const pendingInvitePanels = new Map(); // tabId -> message
// One launcher start per tab at a time: a redrawn button pressed
// again while waiting joins the same start instead of racing it.
const launcherStartsInFlight = new Map(); // tabId -> promise

// --- page identity ---------------------------------------------------
// A page entry is one app page inside one tab. The identity is the
// canonical URL, not the raw URL: single-page apps rewrite the query
// and hash for state that is not a new page (tracking parameters,
// in-page anchors, Loop's navigation token), and treating every such
// rewrite as a new page flooded the participant tab list and split
// annotations across copies of the same page.
//
// What counts as the same page:
// - Loop page URLs (loop.cloud.microsoft/p/<base64url JSON> and the
//   sibling hosts): the payload's page content URL (p.u), keeping
//   only its `d` parameter. The workspace URL inside the payload
//   carries a volatile nav token, so the raw /p/... path changes for
//   the same Loop page. But `d` must stay: a Loop page's file name
//   does not follow its title (the shared page titled 「無題のページ」
//   was the file 無題.loop), and a freshly created page is also
//   無題.loop, so dropping the whole query made the new page look
//   like the shared one and it inherited the annotations
//   (real-device report 2026-12-22). `d` is what tells the two
//   same-named files apart; csf/web/nav are view state.
// - Otherwise origin + path + query, with volatile parameters removed
//   (utm_*, click ids, nav) and the rest sorted. Query parameters
//   that identify content (?id=..., ?page=...) are kept, because for
//   many apps they ARE the page identity.
// - Hash: a hash route (#/..., #!/...) is kept, because hash-routed
//   apps put the page there. A plain anchor (#section) is dropped.
const LOOP_HOSTS = new Set([
  'loop.cloud.microsoft',
  'loop.cloud.microsoft.com',
  'loop.microsoft.com',
]);
const VOLATILE_QUERY_PARAMS = new Set([
  'nav', 'gclid', 'fbclid', 'msclkid', 'yclid', 'dclid', 'gclsrc',
  'mc_cid', 'mc_eid', '_ga', '_gl', 'igshid', 'si',
  'session', 'sid', 'sessionid', 'phpsessid', 'jsessionid',
]);

function decodeLoopPageContentUrl(url) {
  try {
    const parsed = new URL(url);
    const knownLoopHost = LOOP_HOSTS.has(parsed.hostname.toLowerCase());
    const segments = parsed.pathname.split('/');
    const pIndex = segments.indexOf('p');
    if (pIndex < 0 || pIndex + 1 >= segments.length) return null;
    let encoded = segments[pIndex + 1].replace(/-/g, '+').replace(/_/g, '/');
    while (encoded.length % 4 !== 0) encoded += '=';
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    const contentUrl = data && data.p && data.p.u;
    if (typeof contentUrl !== 'string' || !contentUrl) return null;
    // On an unknown host, only treat the payload as Loop's when it
    // has Loop's shape (workspace or meeting metadata beside the
    // page content URL), so another app's /p/<token> URL is not
    // collapsed by accident.
    if (!knownLoopHost && !(data.w || data.m)) return null;
    const content = new URL(contentUrl);
    // Keep only `d`: it identifies the document behind the file
    // name, and two different Loop pages can share one file name
    // (無題.loop for both an existing page and a freshly created
    // one). The rest of the query (csf, web, nav, ...) is view
    // state. Without `d`, fall back to the payload's item id so a
    // same-named page still does not collapse into another one.
    const docId = content.searchParams.get('d');
    if (docId) {
      return content.origin + content.pathname +
        '?d=' + encodeURIComponent(docId);
    }
    const itemId = data.i && typeof data.i.i === 'string' ? data.i.i : '';
    return content.origin + content.pathname +
      (itemId ? '#item=' + encodeURIComponent(itemId) : '');
  } catch (e) {
    return null;
  }
}

function canonicalPageUrl(url) {
  const raw = String(url || '');
  const loopContent = decodeLoopPageContentUrl(raw);
  if (loopContent) return 'loop:' + loopContent;
  try {
    const parsed = new URL(raw);
    const params = [];
    for (const [key, value] of parsed.searchParams) {
      const lower = key.toLowerCase();
      if (VOLATILE_QUERY_PARAMS.has(lower) || lower.startsWith('utm_')) {
        continue;
      }
      params.push([key, value]);
    }
    params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1
      : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    const query = params.length
      ? '?' + params.map(([k, v]) =>
          encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
      : '';
    const hash = /^#!?\//.test(parsed.hash) ? parsed.hash : '';
    return parsed.origin + parsed.pathname + query + hash;
  } catch (e) {
    return raw;
  }
}

function pageIdFor(tabId, url) {
  const key = canonicalPageUrl(url);
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) >>> 0;
  }
  return 'pg-' + tabId + '-' + hash.toString(36);
}

function isTabCurrentPage(page) {
  return !!page && hostTabPage.get(page.tabId) === page.pageId;
}

const SPLIT_WARNING =
  '分割表示中のタブは共有できません。分割を解除してから共有してください。';

// Tab.splitViewId is -1 when not split and absent on older Chrome
// (where split view cannot be detected at all).
function splitViewIdOf(tab) {
  if (!tab || typeof tab.splitViewId !== 'number') return null;
  return tab.splitViewId === -1 ? null : tab.splitViewId;
}


// --- host display judgement ---------------------------------------------
// A shared tab counts as "host is displaying it" while it is the
// active tab of a non-minimized window. Focus is not required
// (2026-12-26 real-device report): the host operating the reception
// page in another window, or a participant window in the same
// Chrome taking focus, used to flip participants to
// ホストは共有タブを表示していません with capture paused even
// though the shared tab stayed visible on screen. Minimized windows
// still do not count, because captureVisibleTab would return a
// stale frame. The pure selection rule lives in host-display.js.
let focusedWindowId = null; // null = not yet known, -1 = no window focused

function applyHostDisplay(page, statusWhenNone, notPresentingReason) {
  // A refresh that started before sharing stopped must never
  // resurrect the ホストが表示中 mark afterwards.
  if (!state.sharing || !page || !page.explicitShared ||
      !sharedTabs.has(page.tabId) ||
      page.shareStopped || page.tabClosed || !isTabCurrentPage(page)) {
    page = null;
  }
  const nextPageId = page ? page.pageId : null;
  const nextStatus = page ? 'presenting'
    : (state.sharing && statusWhenNone === 'unshared'
      ? 'unshared' : 'none');
  const changed = state.currentPageId !== nextPageId ||
    state.hostDisplayStatus !== nextStatus;
  state.currentPageId = nextPageId;
  state.hostDisplayStatus = nextStatus;
  if (state.sharing) {
    // Capture runs only while presenting (split view pauses it too,
    // via captureWarning, but the tab is still what the host sees).
    state.paused = !page || page.splitViewId != null;
    state.captureStats.pausedReason = !page ? 'not-presenting'
      : (page.splitViewId != null ? 'split' : null);
    state.captureStats.notPresentingReason = page ? null
      : (notPresentingReason || state.captureStats.notPresentingReason);
  }
  return changed;
}

// Refreshes are serialized with a trailing re-run, never superseded:
// the capture cadence asks every 700ms and tab updates ask in bursts,
// so a "newer refresh wins, older result discarded" scheme can
// discard every refresh while the worker is busy (capture processing
// shares this worker), freezing hostDisplayStatus at a stale value —
// participants kept seeing ホストは共有タブを表示していません while
// the host was displaying the shared tab, and capture stayed paused
// (real-device report 2026-12-23, same root as the capture stop).
let hostDisplayRefreshPromise = null;
let hostDisplayRefreshQueued = false;
function refreshHostDisplay() {
  if (hostDisplayRefreshPromise) {
    hostDisplayRefreshQueued = true;
    return hostDisplayRefreshPromise;
  }
  const run = (async () => {
    let page = null;
    do {
      hostDisplayRefreshQueued = false;
      page = await refreshHostDisplayOnce();
    } while (hostDisplayRefreshQueued);
    return page;
  })();
  hostDisplayRefreshPromise = run;
  const clear = () => {
    if (hostDisplayRefreshPromise === run) {
      hostDisplayRefreshPromise = null;
    }
  };
  run.then(clear, clear);
  return run;
}

async function refreshHostDisplayOnce() {
  if (!state.sharing) {
    if (applyHostDisplay(null)) broadcastState();
    return null;
  }
  let page = null;
  let statusWhenNone = 'none';
  let notPresentingReason = 'tab-not-active';
  try {
    // Ask Chrome every time rather than trusting cached event
    // values: focus events can be missed while the worker sleeps.
    // Every window is considered, not only the focused one: a
    // shared tab that stays the active tab of a non-minimized
    // window is still being presented while the host operates the
    // reception page (or a same-Chrome participant window) in
    // another window (2026-12-26 real-device report).
    const [windows, activeTabs, lastFocused] = await Promise.all([
      chrome.windows.getAll(),
      chrome.tabs.query({ active: true }),
      chrome.windows.getLastFocused().catch(() => null),
    ]);
    const windowById = new Map((windows || []).map((w) => [w.id, w]));
    focusedWindowId = lastFocused && lastFocused.focused
      ? lastFocused.id : -1;
    const candidates = [];
    let focusedSharedTabOnUnsharedPage = null;
    let sawMinimizedSharedTab = false;
    for (const tab of activeTabs || []) {
      if (!sharedTabs.has(tab.id)) continue;
      const win = windowById.get(tab.windowId);
      // Only an explicitly shared page may be presented. A page
      // reached by navigating inside the tab (Loop's page list)
      // is not added and never captured.
      const explicit = explicitPageForTab(tab);
      if (!explicit) {
        if (tab.windowId === focusedWindowId) {
          focusedSharedTabOnUnsharedPage = tab;
        }
        continue;
      }
      if (win && win.state === 'minimized') {
        sawMinimizedSharedTab = true;
      }
      candidates.push({
        pageId: explicit.pageId,
        windowId: tab.windowId,
        windowState: win ? win.state : null,
        active: true,
        tab,
      });
    }
    const selectedId = MPHostDisplay.selectPresentingPageId(candidates, {
      focusedWindowId,
      currentPageId: state.currentPageId,
    });
    if (selectedId) {
      const chosen = candidates.find((c) => c.pageId === selectedId);
      page = ensurePage(chosen.tab, { explicit: true });
      if (page.tabClosed || page.shareStopped) page = null;
    } else if (focusedSharedTabOnUnsharedPage) {
      statusWhenNone = 'unshared';
      notPresentingReason = 'unshared-page';
      noteTabOnUnsharedPage(focusedSharedTabOnUnsharedPage.id);
    } else if (sawMinimizedSharedTab) {
      notPresentingReason = 'window-minimized';
    }
  } catch (e) {
    page = null;
  }
  const changed = applyHostDisplay(page, statusWhenNone,
    notPresentingReason);
  if (changed) broadcastState();
  if (page) {
    if (changed) {
      await injectOverlay(page.tabId);
      setTimeout(() => syncHost(page.tabId), 300);
    }
    captureOnce();
  }
  return page;
}

// The explicitly shared page a tab currently shows, or null. Never
// creates a page entry: navigation alone must not share a page.
function explicitPageForTab(tab) {
  if (!tab || tab.id == null) return null;
  const page = pages.get(pageIdFor(tab.id, tab.url || ''));
  return page && page.explicitShared && !page.shareStopped &&
    !page.tabClosed ? page : null;
}

function tabHasExplicitSharedPage(tabId) {
  for (const page of pages.values()) {
    if (page.tabId === tabId && page.explicitShared &&
        !page.shareStopped && !page.tabClosed) return true;
  }
  return false;
}

// The host moved a tab with shared pages onto a page that was never
// explicitly shared: suspend the overlay there (no sharing indicator
// or annotations on an unshared page) and bring the launcher back so
// the host can explicitly add this page. The unshared page's title
// and screen are never registered or sent.
function noteTabOnUnsharedPage(tabId) {
  const wasCurrent = hostTabPage.delete(tabId);
  if (!hostTabOnUnsharedPage.has(tabId)) {
    hostTabOnUnsharedPage.add(tabId);
    sendToHostTab(tabId, { type: 'suspend',
      sharedTabCount: sharedTabs.size });
    refreshLaunchers();
  } else if (wasCurrent) {
    sendToHostTab(tabId, { type: 'suspend',
      sharedTabCount: sharedTabs.size });
  }
}

function ensurePage(tab, options) {
  const pageId = pageIdFor(tab.id, tab.url || '');
  let page = pages.get(pageId);
  if (!tabGroupIndexByTab.has(tab.id)) {
    tabGroupIndexByTab.set(tab.id, ++tabGroupSeq);
  }
  if (!page) {
    // Inherit the comment setting when the same tab navigates to a new page.
    const prevId = hostTabPage.get(tab.id);
    const prev = prevId ? pages.get(prevId) : null;
    page = {
      pageId,
      tabId: tab.id,
      windowId: tab.windowId,
      url: tab.url || '',
      canonicalUrl: canonicalPageUrl(tab.url || ''),
      title: tab.title || tab.url || '',
      annotationsEnabled: prev ? prev.annotationsEnabled : true,
      tabClosed: false,
      explicitShared: !!(options && options.explicit),
      shareStopped: !(options && options.explicit),
      // Removed from the participant list/screen by the
      // 「共有を停止したタブの扱い」 setting or the per-tab
      // 「参加者側からも消す」 action. Host-side only: the page
      // entry, its last image and its annotations are kept, and
      // sharing the tab again clears this (host decision
      // 2026-12-27: annotations return on reshare).
      hiddenFromParticipants: false,
      lastScreenshot: null,
      hostViewport: null,
      screenshotViewport: null,
      splitViewId: splitViewIdOf(tab),
      firstSeenSeq: ++pageSeq,
      tabGroupIndex: tabGroupIndexByTab.get(tab.id),
    };
    pages.set(pageId, page);
  } else {
    // A restored page keeps its old pageId but may live in a new tab
    // (reopened after the original closed); follow the real tab.
    page.tabId = tab.id;
    page.windowId = tab.windowId;
    // Same page, possibly a rewritten query/hash: keep the freshest
    // raw URL and title so lists and exports name what the host sees.
    page.url = tab.url || page.url;
    page.title = tab.title || page.title;
    page.tabClosed = false;
    if (options && options.explicit) {
      page.explicitShared = true;
      page.shareStopped = false;
      page.hiddenFromParticipants = false;
    }
    page.splitViewId = splitViewIdOf(tab);
  }
  if (page.explicitShared && !page.shareStopped) {
    hostTabPage.set(tab.id, pageId);
    hostTabOnUnsharedPage.delete(tab.id);
  }
  return page;
}

function sortedPages() {
  return Array.from(pages.values()).sort((a, b) =>
    (a.tabGroupIndex - b.tabGroupIndex) ||
    (a.firstSeenSeq - b.firstSeenSeq));
}

function publicPage(page) {
  let objectCount = 0;
  for (const obj of objects.values()) {
    if (obj.pageId === page.pageId) objectCount++;
  }
  const siblings = sortedPages().filter((p) => p.tabId === page.tabId);
  const tabCurrent = isTabCurrentPage(page);
  // A page the host has navigated away from inside the same tab
  // (Loop page list, SPA route change) keeps its annotations and its
  // last still image, but it is not live: no new annotations until
  // the host returns to it. It is neither share-stopped nor closed.
  const navigatedAway = !tabCurrent && !page.tabClosed &&
    page.explicitShared && !page.shareStopped &&
    sharedTabs.has(page.tabId);
  return {
    pageId: page.pageId,
    tabId: page.tabId,
    windowId: page.windowId,
    url: page.url,
    canonicalUrl: page.canonicalUrl,
    title: page.title,
    annotationsEnabled: page.annotationsEnabled,
    tabClosed: page.tabClosed,
    explicitShared: !!page.explicitShared,
    // Only the explicitly shared page the tab currently shows counts
    // as shared; other explicit pages in the same tab must not look
    // live in any list. tabShared says the tab still has an explicit
    // page in the session even while the host is on another page.
    shared: page.explicitShared && sharedTabs.has(page.tabId) &&
      !page.shareStopped && tabCurrent,
    tabShared: page.explicitShared && sharedTabs.has(page.tabId) &&
      !page.shareStopped,
    shareStopped: !!page.shareStopped,
    hiddenFromParticipants: !!page.hiddenFromParticipants,
    isTabCurrent: tabCurrent,
    navigatedAway,
    tabGroupIndex: page.tabGroupIndex,
    tabPageIndex: siblings.findIndex((p) => p.pageId === page.pageId) + 1,
    tabPageCount: siblings.length,
    split: page.splitViewId != null,
    objectCount,
    isCurrent: !!(state.sharing &&
      state.hostDisplayStatus === 'presenting' &&
      page.explicitShared && sharedTabs.has(page.tabId) &&
      !page.shareStopped &&
      !page.tabClosed && tabCurrent &&
      page.pageId === state.currentPageId),
  };
}

function normalizeViewport(viewport) {
  if (!viewport) return null;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  // Only what participants consume: the host display range size
  // (100% = its real CSS size) and the pixel ratio for transport
  // sizing. Scroll / document sizes are not synced by design.
  return {
    innerWidth: num(viewport.innerWidth),
    innerHeight: num(viewport.innerHeight),
    devicePixelRatio: num(viewport.devicePixelRatio),
    updatedAt: Date.now(),
  };
}

function viewingState() {
  return Array.from(participantViewing.values())
    .filter((entry) => {
      const person = knownParticipants.get(entry.ownerId);
      return person && person.sources.size > 0;
    });
}

// Viewing updates arrive on tab switches; coalesce bursts so they never
// crowd out screenshots or annotations.
function broadcastViewing() {
  if (viewingBroadcastTimer != null) return;
  viewingBroadcastTimer = setTimeout(() => {
    viewingBroadcastTimer = null;
    const msg = { type: 'viewing-state', viewing: viewingState() };
    sendToParticipants(msg);
    // Only tabs currently showing a shared page: a tab that moved
    // to an unshared page must not get overlay messages that
    // resurrect the sharing indicator there (2026-12-23).
    for (const tabId of hostTabPage.keys()) sendToHostTab(tabId, msg);
  }, 80);
}

function dropViewingIfGone(ownerId) {
  if (!ownerId) return;
  const person = knownParticipants.get(ownerId);
  if (!person || person.sources.size === 0) {
    if (participantViewing.delete(ownerId)) broadcastViewing();
  }
}

function publicState() {
  return {
    sharing: state.sharing,
    sessionActive: state.sessionActive,
    sessionStarted: state.sessionStarted,
    meetingEpoch: state.meetingEpoch,
    phase: state.phase,
    endedReason: state.endedReason,
    paused: state.paused,
    overlayVisible: state.overlayVisible,
    objectCount: objects.size,
    objectGeneration,
    sharedTabCount: sharedTabs.size,
    currentPageId: state.sharing &&
        state.hostDisplayStatus === 'presenting'
      ? state.currentPageId : null,
    hostDisplayStatus: state.sharing
      ? state.hostDisplayStatus : 'none',
    pages: sortedPages().map(publicPage),
    remote: {
      hostPageOpen: hostRelayPorts.size > 0,
      peers: Array.from(remotePeerInfo.entries()).map(([peerId, info]) => ({
        peerId, status: info.status, name: info.name || null,
        method: info.method || null,
      })),
    },
    joinAcceptance: state.joinAcceptance,
    captureWarning: state.captureWarning,
    captureStats: { ...state.captureStats },
    settings: { ...state.settings },
    // Participant roster, synced to late joiners with the rest of the
    // state so they can see who is already in the meeting.
    // One entry per person (ownerId), however many connections they
    // have had: a rejoin never duplicates the roster.
    participants: Array.from(knownParticipants.values())
      .filter((person) => person.everJoined)
      .map((person) => ({
        ownerId: person.ownerId, name: person.name,
        color: person.color,
        status: person.presenceStatus === 'meeting-ended'
          ? 'meeting-ended'
          : person.sources.size > 0
            ? 'connected'
            : (person.presenceStatus === 'left' ? 'left' : 'disconnected'),
        lastSeenAt: person.lastSeenAt || null,
        method: person.method || 'manual',
        kind: person.kind || 'human',
      })),
    presenceEvents: presenceEvents.slice(-30),
    viewing: viewingState(),
    archive: {
      rev: archiveRev,
      unsaved: state.unsavedArchive && objects.size > 0,
      objectCount: objects.size,
      carriedCount: Array.from(objects.values())
        .filter((obj) => obj.carriedOver).length,
      resolvedCount: Array.from(objects.values())
        .filter((obj) => obj.resolved).length,
      showResolved: state.showResolved,
      sessionStartedAt: state.sessionStartedAt,
      sessionEndedAt: state.sessionEndedAt,
      interrupted: !!state.sessionInterrupted,
      restored: !!state.restoredFromSnapshot,
    },
  };
}

function objectsForPage(pageId) {
  return Array.from(objects.values()).filter((obj) => obj.pageId === pageId);
}

// The state one participant may see. Someone who explicitly joined
// after a meeting ended is waiting for the next meeting: the ended
// meeting's pages, roster history and annotations are not theirs to
// see, so they get a clean waiting state until sharing starts and
// their epoch becomes current. An ungreeted connection (still at
// the name gate) likewise gets no page titles or roster.
// Pages removed from the participant side (stopped-tab setting
// 'hide', or the per-tab 「参加者側からも消す」 action) must not
// reach participants in any form: no list entry, no title/URL,
// no annotations, no still image. The host keeps everything.
function isHiddenFromParticipants(pageId) {
  const page = pages.get(pageId);
  return !!(page && page.hiddenFromParticipants);
}

function visibleObjects() {
  return Array.from(objects.values())
    .filter((obj) => !isHiddenFromParticipants(obj.pageId));
}

function participantPublicState(port) {
  const epoch = port && port._mpSourceKey
    ? participantSourceEpochs.get(port._mpSourceKey) : undefined;
  const greeted = !!port && greetedParticipantPorts.has(port);
  const waitingNext = epoch != null && epoch > state.meetingEpoch;
  if (greeted && !waitingNext) {
    const full = publicState();
    const visible = visibleObjects();
    return {
      ...full,
      pages: full.pages.filter((p) => !p.hiddenFromParticipants),
      viewing: (full.viewing || []).filter(
        (entry) => !isHiddenFromParticipants(entry.pageId)),
      objectCount: visible.length,
      archive: {
        ...full.archive,
        objectCount: visible.length,
        carriedCount: visible.filter((o) => o.carriedOver).length,
        resolvedCount: visible.filter((o) => o.resolved).length,
      },
    };
  }
  const full = publicState();
  return {
    ...full,
    sharing: false,
    sessionActive: waitingNext ? false : full.sessionActive,
    phase: waitingNext ? 'idle' : full.phase,
    endedReason: waitingNext ? null : full.endedReason,
    paused: false,
    objectCount: 0,
    sharedTabCount: 0,
    currentPageId: null,
    hostDisplayStatus: 'none',
    pages: [],
    // Empty because withheld (not greeted / next meeting),
    // not because pages were hidden: the participant must
    // keep its export data (CodeRabbit review 2026-12-27).
    pagesWithheld: true,
    participants: full.participants.filter(
      (person) => person.status === 'connected'),
    presenceEvents: [],
    viewing: [],
    archive: {
      ...full.archive,
      unsaved: false,
      objectCount: 0,
      carriedCount: 0,
      resolvedCount: 0,
      sessionStartedAt: null,
      sessionEndedAt: null,
      interrupted: false,
      restored: false,
    },
  };
}

function sendToParticipants(msg, exceptPort, options) {
  const allowUngreeted = !!(options && options.allowUngreeted);
  const deliver = (port) => {
    if (port === exceptPort) return;
    if (!allowUngreeted && !greetedParticipantPorts.has(port)) return;
    // State-carrying messages are filtered per participant (see
    // participantPublicState); everything else is identical.
    // A participant waiting for the next meeting receives no
    // meeting content at all (state messages are sanitized by
    // participantPublicState below).
    const epoch = port._mpSourceKey
      ? participantSourceEpochs.get(port._mpSourceKey) : undefined;
    if (epoch != null && epoch > state.meetingEpoch &&
        msg && msg.type !== 'state' &&
        msg.type !== 'sharing-ended' &&
        msg.type !== 'identity-assignment') return;
    let out = msg;
    if (msg && Array.isArray(msg.viewing)) {
      out = {
        ...out,
        viewing: msg.viewing.filter(
          (entry) => !isHiddenFromParticipants(entry.pageId)),
      };
    }
    // A hidden page's annotations / still image / pointer never
    // go out, whichever path produced the message. A sync's
    // object list is filtered the same way, so a participant
    // joining (or rejoining) after the hide never receives them.
    if (msg && (msg.type === 'screenshot' || msg.type === 'pointer') &&
        isHiddenFromParticipants(msg.pageId)) return;
    if (msg && msg.type === 'object-upsert' && msg.object &&
        isHiddenFromParticipants(msg.object.pageId)) return;
    if (msg && Array.isArray(msg.objects)) {
      out = {
        ...out,
        objects: msg.objects.filter(
          (obj) => !isHiddenFromParticipants(obj.pageId)),
      };
    }
    if (msg && msg.state && msg.type !== 'sharing-ended') {
      out = { ...out, state: participantPublicState(port) };
    } else if (msg && msg.state && msg.type === 'sharing-ended') {
      // The ended state still rides along for export; hidden
      // pages stay hidden there too (other fields unchanged).
      const visible = visibleObjects();
      out = {
        ...out,
        state: {
          ...msg.state,
          pages: (msg.state.pages || [])
            .filter((p) => !p.hiddenFromParticipants),
          objectCount: visible.length,
        },
      };
    }
    try { port.postMessage(out); } catch (e) { /* port gone */ }
  };
  for (const port of participantPorts) deliver(port);
  for (const port of remoteParticipants.values()) deliver(port);
}

function remoteVirtualPort(peerId) {
  return {
    peerId,
    _mpSourceKey: 'remote:' + peerId,
    postMessage(msg) {
      sendToRelayForPeer(peerId, { type: 'remote-send', peerId, msg });
    },
  };
}

function sendToHostTab(tabId, msg) {
  const port = hostPorts.get(tabId);
  if (port) {
    try { port.postMessage(msg); } catch (e) { /* port gone */ }
  }
}

function sendToAllHosts(msg) {
  for (const tabId of hostPorts.keys()) sendToHostTab(tabId, msg);
}

function broadcastState() {
  const msg = { type: 'state', state: publicState() };
  sendToParticipants(msg, null, { allowUngreeted: true });
  for (const port of hostRelayPorts) {
    try { port.postMessage(msg); } catch (e) { /* page gone */ }
  }
  // Each host tab also needs its own page info for the indicator.
  for (const [tabId, pageId] of hostTabPage) {
    const page = pages.get(pageId);
    sendToHostTab(tabId, {
      type: 'state',
      state: publicState(),
      page: page ? publicPage(page) : null,
    });
  }
}

function syncHost(tabId) {
  // A tab sitting on a page that was never explicitly shared
  // gets the unshared-page bar (add/stop), not a sync with no
  // page. After a full navigation (auth redirect) the overlay
  // script is freshly injected and connects here; without this
  // the bar never appeared on the landed page.
  if (hostTabOnUnsharedPage.has(tabId)) {
    sendToHostTab(tabId, { type: 'suspend',
      sharedTabCount: sharedTabs.size });
    return;
  }
  const pageId = hostTabPage.get(tabId);
  const page = pageId ? pages.get(pageId) : null;
  sendToHostTab(tabId, {
    type: 'sync',
    objects: page ? objectsForPage(page.pageId) : [],
    state: publicState(),
    page: page ? publicPage(page) : null,
  });
}

function syncParticipant(port) {
  // Name not confirmed yet: no pages, annotations or images
  // may reach this connection (HeyDeer review 2026-12-27).
  if (!port || !greetedParticipantPorts.has(port)) return;
  const epoch = port && port._mpSourceKey
    ? participantSourceEpochs.get(port._mpSourceKey) : undefined;
  const waitingNext = epoch != null && epoch > state.meetingEpoch;
  try {
    port.postMessage({
      type: 'sync',
      // Waiting for the next meeting: no ended-meeting annotations
      // or still images leak into the new participant's screen.
      objects: waitingNext ? [] : visibleObjects(),
      generation: objectGeneration,
      state: participantPublicState(port),
    });
    if (waitingNext) return;
    for (const page of pages.values()) {
      if (page.lastScreenshot && !page.hiddenFromParticipants) {
        port.postMessage({
          type: 'screenshot',
          pageId: page.pageId,
          dataUrl: page.lastScreenshot,
          rects: page.lastScreenshotRects || null,
          viewport: page.screenshotViewport || page.hostViewport || null,
        });
      }
    }
  } catch (e) { /* port gone */ }
}

function setCaptureWarning(warning) {
  if (state.captureWarning === warning) return;
  state.captureWarning = warning;
  broadcastState();
}

let capturing = false;
// Consecutive capture ticks dropped for mismatch/timeout/failure.
// Past MAX_CAPTURE_DROPS the frame is repaired/accepted instead of
// dropped, so the participant image can lag by at most about
// (MAX_CAPTURE_DROPS + 1) capture intervals, never freeze.
let consecutiveCaptureDrops = 0;
const MAX_CAPTURE_DROPS = 2;
// Screenshot capture must not include host annotations: participants
// redraw those live, so a baked-in copy showed every pointer stroke and
// object twice, the second time delayed by the capture interval.
//
// Nothing is hidden on the host screen to achieve that. Hiding the
// annotation canvas for each capture made the annotations flicker
// (real-device video 2026-12-22: orange rectangles vanished for
// 1-19 frames at a time, about every 0.7s), and hiding the top bars
// before that made them flicker instead. captureVisibleTab always
// returns the composited page, so any DOM hide is visible to the
// host; the only flicker-free route is to capture with everything
// visible and remove the annotations from the image afterwards.
//
// How: the content script sends a snapshot of its annotation canvas
// (transparent where nothing is drawn). For translucent pixels the
// captured color is fg*alpha + bg*(1-alpha), so bg is recovered by
// un-blending. For opaque pixels (shape borders, labels, sticky
// notes) the background underneath is unknowable; those pixels are
// filled from the nearest non-annotation pixel (multi-source BFS),
// and the participant's own redraw covers them at the same place.
// The viewer panel and sharing indicator stay in the still image,
// as before. If the snapshot or the subtraction fails, the tick is
// skipped rather than sending a double-drawn image.
const pendingCaptureSnapshots = new Map(); // requestId -> resolve(result)
const pendingQuoteSearches = new Map(); // requestId -> resolve(matches)
let quoteSearchSeq = 0;

// Agent quote anchoring: ask the target tab's content script to
// find the quoted text. Only pages annotations are accepted on
// (shared, comments enabled, still the tab's current page) are
// searched; anything else returns null so the host can refuse
// without guessing.
function requestQuoteSearch(pageId, quote, target, limit, all) {
  const page = pages.get(pageId);
  if (!state.sharing || !page || !page.annotationsEnabled ||
      page.tabClosed || page.shareStopped || !page.explicitShared ||
      !sharedTabs.has(page.tabId) || !isTabCurrentPage(page)) {
    return Promise.resolve(null);
  }
  const port = hostPorts.get(page.tabId);
  if (!port) return Promise.resolve(null);
  const requestId = ++quoteSearchSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingQuoteSearches.delete(requestId);
      resolve(null);
    }, 3000);
    pendingQuoteSearches.set(requestId, (found) => {
      clearTimeout(timer);
      resolve(found && Array.isArray(found.matches)
        ? { matches: found.matches,
            total: Number.isInteger(found.total)
              ? found.total : found.matches.length,
            inViewTotal: Number.isInteger(found.inViewTotal)
              ? found.inViewTotal : undefined }
        : null);
    });
    try {
      port.postMessage({
        type: 'find-quote', requestId, quote, target, limit, all });
    } catch (e) {
      clearTimeout(timer);
      pendingQuoteSearches.delete(requestId);
      resolve(null);
    }
  });
}
const pendingPageInfos = new Map(); // requestId -> resolve(info)
let pageInfoSeq = 0;

// Agent page-info hand-over: ask the target tab's content
// script for the page's visible text, so an agent can work on
// a page it could not open itself (permissioned pages) without
// anyone handing it credentials. Same page gate as quote
// search, plus the host setting: while 「エージェントの参加」
// is off, nothing is handed over. No record of the text is
// kept here (host decision 2026-12-26: content important
// enough to record means turning agent participation off).
function requestPageInfo(pageId) {
  const page = pages.get(pageId);
  if (state.settings.agentParticipation === false) {
    return Promise.resolve({ error: 'agent-not-allowed' });
  }
  if (!state.sharing || !page || !page.annotationsEnabled ||
      page.tabClosed || page.shareStopped || !page.explicitShared ||
      !sharedTabs.has(page.tabId) || !isTabCurrentPage(page)) {
    return Promise.resolve({ error: 'page-unavailable' });
  }
  const port = hostPorts.get(page.tabId);
  if (!port) return Promise.resolve({ error: 'page-unavailable' });
  const requestId = ++pageInfoSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingPageInfos.delete(requestId);
      resolve({ error: 'page-unavailable' });
    }, 5000);
    pendingPageInfos.set(requestId, (info) => {
      clearTimeout(timer);
      // Re-check at reply time: the tab may have SPA-navigated
      // to a never-shared page while the request was in flight,
      // and only the explicitly shared page's content may be
      // handed over. The reply URL must still be that page
      // (canonical form, so allowed query rewrites survive).
      const stillShared = state.sharing &&
        state.settings.agentParticipation !== false &&
        page.annotationsEnabled && !page.tabClosed &&
        !page.shareStopped && page.explicitShared &&
        sharedTabs.has(page.tabId) && isTabCurrentPage(page);
      const samePage = info && typeof info.url === 'string' &&
        canonicalPageUrl(info.url) ===
          (page.canonicalUrl || canonicalPageUrl(page.url || ''));
      resolve(stillShared && samePage &&
          typeof info.text === 'string'
        ? info : { error: 'page-unavailable' });
    });
    try {
      port.postMessage({ type: 'page-info', requestId });
    } catch (e) {
      clearTimeout(timer);
      pendingPageInfos.delete(requestId);
      resolve({ error: 'page-unavailable' });
    }
  });
}
let captureSnapshotSeq = 0;

function requestAnnotationSnapshot(tabId) {
  const port = hostPorts.get(tabId);
  // No content script in this tab means no overlay was injected, so
  // there are no annotations to subtract.
  if (!port) return Promise.resolve({ status: 'absent', dataUrl: null });
  const requestId = ++captureSnapshotSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCaptureSnapshots.delete(requestId);
      resolve({ status: 'timeout', dataUrl: null });
    }, 300);
    pendingCaptureSnapshots.set(requestId, (msg) => {
      clearTimeout(timer);
      resolve(!msg || msg.annotationDataUrl === undefined
        ? { status: 'timeout', dataUrl: null, rects: null }
        : { status: 'ok', dataUrl: msg.annotationDataUrl,
            rects: msg.rects || null, viewport: msg.viewport || null,
            uiRects: msg.uiRects || null });
    });
    try {
      port.postMessage({ type: 'capture-snapshot', requestId });
    } catch (e) {
      clearTimeout(timer);
      pendingCaptureSnapshots.delete(requestId);
      resolve({ status: 'absent', dataUrl: null });
    }
  });
}

function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const mime = /data:([^;]+)/.exec(dataUrl.slice(0, comma));
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime ? mime[1] : 'image/png' });
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return 'data:' + (blob.type || 'image/jpeg') + ';base64,' + btoa(bin);
}

// Remove the annotation layer from a captured still image.
// annotationDataUrl is the host canvas snapshot, aligned top-left
// with the capture (the content script crops it to the captured
// area). Returns {dataUrl, mismatch, mismatchPixels,
// translucentPixels}. mismatch means snapshot and capture disagreed
// (scroll between them, or JPEG noise on a saturated marker);
// the caller decides whether to drop or repair the frame. With
// repairMismatch, mismatched translucent pixels are neighbour-
// filled like opaque ones instead of un-blended, so no complement
// colour (the blue afterimage) can appear and the frame can be
// sent: dropping every mismatched frame froze the participant
// image while annotations kept moving (real device 2026-12-23).
async function subtractAnnotations(screenshotDataUrl, annotationDataUrl,
    options) {
  const repairMismatch = !!(options && options.repairMismatch);
  const uiRects = (options && options.uiRects) || [];
  if (!annotationDataUrl) {
    return { dataUrl: screenshotDataUrl, mismatch: false,
      mismatchPixels: 0, translucentPixels: 0 };
  }
  const [shotBitmap, annBitmap] = await Promise.all([
    createImageBitmap(dataUrlToBlob(screenshotDataUrl)),
    createImageBitmap(dataUrlToBlob(annotationDataUrl)),
  ]);
  const width = shotBitmap.width;
  const height = shotBitmap.height;
  const shotCanvas = new OffscreenCanvas(width, height);
  const shotCtx = shotCanvas.getContext('2d', { willReadFrequently: true });
  shotCtx.drawImage(shotBitmap, 0, 0);
  const annCanvas = new OffscreenCanvas(width, height);
  const annCtx = annCanvas.getContext('2d', { willReadFrequently: true });
  // Top-left alignment: annotation coordinates are capture-area
  // pixels, so a snapshot wider than the capture (a classic
  // scrollbar in innerWidth but not in the capture) is clipped on
  // the right exactly like the capture itself. The one exception
  // is a uniform scale mismatch (capture bitmap scale differs
  // from devicePixelRatio), where the snapshot is scaled to the
  // capture size so mask pixels land on the baked annotation;
  // see MPShapes.snapshotDrawSize.
  const annDraw = MPShapes.snapshotDrawSize(
    width, height, annBitmap.width, annBitmap.height);
  annCtx.drawImage(annBitmap, 0, 0, annDraw.width, annDraw.height);
  const shot = shotCtx.getImageData(0, 0, width, height);
  const ann = annCtx.getImageData(0, 0, width, height);
  const px = shot.data;
  const ax = ann.data;

  // Bounding box of drawn annotation pixels; everything outside it
  // is already annotation-free.
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (ax[(row + x) * 4 + 3] > 2) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) {
    return { dataUrl: screenshotDataUrl, mismatch: false,
      mismatchPixels: 0, translucentPixels: 0 };
  }
  // Margin for the mask dilation and the bleed flood below, so
  // JPEG chroma bleeding around opaque borders/labels is treated
  // as part of the mask.
  const dilate = MPShapes.SUBTRACT_DILATE_PX;
  const margin = Math.max(dilate, MPShapes.SUBTRACT_BLEED_RADIUS_PX);
  minX = Math.max(0, minX - margin); minY = Math.max(0, minY - margin);
  maxX = Math.min(width - 1, maxX + margin);
  maxY = Math.min(height - 1, maxY + margin);
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  // Mismatch detection: the snapshot is taken just before capture,
  // so scrolling in between moves annotations between the two.
  // Un-blending a translucent pixel that is not actually in the
  // capture (background only) produces the complement color -- the
  // blue/cyan afterimage seen participant-side 2026-12-23. Such
  // pixels un-blend far out of range. The first mismatched frames
  // are dropped by the caller (a scroll settles within a tick or
  // two), but a persistent mismatch -- Loop's inner scroller keeps
  // moving, or JPEG ringing on a big saturated marker keeps
  // tripping the threshold -- must not freeze the participant
  // image: then repairMismatch neighbour-fills only the
  // mismatched pixels and the frame is sent.
  let translucentPixels = 0;
  let mismatchPixels = 0;
  // Annotation pixels under our own UI are occluded in the capture:
  // leave the capture pixel (the panel) untouched and do not count
  // them as mismatch.
  const occluded = (x, y) => uiRects.some((r) =>
    x >= r.x * width && x < (r.x + r.w) * width &&
    y >= r.y * height && y < (r.y + r.h) * height);
  // mask: 0 = keep/un-blended, 1 = opaque, fill from neighbours.
  const mask = new Uint8Array(bw * bh);
  // Dominant opaque annotation colours, for recognising their
  // JPEG chroma bleed outside the mask (bleed flood below).
  const fgCounts = new Map();
  const noteFg = (i) => {
    const key = (ax[i] >> 4) << 8 | (ax[i + 1] >> 4) << 4 |
      (ax[i + 2] >> 4);
    fgCounts.set(key, (fgCounts.get(key) || 0) + 1);
  };
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = (y * width + x) * 4;
      const alpha = ax[i + 3] / 255;
      const kind = MPShapes.subtractPixelKind(alpha);
      if (kind === 'none') continue;
      if (occluded(x, y)) continue;
      if (kind === 'opaque') {
        // Alpha >= 0.5: un-blending would amplify JPEG error by
        // more than 2x (10x at the label's old 0.9), leaving a
        // coloured fringe. Neighbour-fill instead; see shapes.js.
        mask[(y - minY) * bw + (x - minX)] = 1;
        noteFg(i);
        continue;
      }
      // Un-blend: captured = fg*alpha + bg*(1-alpha).
      translucentPixels++;
      const inv = 1 / Math.max(0.08, 1 - alpha);
      let mismatch = false;
      const raw = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        raw[c] = (px[i + c] - ax[i + c] * alpha) * inv;
        if (raw[c] < -24 || raw[c] > 279) mismatch = true;
      }
      if (mismatch) {
        mismatchPixels++;
        if (repairMismatch) {
          // Leave the captured pixel exactly as it is. Neighbour
          // fill smeared the text under a translucent marker into
          // unreadable stripes (real device 2026-12-23), and the
          // complement colour is avoided by not writing at all.
          // If the annotation really is in this capture, the
          // participant's redraw doubles it slightly for one frame;
          // the text underneath stays readable either way, and the
          // next settled frame un-blends cleanly.
          continue;
        }
      }
      for (let c = 0; c < 3; c++) {
        px[i + c] = Math.max(0, Math.min(255, Math.round(raw[c])));
      }
    }
  }
  const mismatch = mismatchPixels > 200 &&
    mismatchPixels > translucentPixels * 0.02;
  // Dilate the opaque mask by SUBTRACT_DILATE_PX (JPEG chroma
  // bleeding spreads a saturated label/symbol colour several
  // pixels past the shape; a one-pixel dilation left that bleed
  // as an orange afterimage around the owner-name label, real
  // device 2026-12-26), but never over a translucent pixel that
  // was already un-blended well. Breadth-first from the mask so
  // the cost follows the mask perimeter, not the bounding box.
  const dilated = mask.slice();
  {
    const dist = new Int16Array(bw * bh).fill(-1);
    const queue = new Int32Array(bw * bh);
    let qHead = 0, qTail = 0;
    for (let i = 0; i < bw * bh; i++) {
      if (mask[i]) { dist[i] = 0; queue[qTail++] = i; }
    }
    while (qHead < qTail) {
      const i = queue[qHead++];
      if (dist[i] >= dilate) continue;
      const x = i % bw;
      const y = (i / bw) | 0;
      const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      for (const [nx, ny] of neighbours) {
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const ni = ny * bw + nx;
        if (dist[ni] >= 0) continue;
        const gi = ((ny + minY) * width + (nx + minX)) * 4;
        // Only pixels with no annotation at all: dilating over a
        // translucent marker pixel that un-blended well would
        // neighbour-fill (smear) the text under the marker edge.
        if (ax[gi + 3] / 255 > 0.008) continue;
        dist[ni] = dist[i] + 1;
        dilated[ni] = 1;
        queue[qTail++] = ni;
      }
    }
  }
  // Bleed flood: the dilation ring is not past the JPEG chroma
  // bleed of a saturated colour, so fill seeds taken there are
  // tinted and the neighbour fill smears that tint over the whole
  // mask (pink trapezoid above the name label at participant
  // 200% zoom, real device 2026-12-27). Flood outward from the
  // opaque mask through capture pixels tinted like a dominant
  // annotation colour, up to SUBTRACT_BLEED_RADIUS_PX, and mask
  // those too, so seeds sit past the bleed. Only tinted pixels
  // are traversed; translucent annotation pixels (already
  // un-blended) and our own UI are never masked.
  const fgColors = Array.from(fgCounts.entries())
    .sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([key]) => [((key >> 8) & 15) * 16 + 8,
      ((key >> 4) & 15) * 16 + 8, (key & 15) * 16 + 8]);
  {
    if (fgColors.length) {
      const radius = MPShapes.SUBTRACT_BLEED_RADIUS_PX;
      const dist = new Int16Array(bw * bh).fill(-1);
      const queue = new Int32Array(bw * bh);
      let qHead = 0, qTail = 0;
      for (let i = 0; i < bw * bh; i++) {
        if (mask[i]) { dist[i] = 0; queue[qTail++] = i; }
      }
      while (qHead < qTail) {
        const i = queue[qHead++];
        if (dist[i] >= radius) continue;
        const x = i % bw;
        const y = (i / bw) | 0;
        const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
        for (const [nx, ny] of neighbours) {
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
          const ni = ny * bw + nx;
          if (dist[ni] >= 0) continue;
          const gx = nx + minX;
          const gy = ny + minY;
          const gi = (gy * width + gx) * 4;
          if (ax[gi + 3] / 255 > 0.008) continue;
          if (occluded(gx, gy)) continue;
          if (!dilated[ni] && !fgColors.some((fg) =>
            MPShapes.isAnnotationBleed(
              [px[gi], px[gi + 1], px[gi + 2]], fg))) continue;
          dist[ni] = dist[i] + 1;
          dilated[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
  }
  // Fill masked pixels from the nearest known pixel (multi-source
  // BFS over the bounding box). The participant redraws the opaque
  // border/label/sticky at the same place, so this fill only has to
  // avoid a visible fringe at the edges. Seeds are pixels with no
  // annotation at all: translucent annotation pixels (shape edges,
  // marker) were un-blended above, but their residual JPEG tint
  // made them the nearest "known" colour to the label interior,
  // and the fill smeared that tint across the mask (the pink
  // trapezoid, 2026-12-27). Translucent pixels are conduits the
  // fill colour passes through, never seeds and never overwritten
  // (the text under a marker stays readable).
  const known = new Uint8Array(bw * bh);
  const fillColor = new Uint8ClampedArray(bw * bh * 3);
  const queue = new Int32Array(bw * bh);
  let qHead = 0, qTail = 0;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const i = y * bw + x;
      if (dilated[i]) continue;
      const gi = ((y + minY) * width + (x + minX)) * 4;
      if (ax[gi + 3] / 255 > 0.008) continue;
      // Weak bleed past the flood radius is a conduit, not a seed:
      // seeding from it tints the whole fill again.
      if (fgColors.some((fg) => MPShapes.isAnnotationBleed(
        [px[gi], px[gi + 1], px[gi + 2]], fg))) continue;
      known[i] = 1;
      fillColor[i * 3] = px[gi];
      fillColor[i * 3 + 1] = px[gi + 1];
      fillColor[i * 3 + 2] = px[gi + 2];
      queue[qTail++] = i;
    }
  }
  if (!qTail) {
    // The whole bounding box is annotation-tinted (a page whose
    // background matches the annotation colour): fall back to
    // seeding from any non-annotation pixel rather than leaving
    // the baked annotation in place.
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const i = y * bw + x;
        if (dilated[i]) continue;
        const gi = ((y + minY) * width + (x + minX)) * 4;
        if (ax[gi + 3] / 255 > 0.008) continue;
        known[i] = 1;
        fillColor[i * 3] = px[gi];
        fillColor[i * 3 + 1] = px[gi + 1];
        fillColor[i * 3 + 2] = px[gi + 2];
        queue[qTail++] = i;
      }
    }
  }
  while (qHead < qTail) {
    const i = queue[qHead++];
    const x = i % bw;
    const y = (i / bw) | 0;
    const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
    for (const [nx, ny] of neighbours) {
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      const ni = ny * bw + nx;
      if (known[ni]) continue;
      known[ni] = 1;
      fillColor[ni * 3] = fillColor[i * 3];
      fillColor[ni * 3 + 1] = fillColor[i * 3 + 1];
      fillColor[ni * 3 + 2] = fillColor[i * 3 + 2];
      if (dilated[ni]) {
        const ngi = ((ny + minY) * width + (nx + minX)) * 4;
        px[ngi] = fillColor[ni * 3];
        px[ngi + 1] = fillColor[ni * 3 + 1];
        px[ngi + 2] = fillColor[ni * 3 + 2];
      }
      queue[qTail++] = ni;
    }
  }
  shotCtx.putImageData(shot, 0, 0);
  const blob = await shotCanvas.convertToBlob({
    type: 'image/jpeg', quality: 0.68,
  });
  return { dataUrl: await blobToDataUrl(blob), mismatch,
    mismatchPixels, translucentPixels };
}

// Read width/height from a JPEG data URL's SOF marker without decoding
// the whole image. The captured bitmap size is the ground truth for
// the coordinate area participants point at: divided by the host
// devicePixelRatio it gives the CSS size of the captured area, which
// can differ from innerWidth/innerHeight by a classic scrollbar or
// bitmap rounding. Converting participant fractions with innerWidth
// then scales annotations slightly away from the pointed place.
function jpegSize(dataUrl) {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const bin = atob(dataUrl.slice(comma + 1, comma + 1 + 65536));
    if (bin.charCodeAt(0) !== 0xff || bin.charCodeAt(1) !== 0xd8) {
      return null;
    }
    let i = 2;
    while (i + 9 < bin.length) {
      if (bin.charCodeAt(i) !== 0xff) return null;
      const marker = bin.charCodeAt(i + 1);
      const length = (bin.charCodeAt(i + 2) << 8) | bin.charCodeAt(i + 3);
      if (marker >= 0xc0 && marker <= 0xcf &&
          marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return {
          height: (bin.charCodeAt(i + 5) << 8) | bin.charCodeAt(i + 6),
          width: (bin.charCodeAt(i + 7) << 8) | bin.charCodeAt(i + 8),
        };
      }
      i += 2 + length;
    }
  } catch (e) { /* fall through */ }
  return null;
}

let capturingSince = 0;
let captureTickSeq = 0;
async function captureOnce() {
  if (!state.sharing) return;
  if (capturing) {
    // Watchdog: a capture tick whose awaits never settle (hung
    // captureVisibleTab / subtraction on a busy host) must not
    // freeze the participant image for the rest of the meeting
    // while annotations keep flowing the other way
    // (real device 2026-12-23: scroll never arrived, new sticky
    // notes from the participant did).
    if (Date.now() - capturingSince < 3000) return;
    state.captureStats.watchdogResets++;
    capturing = false;
  }
  const page = state.currentPageId ? pages.get(state.currentPageId) : null;
  if (!page || page.tabClosed || page.shareStopped ||
      !page.explicitShared || !sharedTabs.has(page.tabId)) return;
  capturing = true;
  capturingSince = Date.now();
  const captureStartedAt = capturingSince;
  const captureTick = ++captureTickSeq;
  try {
    const tab = await chrome.tabs.get(page.tabId);
    page.splitViewId = splitViewIdOf(tab);
    if (page.splitViewId != null) {
      // Became split while sharing: stop sending screenshots so the
      // partner pane cannot leak. Last safe image stays on participants.
      state.paused = true;
      state.captureStats.pausedReason = 'split';
      setCaptureWarning(SPLIT_WARNING);
      return;
    }
    if (!tab.active || !isTabCurrentPage(page) ||
        canonicalPageUrl(tab.url || '') !== page.canonicalUrl) {
      // Host is looking at a tab we do not share (or the participant
      // page), or the tab navigated to another app page since this
      // capture was queued. Never capture it as this page, and never
      // register the page the tab moved to: only explicit sharing
      // adds a page. A query/hash rewrite of the same page keeps
      // the canonical URL and still captures.
      if (sharedTabs.has(tab.id) && !explicitPageForTab(tab)) {
        noteTabOnUnsharedPage(tab.id);
      }
      refreshHostDisplay();
      return;
    }
    page.url = tab.url || page.url;
    page.title = tab.title || page.title;
    // Same condition as the ホストが表示中 mark: the window must not
    // be minimized (captureVisibleTab would return a stale frame).
    // Focus is not required: the shared tab stays presented while
    // the host operates another window (2026-12-26).
    let hostWindow = null;
    try { hostWindow = await chrome.windows.get(page.windowId); } catch (e) {}
    if (!hostWindow || hostWindow.state === 'minimized') {
      if (applyHostDisplay(null)) broadcastState();
      return;
    }
    if (state.paused && !state.captureWarning) {
      state.paused = false;
      broadcastState();
    }
    // Snapshot the annotation layer, then capture with everything
    // visible on the host screen. The annotations are subtracted
    // from the image below; nothing ever blanks on the host side.
    //
    // Never freeze: a dropped frame is only a short grace period
    // for a scroll to settle. If mismatch / snapshot timeout /
    // subtraction failure persists past MAX_CAPTURE_DROPS ticks,
    // the frame is sent anyway (mismatched pixels neighbour-
    // filled, or the raw capture as a last resort). A slightly
    // imperfect still beats a frozen one while annotations keep
    // moving (real device 2026-12-23: marker scrolled, page image
    // did not).
    const snapshot = await requestAnnotationSnapshot(page.tabId);
    let acceptRawCapture = false;
    if (snapshot.status === 'timeout') {
      if (consecutiveCaptureDrops < MAX_CAPTURE_DROPS) {
        consecutiveCaptureDrops++;
        state.captureStats.consecutiveDrops = consecutiveCaptureDrops;
        state.captureStats.pausedReason = 'snapshot-timeout';
        state.captureStats.droppedSnapshotTimeout++;
        return;
      }
      acceptRawCapture = true;
    }
    let dataUrl = await chrome.tabs.captureVisibleTab(page.windowId, {
      format: 'jpeg',
      quality: 60,
    });
    if (snapshot.dataUrl) {
      // Mismatched frames are repaired and sent, never dropped:
      // the participant applies this frame's rects with this
      // image, so the redraw covers the neighbour fill, and
      // dropping only froze the image while annotations moved
      // (invite panel open / scrolling, 2026-12-23).
      // Subtraction is a full-frame pixel loop in the worker; on a
      // busy host it can take seconds. Past the budget, send the
      // raw capture instead of holding the frame: annotations may
      // double-draw for that frame, but the page image keeps
      // moving with the host's scroll.
      const subtracted = await Promise.race([
        subtractAnnotations(
          dataUrl, snapshot.dataUrl,
          { repairMismatch: true, uiRects: snapshot.uiRects })
          .catch(() => null),
        new Promise((resolve) => setTimeout(() => {
          state.captureStats.subtractTimeouts++;
          resolve('timeout');
        }, 1500)),
      ]);
      if (subtracted === 'timeout') {
        acceptRawCapture = true;
      } else if (!subtracted) {
        if (consecutiveCaptureDrops < MAX_CAPTURE_DROPS) {
          consecutiveCaptureDrops++;
          state.captureStats.consecutiveDrops = consecutiveCaptureDrops;
          state.captureStats.pausedReason = 'error';
          return;
        }
        acceptRawCapture = true;
      } else {
        state.captureStats.lastMismatchRatio =
          subtracted.translucentPixels
            ? subtracted.mismatchPixels / subtracted.translucentPixels
            : 0;
        if (subtracted.mismatch) {
          state.captureStats.repairedMismatch++;
        }
        dataUrl = subtracted.dataUrl;
      }
    }
    if (acceptRawCapture) {
      state.captureStats.acceptedWithoutSnapshot++;
    }
    // A watchdog-reset tick finishing late must not publish its older
    // frame over a newer tick's: participants would see the image
    // (and annotation rects) jump backwards, and a late joiner would
    // be synced the stale still. The newer tick owns publishing now.
    if (captureTick !== captureTickSeq) return;
    // Do not send an unchanged frame. A static page used to stream
    // ~86 frames/min (~7 MiB/min per participant at 1600x1000,
    // measured 2026-12-23) of identical images, multiplied by the
    // participant count on the host's uplink, plus a shrink and a
    // decode per participant each time. Image and rects both
    // identical means participants already show exactly this; a
    // periodic forced resend (10s) bounds how long a disturbed
    // participant image can linger, which is also why no manual
    // redraw button is needed. Scrolling changes the image, so
    // scroll following keeps the 700ms cadence.
    const rectsJson = JSON.stringify(snapshot.rects || null);
    if (page.lastScreenshot === dataUrl &&
        page.lastScreenshotRectsJson === rectsJson &&
        page.lastFrameSentAt &&
        Date.now() - page.lastFrameSentAt < 10000) {
      state.captureStats.skippedUnchanged++;
      consecutiveCaptureDrops = 0;
      state.captureStats.consecutiveDrops = 0;
      state.captureStats.pausedReason = null;
      setCaptureWarning(null);
      return;
    }
    page.lastScreenshotRectsJson = rectsJson;
    page.lastFrameSentAt = Date.now();
    consecutiveCaptureDrops = 0;
    state.captureStats.consecutiveDrops = 0;
    state.captureStats.pausedReason = null;
    state.captureStats.sent++;
    state.captureStats.lastFrameSeq++;
    state.captureStats.lastSentAt = Date.now();
    setCaptureWarning(null);
    if (state.paused) { state.paused = false; broadcastState(); }
    page.lastScreenshot = dataUrl;
    // Rects from the snapshot that preceded this capture: the pair
    // participants apply together. Stored so a late joiner also
    // receives image and positions from the same moment.
    page.lastScreenshotRects = snapshot.rects || null;
    page.screenshotViewport = page.hostViewport
      ? JSON.parse(JSON.stringify(page.hostViewport)) : null;
    const bitmap = jpegSize(dataUrl);
    if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
      // Not simply bitmap/DPR: if the capture bitmap's scale is
      // not the DPR, that invents a too-narrow capture area and
      // every annotation lands offset (see shapes.js).
      const captureCssSize = MPShapes.captureCssSize(
        bitmap.width, bitmap.height, page.hostViewport);
      page.screenshotViewport = {
        ...(page.screenshotViewport || {}),
        captureWidth: bitmap.width,
        captureHeight: bitmap.height,
        captureCssWidth: captureCssSize.width,
        captureCssHeight: captureCssSize.height,
      };
      sendToHostTab(page.tabId, { type: 'capture-size', captureCssSize });
    }
    sendToParticipants({
      type: 'screenshot', pageId: page.pageId, dataUrl,
      viewport: page.screenshotViewport,
      rects: page.lastScreenshotRects,
      frameSeq: state.captureStats.lastFrameSeq,
    });
  } catch (e) {
    // Quota errors (MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND) are transient:
    // keep the last screenshot and retry on the next tick.
    const message = String(e && e.message || e);
    if (!message.includes('MAX_CAPTURE_VISIBLE_TAB')) {
      // Tab closed or not capturable (e.g. chrome:// page). Pause quietly.
      if (!state.paused) {
        state.paused = true;
        broadcastState();
      }
    }
  } finally {
    state.captureStats.lastCaptureMs = Date.now() - captureStartedAt;
    // Only the tick that owns the flag clears it; a watchdog-reset
    // tick finishing late must not clear a newer tick's flag.
    if (capturingSince === captureStartedAt) capturing = false;
  }
}

let captureTickCount = 0;
function startCaptureLoop() {
  stopCaptureLoop();
  captureTickCount = 0;
  refreshHostDisplay();
  // Re-judge host display on the capture cadence as a safety net for
  // missed focus events (worker sleep, minimize/restore); it captures
  // only while a shared tab is actually being displayed.
  // captureVisibleTab quota is 2 calls/sec; stay safely below it.
  captureTimer = setInterval(() => {
    refreshHostDisplay();
    // Host heartbeat (~every 5s): participants use it to tell a
    // silently vanished host (Chrome exit, frozen host page, dead
    // relay) from a meeting where capture is merely paused because
    // the host is looking elsewhere. Without it a still-open data
    // channel could keep a stale image looking live forever.
    if (++captureTickCount % 7 === 0 && state.sharing) {
      // Carry the display judgement too: state broadcasts only go
      // out on change, so a participant that missed one (relay
      // reconnect, reordered delivery) would keep a stale
      // ホストは共有タブを表示していません indefinitely. The
      // heartbeat is on the same ordered channel, so applying it
      // can only move the participant towards the current truth.
      sendToParticipants({
        type: 'host-heartbeat',
        meetingEpoch: state.meetingEpoch,
        at: Date.now(),
        hostDisplayStatus: state.hostDisplayStatus,
        currentPageId: state.hostDisplayStatus === 'presenting'
          ? state.currentPageId : null,
      });
    }
  }, 700);
}

function stopCaptureLoop() {
  // Invalidate any capture already in flight so its result cannot
  // land after sharing stopped (or after a quick reshare).
  captureTickSeq++;
  if (captureTimer != null) {
    clearInterval(captureTimer);
    captureTimer = null;
  }
}

// The capture timer lives in this worker; if the worker was
// restarted or the timer was lost while sharing continues in
// memory, annotation messages still flow but screenshots stop.
// Any sign of life during sharing re-arms the loop.
function ensureCaptureLoop() {
  if (state.sharing && captureTimer == null) startCaptureLoop();
}

async function injectOverlay(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['src/lib/material-icons.js', 'src/lib/shapes.js',
        'src/lib/agent-protocol.js', 'src/content/content.js'],
    });
  } catch (e) {
    // Not injectable (chrome://, Web Store, ...). The page stays registered
    // but without an overlay; capture will pause as well.
  }
}

// Start sharing, or explicitly add the page a tab currently shows.
// This is the only path that makes a page shared; navigation inside
// a tab never does.
async function addSharedTab(tabId, options) {
  await restoreSessionSnapshot();
  // Integrity: sharing=true with no shared tab is an impossible
  // leftover (the last shared tab vanished without the normal stop
  // path). End it as interrupted first so the clean-start rule
  // below applies instead of inheriting the old meeting.
  if (state.sharing && sharedTabs.size === 0) {
    stopAllSharing();
  }
  const tab = await chrome.tabs.get(tabId);
  if (splitViewIdOf(tab) != null) {
    setCaptureWarning(SPLIT_WARNING);
    broadcastState();
    return { ok: false, error: SPLIT_WARNING };
  }
  // A new meeting starts clean (host decision 2026-12-23): when the
  // previous meeting has ended, its annotations/pages/roster are
  // cleared here, at the moment sharing starts again. Until this
  // moment they stay available for saving/exporting after the stop
  // (with the unsaved close warning), and the only way back after
  // this point is deliberately loading the saved archive, which
  // marks restored annotations carriedOver. Adding a tab while a
  // meeting is already running never clears anything.
  // Clean start is guaranteed, not procedure-dependent: whatever
  // leftover an abnormal end left behind (ended phase, annotations,
  // pages, roster), starting a new meeting without explicitly
  // resuming clears it. Resuming passes preserveEndedSession.
  if (!state.sharing && state.phase !== 'waiting' &&
      !(options && options.preserveEndedSession) &&
      (state.phase === 'ended' || objects.size > 0 || pages.size > 0 ||
       state.sessionStartedAt)) {
    clearEndedSession({
      preserveOwnerIds: options && options.preserveOwnerIds,
    });
  }
  sharedTabs.add(tabId);
  if (!state.sessionStartedAt) state.sessionStartedAt = Date.now();
  const pageIsNew = !pages.has(pageIdFor(tab.id, tab.url || ''));
  const page = ensurePage(tab, { explicit: true });
  if (state.sessionActive && pageIsNew) {
    // Resharing the same page from a different tab: move its
    // annotations (and last screenshot) to the new page entry so
    // they show again, without marking them carried over.
    const canonical = page.canonicalUrl ||
      canonicalPageUrl(page.url || '');
    const oldPage = sortedPages().find((candidate) =>
      candidate.pageId !== page.pageId && candidate.shareStopped &&
      (candidate.canonicalUrl ||
        canonicalPageUrl(candidate.url || '')) === canonical);
    if (oldPage) {
      if (!page.lastScreenshot && oldPage.lastScreenshot) {
        page.lastScreenshot = oldPage.lastScreenshot;
        page.lastScreenshotRects = oldPage.lastScreenshotRects || null;
        page.screenshotViewport = oldPage.screenshotViewport || null;
      }
      for (const obj of objects.values()) {
        if (obj.pageId === oldPage.pageId) {
          const oldRev = obj.rev;
          obj.pageId = page.pageId;
          obj.pageUrl = page.url;
          obj.pageTitle = page.title;
          obj.rev = ++objectRevSeq;
          // Keep the copied screenshot's rect for this annotation
          // in step, but only when it matched the pre-move rev.
          for (const rect of page.lastScreenshotRects || []) {
            if (rect.id === obj.id && rect.rev === oldRev) {
              rect.rev = obj.rev;
            }
          }
        }
      }
      pages.delete(oldPage.pageId);
      sendToParticipants({
        type: 'sync',
        objects: Array.from(objects.values()),
        generation: objectGeneration,
        state: publicState(),
      });
      if (page.lastScreenshot) {
        sendToParticipants({
          type: 'screenshot',
          pageId: page.pageId,
          dataUrl: page.lastScreenshot,
          rects: page.lastScreenshotRects || null,
          viewport: page.screenshotViewport ||
            page.hostViewport || null,
        });
      }
    }
  }
  if (!state.sharing && state.phase !== 'waiting') {
    state.overlayVisible = true;
    // A fresh epoch for every meeting (including a resumed one):
    // connections from the ended meeting were disconnected at the
    // end, and anyone waiting explicitly for this meeting joined
    // for exactly this epoch.
    state.meetingEpoch++;
  }
  state.sharing = true;
  state.sessionActive = true;
  state.phase = 'active';
  state.endedReason = null;
  state.sessionInterrupted = false;
  state.restoredFromSnapshot = false;
  state.sessionEndedAt = null;
  state.paused = true;
  state.currentPageId = null;
  state.hostDisplayStatus = 'none';
  await injectOverlay(tabId);
  // The host may have stopped sharing (or stopped this tab) while
  // the overlay was being injected; do not restart the capture loop
  // or report success for a meeting that already ended.
  if (!state.sharing || !sharedTabs.has(tabId)) {
    broadcastState();
    return { ok: false, error: '共有が停止されました' };
  }
  startCaptureLoop();
  broadcastState();
  // Sharing a tab again brings its annotations back on the
  // participant side, including a tab that was hidden from
  // participants while stopped (they dropped their copies when
  // it disappeared). The still image rides along so the
  // annotations are not floating on an empty screen until the
  // next capture.
  sendToParticipants({
    type: 'sync',
    objects: Array.from(objects.values()),
    generation: objectGeneration,
    state: publicState(),
  });
  if (page.lastScreenshot) {
    sendToParticipants({
      type: 'screenshot',
      pageId: page.pageId,
      dataUrl: page.lastScreenshot,
      rects: page.lastScreenshotRects || null,
      viewport: page.screenshotViewport || page.hostViewport || null,
    });
  }
  refreshLaunchers();
  // The added tab is presented only if its window is focused and not
  // minimized right now; refreshHostDisplay decides.
  refreshHostDisplay();
  // Give the content script a moment to connect, then sync its page.
  setTimeout(() => syncHost(tabId), 300);
  return { ok: true, sharing: true };
}

function refreshLaunchers() {
  const send = () => {
    chrome.tabs.query({}).then((tabs) => {
      for (const tab of tabs) {
        if (isShareableUrl(tab.url)) {
          chrome.tabs.sendMessage(tab.id, { type: 'launcher-refresh' })
            .catch(() => {});
        }
      }
    }).catch(() => {});
  };
  send();
  // A single refresh right at stop time can be lost in a real SPA
  // page (Loop re-rendering, focus moving, the overlay tearing down
  // at the same moment): on the real device the launcher then never
  // came back after stopping (2026-12-22). Re-send shortly after so
  // the button reliably returns; refresh is idempotent.
  setTimeout(send, 400);
  setTimeout(send, 1200);
}

// Close every participant transport after the whole meeting ends
// (host decision 2026-12-23): ending sharing must not leave a live
// connection that silently rejoins the next meeting when the host
// shares again. Rejoining takes a fresh join code (or a fresh
// manual code exchange). This is deliberately different from an
// unexpected communication drop during a meeting, where the
// connection is kept and recovery is automatic. Local ports are
// disconnected here; remote data channels live in the host page,
// which is told to close its peers and its join acceptance (so the
// old code cannot be used for the next meeting either).
function disconnectAllParticipantsAfterMeetingEnd(reason) {
  const endedAt = state.sessionEndedAt || Date.now();
  for (const port of Array.from(participantPorts)) {
    const ownerId = participantSources.get(port._mpSourceKey);
    participantPorts.delete(port);
    greetedParticipantPorts.delete(port);
    localParticipants.delete(port);
    unregisterPresence(port._mpSourceKey, 'meeting-ended');
    dropViewingIfGone(ownerId);
    try { port.disconnect(); } catch (e) { /* already gone */ }
  }
  for (const [peerId, virtual] of Array.from(remoteParticipants)) {
    meetingEndedPeerIds.add(peerId);
    while (meetingEndedPeerIds.size > 500) {
      meetingEndedPeerIds.delete(meetingEndedPeerIds.values().next().value);
    }
    const ownerId = participantSources.get('remote:' + peerId);
    greetedParticipantPorts.delete(virtual);
    remoteParticipants.delete(peerId);
    remotePeerRelay.delete(peerId);
    const info = remotePeerInfo.get(peerId);
    if (info) info.status = 'closed';
    unregisterPresence('remote:' + peerId, 'meeting-ended');
    dropViewingIfGone(ownerId);
  }
  // The old join code dies with the meeting, even if a host page
  // is frozen and never processes the message below.
  for (const relay of joinAcceptanceByRelay.keys()) {
    joinAcceptanceByRelay.set(relay,
      { open: false, code: null, expiresAt: null });
  }
  refreshJoinAcceptance();
  for (const relay of hostRelayPorts) {
    try {
      relay.postMessage({
        type: 'meeting-ended',
        reason: reason || 'host-stopped',
        meetingEpoch: state.meetingEpoch,
        endedAt,
      });
    } catch (e) { /* page gone */ }
  }
}

// Stop sharing every tab but keep the session: participants stay
// connected, the invite code stays valid, annotations stay, and
// sharing again resumes for the same participants with no new
// code. Ending the session is endSession below.
// options.hideAllPages: the host pressed 「全ての共有を停止」
// (or stopped the last tab) with the stopped-tab setting on
// 'hide': every listed page leaves the participant side.
// options.hidePageIds: only those pages (the per-tab
// 「参加者側からも消す」 on the last shared tab). Closing a tab
// or window and ending the session pass neither: those are not
// the host's stop operation, so pages stay as they were and the
// host can still hide one by hand afterwards.
function stopAllSharing(options) {
  if (!state.sharing) return false;
  const hideAll = !!(options && options.hideAllPages);
  const hideIds = new Set((options && options.hidePageIds) || []);
  state.sharing = false;
  state.phase = 'waiting';
  state.paused = false;
  state.currentPageId = null;
  state.hostDisplayStatus = 'none';
  state.captureWarning = null;
  participantViewing.clear();
  sharedTabs.clear();
  hostTabOnUnsharedPage.clear();
  for (const page of pages.values()) {
    page.shareStopped = true;
    page.explicitShared = false;
    if (hideAll || hideIds.has(page.pageId)) {
      page.hiddenFromParticipants = true;
    }
  }
  stopCaptureLoop();
  sendToAllHosts({ type: 'stop' });
  hostPorts.clear();
  hostTabPage.clear();
  broadcastState();
  refreshLaunchers();
  persistSessionSnapshot().catch(() => {});
  return true;
}

function endSession(reason) {
  const wasSharing = state.sharing || state.sessionActive;
  state.sharing = false;
  state.sessionActive = false;
  state.sessionStarted = false;
  if (wasSharing) {
    state.sessionEndedAt = Date.now();
    if (objects.size > 0) touchArchive();
    // Anything other than the host's own stop operation is an
    // interruption: the leftover annotations are offered for
    // resume/save/discard, and never block the next meeting.
    state.sessionInterrupted = reason !== 'host-stopped' &&
      reason != null;
  }
  // A repeated stop (popup / host button after the session already
  // ended, possibly after the archive was saved) must not flip a
  // saved archive back to unsaved: nothing changed (2026-12-23).
  state.phase = 'ended';
  state.endedReason = wasSharing
    ? (reason || 'host-stopped') : state.endedReason || 'host-stopped';
  state.paused = false;
  state.currentPageId = null;
  state.hostDisplayStatus = 'none';
  state.captureWarning = null;
  participantViewing.clear();
  sharedTabs.clear();
  hostTabOnUnsharedPage.clear();
  for (const page of pages.values()) {
    page.shareStopped = true;
    page.explicitShared = false;
  }
  stopCaptureLoop();
  sendToAllHosts({ type: 'stop' });
  // Forget the host ports before broadcasting, so the state broadcast
  // cannot reach a torn-down overlay and resurrect it. Pages and
  // annotations are kept (below) for export and for restarting.
  hostPorts.clear();
  hostTabPage.clear();
  // Tell participants explicitly before disconnecting them, so the
  // intentional end is never mistaken for an abnormal disconnect.
  // Pages and annotations stay on the participant screen for
  // PDF/PNG/Markdown export; the connection itself is then closed
  // and the join code invalidated, so sharing again later does not
  // silently revive this meeting's participants (2026-12-23).
  if (wasSharing) {
    markParticipantsMeetingEnded();
    sendToParticipants({
      type: 'sharing-ended',
      reason: state.endedReason,
      meetingEpoch: state.meetingEpoch,
      state: publicState(),
    }, null, { allowUngreeted: true });
  }
  broadcastState();
  if (wasSharing) {
    disconnectAllParticipantsAfterMeetingEnd(state.endedReason);
    // Roster/acceptance after the disconnect, for the host page.
    broadcastState();
  }
  refreshLaunchers();
  // Persist immediately, not debounced: an abnormal end may be
  // followed by the browser closing at any moment.
  persistSessionSnapshot().catch(() => {});
}

// Stop sharing one tab from that tab's own overlay. With several tabs
// shared, only this tab stops: participants keep the session, this
// page stays listed as share-stopped with its annotations, and no
// new annotations are accepted on it. Stopping the last shared tab
// stops all sharing but keeps the session (see stopAllSharing).
function stopSharingTab(tabId, options) {
  if (!sharedTabs.has(tabId)) return false;
  // The stopped-tab setting applies to every host stop press,
  // including the shared tab bar's 「共有を停止」. An explicit
  // per-tab hide hides only that tab, whatever the setting.
  const hideThisTab = !!(options && options.hideFromParticipants) ||
    state.settings.stoppedTabVisibility === 'hide';
  if (sharedTabs.size <= 1) {
    // Stopping the last tab is stopping all sharing: with the
    // setting on 'hide' every listed page leaves the
    // participant side; an explicit hide of just this tab
    // leaves the other retained pages as they were.
    if (options && options.hideFromParticipants) {
      const ids = Array.from(pages.values())
        .filter((page) => page.tabId === tabId)
        .map((page) => page.pageId);
      stopAllSharing({ hidePageIds: ids });
    } else {
      stopAllSharing({ hideAllPages: hideThisTab });
    }
    return true;
  }
  sharedTabs.delete(tabId);
  hostTabOnUnsharedPage.delete(tabId);
  for (const page of pages.values()) {
    if (page.tabId === tabId) {
      page.shareStopped = true;
      page.explicitShared = false;
      if (hideThisTab) page.hiddenFromParticipants = true;
    }
  }
  const current = state.currentPageId ? pages.get(state.currentPageId) : null;
  if (current && current.tabId === tabId) applyHostDisplay(null);
  state.captureWarning = null;
  sendToHostTab(tabId, { type: 'stop' });
  hostPorts.delete(tabId);
  hostTabPage.delete(tabId);
  broadcastState();
  refreshLaunchers();
  refreshHostDisplay();
  // The hidden flag must survive a worker restart right after
  // this stop, not only the next scheduled snapshot.
  if (hideThisTab) persistSessionSnapshot().catch(() => {});
  return true;
}

// 「参加者側からも消す」: remove one tab (all its pages) from
// the participant list and screen right away, in either
// setting — the escape hatch for a tab shared by mistake. If
// the tab is still shared it stops first. Annotations and the
// last image stay on the host; sharing the tab again brings
// the tab and its annotations back (host decision 2026-12-27).
function hideTabFromParticipants(pageId, tabId) {
  const target = pageId ? pages.get(pageId) : null;
  const rawTabId = target ? target.tabId : tabId;
  // Restored pages carry tabId -1 (no real tab): they must be
  // hidden one page at a time, never grouped by that -1
  // (Greptile review 2026-12-27).
  const effectiveTabId =
    typeof rawTabId === 'number' && rawTabId >= 0 ? rawTabId : null;
  const targets = Array.from(pages.values()).filter((page) =>
    target && effectiveTabId == null
      ? page.pageId === target.pageId
      : page.tabId === effectiveTabId);
  if (targets.length === 0) return false;
  if (effectiveTabId != null && sharedTabs.has(effectiveTabId)) {
    stopSharingTab(effectiveTabId, { hideFromParticipants: true });
    return true;
  }
  for (const page of targets) page.hiddenFromParticipants = true;
  broadcastState();
  persistSessionSnapshot().catch(() => {});
  return true;
}

// 「表示」: bring a hidden stopped tab back to the participant
// list and screen without resuming the share. Participants
// dropped their copies while it was hidden, so re-sync them
// (objects and last image) after clearing the flag.
function showTabToParticipants(pageId, tabId) {
  const target = pageId ? pages.get(pageId) : null;
  const rawTabId = target ? target.tabId : tabId;
  const effectiveTabId =
    typeof rawTabId === 'number' && rawTabId >= 0 ? rawTabId : null;
  const targets = Array.from(pages.values()).filter((page) =>
    target && effectiveTabId == null
      ? page.pageId === target.pageId
      : page.tabId === effectiveTabId);
  if (targets.length === 0) return false;
  for (const page of targets) page.hiddenFromParticipants = false;
  broadcastState();
  for (const port of participantPorts) syncParticipant(port);
  for (const port of remoteParticipants.values()) {
    syncParticipant(port);
  }
  persistSessionSnapshot().catch(() => {});
  return true;
}

// Bring a listed tab to the front from the host page's tab list.
// A share-stopped tab that still exists can be focused after sharing
// ends, so the host can look at it again; only a closed tab cannot.
// The host page also sends tabId/url/title: if the service worker
// restarted after sharing ended, its in-memory page map is empty but
// the rendered list still knows which browser tab the row meant.
async function focusSharedTab(pageId, fallback) {
  const page = pages.get(pageId);
  const tabId = page ? page.tabId
    : (fallback && Number.isInteger(fallback.tabId) ? fallback.tabId : null);
  if (page && page.tabClosed) {
    throw new Error(
      'このタブは既に閉じられています。注釈は一覧に残っています。' +
      'もう一度見たい場合は、ブラウザの履歴から開き直してください。');
  }
  if (tabId == null) {
    throw new Error(
      'この一覧の情報が古くなっています。セッション画面を再読み込みして、' +
      'もう一度題名を選んでください。');
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (e) {
    if (page) page.tabClosed = true;
    broadcastState();
    throw new Error(
      'このタブは既に閉じられています。注釈は一覧に残っています。' +
      'もう一度見たい場合は、ブラウザの履歴から開き直してください。');
  }
  // Tab ids can be reused after a restart. If the row's URL no longer
  // matches, do not silently focus an unrelated tab.
  const expectedUrl = page ? page.url : (fallback && fallback.url);
  if (!page && expectedUrl && tab.url &&
      canonicalPageUrl(tab.url) !== canonicalPageUrl(expectedUrl)) {
    throw new Error(
      'この一覧の情報が古くなっています。セッション画面を再読み込みして、' +
      'もう一度題名を選んでください。');
  }
  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  if (page) {
    page.windowId = tab.windowId;
    page.tabClosed = false;
  }
  focusedWindowId = tab.windowId;
  await refreshHostDisplay();
  return { ok: true };
}

function setOverlayVisible(visible) {
  state.overlayVisible = visible;
  broadcastState();
}

function setAnnotationsEnabled(pageId, enabled) {
  const page = pages.get(pageId);
  if (!page) return;
  page.annotationsEnabled = !!enabled;
  broadcastState();
}

function clearObjects() {
  // Bump the generation first: an upsert created before this clear
  // but still in flight from a participant must be rejected, not
  // resurrect one annotation after the host cleared them all.
  objectGeneration++;
  archiveRev++;
  for (const id of objects.keys()) {
    rememberDeletedObject(id, ++objectRevSeq);
  }
  objects.clear();
  state.unsavedArchive = false;
  schedulePersistSession();
  const msg = { type: 'clear-objects', generation: objectGeneration };
  sendToAllHosts(msg);
  sendToParticipants(msg);
  broadcastState();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'participant') {
    port._mpSourceKey = 'local:' + (++localSourceSeq);
    participantPorts.add(port);
    // No sync yet: the page first claims its color, confirms its
    // name at the gate, and says hello; sync happens then.
    port.onDisconnect.addListener(() => {
      const ownerId = participantSources.get(port._mpSourceKey);
      participantPorts.delete(port);
      greetedParticipantPorts.delete(port);
      localParticipants.delete(port);
      unregisterPresence(port._mpSourceKey);
      dropViewingIfGone(ownerId);
      broadcastState();
    });
    port.onMessage.addListener(async (msg) => {
      // A restarted worker must restore the snapshot before the
      // first hello syncs, or the participant would be synced an
      // empty meeting and never see the leftover annotations.
      await restoreSessionSnapshot();
      ensureCaptureLoop();
      handleParticipantMessage(msg, port);
    });
  } else if (port.name === 'host-relay') {
    hostRelayPorts.add(port);
    restoreSessionSnapshot().then(() => {
      try {
        port.postMessage({ type: 'state', state: publicState() });
      } catch (e) { /* page gone */ }
    });
    for (const tabId of pendingInviteTabIds) {
      try {
        port.postMessage({ type: 'invite-link-request', tabId });
      } catch (e) { /* page gone */ }
    }
    pendingInviteTabIds.clear();
    port.onDisconnect.addListener(() => {
      hostRelayPorts.delete(port);
      joinAcceptanceByRelay.delete(port);
      refreshJoinAcceptance();
      // The data channels for peers owned by this page lived in it,
      // so those remote participants are gone with it. Peers owned
      // by another open host page keep their channels and stay.
      // Known people are remembered, so rejoining later is still
      // recognised as a rejoin.
      const gonePeerIds = Array.from(remotePeerRelay.entries())
        .filter(([, relay]) => relay === port)
        .map(([peerId]) => peerId);
      const goneOwners = gonePeerIds
        .map((peerId) => participantSources.get('remote:' + peerId));
      for (const peerId of gonePeerIds) {
        const virtual = remoteParticipants.get(peerId);
        if (virtual) greetedParticipantPorts.delete(virtual);
        remoteParticipants.delete(peerId);
        remotePeerRelay.delete(peerId);
        remotePeerInfo.delete(peerId);
        unregisterPresence('remote:' + peerId);
      }
      for (const ownerId of goneOwners) dropViewingIfGone(ownerId);
      broadcastState();
    });
    port.onMessage.addListener(async (msg) => {
      await restoreSessionSnapshot();
      ensureCaptureLoop();
      handleRelayMessage(msg, port);
    });
  } else if (port.name === 'host') {
    const tabId = port.sender && port.sender.tab && port.sender.tab.id;
    if (tabId == null) return;
    hostPorts.set(tabId, port);
    const pendingPanel = pendingInvitePanels.get(tabId);
    if (pendingPanel) {
      pendingInvitePanels.delete(tabId);
      try { port.postMessage(pendingPanel); } catch (e) { /* gone */ }
    }
    restoreSessionSnapshot().then(() => syncHost(tabId));
    port.onDisconnect.addListener(() => {
      if (hostPorts.get(tabId) === port) hostPorts.delete(tabId);
    });
    port.onMessage.addListener((msg) => handleHostMessage(msg, tabId));
  }
});

function handleRelayMessage(msg, relayPort) {
  if (!msg || !msg.type) return;
  if (msg.type === 'remote-open') {
    if (meetingEndedPeerIds.has(msg.peerId)) return;
    const virtual = remoteVirtualPort(msg.peerId);
    remoteParticipants.set(msg.peerId, virtual);
    if (relayPort) remotePeerRelay.set(msg.peerId, relayPort);
    const info = remotePeerInfo.get(msg.peerId) || {};
    remotePeerInfo.set(msg.peerId, { ...info, status: 'connected' });
    // Sync waits for hello (color claim + name gate first), exactly
    // like the local participant page.
    broadcastState();
  } else if (msg.type === 'remote-message') {
    if (meetingEndedPeerIds.has(msg.peerId)) return;
    // Only the relay page holding this peer's data channel may speak
    // for it; a second host page must not inject or duplicate.
    const owner = remotePeerRelay.get(msg.peerId);
    if (owner && relayPort && owner !== relayPort) return;
    if (!owner && relayPort) remotePeerRelay.set(msg.peerId, relayPort);
    const virtual = remoteParticipants.get(msg.peerId);
    if (virtual) handleParticipantMessage(msg.msg, virtual);
  } else if (msg.type === 'remote-close') {
    const owner = remotePeerRelay.get(msg.peerId);
    if (owner && relayPort && owner !== relayPort) return;
    const ownerId = participantSources.get('remote:' + msg.peerId);
    const virtual = remoteParticipants.get(msg.peerId);
    // Duplicate close after a meeting end: the presence event is
    // already 'meeting-ended'; never overwrite it with a drop.
    if (!virtual && meetingEndedPeerIds.has(msg.peerId)) return;
    if (virtual) greetedParticipantPorts.delete(virtual);
    remoteParticipants.delete(msg.peerId);
    remotePeerRelay.delete(msg.peerId);
    unregisterPresence('remote:' + msg.peerId, msg.reason);
    dropViewingIfGone(ownerId);
    const info = remotePeerInfo.get(msg.peerId);
    if (info && info.status !== 'closed') info.status = 'disconnected';
    broadcastState();
  } else if (msg.type === 'remote-peer-status') {
    const info = remotePeerInfo.get(msg.peerId) || {};
    remotePeerInfo.set(msg.peerId, {
      ...info,
      status: msg.status,
      name: msg.name || info.name || null,
      method: msg.method || info.method || null,
    });
    broadcastState();
  } else if (msg.type === 'join-acceptance') {
    if (relayPort) {
      joinAcceptanceByRelay.set(relayPort, msg.acceptance ||
        { open: false, code: null, expiresAt: null });
      refreshJoinAcceptance();
      if (state.joinAcceptance.open) {
        state.sessionActive = true;
        state.sessionStarted = true;
      }
    }
    broadcastState();
  } else if (msg.type === 'invite-link-result') {
    const resolve = pendingInviteResolvers.get(msg.tabId);
    if (resolve) {
      resolve({ link: msg.link || null, error: msg.error || null });
    } else if (msg.tabId != null) {
      sendToHostTab(msg.tabId, {
        type: 'invite-link-result',
        link: msg.link || null,
        error: msg.error || null,
      });
    }
  }
}

function handleParticipantMessage(msg, port) {
  if (!msg || !msg.type) return;
  if (msg.type === 'identity-claim' && msg.identity) {
    // Before the name gate: assign (or return) this participant's
    // unique color so the gate can show the color and default name
    // that will actually be used. Agent participants claim through
    // the same path with kind: 'agent'.
    const assignment = reserveParticipantColor({
      ownerId: msg.identity.ownerId,
      preferredColor: msg.identity.color,
      name: msg.identity.nameCustom ? msg.identity.name : null,
      kind: msg.identity.kind,
      method: port.peerId ? 'remote' : 'local',
    });
    try {
      port.postMessage({
        type: 'identity-assignment',
        assignment,
        settings: { ...state.settings },
      });
    } catch (e) { /* port gone */ }
    return;
  }
  if (msg.type === 'heartbeat') {
    const ownerId = senderOwnerId(port);
    const person = ownerId ? knownParticipants.get(ownerId) : null;
    if (person) person.lastSeenAt = Date.now();
    return;
  }
  if (msg.type === 'leave') {
    // Explicit 退出する. Record it before the transport closes so
    // it is never reported as a browser close / network drop.
    const sourceKey = port._mpSourceKey;
    const ownerId = senderOwnerId(port);
    voluntaryLeaveSources.add(sourceKey);
    greetedParticipantPorts.delete(port);
    unregisterPresence(sourceKey, 'left');
    dropViewingIfGone(ownerId);
    if (port.peerId) {
      sendToRelayForPeer(port.peerId, {
        type: 'remote-leave', peerId: port.peerId,
      });
    }
    broadcastState();
    return;
  }
  if (msg.type === 'hello' && msg.identity) {
    // A participant introducing itself (name/color/owner id). The
    // ownerId is stable per browser, so this is also where a rejoin
    // after a network drop is recognised as the same person.
    const person = registerPresence(
      port._mpSourceKey, msg.identity, port.peerId ? 'remote' : 'local');
    greetedParticipantPorts.add(port);
    // Rejoining under a settled name that differs from the labels on
    // annotations placed earlier: bring the stored labels along, or
    // the roster and the annotation labels disagree for everyone.
    let renamedObjects = false;
    if (person) {
      for (const obj of objects.values()) {
        if (obj.ownerId === person.ownerId &&
            obj.ownerName !== person.name) {
          obj.ownerName = person.name;
          renamedObjects = true;
        }
      }
      if (renamedObjects && state.sessionStartedAt) touchArchive();
    }
    if (person) {
      // Confirm the authoritative assignment (it can differ from the
      // claim only if a reservation expired during a very long name
      // gate) and only now sync the screen and annotations.
      try {
        port.postMessage({
          type: 'identity-assignment',
          assignment: {
            ownerId: person.ownerId,
            color: person.color,
            defaultName: person.defaultName || null,
            kind: person.kind || 'human',
          },
          settings: { ...state.settings },
        });
      } catch (e) { /* port gone */ }
    }
    syncParticipant(port);
    if (renamedObjects && person) {
      const renameMsg = {
        type: 'identity', ownerId: person.ownerId, name: person.name,
      };
      sendToAllHosts(renameMsg);
      sendToParticipants(renameMsg, port);
      schedulePersistSession();
    }
    if (state.sharing) captureOnce();
    if (!port.peerId) {
      localParticipants.set(port, {
        ...msg.identity,
        color: person ? person.color : msg.identity.color,
      });
      broadcastState();
    }
    if (port.peerId) {
      const info = remotePeerInfo.get(port.peerId) || {};
      remotePeerInfo.set(port.peerId, {
        ...info, status: 'connected', name: msg.identity.name,
        ownerId: msg.identity.ownerId,
        color: person ? person.color : msg.identity.color,
      });
      sendToRelayForPeer(port.peerId, {
        type: 'remote-peer-info',
        peerId: port.peerId,
        name: msg.identity.name,
      });
      broadcastState();
    }
    return;
  }
  if (msg.type === 'viewing') {
    // Which shared page this participant is looking at (following
    // the host or pinned).
    const ownerId = senderOwnerId(port);
    const page = pages.get(msg.pageId);
    if (!ownerId || !page || !senderEpochIsCurrent(port)) return;
    const person = knownParticipants.get(ownerId);
    const prev = participantViewing.get(ownerId);
    participantViewing.set(ownerId, {
      ownerId,
      name: person ? person.name : '名前未定',
      color: person ? person.color : null,
      pageId: page.pageId,
      followMode: !!msg.followMode,
      updatedAt: Date.now(),
    });
    if (!prev || prev.pageId !== page.pageId ||
        prev.followMode !== !!msg.followMode) {
      broadcastViewing();
    }
    return;
  }
  if (msg.type === 'object-upsert' && msg.object) {
    // Only the owner may create or change an object. Ownership is the
    // ownerId, so a rejoined participant (same ownerId) can keep
    // editing what they placed before disconnecting, and nobody else
    // can touch it. The sender must have completed hello on this
    // connection: a port still at the name gate, or one that already
    // left, must not annotate as (or as if it were) anyone. An
    // upsert from an older generation (created before a clear-all
    // or in the previous meeting) and a stale move for a deleted
    // annotation are rejected the same way, so the sender drops its
    // local copy and every screen agrees.
    const sender = senderOwnerId(port);
    const existingObj = objects.get(msg.object.id);
    if (!sender || !senderEpochIsCurrent(port) ||
        msg.object.ownerId !== sender ||
        (existingObj && existingObj.ownerId !== sender) ||
        (msg.object.generation != null &&
          msg.object.generation !== objectGeneration) ||
        (!existingObj && deletedObjectRevs.has(msg.object.id))) {
      try {
        port.postMessage({ type: 'object-rejected', id: msg.object.id });
      } catch (e) { /* port gone */ }
      return;
    }
    // An identical re-send of an already-stored annotation (its
    // acknowledgement was lost and the sender retried) is not a
    // new placement: acknowledge the stored object instead of
    // running the page-acceptance check, which would reject it
    // merely because the host has since switched tabs -- and the
    // sender would report a placed annotation as rejected.
    if (existingObj && ['pageId','ownerId','ownerName','color',
        'type','x','y','w','h','text','symbol','lineStyle',
        'arrow','fx1','fy1','fx2','fy2','groupId'].every((key) =>
        (existingObj[key] || null) === (msg.object[key] || null))) {
      try {
        port.postMessage({
          type: 'object-upsert', object: existingObj,
          generation: objectGeneration,
        });
      } catch (e) { /* port gone */ }
      return;
    }
    const page = pages.get(msg.object.pageId);
    if (!state.sharing || !page || !page.annotationsEnabled || page.tabClosed ||
        page.shareStopped || !page.explicitShared ||
        !sharedTabs.has(page.tabId) || !isTabCurrentPage(page)) {
      // Comments are not accepted on that page; tell the sender to drop it.
      try {
        port.postMessage({ type: 'object-rejected', id: msg.object.id });
      } catch (e) { /* port gone */ }
      return;
    }
    // Page identity is authoritative here, whatever the sender claimed.
    msg.object.pageUrl = page.url;
    msg.object.pageTitle = page.title;
    // Creation time and resolution state are authoritative here too:
    // a move/resize/recolor upsert must not reset them, and an
    // annotation restored from an archive keeps its original time.
    if (existingObj) {
      msg.object.createdAt = existingObj.createdAt || null;
      msg.object.resolved = !!existingObj.resolved;
      msg.object.resolvedBy = existingObj.resolvedBy || null;
      msg.object.resolvedAt = existingObj.resolvedAt || null;
      msg.object.carriedOver = !!existingObj.carriedOver;
    } else if (!msg.object.createdAt) {
      msg.object.createdAt = Date.now();
    }
    // An identical re-send (reconnect/sync echo) is not a change:
    // it must not flip a saved archive back to unsaved.
    const changed = !existingObj || ['pageId','ownerId','ownerName',
      'color','type','x','y','w','h','text','symbol','lineStyle',
      'arrow','fx1','fy1','fx2','fy2','groupId'].some((key) =>
        existingObj[key] !== msg.object[key]);
    msg.object.rev = ++objectRevSeq;
    msg.object.generation = objectGeneration;
    msg.generation = objectGeneration;
    objects.set(msg.object.id, msg.object);
    if (changed) touchArchive();
    schedulePersistSession();
    if (isTabCurrentPage(page)) sendToHostTab(page.tabId, msg);
    // Echo to the sender too: if a wholesale sync (archive import,
    // resume) reached the creator after they sent this but before it
    // was processed, the sync wiped their local copy; the echo is
    // what restores it so creator and everyone else agree. The
    // revision lets the creator ignore an echo older than a newer
    // local state.
    sendToParticipants(msg);
    broadcastState();
  } else if (msg.type === 'object-delete') {
    // Only the owner, on a greeted connection in the current
    // meeting. After the whole meeting ends participants are
    // disconnected, so a late delete/resolve cannot change the
    // kept record; stopping one tab of several keeps the session
    // (and this path) alive as before.
    const existing = objects.get(msg.id);
    const sender = senderOwnerId(port);
    if (!existing || !sender || !senderEpochIsCurrent(port) ||
        existing.ownerId !== sender) return;
    objects.delete(msg.id);
    msg.rev = ++objectRevSeq;
    msg.generation = objectGeneration;
    rememberDeletedObject(msg.id, msg.rev);
    schedulePersistSession();
    if (objects.size === 0) {
      state.unsavedArchive = false;
      archiveRev++;
    } else {
      touchArchive();
    }
    const page = pages.get(existing.pageId);
    if (page && isTabCurrentPage(page)) sendToHostTab(page.tabId, msg);
    sendToParticipants(msg);
    broadcastState();
  } else if (msg.type === 'object-resolve') {
    // The annotation's owner may mark it resolved / reopen it. The
    // host does the same from the host page (runtime message).
    const existing = objects.get(msg.id);
    const sender = senderOwnerId(port);
    if (!existing || !sender || !senderEpochIsCurrent(port) ||
        existing.ownerId !== sender) return;
    const person = knownParticipants.get(sender);
    setObjectResolved(existing, !!msg.resolved,
      person ? person.name : existing.ownerName);
  } else if (msg.type === 'pointer') {
    // The pointer always carries the assigned participant color, never
    // a color picked for an annotation, and the sender's real
    // identity: an ungreeted or departed connection cannot draw as
    // someone else.
    const sender = senderOwnerId(port);
    if (!sender || !senderEpochIsCurrent(port)) return;
    const person = knownParticipants.get(sender);
    msg.ownerId = sender;
    if (person) {
      msg.ownerName = person.name;
      if (person.color) msg.color = person.color;
    }
    const page = pages.get(msg.pageId);
    if (msg.ended && state.sessionActive && !state.sharing && page) {
      // Sharing stopped mid-drag: still relay the release so other
      // participants' trails end and disappear on schedule.
      sendToParticipants(msg, port);
    } else if (state.sharing && page &&
        (page.annotationsEnabled || msg.ended) &&
        !page.tabClosed &&
        !page.shareStopped && page.explicitShared &&
        sharedTabs.has(page.tabId) && isTabCurrentPage(page)) {
      sendToHostTab(page.tabId, msg);
      // Other participants draw the trail live from this message.
      // They used to see it only baked into the delayed screenshot;
      // now that screenshots exclude the overlay, this relay is what
      // keeps everyone's pointer visible to everyone else.
      sendToParticipants(msg, port);
    }
  } else if (msg.type === 'identity') {
    // Only the person themselves, on a greeted connection, may
    // rename. (Previously an ungreeted port could rename anyone.)
    if (!senderOwnerId(port) || senderOwnerId(port) !== msg.ownerId ||
        !senderEpochIsCurrent(port)) {
      return;
    }
    const known = knownParticipants.get(msg.ownerId);
    const nameChanged = !known || known.name !== msg.name;
    if (known) known.name = msg.name;
    const local = localParticipants.get(port);
    if (local) local.name = msg.name;
    if (port.peerId) {
      const info = remotePeerInfo.get(port.peerId);
      if (info) info.name = msg.name;
      sendToRelayForPeer(port.peerId, {
        type: 'remote-peer-info', peerId: port.peerId, name: msg.name,
      });
    }
    // Rename: update stored objects of this owner on every page.
    let renamedObjects = false;
    for (const obj of objects.values()) {
      if (obj.ownerId === msg.ownerId && obj.ownerName !== msg.name) {
        obj.ownerName = msg.name;
        renamedObjects = true;
      }
    }
    // The archive carries names on annotations and the roster, so a
    // rename after saving is an unsaved change like any other.
    if (nameChanged && state.sessionStartedAt &&
        (renamedObjects || objects.size > 0)) {
      touchArchive();
      schedulePersistSession();
    }
    const viewing = participantViewing.get(msg.ownerId);
    if (viewing) {
      viewing.name = msg.name;
      broadcastViewing();
    }
    sendToAllHosts(msg);
    sendToParticipants(msg, port);
    // Roster names ride in the state; without this the host page and
    // other participants kept the old roster name until some other
    // change happened to broadcast state.
    broadcastState();
  }
}

function handleHostMessage(msg, tabId) {
  if (!msg || !msg.type) return;
  if (msg.type === 'page-info-result') {
    const resolve = pendingPageInfos.get(msg.requestId);
    if (resolve) {
      pendingPageInfos.delete(msg.requestId);
      resolve(msg.info);
    }
  } else if (msg.type === 'find-quote-result') {
    const resolve = pendingQuoteSearches.get(msg.requestId);
    if (resolve) {
      pendingQuoteSearches.delete(msg.requestId);
      resolve({ matches: msg.matches, total: msg.total,
        inViewTotal: msg.inViewTotal });
    }
  } else if (msg.type === 'capture-snapshot') {
    const resolve = pendingCaptureSnapshots.get(msg.requestId);
    if (resolve) {
      pendingCaptureSnapshots.delete(msg.requestId);
      resolve(msg);
    }
  } else if (msg.type === 'host-viewport') {
    const pageId = hostTabPage.get(tabId);
    const page = pageId ? pages.get(pageId) : null;
    const viewport = normalizeViewport(msg.viewport);
    // Only the host viewport size is kept, so participants can show
    // the still image at 100% = the host range's real CSS size.
    if (page && viewport) page.hostViewport = viewport;
  } else if (msg.type === 'toggle-annotations') {
    const pageId = hostTabPage.get(tabId);
    const page = pageId ? pages.get(pageId) : null;
    if (page) setAnnotationsEnabled(page.pageId, !page.annotationsEnabled);
  } else if (msg.type === 'toggle-overlay') {
    // From the shared tab's bar: same state as the popup button
    // and Alt+Shift+H, broadcast back to every surface.
    setOverlayVisible(!state.overlayVisible);
  } else if (msg.type === 'stop-sharing-tab') {
    stopSharingTab(tabId);
  } else if (msg.type === 'invite-link-request') {
    // From the sharing indicator on the shared page itself, so the
    // host never has to travel to another window for the link.
    // Acceptance lives in the host page; open it inactive if it is
    // not open yet, keeping focus on the shared window.
    if (sendToOneRelay({ type: 'invite-link-request', tabId })) {
      // Exactly one host page acts on it, even if several are open.
    } else {
      pendingInviteTabIds.add(tabId);
      chrome.tabs.create({
        url: chrome.runtime.getURL('src/host/host.html'),
        active: false,
      }).catch(() => {
        pendingInviteTabIds.delete(tabId);
        const error = 'セッション画面を開けませんでした。拡張アイコンから' +
          'セッション画面を開いて「セッションを開始する」を押してください。';
        const resolve = pendingInviteResolvers.get(tabId);
        if (resolve) {
          resolve({ link: null, error });
        } else {
          sendToHostTab(tabId, {
            type: 'invite-link-result', link: null, error,
          });
        }
      });
    }
  }
}

// --- session archive (save after the meeting / resume next time) -----
// One archive holds everything needed both as a fixed record and to
// resume: pages with their last still image (annotations already
// subtracted), every annotation with owner/time/resolution state,
// and the participant roster with join/leave/disconnect history.
// Restoring is deliberately simple (host decision 2026-12-23): the
// page may have changed since last time, and annotations go back at
// their saved positions for the host to adjust or delete by hand.
// No diffing or re-anchoring machinery.
function setObjectResolved(obj, resolved, byName) {
  if (!!obj.resolved === !!resolved) return; // no change, stay saved
  obj.resolved = !!resolved;
  obj.resolvedBy = resolved ? (byName || null) : null;
  obj.resolvedAt = resolved ? Date.now() : null;
  obj.rev = ++objectRevSeq;
  obj.generation = objectGeneration;
  touchArchive();
  schedulePersistSession();
  const msg = {
    type: 'object-upsert', object: obj, generation: objectGeneration,
  };
  const page = pages.get(obj.pageId);
  if (page && isTabCurrentPage(page)) sendToHostTab(page.tabId, msg);
  sendToParticipants(msg);
  broadcastState();
}

function buildArchive() {
  const eventsByOwner = new Map();
  for (const ev of archivePresenceEvents) {
    if (!eventsByOwner.has(ev.ownerId)) eventsByOwner.set(ev.ownerId, []);
    eventsByOwner.get(ev.ownerId).push({ kind: ev.kind, at: ev.at });
  }
  return {
    format: MPArchive.FORMAT,
    version: MPArchive.VERSION,
    startedAt: state.sessionStartedAt,
    endedAt: state.sessionEndedAt || Date.now(),
    pages: sortedPages().map((page) => ({
      pageId: page.pageId,
      url: page.url,
      canonicalUrl: page.canonicalUrl,
      title: page.title,
      screenshot: page.lastScreenshot || null,
      // Host-side record only: this page was removed from the
      // participant side while stopped. The host's save/record
      // keeps it (with its annotations); a participant's own
      // export never contains it, because their copies were
      // dropped when it disappeared.
      hiddenFromParticipants: !!page.hiddenFromParticipants,
    })),
    annotations: Array.from(objects.values())
      .map((obj) => MPArchive.archiveAnnotation(obj)),
    participants: Array.from(knownParticipants.values())
      .filter((person) => person.everJoined)
      .map((person) => ({
        ownerId: person.ownerId,
        name: person.name,
        color: person.color,
        kind: person.kind || 'human',
        method: person.method || null,
        events: eventsByOwner.get(person.ownerId) || [],
      })),
  };
}

// Clear everything the ended meeting left behind. Called only when
// sharing starts again after a normal end (see addSharedTab), never
// at stop time: between stop and the next start the annotations
// remain for saving/exporting, guarded by the unsaved warning.
// People who explicitly joined for the next meeting (fresh code /
// manual exchange / same-Chrome rejoin) stay in the roster; the
// ended meeting's participants were disconnected at the end and
// are forgotten here, so a different group never inherits names,
// colors or annotations.
function clearEndedSession(options) {
  const preserveOwnerIds = new Set(
    (options && options.preserveOwnerIds) || []);
  // A new meeting is a new generation: an upsert still in flight
  // from the previous meeting must not land in this one, even on
  // the same page (same pageId) shared again.
  objectGeneration++;
  archiveRev++;
  for (const id of objects.keys()) {
    rememberDeletedObject(id, ++objectRevSeq);
  }
  objects.clear();
  pages.clear();
  hostTabPage.clear();
  hostTabOnUnsharedPage.clear();
  participantViewing.clear();
  presenceEvents.length = 0;
  archivePresenceEvents.length = 0;
  for (const [ownerId, person] of Array.from(knownParticipants)) {
    if ((!person.sources || person.sources.size === 0) &&
        !preserveOwnerIds.has(ownerId)) {
      knownParticipants.delete(ownerId);
    }
  }
  state.sessionStartedAt = null;
  state.sessionEndedAt = null;
  state.sessionActive = false;
  state.unsavedArchive = false;
  state.sessionInterrupted = false;
  state.restoredFromSnapshot = false;
  state.currentPageId = null;
  const msg = { type: 'clear-objects', generation: objectGeneration };
  sendToAllHosts(msg);
  sendToParticipants(msg);
  // Serialized with snapshot writes: a persist queued before this
  // clear must not land after the removal and resurrect the ended
  // session in a later worker life.
  queueSessionSnapshotWork(async () => {
    if (chrome.storage && chrome.storage.session) {
      await chrome.storage.session.remove(SESSION_SNAPSHOT_KEY)
        .catch(() => {});
    }
  });
}

// --- session snapshot across service-worker restarts -----------------
// The worker's memory is the only home of annotations, and MV3
// workers are killed when idle. On the real device the host page
// still showed the save/export buttons while a restarted worker
// built an empty archive (start unknown, 0 annotations), so the
// host Markdown export came out blank (2026-12-23). A snapshot of
// the archive in chrome.storage.session (survives worker restarts,
// cleared when the browser closes) lets a restarted worker restore
// the ended session for saving/exporting. It is not autosave: the
// archive file is still only written when the host presses save,
// and the snapshot is dropped when the next meeting starts clean.
const SESSION_SNAPSHOT_KEY = 'ghostBandSessionSnapshot';
let persistTimer = null;
let restorePromise = null;
// Snapshot writes/removals are serialized on one chain, and each
// write builds its snapshot when it runs (not when it was queued):
// overlapping persists (debounced annotation saves, the immediate
// stop-time persist, a quota-fallback rewrite, the clean-start
// removal) can otherwise land out of order and leave an older
// meeting state for the next worker life to restore. Waiting for
// the restore first also keeps an early persist from overwriting
// the snapshot before it has been read back.
let persistChain = Promise.resolve();
function queueSessionSnapshotWork(work) {
  persistChain = persistChain.then(async () => {
    await restoreSessionSnapshot();
    await work();
  }).catch(() => {});
  return persistChain;
}

function schedulePersistSession() {
  if (persistTimer != null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistSessionSnapshot().catch(() => {});
  }, 400);
}

function persistSessionSnapshot() {
  return queueSessionSnapshotWork(writeSessionSnapshot);
}

async function writeSessionSnapshot() {
  if (!chrome.storage || !chrome.storage.session) return;
  if (objects.size === 0 && !state.sessionStartedAt) {
    await chrome.storage.session.remove(SESSION_SNAPSHOT_KEY)
      .catch(() => {});
    return;
  }
  const snapshot = {
    archive: buildArchive(),
    meetingEpoch: state.meetingEpoch,
    unsavedArchive: state.unsavedArchive,
    phase: state.phase,
    endedReason: state.endedReason,
    interrupted: !!state.sessionInterrupted,
  };
  try {
    await chrome.storage.session.set(
      { [SESSION_SNAPSHOT_KEY]: snapshot });
  } catch (e) {
    // Screenshots can push the snapshot over the session quota;
    // keep at least annotations/roster/times so exports such as
    // Markdown still carry the meeting's content.
    try {
      const stripped = JSON.parse(JSON.stringify(snapshot));
      for (const page of stripped.archive.pages) page.screenshot = null;
      await chrome.storage.session.set(
        { [SESSION_SNAPSHOT_KEY]: stripped });
    } catch (e2) { /* snapshot is best-effort */ }
  }
}

function restoreSessionSnapshot() {
  if (!restorePromise) {
    restorePromise = (async () => {
      try {
        if (!chrome.storage || !chrome.storage.session) return;
        if (objects.size > 0 || state.sharing) return;
        const saved = await chrome.storage.session.get(
          SESSION_SNAPSHOT_KEY);
        const snapshot = saved && saved[SESSION_SNAPSHOT_KEY];
        const archive = snapshot && snapshot.archive;
        if (!archive || !Array.isArray(archive.annotations) ||
            archive.annotations.length === 0) {
          // Nothing worth offering for resume/save: drop the stale
          // snapshot so it cannot resurface in a later worker life.
          await chrome.storage.session.remove(SESSION_SNAPSHOT_KEY)
            .catch(() => {});
          return;
        }
        for (const archivedPage of archive.pages || []) {
          pages.set(archivedPage.pageId, {
            pageId: archivedPage.pageId,
            tabId: -1,
            windowId: -1,
            url: archivedPage.url,
            canonicalUrl: archivedPage.canonicalUrl,
            title: archivedPage.title,
            annotationsEnabled: false,
            tabClosed: true,
            shareStopped: true,
            explicitShared: false,
            hiddenFromParticipants:
              !!archivedPage.hiddenFromParticipants,
            lastScreenshot: archivedPage.screenshot || null,
            screenshotViewport: null,
            hostViewport: null,
            splitViewId: null,
            firstSeenSeq: ++pageSeq,
            tabGroupIndex: 0,
          });
        }
        for (const obj of archive.annotations) {
          objects.set(obj.id, {
            ...obj, rev: ++objectRevSeq, generation: objectGeneration,
          });
          deletedObjectRevs.delete(obj.id);
        }
        for (const person of archive.participants || []) {
          if (!person.ownerId || knownParticipants.has(person.ownerId)) {
            continue;
          }
          knownParticipants.set(person.ownerId, {
            ownerId: person.ownerId,
            name: person.name || '名前未定',
            color: person.color || null,
            defaultName: null,
            kind: person.kind === 'agent' ? 'agent' : 'human',
            method: person.method || null,
            sources: new Set(),
            everJoined: true,
            presenceStatus: (person.events || []).length
              ? person.events[person.events.length - 1].kind
              : 'disconnected',
            lastSeenAt: null,
            reservedUntil: null,
          });
          for (const ev of person.events || []) {
            archivePresenceEvents.push(
              { ownerId: person.ownerId, kind: ev.kind, at: ev.at });
          }
        }
        if (typeof snapshot.meetingEpoch === 'number') {
          state.meetingEpoch = Math.max(
            state.meetingEpoch, snapshot.meetingEpoch);
        }
        state.sessionStartedAt = archive.startedAt || null;
        state.sessionEndedAt = archive.endedAt || null;
        state.unsavedArchive = !!snapshot.unsavedArchive;
        // A worker restart ends any live sharing; what comes back is
        // the ended session, offered for resume/save/discard, and
        // the next sharing start clears it like any ended meeting.
        // A snapshot taken while sharing (phase 'active') means the
        // meeting was interrupted, not stopped by the host.
        state.phase = 'ended';
        state.restoredFromSnapshot = true;
        state.sessionInterrupted = snapshot.phase === 'active' ||
          !!snapshot.interrupted;
        state.endedReason = state.sessionInterrupted
          ? (snapshot.endedReason && snapshot.endedReason !== 'host-stopped'
            ? snapshot.endedReason : 'interrupted')
          : (snapshot.endedReason || 'host-stopped');
        broadcastState();
      } catch (e) { /* snapshot is best-effort */ }
    })();
  }
  return restorePromise;
}

// Restore an archive onto pages the host currently has open. A page
// matches by the same canonical identity used while sharing (Loop's
// `d` parameter included), so the host only has to open the target
// page; sharing starts for matched tabs and the annotations appear
// at their saved positions, marked carriedOver. Participant names
// and colors are reserved again, so the same person rejoining gets
// their color back. Pages with no matching open tab are reported,
// never silently dropped.
async function importArchive(archive) {
  const verdict = MPArchive.validateArchive(archive);
  if (!verdict.ok) throw new Error(verdict.error);
  for (const person of archive.participants) {
    if (!person.ownerId || knownParticipants.has(person.ownerId)) continue;
    knownParticipants.set(person.ownerId, {
      ownerId: person.ownerId,
      name: person.name || '名前未定',
      color: person.color || null,
      defaultName: null,
      kind: person.kind === 'agent' ? 'agent' : 'human',
      method: person.method || null,
      sources: new Set(),
      everJoined: true,
      presenceStatus: (person.events || []).length
        ? person.events[person.events.length - 1].kind
        : 'disconnected',
      lastSeenAt: null,
      reservedUntil: null,
    });
  }
  const tabs = await chrome.tabs.query({});
  const restoredPages = [];
  const skippedPages = [];
  let restoredCount = 0;
  for (const archivedPage of archive.pages) {
    const canonical = archivedPage.canonicalUrl;
    const tab = tabs.find((candidate) =>
      isShareableUrl(candidate.url) &&
      canonicalPageUrl(candidate.url) === canonical);
    const pageAnnotations = archive.annotations
      .filter((obj) => obj.pageId === archivedPage.pageId);
    if (!tab) {
      if (pageAnnotations.length) {
        skippedPages.push(archivedPage.title || archivedPage.url || '');
      }
      continue;
    }
    await addSharedTab(tab.id, {
      preserveOwnerIds: archive.participants
        .map((person) => person.ownerId).filter(Boolean),
    });
    const page = explicitPageForTab(tab);
    if (!page) {
      if (pageAnnotations.length) {
        skippedPages.push(archivedPage.title || archivedPage.url || '');
      }
      continue;
    }
    for (const obj of pageAnnotations) {
      objects.set(obj.id, {
        ...obj,
        pageId: page.pageId,
        pageUrl: page.url,
        pageTitle: page.title,
        carriedOver: true,
        rev: ++objectRevSeq,
        generation: objectGeneration,
      });
      // Restoring an id that was deleted earlier in this session is
      // deliberate; its tombstone must not block the owner editing
      // the restored annotation.
      deletedObjectRevs.delete(obj.id);
      restoredCount++;
    }
    restoredPages.push(page.title);
    syncHost(tab.id);
  }
  if (restoredCount > 0) {
    touchArchive();
    if (!state.sessionStartedAt) {
      state.sessionStartedAt = archive.startedAt || Date.now();
    }
    sendToParticipants({
      type: 'sync',
      objects: Array.from(objects.values()),
      generation: objectGeneration,
      state: publicState(),
    });
  }
  broadcastState();
  schedulePersistSession();
  return { restoredCount, restoredPages, skippedPages };
}

// Resume the ended/interrupted session that is still in memory (or
// came back from the snapshot): sharing restarts on open tabs that
// match the leftover pages, annotations return at their saved
// positions marked carriedOver, and pages with no matching open tab
// keep their annotations in the list instead of being dropped.
// If nothing matches, nothing changes: the host can open the page
// and retry, save, discard, or just start a new meeting clean.
async function resumeEndedSession() {
  await restoreSessionSnapshot();
  if (state.sharing) {
    throw new Error('既に共有中です。再開は共有が終わっているときだけできます。');
  }
  if (objects.size === 0) {
    throw new Error('再開できる注釈が残っていません。新しい共有を開始してください。');
  }
  const tabs = await chrome.tabs.query({});
  const matches = [];
  const skippedPages = [];
  for (const page of sortedPages()) {
    const canonical = page.canonicalUrl || canonicalPageUrl(page.url || '');
    const tab = tabs.find((candidate) =>
      isShareableUrl(candidate.url) &&
      canonicalPageUrl(candidate.url) === canonical &&
      splitViewIdOf(candidate) == null);
    if (tab) matches.push({ page, tab });
    else if (objectsForPage(page.pageId).length) {
      skippedPages.push(page.title || page.url || '');
    }
  }
  if (!matches.length) {
    throw new Error(
      '前回のページが開かれていません。対象ページを開いてから、' +
      'もう一度「再開する」を押してください。' +
      '注釈はそのまま残っています。');
  }
  const restoredPages = [];
  let restoredCount = 0;
  for (const { page: oldPage, tab } of matches) {
    const oldPageId = oldPage.pageId;
    const result = await addSharedTab(tab.id,
      { preserveEndedSession: true });
    if (!result || !result.ok) {
      skippedPages.push(oldPage.title || oldPage.url || '');
      continue;
    }
    const page = explicitPageForTab(tab);
    if (!page) continue;
    if (page.pageId !== oldPageId) {
      // The page reopened in a different tab: move its annotations
      // to the new page entry and drop the stale entry. The last
      // screenshot moves too, so participants see the page at once.
      if (!page.lastScreenshot && oldPage.lastScreenshot) {
        page.lastScreenshot = oldPage.lastScreenshot;
        page.lastScreenshotRects = oldPage.lastScreenshotRects || null;
        page.screenshotViewport = oldPage.screenshotViewport || null;
      }
      for (const obj of objects.values()) {
        if (obj.pageId === oldPageId) {
          obj.pageId = page.pageId;
          obj.pageUrl = page.url;
          obj.pageTitle = page.title;
        }
      }
      pages.delete(oldPageId);
    }
    page.annotationsEnabled = true;
    for (const obj of objectsForPage(page.pageId)) {
      obj.carriedOver = true;
      obj.rev = ++objectRevSeq;
      obj.generation = objectGeneration;
      deletedObjectRevs.delete(obj.id);
      restoredCount++;
    }
    restoredPages.push(page.title);
    syncHost(tab.id);
  }
  if (objects.size > 0) touchArchive();
  else state.unsavedArchive = false;
  sendToParticipants({
    type: 'sync',
    objects: Array.from(objects.values()),
    generation: objectGeneration,
    state: publicState(),
  });
  broadcastState();
  schedulePersistSession();
  return { restoredCount, restoredPages, skippedPages };
}

// Discard the ended/interrupted leftover without saving. This is
// the explicit clean slate for hosts who do not need the record;
// starting the next meeting without choosing does the same thing.
function discardEndedSession() {
  if (state.sharing || state.sessionActive) return false;
  clearEndedSession();
  state.phase = 'idle';
  state.endedReason = null;
  state.paused = false;
  state.captureWarning = null;
  broadcastState();
  refreshLaunchers();
  return true;
}

function clearCarriedObjects() {
  let removed = 0;
  for (const [id, obj] of Array.from(objects.entries())) {
    if (obj.carriedOver) {
      objects.delete(id);
      removed++;
      const msg = {
        type: 'object-delete', id,
        rev: ++objectRevSeq, generation: objectGeneration,
      };
      rememberDeletedObject(id, msg.rev);
      sendToAllHosts(msg);
      sendToParticipants(msg);
    }
  }
  if (objects.size === 0) {
    state.unsavedArchive = false;
    if (removed > 0) archiveRev++;
  } else if (removed > 0) touchArchive();
  broadcastState();
  schedulePersistSession();
  return removed;
}

// --- entry points that also work in a PWA app window ----------------
// A PWA window (for example Loop installed as an app) has no toolbar,
// so the popup cannot be reached from inside it. Three entries cover
// it without putting a permanent floating button on every page:
// Alt+Shift+M toggles sharing for the focused tab, the page context
// menu does the same, and the host page lists shareable tabs
// (including app-window tabs) with a start button each.
function isShareableUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

// Floating-button start (host decision 2026-12-27): the session
// life wraps the sharing life, so one press goes session start ->
// share this tab -> invite panel on the page. The invite link is
// NOT copied automatically (it would overwrite whatever the host
// had in the clipboard); the panel's copy button is the host's
// explicit action. When a session is already running the press
// only adds this tab to the sharing, without restarting the
// session or touching the clipboard. If the session cannot start,
// sharing is not started either, so the host is never left
// sharing with no way to invite.
function launcherStartOnce(tab) {
  if (!tab || tab.id == null) {
    return Promise.resolve({ ok: false, error: 'タブがありません' });
  }
  const inFlight = launcherStartsInFlight.get(tab.id);
  if (inFlight) return inFlight;
  const promise = launcherStart(tab).finally(() => {
    if (launcherStartsInFlight.get(tab.id) === promise) {
      launcherStartsInFlight.delete(tab.id);
    }
  });
  launcherStartsInFlight.set(tab.id, promise);
  return promise;
}

async function launcherStart(tab) {
  if (explicitPageForTab(tab)) {
    return { ok: true, sharing: state.sharing, sessionStarted: false };
  }
  if (!isShareableUrl(tab.url)) {
    return {
      ok: false,
      error: 'このページは共有できません（http/httpsのページで使ってください）',
    };
  }
  // Handed-off (manual) participants can be connected while no
  // invite code could be issued; sharing must not demand a code
  // again in that state.
  const sessionRunning = state.sessionStarted ||
    state.joinAcceptance.open ||
    Array.from(remotePeerInfo.values())
      .some((info) => info.status === 'connected');
  if (sessionRunning) {
    const result = await addSharedTab(tab.id);
    return { ...result, sessionStarted: false };
  }
  const startUrl = tab.url;
  const invite = await requestInviteLink(tab.id);
  if (!invite.link) {
    return {
      ok: false,
      sessionStarted: false,
      error: (invite.error || 'セッションを開始できませんでした。') +
        '共有は開始していません。もう一度ボタンを押すか、' +
        'セッション画面で「セッションを開始する」を押してください。',
    };
  }
  // The wait can take seconds; if the tab moved to another page
  // meanwhile, that page was never chosen for sharing. Do not
  // share it (the session itself is started and stays usable).
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current || current.url !== startUrl) {
    return {
      ok: false,
      sessionStarted: true,
      error: 'セッションは開始しましたが、待っている間にページが' +
        '変わったため、共有は開始していません。共有したいページで' +
        'もう一度ボタンを押してください。',
    };
  }
  const result = await addSharedTab(tab.id);
  if (!result.ok) {
    return {
      ...result,
      sessionStarted: true,
      error: 'セッションは開始しましたが、このタブを共有できませんでした: ' +
        (result.error || '不明') +
        '。セッション画面の「2. 共有開始」から共有するタブを選んでください。',
    };
  }
  const panelMsg = {
    type: 'invite-link-result', link: invite.link, error: null,
  };
  if (hostPorts.has(tab.id)) {
    sendToHostTab(tab.id, panelMsg);
  } else {
    pendingInvitePanels.set(tab.id, panelMsg);
  }
  return { ...result, sessionStarted: true };
}

// Ask the host page to start the session and return the invite
// link, opening the session screen (inactive) when none is open.
function requestInviteLink(tabId) {
  return new Promise((resolve) => {
    const done = (result) => {
      if (pendingInviteResolvers.get(tabId) === done) {
        pendingInviteResolvers.delete(tabId);
      }
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      done({
        link: null,
        error: 'セッションを開始できませんでした（応答がありません）。',
      });
    }, 25000);
    pendingInviteResolvers.set(tabId, done);
    if (sendToOneRelay({ type: 'invite-link-request', tabId })) return;
    pendingInviteTabIds.add(tabId);
    chrome.tabs.create({
      url: chrome.runtime.getURL('src/host/host.html'),
      active: false,
    }).catch(() => {
      pendingInviteTabIds.delete(tabId);
      done({
        link: null,
        error: 'セッション画面を開けませんでした。拡張アイコンから' +
          'セッション画面を開いて「セッションを開始する」を押してください。',
      });
    });
  });
}

async function toggleSharingForTab(tab) {
  if (!tab || tab.id == null) return { ok: false, error: 'タブがありません' };
  // Toggle is per page, not per tab: on an explicitly shared page it
  // stops that tab; on a page reached by navigating inside a shared
  // tab (never explicitly shared) it explicitly adds this page.
  if (explicitPageForTab(tab)) {
    stopSharingTab(tab.id);
    return { ok: true, sharing: state.sharing };
  }
  if (!isShareableUrl(tab.url)) {
    return {
      ok: false,
      error: 'このページは共有できません（http/httpsのページで使ってください）',
    };
  }
  // Starting from a page (floating button, popup, context menu,
  // shortcut) always starts the session too, so every entry point
  // behaves the same. Share-only (H1) remains reachable from the
  // session screen's tab list.
  const result = await launcherStartOnce(tab);
  if (!result.ok && result.error) {
    // Context menu / shortcut callers discard the result, so show
    // the reason on the page itself.
    chrome.tabs.sendMessage(tab.id, {
      type: 'invite-link-result', link: null, error: result.error,
    }).catch(() => {});
  }
  return result;
}

async function listShareableTabs() {
  const [tabs, windows] = await Promise.all([
    chrome.tabs.query({}),
    chrome.windows.getAll(),
  ]);
  const windowById = new Map(windows.map((win) => [win.id, win]));
  return tabs
    .filter((tab) => isShareableUrl(tab.url))
    .map((tab) => {
      const win = windowById.get(tab.windowId) || {};
      return {
        tabId: tab.id,
        windowId: tab.windowId,
        windowType: win.type || 'normal',
        windowFocused: !!win.focused,
        windowState: win.state || 'normal',
        title: tab.title || tab.url,
        url: tab.url,
        active: !!tab.active,
        // shared = the page this tab currently shows is explicitly
        // shared. A tab that moved to an unshared page can still
        // explicitly add the current page from this list.
        shared: !!explicitPageForTab(tab),
        tabHasSharedPage: tabHasExplicitSharedPage(tab.id),
      };
    })
    .sort((a, b) =>
      Number(b.windowType === 'app') - Number(a.windowType === 'app') ||
      Number(b.windowFocused) - Number(a.windowFocused) ||
      Number(b.active) - Number(a.active));
}

// The triggers below (top level, onInstalled, onStartup) can fire
// together; the ensurer serializes removeAll -> create so the same
// id is never created twice (unchecked duplicate-id lastError,
// 2026-12-27). See src/lib/context-menu.js.
const ensureContextMenu = MPContextMenu.createContextMenuEnsurer(
  chrome,
  {
    id: 'meeting-pointer-toggle-sharing',
    title: 'Ghost-Band: このタブの共有開始／停止',
    contexts: ['page'],
  });
if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(ensureContextMenu);
}
if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(ensureContextMenu);
}
ensureContextMenu();
if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== 'meeting-pointer-toggle-sharing') return;
    await toggleSharingForTab(tab);
    broadcastState();
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      await loadSettings();
      await restoreSessionSnapshot();
      if (msg.type === 'get-state') {
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'reserve-participant-color') {
        // The host page asks before acknowledging a Pusher join, so
        // the assignment can ride with the acknowledgement and the
        // participant's name gate shows the real color/default name.
        const assignment = reserveParticipantColor(msg.claim || {});
        sendResponse({ ok: !!assignment, assignment });
      } else if (msg.type === 'launcher-state') {
        // The floating launcher shows in a normal tab as well as in
        // a PWA app window, and only while this tab is not shared.
        // It used to be app-window-only (window type 'app' or a
        // standalone display mode), but on the real device Loop
        // opened as a normal Chrome tab showed the button, sharing
        // started from it, and after stopping the refresh
        // re-evaluated the window as a normal tab and the button
        // never came back (2026-12-22). Showing it in both kinds
        // of window keeps start and stop symmetric; the button is
        // draggable if a page's own controls sit on the right edge.
        // The participant page itself is excluded: it is where
        // participants join, not a page to share from.
        const tab = sender && sender.tab;
        const saved = await chrome.storage.local.get(
          'meetingPointerLauncherBottom').catch(() => ({}));
        sendResponse({
          ok: true,
          show: isShareableUrl(tab && tab.url) &&
            !/^https:\/\/masanori-satake\.github\.io\/Ghost-Band\//i
              .test((tab && tab.url) || ''),
          // The launcher hides only on an explicitly shared page.
          // On a page reached by navigating inside a shared tab it
          // stays visible so the host can explicitly add that page.
          // Hidden while this tab takes part in a meeting, even on
          // an unshared page: the top-right bar there carries the
          // add-page button, so the launcher would only duplicate it.
          shared: !!(tab && (explicitPageForTab(tab) ||
            tabHasExplicitSharedPage(tab.id))),
          bottom: typeof saved.meetingPointerLauncherBottom === 'number'
            ? saved.meetingPointerLauncherBottom : null,
        });
      } else if (msg.type === 'save-launcher-bottom') {
        await chrome.storage.local.set({
          meetingPointerLauncherBottom:
            Math.max(16, Math.min(2000, Number(msg.bottom) || 152)),
        }).catch(() => {});
        sendResponse({ ok: true });
      } else if (msg.type === 'launcher-start') {
        const result = await launcherStartOnce(sender && sender.tab);
        sendResponse({ ...result, state: publicState() });
      } else if (msg.type === 'toggle-sharing-current') {
        const result = await toggleSharingForTab(sender && sender.tab);
        sendResponse({ ...result, state: publicState() });
      } else if (msg.type === 'list-shareable-tabs') {
        sendResponse({ ok: true, tabs: await listShareableTabs() });
      } else if (msg.type === 'start-sharing') {
        // The popup asks withSession so it behaves like the
        // floating button; the session screen's tab list keeps
        // share-only.
        const result = msg.withSession
          ? await launcherStartOnce(
            await chrome.tabs.get(msg.tabId).catch(() => null))
          : await addSharedTab(msg.tabId);
        sendResponse({ ...result, state: publicState() });
      } else if (msg.type === 'stop-all-sharing') {
        stopAllSharing({
          hideAllPages:
            state.settings.stoppedTabVisibility === 'hide',
        });
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'end-session') {
        endSession();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'stop-sharing-tab') {
        const stopped = stopSharingTab(msg.tabId);
        sendResponse({
          ok: stopped,
          error: stopped ? undefined : 'そのタブは現在共有中ではありません',
          state: publicState(),
        });
      } else if (msg.type === 'hide-tab-from-participants') {
        const hidden = hideTabFromParticipants(msg.pageId, msg.tabId);
        sendResponse({
          ok: hidden,
          error: hidden ? undefined
            : 'そのタブは一覧にありません。画面を再読み込みしてください',
          state: publicState(),
        });
      } else if (msg.type === 'show-tab-to-participants') {
        const shown = showTabToParticipants(msg.pageId, msg.tabId);
        sendResponse({
          ok: shown,
          error: shown ? undefined
            : 'そのタブは一覧にありません。画面を再読み込みしてください',
          state: publicState(),
        });
      } else if (msg.type === 'focus-shared-tab') {
        await focusSharedTab(msg.pageId, { tabId: msg.tabId, url: msg.url, title: msg.title });
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'toggle-overlay') {
        setOverlayVisible(!state.overlayVisible);
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'toggle-annotations') {
        const pageId = msg.pageId || hostTabPage.get(msg.tabId);
        const page = pageId ? pages.get(pageId) : null;
        if (page) setAnnotationsEnabled(page.pageId, !page.annotationsEnabled);
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'clear-objects') {
        clearObjects();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'set-name-entry-mode') {
        await setNameEntryMode(msg.mode);
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'set-invite-code-duration') {
        const result = await setInviteCodeDurationMinutes(msg.minutes);
        sendResponse({
          ok: result.persisted,
          error: result.persisted ? undefined
            : '設定を保存できませんでした',
          state: publicState(),
        });
      } else if (msg.type === 'set-agent-participation') {
        const result = await setAgentParticipation(msg.enabled);
        sendResponse({
          ok: result.persisted,
          error: result.persisted ? undefined
            : '設定を保存できませんでした',
          state: publicState(),
        });
      } else if (msg.type === 'set-stopped-tab-visibility') {
        const result = await setStoppedTabVisibility(msg.value);
        sendResponse({
          ok: result.persisted,
          error: result.persisted ? undefined
            : '設定を保存できませんでした',
          state: publicState(),
        });
      } else if (msg.type === 'get-page-info') {
        const info = await requestPageInfo(msg.pageId);
        sendResponse(info && !info.error
          ? { ok: true, info }
          : { ok: false, error: (info && info.error) ||
              'page-unavailable' });
      } else if (msg.type === 'find-quote') {
        const found = await requestQuoteSearch(
          msg.pageId, String(msg.quote || '').slice(0, 300),
          String(msg.target || '').slice(0, 100),
          Math.min(100, Math.max(1, Number(msg.limit) || 20)),
          !!msg.all);
        sendResponse(found
          ? { ok: true, matches: found.matches, total: found.total,
              inViewTotal: found.inViewTotal }
          : { ok: false, matches: null, total: 0 });
      } else if (msg.type === 'get-archive') {
        sendResponse({
          ok: true, archive: buildArchive(), archiveRev,
        });
      } else if (msg.type === 'mark-archive-saved') {
        // Only the exact revision that was downloaded counts as
        // saved: a resolve/rename/annotation landing while the host
        // was saving must keep the unsaved warning.
        const saved = msg.archiveRev === archiveRev;
        if (saved) state.unsavedArchive = false;
        broadcastState();
        schedulePersistSession();
        sendResponse({ ok: true, saved, state: publicState() });
      } else if (msg.type === 'import-archive') {
        const result = await importArchive(msg.archive);
        sendResponse({ ok: true, ...result, state: publicState() });
      } else if (msg.type === 'resume-ended-session') {
        const result = await resumeEndedSession();
        sendResponse({ ok: true, ...result, state: publicState() });
      } else if (msg.type === 'discard-ended-session') {
        const discarded = discardEndedSession();
        sendResponse({
          ok: discarded,
          error: discarded ? undefined
            : '共有中は破棄できません。先に共有を停止してください。',
          state: publicState(),
        });
      } else if (msg.type === 'clear-carried-objects') {
        const removed = clearCarriedObjects();
        sendResponse({ ok: true, removed, state: publicState() });
      } else if (msg.type === 'host-resolve-object') {
        const obj = objects.get(msg.id);
        if (!obj) throw new Error('その注釈はもうありません。');
        setObjectResolved(obj, !!msg.resolved, 'ホスト');
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'set-show-resolved') {
        state.showResolved = !!msg.show;
        broadcastState();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'list-annotations') {
        sendResponse({
          ok: true,
          annotations: Array.from(objects.values()),
          pages: sortedPages().map(publicPage),
        });
      } else if (msg.type === 'open-host') {
        // Reuse an open reception page instead of stacking another:
        // several host pages are handled, but one is the meeting's
        // single reception desk and extra copies only confuse.
        const hostUrl = chrome.runtime.getURL('src/host/host.html');
        const existing = (await chrome.tabs.query({ url: hostUrl }))[0];
        if (existing) {
          await chrome.tabs.update(existing.id, { active: true });
          await chrome.windows.update(existing.windowId,
            { focused: true });
        } else {
          await chrome.tabs.create({ url: hostUrl });
        }
        sendResponse({ ok: true });
      } else if (msg.type === 'open-participant') {
        await chrome.tabs.create({ url: chrome.runtime.getURL('src/participant/participant.html') });
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message || e) });
    }
  })();
  return true; // async response
});

chrome.commands.onCommand.addListener(async (command) => {
  await restoreSessionSnapshot();
  if (command === 'toggle-overlay' && state.sharing) {
    setOverlayVisible(!state.overlayVisible);
  } else if (command === 'toggle-sharing') {
    // Works from a PWA app window too: the focused window's active
    // tab is the app page there.
    const win = await chrome.windows.getLastFocused().catch(() => null);
    if (!win || win.id == null) return;
    const tabs = await chrome.tabs.query({ windowId: win.id, active: true });
    await toggleSharingForTab(tabs && tabs[0]);
    broadcastState();
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  if (!state.sharing) return;
  // Activation inside an unfocused/minimized window does not make
  // that tab what the host is displaying; refreshHostDisplay checks
  // focus and minimized state as well.
  const pageId = hostTabPage.get(tabId);
  const page = pageId ? pages.get(pageId) : null;
  if (page) page.windowId = windowId;
  await refreshHostDisplay();
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  focusedWindowId = windowId;
  if (!state.sharing) return;
  await refreshHostDisplay();
  // Focus state can lag the event (returning from another app,
  // restoring a minimized window): getLastFocused may still report
  // unfocused on the first read, which used to leave participants
  // with a stale ホストは共有タブを表示していません. Judge again
  // shortly after; the capture cadence is the further safety net.
  setTimeout(() => { if (state.sharing) refreshHostDisplay(); }, 350);
});

if (chrome.windows.onBoundsChanged) {
  chrome.windows.onBoundsChanged.addListener(() => {
    // Minimize/restore changes displayability without a tab switch.
    if (state.sharing) refreshHostDisplay();
  });
}

chrome.windows.onRemoved.addListener(async (windowId) => {
  if (focusedWindowId === windowId) focusedWindowId = -1;
  if (state.sharing) await refreshHostDisplay();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!sharedTabs.has(tabId)) return;
  // Only an explicitly shared page is tracked. Navigating inside the
  // tab to another page (Loop's page list) must not add that page:
  // no entry, no title, no screenshot reaches participants. The
  // explicit page becomes 移動済み until the host returns to it or
  // explicitly adds the new page.
  const page = explicitPageForTab(tab);
  if (!page) {
    noteTabOnUnsharedPage(tabId);
    if (state.sharing && tab.active) refreshHostDisplay();
    if (changeInfo.status === 'complete' && state.sharing) {
      // Full navigation destroyed the old document and its
      // overlay: inject into the landed page so the unshared
      // bar (add this page / stop) is there. Its connect sync
      // answers with the suspend form; the page itself stays
      // unshared and nothing of it is sent to participants.
      await injectOverlay(tabId);
      setTimeout(() => syncHost(tabId), 300);
    }
    broadcastState();
    return;
  }
  hostTabOnUnsharedPage.delete(tabId);
  const prevPageId = hostTabPage.get(tabId);
  ensurePage(tab, { explicit: true });
  const pageChanged = prevPageId !== page.pageId;
  // Joining a split view while sharing pauses screenshots with a
  // warning; leaving it resumes. captureOnce re-checks either way.
  if ('splitViewId' in changeInfo && state.sharing) {
    page.splitViewId = splitViewIdOf(tab);
    if (splitViewIdOf(tab) != null) {
      state.paused = true;
      setCaptureWarning(SPLIT_WARNING);
    }
    captureOnce();
  }
  if (state.sharing && tab.active) {
    // Returning to an explicitly shared page resumes presenting it,
    // but only a focused, non-minimized window counts as displaying.
    refreshHostDisplay();
  }
  if (state.sharing && pageChanged) {
    // Single-page-app navigation back to an explicitly shared page
    // fires no load-complete: re-sync the overlay with that page's
    // annotations, and capture soon so followers see it again
    // without waiting for the cadence.
    await injectOverlay(tabId);
    syncHost(tabId);
    setTimeout(() => syncHost(tabId), 300);
    captureOnce();
  }
  if (changeInfo.status === 'complete' && state.sharing) {
    await injectOverlay(tabId);
    setTimeout(() => syncHost(tabId), 300);
    captureOnce();
  }
  broadcastState();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const wasShared = sharedTabs.has(tabId);
  let changed = false;
  for (const page of pages.values()) {
    if (page.tabId === tabId && !page.tabClosed) {
      page.tabClosed = true;
      page.hostViewport = null;
      changed = true;
      if (state.currentPageId === page.pageId) applyHostDisplay(null);
    }
  }
  hostPorts.delete(tabId);
  hostTabPage.delete(tabId);
  hostTabOnUnsharedPage.delete(tabId);
  sharedTabs.delete(tabId);
  if (state.sharing && wasShared && sharedTabs.size === 0) {
    // The last shared tab (or its whole window) vanished. Like
    // stopping every tab, the session stays alive waiting for the
    // next share; participants stay connected. Closing one of
    // several shared tabs simply continues with the rest.
    stopAllSharing();
    return;
  }
  if (changed) broadcastState();
  if (state.sharing) refreshHostDisplay();
});

// A tab replaced by Chrome (prerender/instant navigation) keeps its
// content under a new tab id: move the sharing bookkeeping over
// instead of treating it as a disappearance.
if (chrome.tabs.onReplaced) {
  chrome.tabs.onReplaced.addListener(async (addedTabId, removedTabId) => {
    if (!sharedTabs.has(removedTabId)) return;
    sharedTabs.delete(removedTabId);
    sharedTabs.add(addedTabId);
    for (const page of pages.values()) {
      if (page.tabId === removedTabId) page.tabId = addedTabId;
    }
    const pageId = hostTabPage.get(removedTabId);
    hostTabPage.delete(removedTabId);
    if (pageId) hostTabPage.set(addedTabId, pageId);
    if (tabGroupIndexByTab.has(removedTabId)) {
      tabGroupIndexByTab.set(
        addedTabId, tabGroupIndexByTab.get(removedTabId));
      tabGroupIndexByTab.delete(removedTabId);
    }
    hostPorts.delete(removedTabId);
    hostTabOnUnsharedPage.delete(removedTabId);
    await injectOverlay(addedTabId);
    setTimeout(() => syncHost(addedTabId), 300);
    broadcastState();
    refreshHostDisplay();
  });
}
