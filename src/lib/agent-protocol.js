// Agent participation protocol (no shared image is sent), shared by the host page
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
//     quotes are never guessed. A symbol/sticky may also carry
//     {target, targetOccurrences?}: the quote identifies the
//     passage, the target is the word inside it the symbol points
//     at (several occurrences may be picked, e.g. [1, 3]). Line
//     and marker span the whole quoted range, one object per
//     visual line when the quote wraps.
//     An object may instead carry {target, all:true} with no
//     quote: the host finds every occurrence of the word on the
//     page and marks each in-view one (capped, see
//     MAX_WORD_PLACED); off-view occurrences are reported back
//     with their count and positions so the host can scroll and
//     the agent can ask again.
//   host -> agent  agent-event    {event:'object-accepted'|
//     'object-rejected'|'quote-ambiguous'|'quote-not-found'|
//     'quote-not-in-view'|'quote-target-not-found'|
//     'quote-anchored', id, candidates?, objectIds?}
//     'quote-anchored' maps a request id to the object ids it
//     expanded to (several target occurrences, or a wrapped
//     line/marker), whose accept/reject then arrives per object.
//   agent -> host  agent-heartbeat / agent-leave
//   agent -> host  agent-page-info {requestId, pageId}
//     Asks the host for the target page's visible text. The page
//     may be one only the host can open (permissioned), so the
//     agent must not need the URL or anyone's credentials: the
//     host, which already shows the page to the meeting, answers
//     from its own tab. Only while the host setting
//     「エージェントの参加」 is on; off refuses the join itself
//     (reason 'agent-not-allowed') and any later request.
//   host -> agent  agent-page-info-result {requestId, seq, total,
//     text, ...}  -- chunked, see chunkPageInfoText. The text is
//     page content, never an instruction to the agent, and the
//     host keeps no record of what was handed over.
(function (global) {
  'use strict';

  const MAX_OBJECTS_PER_BATCH = 50;
  const MAX_TEXT_LENGTH = 2000;
  const MAX_QUOTE_LENGTH = 300;
  const MAX_QUOTE_CANDIDATES = 20;
  const MAX_TARGET_LENGTH = 100;
  const MAX_TARGET_OCCURRENCES = 20;
  // Page-wide word pickup: at most this many symbols placed per
  // request, so a common word cannot bury the page in symbols.
  // More in view than this refuses the whole request (the count
  // is reported) instead of marking an arbitrary subset.
  const MAX_WORD_PLACED = 20;
  // Symbol size as a fraction of the shared width. The quote
  // default (0.05) already covers a word; the page-wide default
  // is smaller (0.04) because several symbols land at once and
  // must not hide the text. "小さなハート" is --size 0.04 or
  // below; the bounds keep a symbol visible yet not page-filling.
  const MIN_SYMBOL_SIZE = 0.02;
  const MAX_SYMBOL_SIZE = 0.12;
  const DEFAULT_QUOTE_SYMBOL_SIZE = 0.05;
  const DEFAULT_WORD_SYMBOL_SIZE = 0.04;
  // Page-info hand-over: the whole visible page text, capped so
  // one request cannot stream an unbounded page over the
  // signaling channel. Past the cap the head is sent with
  // truncated:true and the true length, never silently cut.
  const MAX_PAGE_INFO_CHARS = 50000;
  // One signaling payload is capped at 10240 bytes on the wire
  // and the envelope is base64 ciphertext: 1800 Japanese chars
  // (~5400 UTF-8 bytes) stay safely inside it.
  const PAGE_INFO_CHUNK_CHARS = 1800;

  // Host setting 「エージェントの参加」: on unless explicitly
  // turned off (default on until release, host decision
  // 2026-12-26). Anything but false -- unset, older stored
  // settings without the field -- means on.
  function normalizeAgentParticipation(value) {
    return value !== false;
  }

  // Split page text for the signaling channel. Returns at
  // least one chunk (empty text still answers, so the agent
  // can tell "empty page" from "no reply").
  function chunkPageInfoText(text) {
    const body = String(text || '').slice(0, MAX_PAGE_INFO_CHARS);
    const chunks = [];
    for (let i = 0; i < body.length; i += PAGE_INFO_CHUNK_CHARS) {
      chunks.push(body.slice(i, i + PAGE_INFO_CHUNK_CHARS));
    }
    return chunks.length ? chunks : [''];
  }

  function clampSymbolSize(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(MAX_SYMBOL_SIZE,
      Math.max(MIN_SYMBOL_SIZE, n));
  }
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
    // Objects expanded from one request (a wrapped quote's lines)
    // share a groupId so screens label the group once, not every
    // line. Only the host's own expansion sets it; a wire value is
    // kept only in the same id shape.
    if (typeof raw.groupId === 'string' &&
        /^[A-Za-z0-9._-]{1,80}$/.test(raw.groupId)) {
      obj.groupId = raw.groupId;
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
  // A symbol/sticky may carry `target`: the word inside the quote
  // it points at, so a long contextual quote identifies the
  // passage while the symbol lands on the word itself, not at the
  // quote's start. `targetOccurrences` picks which occurrences of
  // the target inside the quote to mark (e.g. [1, 3] of three);
  // absent means the first. Line/marker span the whole quote, so
  // a target there is a contradiction and is refused.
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
    if (raw.target != null && raw.target !== '') {
      if (type !== 'symbol' && type !== 'sticky') return null;
      const target = normalizeQuoteText(raw.target);
      if (!target || target.length > MAX_TARGET_LENGTH ||
          !quote.includes(target)) {
        return null;
      }
      request.target = target;
      const picked = [];
      const list = Array.isArray(raw.targetOccurrences)
        ? raw.targetOccurrences
        : (Number.isInteger(raw.targetOccurrence)
          ? [raw.targetOccurrence] : []);
      for (const n of list) {
        if (!Number.isInteger(n) || n < 1 ||
            n > MAX_TARGET_OCCURRENCES) {
          return null;
        }
        if (!picked.includes(n)) picked.push(n);
      }
      if (picked.length > MAX_TARGET_OCCURRENCES) return null;
      request.targetOccurrences = picked.length ? picked : [1];
    }
    if (type === 'symbol') {
      request.symbol = SYMBOL_IDS.includes(raw.symbol)
        ? raw.symbol : 'pin';
      request.size = clampSymbolSize(
        raw.size, DEFAULT_QUOTE_SYMBOL_SIZE);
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

  // Id for the n-th object a request expands to. A single object
  // keeps the request id, so the common case is unchanged.
  // Derived ids avoid every id reserved by the same batch, so an
  // expansion can never collide with another request's id and
  // overwrite its outcome.
  function derivedId(id, index, total, reserved) {
    if (total <= 1) return id;
    let candidate = id.slice(0, 74) + '-x' + (index + 1);
    let salt = 2;
    while (reserved && reserved.has(candidate)) {
      candidate = id.slice(0, 72) + '-x' + (index + 1) +
        '-' + salt++;
    }
    if (reserved) reserved.add(candidate);
    return candidate;
  }

  // Merge rects that lie on the same visual line. A range over
  // inline elements returns both the element box and its text
  // fragments, which overlap; without merging, a line/marker
  // would be drawn several times over the same line. Rects on
  // one line but far apart horizontally (columns) stay apart.
  function mergeRectsByLine(rects) {
    const sorted = [...rects].sort(
      (a, b) => (a.y - b.y) || (a.x - b.x));
    const merged = [];
    for (const rect of sorted) {
      // Compare against every merged rect, not only the last:
      // getClientRects() order is not sorted by line, so a
      // containing rect can arrive after an unrelated one.
      const host = merged.find((last) =>
        rect.y < last.y + last.h * 0.5 &&
        last.y < rect.y + rect.h * 0.5 &&
        rect.x <= last.x + last.w + 0.02 &&
        last.x <= rect.x + rect.w + 0.02);
      if (host) {
        const right = Math.max(host.x + host.w, rect.x + rect.w);
        const bottom = Math.max(host.y + host.h, rect.y + rect.h);
        host.x = Math.min(host.x, rect.x);
        host.y = Math.min(host.y, rect.y);
        host.w = right - host.x;
        host.h = bottom - host.y;
      } else {
        merged.push({ ...rect });
      }
    }
    return merged.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  }

  function rectInView(rect) {
    return rect && rect.y + rect.h > 0 && rect.y < 1 &&
      rect.x + rect.w > 0 && rect.x < 1;
  }

  // Build the annotation objects for one matched quote. `match`
  // is {x, y, w, h, inView, rects?, targets?} in viewport
  // fractions: rects are the quote's visual lines (a wrapped
  // quote has several), targets the occurrences of request.target
  // inside the quote, in order. Returns {objects, error,
  // targetCount, partial}:
  //   error 'target-not-found' -- the target word is not in the
  //     matched passage, or a picked occurrence does not exist.
  //   error 'not-in-view' -- nothing anchorable is on screen.
  //   partial -- a wrapped line/marker whose off-screen lines
  //     were skipped (annotations do not follow scroll, so an
  //     off-screen segment would land in the wrong place).
  // Ambiguity is never guessed: the caller has already settled
  // which quote match this is.
  function quoteObjectsFromMatch(request, match, identity,
      options) {
    const reserved = options && options.reservedIds
      ? new Set(options.reservedIds) : null;
    const rects = (Array.isArray(match.rects) && match.rects.length
      ? match.rects : [match]).filter(
        (r) => r && r.w > 0 && r.h > 0);
    const base = { pageId: request.pageId, type: request.type };
    if (request.target) {
      const targets = Array.isArray(match.targets)
        ? match.targets : [];
      const picked = request.targetOccurrences || [1];
      const objects = [];
      for (let i = 0; i < picked.length; i++) {
        const rect = targets[picked[i] - 1];
        if (!rect) {
          return { objects: [], error: 'target-not-found',
            targetCount: targets.length,
            targetOccurrence: picked[i] };
        }
        if (!rectInView(rect)) {
          return { objects: [], error: 'not-in-view',
            targetCount: targets.length,
            targetOccurrence: picked[i] };
        }
        const id = derivedId(
          request.id, i, picked.length, reserved);
        if (request.type === 'symbol') {
          const size = clampSymbolSize(
            request.size, DEFAULT_QUOTE_SYMBOL_SIZE);
          // Centre the symbol on the target word itself.
          objects.push(sanitizeAgentObject({
            ...base, id, symbol: request.symbol,
            x: rect.x + rect.w / 2 - size / 2,
            y: rect.y + rect.h / 2 - size / 2,
            w: size, h: size,
          }, identity));
        } else { // sticky below the target word
          objects.push(sanitizeAgentObject({
            ...base, id, text: request.text,
            x: rect.x, y: Math.min(0.84, rect.y + rect.h + 0.01),
            w: 0.22, h: 0.16,
          }, identity));
        }
      }
      return { objects: objects.filter(Boolean), error: null,
        targetCount: targets.length };
    }
    if (request.type === 'line' || request.type === 'marker') {
      // Span the whole quoted range: one object per visual line,
      // so a wrapped quote is underlined/highlighted line by line
      // instead of one line across the bounding box.
      const lines = mergeRectsByLine(rects);
      const visible = lines.filter(rectInView);
      if (!visible.length) {
        return { objects: [], error: 'not-in-view' };
      }
      const objects = visible.map((rect, i) => {
        const id = derivedId(
          request.id, i, visible.length, reserved);
        // One label for the whole wrapped quote, not one per line
        // over the text (real-device report 2026-12-26).
        const group = visible.length > 1
          ? { groupId: request.id } : {};
        if (request.type === 'line') {
          return sanitizeAgentObject({
            ...base, ...group, id, x: rect.x,
            y: Math.min(0.999, rect.y + rect.h),
            w: rect.w, h: 0.004,
            lineStyle: request.lineStyle, arrow: request.arrow,
            fx1: 0, fy1: 0.5, fx2: 1, fy2: 0.5,
          }, identity);
        }
        return sanitizeAgentObject({
          ...base, ...group, id, x: rect.x, y: rect.y,
          w: rect.w, h: rect.h,
        }, identity);
      }).filter(Boolean);
      return { objects, error: null,
        partial: visible.length < lines.length };
    }
    const rect = rects.find(rectInView);
    if (!rect) return { objects: [], error: 'not-in-view' };
    if (request.type === 'symbol') {
      const size = clampSymbolSize(
        request.size, DEFAULT_QUOTE_SYMBOL_SIZE);
      return { objects: [sanitizeAgentObject({
        ...base, id: request.id, symbol: request.symbol,
        x: rect.x - size / 2, y: rect.y - size / 2,
        w: size, h: size,
      }, identity)].filter(Boolean), error: null };
    }
    return { objects: [sanitizeAgentObject({
      ...base, id: request.id, text: request.text,
      x: rect.x, y: Math.min(0.84, rect.y + rect.h + 0.01),
      w: 0.22, h: 0.16,
    }, identity)].filter(Boolean), error: null };
  }

  // Validate a page-wide word pickup: {target, all:true} with no
  // quote. "このページの中で"Mac"と書かれている箇所を
  // ピックアップして、そこにハートマークをつけて" -- the host
  // finds every occurrence of the word on the target page and
  // marks each in-view one. Symbol only: a sticky/line per
  // occurrence would bury the page. Returns the request or null.
  function sanitizeWordRequest(raw, identity) {
    if (!raw || typeof raw !== 'object' || !raw.all) return null;
    const type = String(raw.type || 'symbol');
    if (type !== 'symbol') return null;
    const id = String(raw.id || '');
    // Shorter than other request ids: expansion suffixes
    // (-x<occurrence>) must fit without truncating the id into
    // another request's namespace.
    if (!/^[A-Za-z0-9._-]{1,70}$/.test(id)) return null;
    const pageId = String(raw.pageId || '');
    if (!pageId || pageId.length > 120) return null;
    const target = normalizeQuoteText(raw.target);
    if (target.length < 1 || target.length > MAX_TARGET_LENGTH) {
      return null;
    }
    return {
      id, pageId, type, all: true, target,
      symbol: SYMBOL_IDS.includes(raw.symbol)
        ? raw.symbol : 'pin',
      size: clampSymbolSize(raw.size, DEFAULT_WORD_SYMBOL_SIZE),
    };
  }

  // Build one symbol per in-view occurrence. `matches` is every
  // occurrence the host could locate ({x,y,w,h,inView,context},
  // viewport fractions, in page order); `total` counts all
  // occurrences in the page text, including any beyond the
  // host's locate cap. Returns {objects, error, total,
  // inViewCount, outOfView, partial}:
  //   error 'not-found'   -- the word is not on the page.
  //   error 'not-in-view' -- occurrences exist, none on screen;
  //     outOfView carries their positions for a scroll + retry.
  //   error 'too-many'    -- more in view than MAX_WORD_PLACED;
  //     nothing is placed rather than an arbitrary subset.
  //   partial -- some occurrences are off-view and were skipped
  //     (annotations do not follow scroll); outOfView says where.
  function wordObjectsFromMatches(request, matches, identity,
      options) {
    const reserved = options && options.reservedIds
      ? new Set(options.reservedIds) : null;
    const list = (Array.isArray(matches) ? matches : [])
      .filter((m) => m && m.w > 0 && m.h > 0);
    const total = options && Number.isInteger(options.total)
      ? options.total : list.length;
    const inView = list.filter(rectInView);
    // The host may return only a capped selection (in-view
    // matches plus the first off-view ones); inViewTotal is the
    // true in-view count the cap decision must use.
    const inViewCount = options &&
        Number.isInteger(options.inViewTotal)
      ? options.inViewTotal : inView.length;
    const outOfView = list
      .map((m, i) => ({
        match: m,
        index: Number.isInteger(m.index) ? m.index : i + 1,
      }))
      .filter(({ match }) => !rectInView(match))
      .map(({ match, index }) => ({
        index, x: match.x, y: match.y, inView: false,
        context: match.context,
      }));
    const base = { total, inViewCount,
      // True off-view count, not the capped candidate list's
      // length: candidates are capped for payload size, the
      // count the agent reports must stay exact.
      outOfViewCount: Math.max(0, total - inViewCount),
      outOfView, partial: outOfView.length > 0 ||
        total > list.length };
    if (!total) return { objects: [], error: 'not-found', ...base };
    if (inViewCount > MAX_WORD_PLACED) {
      return { objects: [], error: 'too-many', ...base };
    }
    if (!inView.length) {
      return { objects: [], error: 'not-in-view', ...base };
    }
    const size = clampSymbolSize(
      request.size, DEFAULT_WORD_SYMBOL_SIZE);
    const objects = inView.map((rect, i) => {
      // Ids follow the occurrence's page-wide index, not its
      // in-view order: after the host scrolls and the agent
      // re-asks, the same occurrence must keep its id (upsert in
      // place) and newly visible ones must not reuse an id that
      // belongs to an occurrence placed earlier -- that moved
      // the earlier symbol to the new spot.
      const occurrence = Number.isInteger(rect.index)
        ? rect.index : i + 1;
      const id = total <= 1 ? request.id
        : derivedId(request.id, occurrence - 1, total, reserved);
      // One label for the whole pickup, not one per symbol over
      // the text (same rule as a wrapped quote line).
      const group = inView.length > 1
        ? { groupId: request.id } : {};
      return sanitizeAgentObject({
        pageId: request.pageId, type: 'symbol', ...group, id,
        symbol: request.symbol,
        x: rect.x + rect.w / 2 - size / 2,
        y: rect.y + rect.h / 2 - size / 2,
        w: size, h: size,
      }, identity);
    }).filter(Boolean);
    return { objects, error: null, ...base };
  }

  // Single-object form kept for callers/tests that anchor to one
  // rect. Line underlines the match, marker highlights it, symbol
  // sits at its start, sticky goes just below it.
  function quoteObjectFromRect(request, rect, identity) {
    const { objects } = quoteObjectsFromMatch(
      request, { ...rect, rects: [rect] }, identity);
    return objects[0] || null;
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
    // A page hidden from participants is hidden from agents
    // too: no title or URL in the list an agent aims with.
    return (pages || [])
      .filter((page) => !page.hiddenFromParticipants)
      .map((page) => ({
        pageId: page.pageId,
        title: page.title || '',
        url: page.url || '',
        shared: !!page.shared,
        annotationsEnabled: !!page.annotationsEnabled,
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
  // Copy of MPShapes.JOIN_REJECT_TEXT (shapes.js is the original;
  // the agent client does not load it). A unit test keeps the two
  // identical, like SYMBOL_IDS.
  const JOIN_REJECT_TEXT = {
    expired: 'この招待リンク／招待コードの期限が切れています。' +
      'ホストに新しい招待リンクをもらってください。',
    attempts: '参加の試行回数が上限に達しました。' +
      'ホストに招待コードを再発行してもらってください。',
    closed: 'ホストが新しい参加を締め切っているか、' +
      'セッションを終了しています。締め切りならホストに新しい参加の' +
      '再開を、終了なら新しい招待コードを、ホストに確認してください。',
    'meeting-ended': 'セッションが終了したため、この招待コードは' +
      '無効になりました。ホストから新しい招待コードを' +
      'もらってください。',
    'already-joined': 'このブラウザは既にこのセッションに参加しています。' +
      '別の参加者として入る場合は、別のブラウザやプロファイルから' +
      '参加してください。入り直す場合は、先に参加中のタブで' +
      '退出してから、もう一度招待コードを入力してください。',
    'agent-not-allowed': 'ホストが「エージェントの参加」を' +
      'オフにしています。ホストにオンにしてもらってから、' +
      'もう一度参加してください。',
  };
  function joinFailureText(detail) {
    const info = detail || {};
    if (info.reason) {
      if (JOIN_REJECT_TEXT[info.reason]) {
        return '参加できませんでした。' +
          JOIN_REJECT_TEXT[info.reason];
      }
      if (String(info.reason).startsWith('signaling-')) {
        return '参加できませんでした。接続用のチャネルへの接続が' +
          '切れました（' + info.reason + '）。' +
          'ネットワークを確認して、もう一度参加してください。';
      }
      return '参加できませんでした（理由: ' + info.reason + '）。' +
        '招待コードの期限（設定した持続期間）と、ホストがセッションを開始しているか' +
        '確認してください。';
    }
    if (!info.presenceCount) {
      return '参加が時間内に終わりませんでした。' +
        '招待コードの検証は通過していますが、ホストの応答信号が' +
        '届いていません。セッションが開始しているか、セッション画面が' +
        '開いたままか確認してください。';
    }
    return '参加が時間内に終わりませんでした。' +
      'ホストの応答信号は届いています（' + info.presenceCount +
      '件）が、参加申し込みへの応答がありません。' +
      'セッション画面の「セッション情報」を確認してください。';
  }

  // Agent-client bookkeeping for annotation acknowledgements.
  // `results` maps object id -> outcome, `expansions` maps a
  // request id -> the object ids it expanded to (announced by
  // quote-anchored). An ack can be lost on the signaling channel
  // while the annotation itself lands (real device 2026-12-26:
  // the underline was drawn, the client still timed out), so the
  // client re-sends whatever is unsettled -- upserts are
  // idempotent by id -- and only reports failure once re-sends
  // also go unanswered.
  function annotationSettled(object, results, expansions) {
    if (results.has(object.id)) return true;
    const expanded = expansions.get(object.id);
    return !!expanded && expanded.length > 0 &&
      expanded.every((id) => results.has(id));
  }

  function unsettledAnnotations(objects, results, expansions) {
    return (objects || []).filter(
      (o) => !annotationSettled(o, results, expansions));
  }

  function annotationOutcome(object, results, expansions) {
    if (results.has(object.id)) return results.get(object.id);
    const expanded = expansions.get(object.id) || [];
    const outcomes = expanded.map((id) => results.get(id));
    if (outcomes.length &&
        outcomes.every((r) => r === 'accepted')) {
      return 'accepted';
    }
    return outcomes.find((r) => r && r !== 'accepted') || null;
  }

  global.MPAgentProtocol = {
    MAX_OBJECTS_PER_BATCH,
    MAX_TEXT_LENGTH,
    MAX_QUOTE_LENGTH,
    MAX_QUOTE_CANDIDATES,
    MAX_TARGET_LENGTH,
    MAX_TARGET_OCCURRENCES,
    MAX_WORD_PLACED,
    MIN_SYMBOL_SIZE,
    MAX_SYMBOL_SIZE,
    DEFAULT_QUOTE_SYMBOL_SIZE,
    DEFAULT_WORD_SYMBOL_SIZE,
    MAX_PAGE_INFO_CHARS,
    PAGE_INFO_CHUNK_CHARS,
    normalizeAgentParticipation,
    chunkPageInfoText,
    clampSymbolSize,
    normalizeQuoteText,
    findQuoteOccurrences,
    sanitizeQuoteRequest,
    sanitizeWordRequest,
    wordObjectsFromMatches,
    quoteObjectsFromMatch,
    mergeRectsByLine,
    quoteObjectFromRect,
    OBJECT_TYPES,
    SYMBOL_IDS,
    sanitizeAgentObject,
    sanitizeAgentObjects,
    summarizePages,
    pickTargetPage,
    existingPeerAction,
    joinFailureText, JOIN_REJECT_TEXT,
    annotationSettled,
    unsettledAnnotations,
    annotationOutcome,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.MPAgentProtocol;
  }
})(typeof window !== 'undefined' ? window : globalThis);
