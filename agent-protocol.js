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
//   host -> agent  agent-event    {event:'object-accepted'|'object-rejected', id}
//   agent -> host  agent-heartbeat / agent-leave
(function (global) {
  'use strict';

  const MAX_OBJECTS_PER_BATCH = 50;
  const MAX_TEXT_LENGTH = 2000;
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

  global.MPAgentProtocol = {
    MAX_OBJECTS_PER_BATCH,
    MAX_TEXT_LENGTH,
    OBJECT_TYPES,
    SYMBOL_IDS,
    sanitizeAgentObject,
    sanitizeAgentObjects,
    summarizePages,
    pickTargetPage,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.MPAgentProtocol;
  }
})(typeof window !== 'undefined' ? window : globalThis);
