// Ghost-Band Prototype - Pusher rendezvous for connection setup.
//
// Pusher is used ONLY for the first meeting: the host shows a 6-digit
// join code, the participant types it, and the two sides exchange the
// WebRTC offer/answer through a channel derived from the code. After the
// data channel opens, screenshots and annotations travel directly
// between the two browsers and never pass through Pusher.
//
// Trust line (inherited from QuickLog-Solo): nothing connects to Pusher
// until the host explicitly shows the join code, and the participant
// connects only after typing the code and pressing join.
//
// The Pusher secret never reaches the browser: the auth endpoint
// (auth-worker/) registers meetings, verifies join codes, and signs
// private-channel subscriptions. Clients carry only the public app
// key, cluster, and endpoint URL (ghost-band-config.js).
// Signaling payloads are encrypted with a key derived from
// meetingId + ':' + code (PBKDF2-HMAC-SHA256, 100k iterations ->
// AES-GCM 256). The channel name derives from the unguessable
// meetingId, not from the 6-digit code.
(function () {
  'use strict';

  const EVENT_NAME = 'client-mp-signal';
  const CODE_TTL_MS = 10 * 60 * 1000; // join code lifetime: 10 minutes
  const MAX_JOIN_ATTEMPTS = 32; // distinct join requests per code
  const MAX_MESSAGE_AGE_MS = 10 * 60 * 1000;
  const MAX_FUTURE_SKEW_MS = 60 * 1000;
  // Pusher rejects client-event data over 10240 bytes with a
  // non-fatal pusher:error (verified against the real service
  // 2026-12-22). Our envelopes are a few hundred bytes, so this is
  // a guard, not a normal path.
  const MAX_CLIENT_EVENT_BYTES = 10240;
  const SEND_QUEUE_TIMEOUT_MS = 15000;
  // Participant-facing: no internal service or file names. The host
  // page carries the detailed setup guidance for the host.
  const CONFIG_INCOMPLETE_MESSAGE =
    'この参加ページでは、まだ参加できません。' +
    'ホストから送られた招待リンクを開き直してください。' +
    'それでも同じ表示の場合は、ホストに伝えてください。';

  function getConfig(config) {
    return config || (typeof window !== 'undefined'
      ? window.GHOST_BAND_CONFIG : null) || {};
  }

  // Non-secret fingerprint of the public settings, for the on-screen
  // diagnostic: head of the (public) key, cluster, auth endpoint host,
  // and the head of the meetingId. Comparing these on the two screens
  // tells a settings mismatch apart from a delivery problem.
  function configFingerprint(config, channel) {
    const cfg = getConfig(config);
    const meetingHead = channel
      ? String(channel).replace(/^private-ghost-band-/, '').slice(0, 8)
      : '?';
    let endpointHost = '?';
    try { endpointHost = new URL(cfg.authEndpoint).host; } catch (e) {}
    return 'key=' + String(cfg.pusherKey || '?').slice(0, 6) + '…' +
      ' cluster=' + (cfg.pusherCluster || '?') +
      ' auth=' + endpointHost +
      ' meeting=' + meetingHead;
  }

  // The bundled standalone file carries the public settings; when the
  // host downloads it for a participant, swap in the host's current
  // public settings. No secret is involved. Returns the html
  // unchanged when the settings are incomplete.
  function injectConfigIntoStandalone(html, config) {
    const cfg = getConfig(config);
    if (!isConfigComplete(cfg)) return html;
    const block = 'window.GHOST_BAND_CONFIG = ' +
      JSON.stringify({
        pusherKey: cfg.pusherKey, pusherCluster: cfg.pusherCluster,
        authEndpoint: cfg.authEndpoint,
        participantPageUrl: cfg.participantPageUrl,
      }, null, 2) + ';';
    return String(html).replace(
      /window\.GHOST_BAND_CONFIG = \{[^}]*\};/, () => block);
  }

  function isConfigComplete(config) {
    const cfg = getConfig(config);
    if (!cfg.pusherKey || !cfg.pusherCluster || !cfg.authEndpoint) {
      return false;
    }
    try {
      const url = new URL(cfg.authEndpoint);
      return url.protocol === 'https:' ||
        url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    } catch (e) { return false; }
  }

  // --- auth endpoint API ---------------------------------------------------
  // Meeting registration, code reissue/close, join verification, and
  // Pusher channel authorization. Errors carry a stable `code`:
  // 'join_failed' (reason deliberately indistinguishable),
  // 'rate_limited' (with retryAfter seconds), 'endpoint_unreachable'
  // (network failure / timeout), or 'auth_failed'.
  function isMockMode() {
    return typeof location !== 'undefined' &&
      new URLSearchParams(location.search).get('pusherMock') === '1';
  }
  function authError(code, message, status, retryAfter) {
    const error = new Error(message);
    error.code = code;
    if (status != null) error.status = status;
    if (retryAfter != null) error.retryAfter = retryAfter;
    return error;
  }
  async function authRequest(path, options) {
    const opts = options || {};
    const cfg = getConfig(opts.config);
    if (!isConfigComplete(cfg)) {
      throw authError('config_incomplete', CONFIG_INCOMPLETE_MESSAGE);
    }
    const fetchImpl = opts.fetchImpl ||
      (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchImpl) {
      throw authError('endpoint_unreachable', '認証サーバーに届きません');
    }
    const headers = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = 'Bearer ' + opts.token;
    let response;
    try {
      response = await fetchImpl(
        String(cfg.authEndpoint).replace(/\/$/, '') + path, {
          method: 'POST',
          headers,
          body: JSON.stringify(opts.body || {}),
        });
    } catch (e) {
      throw authError('endpoint_unreachable',
        '認証サーバーに届きませんでした');
    }
    let data = null;
    try { data = await response.json(); } catch (e) {}
    if (response.ok) return data || {};
    const retryAfter = Number(
      response.headers && response.headers.get
        ? response.headers.get('retry-after') : null) || null;
    if (response.status === 429) {
      throw authError('rate_limited', '試行回数が上限に達しました',
        response.status, retryAfter);
    }
    if (data && data.error === 'join_failed') {
      throw authError('join_failed', '参加できませんでした',
        response.status);
    }
    throw authError('auth_failed', '認証に失敗しました', response.status);
  }
  function mockMeeting(code, meetingId) {
    const id = meetingId || ('mock-code-' + code);
    return {
      meetingId: id, code, hostToken: 'mock-host-token',
      participantToken: 'mock-participant-token',
      channel: 'private-ghost-band-' + id,
      expiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString(),
    };
  }
  async function createMeeting(options) {
    if (isMockMode()) return mockMeeting(generateJoinCode());
    return authRequest('/v1/meetings', options);
  }
  async function reissueMeetingCode(meetingId, hostToken, options) {
    if (isMockMode()) {
      const code = generateJoinCode();
      return { code, expiresAt: mockMeeting(code, meetingId).expiresAt };
    }
    return authRequest(
      '/v1/meetings/' + encodeURIComponent(meetingId) + '/reissue',
      { ...(options || {}), token: hostToken });
  }
  async function closeMeeting(meetingId, hostToken, options) {
    if (isMockMode()) return {};
    return authRequest(
      '/v1/meetings/' + encodeURIComponent(meetingId) + '/close',
      { ...(options || {}), token: hostToken });
  }
  async function joinMeeting(code, meetingId, options) {
    if (isMockMode()) return mockMeeting(code, meetingId);
    const body = { code: String(code) };
    if (meetingId) body.meetingId = meetingId;
    return authRequest('/v1/join', { ...(options || {}), body });
  }
  async function authorizePusher(token, socketId, channel, options) {
    if (isMockMode()) return 'mock:mock';
    const data = await authRequest('/v1/pusher/auth', {
      ...(options || {}), token,
      body: { socket_id: socketId, channel_name: channel },
    });
    if (!data || !data.auth) {
      throw authError('auth_failed', '認証に失敗しました');
    }
    return data.auth;
  }

  // --- small helpers ------------------------------------------------------
  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }
  function base64ToBytes(text) {
    const bin = atob(text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Cryptographically secure 6-digit code, rejection sampling to avoid
  // modulo bias (same approach as QuickLog-Solo).
  function generateJoinCode() {
    const array = new Uint32Array(1);
    const maxValid = 4294000000; // largest multiple of 1e6 below 2^32
    do {
      crypto.getRandomValues(array);
    } while (array[0] >= maxValid);
    return String(array[0] % 1000000).padStart(6, '0');
  }

  function randomId(prefix) {
    const arr = new Uint8Array(8);
    crypto.getRandomValues(arr);
    return prefix + bytesToHex(arr);
  }

  function channelForMeeting(meetingId) {
    return 'private-ghost-band-' + meetingId;
  }

  // --- encryption (meetingId+code -> PBKDF2 -> AES-GCM) --------------------
  async function keyFromCode(meetingId, code, salt) {
    const baseKey = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(String(meetingId) + ':' + String(code)),
      'PBKDF2', false,
      ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      baseKey, { name: 'AES-GCM', length: 256 }, false,
      ['encrypt', 'decrypt']);
  }

  async function encryptPayload(payload, meetingId, code) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFromCode(meetingId, code, salt);
    const plain = new TextEncoder().encode(JSON.stringify({
      ...payload, createdAt: Date.now(),
    }));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv }, key, plain);
    return {
      v: 1,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(cipher)),
    };
  }

  async function decryptPayload(envelope, meetingId, code) {
    if (!envelope || envelope.v !== 1 ||
        typeof envelope.salt !== 'string' ||
        typeof envelope.iv !== 'string' ||
        typeof envelope.data !== 'string') {
      throw new Error('invalid envelope');
    }
    const key = await keyFromCode(meetingId, code, base64ToBytes(envelope.salt));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) },
      key, base64ToBytes(envelope.data));
    const payload = JSON.parse(new TextDecoder().decode(plain));
    const now = Date.now();
    if (typeof payload.createdAt !== 'number' ||
        now - payload.createdAt > MAX_MESSAGE_AGE_MS ||
        payload.createdAt - now > MAX_FUTURE_SKEW_MS) {
      throw new Error('stale signaling message');
    }
    return payload;
  }

  // --- join gate: expiry + attempt limit -----------------------------------
  // The host owns one gate per shown code. A join request is accepted for
  // approval only while the code is unexpired and the number of distinct
  // join attempts is within the limit. Re-sends of the same attempt (the
  // participant retries until acknowledged) do not consume attempts.
  function createJoinGate(options) {
    const opts = options || {};
    const expiresAt = opts.expiresAt || (Date.now() + CODE_TTL_MS);
    const maxAttempts = opts.maxAttempts || MAX_JOIN_ATTEMPTS;
    const seen = new Set();
    let locked = false;
    return {
      expiresAt,
      maxAttempts,
      get attempts() { return seen.size; },
      get locked() { return locked; },
      isExpired(now) { return (now || Date.now()) > expiresAt; },
      // Returns {ok:true, isNew} or {ok:false, reason:'expired'|'attempts'}.
      check(attemptKey, now) {
        if (this.isExpired(now)) return { ok: false, reason: 'expired' };
        if (seen.has(attemptKey)) return { ok: true, isNew: false };
        if (locked || seen.size >= maxAttempts) {
          locked = true;
          return { ok: false, reason: 'attempts' };
        }
        seen.add(attemptKey);
        return { ok: true, isNew: true };
      },
    };
  }

  // --- Pusher transport ------------------------------------------------------
  // Subscribe and send over the WebSocket as client events on a private
  // channel. The REST trigger API cannot be used from the public
  // participant page: Pusher returns no CORS headers and answers the
  // preflight with 404, so the browser blocks the fetch ("Failed to
  // fetch", verified 2026-12-22). QuickLog-Solo only receives on its
  // public page and sends from the extension, so it never hit this.
  // Client events must be enabled in the Pusher app settings; when they
  // are not, Pusher answers with an error we surface to the caller.
  // No Pusher JS library is bundled.
  function md5(str) {
    const k = [
      0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a,
      0xa8304613, 0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
      0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340,
      0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
      0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8,
      0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
      0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
      0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
      0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92,
      0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
      0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];
    const r = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const utf8 = unescape(encodeURIComponent(str));
    const words = [];
    for (let i = 0; i < utf8.length; i++) {
      words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << ((i % 4) * 8);
    }
    words[utf8.length >> 2] |= 0x80 << ((utf8.length % 4) * 8);
    const wordLen = (((utf8.length + 8) >> 6) + 1) * 16;
    while (words.length < wordLen) words.push(0);
    words[wordLen - 2] = (utf8.length * 8) & 0xffffffff;
    words[wordLen - 1] = Math.floor((utf8.length * 8) / 0x100000000);
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476;
    for (let i = 0; i < words.length; i += 16) {
      let a = h0, b = h1, c = h2, d = h3;
      for (let j = 0; j < 64; j++) {
        let f, g;
        if (j < 16) { f = (b & c) | (~b & d); g = j; }
        else if (j < 32) { f = (d & b) | (~d & c); g = (5 * j + 1) % 16; }
        else if (j < 48) { f = b ^ c ^ d; g = (3 * j + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * j) % 16; }
        const temp = d;
        d = c; c = b;
        const sum = (a + f + k[j] + (words[i + g] || 0)) & 0xffffffff;
        const rot = (sum << r[j]) | (sum >>> (32 - r[j]));
        b = (b + rot) & 0xffffffff;
        a = temp;
      }
      h0 = (h0 + a) & 0xffffffff;
      h1 = (h1 + b) & 0xffffffff;
      h2 = (h2 + c) & 0xffffffff;
      h3 = (h3 + d) & 0xffffffff;
    }
    const toHex = (n) => {
      let hex = '';
      for (let i = 0; i < 4; i++) {
        hex += ((n >> (i * 8)) & 0xff).toString(16).padStart(2, '0');
      }
      return hex;
    };
    return toHex(h0) + toHex(h1) + toHex(h2) + toHex(h3);
  }

  // Status details handed to onStatus. `type` is one of:
  //   subscribed | auth-error | client-events-disabled |
  //   payload-too-large | pusher-error | subscription-error |
  //   socket-error | closed | heartbeat-timeout
  // `stage` says how far the connection got (connecting / connected /
  // subscribing / subscribed), so the UI can tell "never connected"
  // apart from "dropped after subscribing". `fatal` marks details
  // after which this socket cannot be used for signaling.
  function sanitizePusherMessage(message) {
    return String(message || '')
      .replace(/[0-9a-f]{32,}/gi, '<digest>')
      .slice(0, 200);
  }

  function classifyPusherError(code, message, stage) {
    const detail = String(message || '');
    let type = 'pusher-error';
    let fatal = false;
    if (/invalid signature/i.test(detail)) {
      // Private-channel auth failed: the endpoint-issued signature
      // does not match this app key/cluster. Pusher keeps the socket
      // open after this error, but the subscription never succeeds,
      // so for signaling it is fatal (verified 2026-12-22).
      type = 'auth-error';
      fatal = true;
    } else if (/client events/i.test(detail)) {
      type = 'client-events-disabled';
      fatal = true;
    } else if (/exceeds the allowed maximum/i.test(detail)) {
      type = 'payload-too-large';
    }
    return {
      type, stage, fatal,
      code: code == null ? null : code,
      message: sanitizePusherMessage(detail),
    };
  }

  function pusherTransport(config, authorize) {
    return {
      subscribe(channel, onEvent, onStatus) {
        const wsUrl = 'wss://ws-' + config.pusherCluster + '.pusher.com/app/' +
          config.pusherKey + '?protocol=7&client=js&version=8.0.0';
        const socket = new WebSocket(wsUrl);
        let closed = false;
        let subscribed = false;
        let stage = 'connecting';
        let activityTimeoutMs = 120000;
        let lastActivityAt = Date.now();
        let pingSentAt = 0;
        const queued = []; // {text, resolve, reject, timer}
        const report = (detail) => { if (onStatus) onStatus(detail); };
        const rejectQueued = (error) => {
          while (queued.length) {
            const entry = queued.shift();
            clearTimeout(entry.timer);
            entry.reject(error);
          }
        };
        const flush = () => {
          while (queued.length && subscribed &&
              socket.readyState === WebSocket.OPEN) {
            const entry = queued.shift();
            clearTimeout(entry.timer);
            socket.send(entry.text);
            lastActivityAt = Date.now();
            entry.resolve();
          }
        };
        // Raw protocol clients must answer pusher:ping and send their
        // own ping before the activity timeout, or Pusher drops the
        // socket while the host is simply waiting for participants.
        const heartbeat = setInterval(() => {
          if (closed || socket.readyState !== WebSocket.OPEN) return;
          const now = Date.now();
          if (pingSentAt && now - pingSentAt > 30000) {
            report({ type: 'heartbeat-timeout', stage, fatal: true,
              code: null, message: 'pong not received' });
            rejectQueued(new Error('Pusherとの接続が切れました'));
            try { socket.close(); } catch (e) {}
            return;
          }
          if (!pingSentAt &&
              now - lastActivityAt > Math.max(30000, activityTimeoutMs - 30000)) {
            pingSentAt = now;
            socket.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
          }
        }, 10000);
        socket.addEventListener('message', async (event) => {
          lastActivityAt = Date.now();
          pingSentAt = 0;
          let message;
          try { message = JSON.parse(event.data); } catch (e) { return; }
          if (message.event === 'pusher:connection_established') {
            stage = 'connected';
            let socketId = '';
            try {
              const data = JSON.parse(message.data);
              socketId = data.socket_id;
              if (data.activity_timeout) {
                activityTimeoutMs = data.activity_timeout * 1000;
              }
            } catch (e) {}
            // Private-channel auth: the signature comes from the
            // auth endpoint, which alone holds the secret.
            stage = 'subscribing';
            let auth;
            try {
              auth = await authorize(socketId, channel);
            } catch (e) {
              report({ type: 'auth-error', stage, fatal: true,
                code: (e && e.status) || null,
                message: sanitizePusherMessage(
                  (e && e.code) || 'auth endpoint failed') });
              rejectQueued(new Error('認証に失敗しました'));
              try { socket.close(); } catch (err) {}
              return;
            }
            if (closed) return;
            socket.send(JSON.stringify({
              event: 'pusher:subscribe', data: { channel, auth },
            }));
          } else if (message.event ===
              'pusher_internal:subscription_succeeded') {
            subscribed = true;
            stage = 'subscribed';
            flush();
            report({ type: 'subscribed', stage, fatal: false,
              code: null, message: '' });
          } else if (message.event === 'pusher:ping') {
            socket.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
          } else if (message.event === EVENT_NAME) {
            let data = message.data;
            if (typeof data === 'string') {
              try { data = JSON.parse(data); } catch (e) { return; }
            }
            onEvent(data);
          } else if (message.event === 'pusher:error' ||
              message.event === 'pusher:subscription_error' ||
              message.event === 'pusher_internal:subscription_error') {
            let code = null;
            let detail = '';
            const raw = message.data;
            const parsed = typeof raw === 'string'
              ? (() => { try { return JSON.parse(raw); } catch (e) { return {}; } })()
              : (raw || {});
            code = parsed.code != null ? parsed.code
              : (parsed.status != null ? parsed.status : null);
            detail = parsed.message || parsed.error || '';
            const classified = message.event === 'pusher:error'
              ? classifyPusherError(code, detail, stage)
              : { type: 'subscription-error', stage, fatal: true,
                  code, message: sanitizePusherMessage(detail) };
            if (classified.fatal) {
              rejectQueued(new Error(
                'Pusherへの接続情報を送れませんでした（' +
                classified.type + '）'));
            }
            report(classified);
          }
        });
        socket.addEventListener('error', () => {
          if (!closed) {
            report({ type: 'socket-error', stage, fatal: true,
              code: null, message: 'WebSocket error' });
          }
        });
        socket.addEventListener('close', (event) => {
          clearInterval(heartbeat);
          rejectQueued(new Error('Pusherとの接続が切れました'));
          if (!closed) {
            report({ type: 'closed', stage, fatal: true,
              code: event.code || null,
              message: sanitizePusherMessage(event.reason || ''),
              wasClean: !!event.wasClean });
          }
        });
        this._sendRaw = (text) => new Promise((resolve, reject) => {
          if (closed) {
            reject(new Error('Pusherとの接続が切れました'));
            return;
          }
          const entry = { text, resolve, reject, timer: null };
          entry.timer = setTimeout(() => {
            const index = queued.indexOf(entry);
            if (index >= 0) queued.splice(index, 1);
            const error = new Error(
              'Pusherへの送信が完了しませんでした（購読待ち）');
            error.code = 'send-timeout';
            reject(error);
          }, SEND_QUEUE_TIMEOUT_MS);
          queued.push(entry);
          flush();
        });
        return () => {
          closed = true;
          clearInterval(heartbeat);
          rejectQueued(new Error('Pusherとの接続が切れました'));
          try { socket.close(); } catch (e) {}
        };
      },
      async trigger(channel, dataString) {
        if (!this._sendRaw) throw new Error('Pusherに接続できていません');
        const bytes = new TextEncoder().encode(dataString).length;
        if (bytes > MAX_CLIENT_EVENT_BYTES) {
          const error = new Error(
            '接続情報が大きすぎてPusherへ送れません（' + bytes + 'バイト）');
          error.code = 'payload-too-large';
          throw error;
        }
        await this._sendRaw(JSON.stringify({
          event: EVENT_NAME, channel, data: JSON.parse(dataString),
        }));
      },
    };
  }

  // Test-only transport: pages on the same origin exchange the same
  // encrypted envelopes over BroadcastChannel. Enabled only with
  // ?pusherMock=1, for automated checks without touching real Pusher.
  function broadcastMockTransport() {
    const bc = new BroadcastChannel('mp-pusher-mock');
    return {
      subscribe(channel, onEvent, onStatus) {
        const handler = (event) => {
          const msg = event.data;
          if (msg && msg.channel === channel) onEvent(msg.data);
        };
        bc.addEventListener('message', handler);
        if (onStatus) setTimeout(() => onStatus({
          type: 'subscribed', stage: 'subscribed', fatal: false,
          code: null, message: '',
        }), 0);
        return () => bc.removeEventListener('message', handler);
      },
      async trigger(channel, dataString) {
        bc.postMessage({ channel, data: JSON.parse(dataString) });
      },
    };
  }

  function defaultTransport(options) {
    if (isMockMode()) return broadcastMockTransport();
    const config = getConfig();
    if (!isConfigComplete(config)) {
      throw new Error(CONFIG_INCOMPLETE_MESSAGE);
    }
    const token = options && options.token;
    return pusherTransport(config,
      (socketId, channel) => authorizePusher(token, socketId, channel));
  }

  // One signaling client bound to a meeting. `code` is the current
  // join code; after a reissue the host adds the new code with
  // addCode() so signals encrypted under either code decrypt, while
  // send() can pick a code per recipient (existing participants
  // still hold the old code). `token` authorizes the Pusher
  // subscription through the auth endpoint.
  async function createClient(options) {
    const meetingId = String(options.meetingId || '');
    if (!meetingId) throw new Error('会議IDがありません');
    const codes = [];
    const addCode = (code) => {
      const value = String(code || '');
      if (/^\d{6}$/.test(value) && !codes.includes(value)) {
        codes.push(value);
      }
      return value;
    };
    let primaryCode = addCode(options.code);
    if (!primaryCode) throw new Error('参加コードは6桁の数字です');
    const selfId = options.selfId || randomId('s-');
    const transport = options.transport || defaultTransport(options);
    const channel = options.channel || channelForMeeting(meetingId);
    let closed = false;
    const unsubscribe = transport.subscribe(channel, async (envelope) => {
      if (closed) return;
      if (options.onRawEvent) options.onRawEvent();
      let payload = null;
      let matchedCode = null;
      let lastError = null;
      for (const code of codes) {
        try {
          payload = await decryptPayload(envelope, meetingId, code);
          matchedCode = code;
          break;
        } catch (e) { lastError = e; }
      }
      if (!payload) {
        if (options.onDecryptError) options.onDecryptError(lastError);
        return;
      }
      if (payload.from === selfId) return;
      options.onMessage(payload, matchedCode);
    }, options.onStatus);
    return {
      selfId,
      channel,
      meetingId,
      addCode(code, makePrimary) {
        const value = addCode(code);
        if (makePrimary && value) primaryCode = value;
        return value;
      },
      async send(payload, codeOverride) {
        if (closed) throw new Error('signaling client is closed');
        const envelope = await encryptPayload(
          { ...payload, from: selfId }, meetingId,
          codeOverride || primaryCode);
        const text = JSON.stringify(envelope);
        await transport.trigger(channel, text);
        return new TextEncoder().encode(text).length;
      },
      close() {
        closed = true;
        if (unsubscribe) unsubscribe();
      },
    };
  }

  window.MPPusherSignaling = {
    CODE_TTL_MS,
    MAX_JOIN_ATTEMPTS,
    MAX_CLIENT_EVENT_BYTES,
    CONFIG_INCOMPLETE_MESSAGE,
    injectConfigIntoStandalone,
    isConfigComplete,
    configFingerprint,
    generateJoinCode,
    randomId,
    channelForMeeting,
    createMeeting,
    reissueMeetingCode,
    closeMeeting,
    joinMeeting,
    authorizePusher,
    isMockMode,
    encryptPayload,
    decryptPayload,
    createJoinGate,
    createClient,
    // Exposed for automated checks.
    _md5: md5,
    _classifyPusherError: classifyPusherError,
  };
})();
