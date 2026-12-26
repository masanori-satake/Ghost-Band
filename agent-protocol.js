// Agent (signal-only) participation protocol, shared by the host page
// and the agent client (skills/ghost-band-agent/scripts/agent-join.mjs).
//
// Why signal-only: an agent often runs where WebRTC cannot gather
// ICE candidates at all (cloud browser, headless VM: verified
// 2026-12-26, the host acknowledgement arrived but no direct
// connection could start), and it does not need the shared image --
// it reads the target URL itself. What it needs is to join with the
// same join code a human uses, get a name and colour assigned, and
// place annotations on a named page. Those are small messages, so
// they ride the existing encrypted Pusher signaling channel
// (client events are capped at 10240 bytes; one annotation batch
// stays far below that) instead of a data channel. No new server
// surface: the join still passes the auth endpoint's code check,
// the channel subscription still needs the endpoint's signature,
// and payloads stay encrypted under meetingId + code.
//
// Wire kinds (all inside the usual encrypted envelope):
//   agent -> host  join-request   {transport:'signal',
//                                  participantKind:'agent', ...}
//   host -> agent  join-accepted  {identityAssignment, pages}
//   agent -> host  agent-annotations {objects:[...]}
//     An object may carry {quote, occurrence?} instead of x/y: the
//     host searches the target page for that exact text (the agent
//     quotes a longer span including surrounding context) and
//     anchors the annotation to the match. Ambiguous or missing
//     quotes are never guessed.
//   host -> agent  agent-event    {event:'object-accepted'|
//     'object-rejected'|'quote-ambiguous'|'quote-not-found'|
//     'quote-not-in-view', id, candidates?}
//   agent -> host  agent-heartbeat / agent-leave
(function (global) {
  'use strict';

  const MAX_OBJECTS_PER_BATCH = 50;
  const MAX_TEXT_LENGTH = 2000;
  const MAX_QUOTE_LENGTH = 300;
  const MAX_QUOTE_CANDIDATES = 20;
  const OBJECT_TYPES = ['symbol', 'sticky', 'marker', 'rect',
    'ellipse', 'line'];
  const SYMBOL_IDS = ['star', 'triangle', 'pin', 'check', 'cross',
    'question', 'exclaim', 'heart', 'circle', 'square', 'arrow'];
  const LINE_STYLES = ['solid', 'dashed', 'dotted'];
  const ARROWS = ['none', 'end', 'both'];

  function clamp01(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(1, Math.max(0, n));
  }

  // Validate and normalise one annotation coming from an agent.
  // Ownership fields are NOT taken from the wire: the host stamps
  // ownerId/ownerName/colour from the joined identity, so an agent
  // cannot annotate as someone else. Returns the object or null.
  function sanitizeAgentObject(raw, identity) {
    if (!raw || typeof raw !== 'object') return null;
    const type = String(raw.type || '');
    if (!OBJECT_TYPES.includes(type)) return null;
    const id = String(raw.id || '');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return null;
    const pageId = String(raw.pageId || '');
    if (!pageId || pageId.length > 120) return null;
    const x = clamp01(raw.x, null);
    const y = clamp01(raw.y, null);
    if (x == null || y == null) return null;
    let w = clamp01(raw.w, 0.001);
    let h = clamp01(raw.h, 0.001);
    w = Math.min(1 - x, Math.max(0.001, w));
    h = Math.min(1 - y, Math.max(0.001, h));
    const obj = {
      id,
      pageId,
      ownerId: identity.ownerId,
      ownerName: identity.name,
      color: identity.color,
      type,
      x, y, w, h,
      createdAt: Date.now(),
    };
    if (type === 'symbol') {
      obj.symbol = SYMBOL_IDS.includes(raw.symbol)
        ? raw.symbol : 'star';
    }
    if (type === 'sticky') {
      obj.text = String(raw.text || '').slice(0, MAX_TEXT_LENGTH);
      if (!obj.text) return null;
    }
    if (type === 'line') {
      obj.lineStyle = LINE_STYLES.includes(raw.lineStyle)
        ? raw.lineStyle : 'solid';
      obj.arrow = ARROWS.includes(raw.arrow) ? raw.arrow : 'none';
      for (const key of ['fx1', 'fy1', 'fx2', 'fy2']) {
        obj[key] = clamp01(raw[key], key.endsWith('1') ? 0 : 1);
      }
    }
    return obj;
  }

  // Whitespace-insensitive text normalisation shared by the page
  // search and the quote: line breaks and runs of spaces in the
  // rendered page must not defeat an exact quote.
  function normalizeQuoteText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // All occurrence start offsets of `quote` in normalised `text`
  // (capped). Pure, so the ambiguity rule is unit-testable without
  // a DOM: exactly one match anchors, several are reported back.
  function findQuoteOccurrences(text, quote) {
    const haystack = normalizeQuoteText(text);
    const needle = normalizeQuoteText(quote);
    if (!needle || needle.length > MAX_QUOTE_LENGTH) return [];
    const found = [];
    let from = 0;
    while (found.length < MAX_QUOTE_CANDIDATES) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      found.push(at);
      from = at + 1;
    }
    return found;
  }

  // Validate a quote-anchored request. Returns the request or null.
  // Types: line (underline), marker (highlight), symbol (pin etc.
  // placed at the match), sticky (note beside the match).
  function sanitizeQuoteRequest(raw, identity) {
    if (!raw || typeof raw !== 'object') return null;
    const type = String(raw.type || 'line');
    if (!['line', 'marker', 'symbol', 'sticky'].includes(type)) {
      return null;
    }
    const id = String(raw.id || '');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return null;
    const pageId = String(raw.pageId || '');
    if (!pageId || pageId.length > 120) return null;
    const quote = normalizeQuoteText(raw.quote);
    if (quote.length < 2 || quote.length > MAX_QUOTE_LENGTH) {
      return null;
    }
    const occurrence = Number.isInteger(raw.occurrence) &&
      raw.occurrence >= 1 ? raw.occurrence : null;
    const request = { id, pageId, type, quote, occurrence };
    if (type === 'symbol') {
      request.symbol = SYMBOL_IDS.includes(raw.symbol)
        ? raw.symbol : 'pin';
    }
    if (type === 'line') {
      request.lineStyle = LINE_STYLES.includes(raw.lineStyle)
        ? raw.lineStyle : 'solid';
      request.arrow = ARROWS.includes(raw.arrow) ? raw.arrow : 'none';
    }
    if (type === 'sticky') {
      request.text = String(raw.text || '').slice(0, MAX_TEXT_LENGTH);
      if (!request.text) return null;
    }
    return request;
  }

  // Build the annotation object for a matched rect (viewport
  // fractions). Line underlines the match, marker highlights it,
  // symbol sits at its start, sticky goes just below it.
  function quoteObjectFromRect(request, rect, identity) {
    const base = {
      id: request.id, pageId: request.pageId,
      type: request.type,
    };
    if (request.type === 'line') {
      const y = Math.min(0.999, rect.y + rect.h);
      return sanitizeAgentObject({
        ...base, x: rect.x, y, w: rect.w, h: 0.004,
        lineStyle: request.lineStyle, arrow: request.arrow,
        fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5,
      }, identity);
    }
    if (request.type === 'marker') {
      return sanitizeAgentObject({
        ...base, x: rect.x, y: rect.y, w: rect.w, h: rect.h,
      }, identity);
    }
    if (request.type === 'symbol') {
      const size = 0.05;
      return sanitizeAgentObject({
        ...base, symbol: request.symbol,
        x: rect.x - size / 2, y: rect.y - size / 2,
        w: size, h: size,
      }, identity);
    }
    return sanitizeAgentObject({
      ...base, text: request.text,
      x: rect.x, y: Math.min(0.84, rect.y + rect.h + 0.01),
      w: 0.22, h: 0.16,
    }, identity);
  }

  function sanitizeAgentObjects(rawList, identity) {
    if (!Array.isArray(rawList)) return [];
    return rawList.slice(0, MAX_OBJECTS_PER_BATCH)
      .map((raw) => sanitizeAgentObject(raw, identity))
      .filter(Boolean);
  }

  // The page list an agent needs to aim at the requested page:
  // identity and whether annotations are accepted there. No
  // screenshots, no tab/window internals beyond the pageId the
  // request text already carries.
  function summarizePages(pages) {
    return (pages || []).map((page) => ({
      pageId: page.pageId,
      title: page.title || '',
      url: page.url || '',
      shared: !!page.shared,
      commentsEnabled: !!page.commentsEnabled,
      isCurrent: !!page.isCurrent,
    }));
  }

  // Pick the page an agent request targets. The pageId from the
  // request text is authoritative (the host may have switched tabs
  // since); the URL is only a fallback when the id is unknown here
  // (e.g. the page was re-shared in a new tab). Returns
  // {page, via:'pageId'|'url'} or {page:null, via:null}.
  function pickTargetPage(pages, pageId, url) {
    const list = pages || [];
    if (pageId) {
      const byId = list.find((p) => p.pageId === pageId);
      if (byId) return { page: byId, via: 'pageId' };
    }
    if (url) {
      const byUrl = list.find((p) => p.url === url);
      if (byUrl) return { page: byUrl, via: 'url' };
    }
    return { page: null, via: null };
  }

  // What the host does with a join request whose participantId
  // already has a peer. Same attempt = retry, acknowledge again.
  // A connected human peer means the same browser profile is
  // already in: reject explicitly. A connected *agent* peer is
  // different: the agent identity is stable across short-lived
  // runs, and the previous run may have ended without its leave
  // signal arriving (socket closed right after sending). The new
  // run is the same agent coming back, so replace the stale peer
  // instead of rejecting the agent from its own meeting until the
  // heartbeat watch notices (35s) -- and never stay silent.
  function existingPeerAction(existing, incoming) {
    if (!existing) return 'new';
    if (existing.attemptId === incoming.attemptId) return 'ack';
    if (existing.status === 'connected' &&
        !(existing.signalOnly && incoming.signalOnly)) {
      return 'reject-already-joined';
    }
    return 'replace';
  }

  // Agent-facing join failure text. The agent already passed the
  // auth endpoint's code check by the time it waits for the host
  // acknowledgement, so a timeout splits by whether host-presence
  // signals arrived: none means no host is listening on the
  // channel (acceptance closed, host page closed/reloaded, or the
  // host signaling socket died); some means the host is there but
  // the join request was not answered. Rejection reasons map to
  // the same wording the participant page uses.
  const JOIN_REJECT_TEXT = {
    expired: '参加コードの期限が切れています。' +
      'ホストに新しい参加コードをもらってください。',
    attempts: '参加の試行回数が上限に達しました。' +
      'ホストにコードを再発行してもらってください。',
    closed: 'ホストが受付を閉じました。' +
      '受付が開いたら、コードを入力し直してください。',
    'meeting-ended': '会議が終了したため、この参加コードは' +
      '無効になりました。ホストから新しい参加コードを' +
      'もらってください。',
    'already-joined': '同じ参加者として既に参加しています。' +
      '先に参加中のタブで退出してから、もう一度参加してください。',
  };
  function joinFailureText(detail) {
    const info = detail || {};
    if (info.reason) {
      if (JOIN_REJECT_TEXT[info.reason]) {
        return '参加できませんでした。' +
          JOIN_REJECT_TEXT[info.reason];
      }
      if (String(info.reason).startsWith('signaling-')) {
        return '参加できませんでした。信号チャネルへの接続が' +
          '切れました（' + info.reason + '）。' +
          'ネットワークを確認して、もう一度参加してください。';
      }
      return '参加できませんでした（理由: ' + info.reason + '）。' +
        'コードの期限（10分）と、ホストが受付を開いているか' +
        '確認してください。';
    }
    if (!info.presenceCount) {
      return '参加が時間内に終わりませんでした。' +
        'コードの検証は通過していますが、ホストの生存信号が' +
        '届いていません。受付が開いているか、ホストページが' +
        '開いたままか確認してください。';
    }
    return '参加が時間内に終わりませんでした。' +
      'ホストの生存信号は届いています（' + info.presenceCount +
      '件）が、参加申し込みへの応答がありません。' +
      'ホスト画面の診断表示を確認してください。';
  }

  global.MPAgentProtocol = {
    MAX_OBJECTS_PER_BATCH,
    MAX_TEXT_LENGTH,
    MAX_QUOTE_LENGTH,
    MAX_QUOTE_CANDIDATES,
    normalizeQuoteText,
    findQuoteOccurrences,
    sanitizeQuoteRequest,
    quoteObjectFromRect,
    OBJECT_TYPES,
    SYMBOL_IDS,
    sanitizeAgentObject,
    sanitizeAgentObjects,
    summarizePages,
    pickTargetPage,
    existingPeerAction,
    joinFailureText,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.MPAgentProtocol;
  }
})(typeof window !== 'undefined' ? window : globalThis);
