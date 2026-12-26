// Ghost-Band Prototype - WebRTC signaling helpers (shared by the host
// page and the participant page).
//
// There is no signaling server: the two sides exchange a connection code by
// hand (e.g. pasted into a Teams chat) or through Pusher client events.
// The full SDP is gzip-compressed and base64url-encoded with an "MP1."
// prefix. An earlier form minified the SDP to a few fields and rebuilt
// it; the rebuilt text differed from Chrome's own SDP (session id,
// extmap-allow-mixed, candidate order, end-of-candidates) and left
// doubt about which difference mattered when a connection stalled
// after ICE checks succeeded. The full SDP is still small (under
// 1 KB before compression for a data-channel-only session), so there
// is no reason to rebuild it. Legacy minified codes (v1/v2) are still
// decoded for codes already handed out.
// STUN/TURN are intentionally not used, so only host candidates appear;
// this works on the same LAN and does not cross NAT. The participant
// creates the offer: a public https page only gets mDNS (.local)
// candidates, while the host extension page gets real IP candidates.
// The ICE controlling side nominates the pair, so the side that can
// reach the other's candidates must be the controlling one.
(function () {
  'use strict';

  const PREFIX = 'MP1.';
  const CHUNK_SIZE = 12000; // chars per data-channel message

  // --- SDP minification ---------------------------------------------------
  function minifyDescription(desc, options) {
    const sdp = desc.sdp || '';
    const pick = (re) => {
      const m = sdp.match(re);
      return m ? m[1] : '';
    };
    const candidates = [];
    for (const line of sdp.split(/\r?\n/)) {
      // a=candidate:<foundation> <component> <transport> <priority>
      //   <address> <port> typ <type> [extensions...]
      // Keep the whole candidate (foundation, priority and extensions
      // such as tcptype / network-cost), not just address/port/type:
      // the earlier form rebuilt every priority in list order, which
      // could promote an unreachable interface (VPN / virtual adapter
      // / IPv6) above the working one. TCP candidates are kept too.
      const m = line.match(
        /^a=candidate:(\S+) (\d+) (\S+) (\d+) (\S+) (\d+) typ (\S+)(.*)$/);
      if (!m) continue;
      candidates.push([
        m[1], Number(m[2]), m[3].toLowerCase(), Number(m[4]),
        m[5], Number(m[6]), m[7], (m[8] || '').trim(),
      ]);
    }
    return {
      v: 2,
      t: desc.type === 'offer' ? 'o' : 'a',
      // Host's participant-name entry mode for offers: 'b' = blank
      // (must type), anything else = default name prefilled. Carried
      // in the invite code so the participant confirms their name
      // before answering, i.e. before the host screen can appear.
      n: options && options.nameEntryMode === 'blank' ? 'b' : 'd',
      u: pick(/^a=ice-ufrag:(.+)$/m),
      p: pick(/^a=ice-pwd:(.+)$/m),
      f: pick(/^a=fingerprint:sha-256 (.+)$/m),
      c: candidates,
    };
  }

  function expandDescription(data) {
    const type = data.t === 'o' ? 'offer' : 'answer';
    const lines = [
      'v=0',
      'o=- 0 0 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      'a=ice-ufrag:' + data.u,
      'a=ice-pwd:' + data.p,
      'a=ice-options:trickle',
      'a=fingerprint:sha-256 ' + data.f,
      // The offerer lets the answerer pick; the answerer must be active.
      'a=setup:' + (type === 'offer' ? 'actpass' : 'active'),
      'a=mid:0',
      'a=sctp-port:5000',
      'a=max-message-size:262144',
    ];
    (data.c || []).forEach((cand, i) => {
      if (cand.length >= 8) {
        // v2: [foundation, component, transport, priority, address,
        //      port, type, extensions]
        const [foundation, component, transport, priority,
          address, port, candType, extensions] = cand;
        lines.push(
          'a=candidate:' + foundation + ' ' + component + ' ' +
          transport + ' ' + priority + ' ' + address + ' ' + port +
          ' typ ' + candType +
          (extensions ? ' ' + extensions : ' generation 0'));
      } else {
        // v1 codes already handed out: [address, port, type]
        const [address, port, candType] = cand;
        lines.push(
          'a=candidate:' + (i + 1) + ' 1 udp ' + (2113937151 - i) + ' ' +
          address + ' ' + port + ' typ ' + candType + ' generation 0');
      }
    });
    lines.push('a=end-of-candidates', '');
    return { type, sdp: lines.join('\r\n') };
  }

  // --- code encode/decode ---------------------------------------------------
  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(text) {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function gzip(bytes) {
    const stream = new Blob([bytes]).stream()
      .pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function gunzip(bytes) {
    const stream = new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function encodeCode(desc, options) {
    const sdp = desc.sdp || '';
    if (!/^a=candidate:/m.test(sdp)) {
      // A code with no candidates can never connect and only shows
      // as "接続中…" forever on both sides. Fail here instead.
      const error = new Error(
        '接続候補を取得できませんでした。ネットワーク接続を確認して、' +
        'もう一度試してください。');
      error.code = 'no-ice-candidates';
      throw error;
    }
    const data = {
      v: 3,
      t: desc.type === 'offer' ? 'o' : 'a',
      n: options && options.nameEntryMode === 'blank' ? 'b' : 'd',
      sdp,
    };
    const json = JSON.stringify(data);
    const packed = await gzip(new TextEncoder().encode(json));
    return PREFIX + bytesToBase64Url(packed);
  }

  async function decodeCode(code) {
    const text = String(code || '').trim().replace(/\s+/g, '');
    if (!text.startsWith(PREFIX)) {
      throw new Error('接続コードの形式が違います（MP1. で始まるコードを貼ってください）');
    }
    const json = new TextDecoder().decode(
      await gunzip(base64UrlToBytes(text.slice(PREFIX.length))));
    const data = JSON.parse(json);
    if (data.v === 3) {
      if (!data.sdp || !/^a=fingerprint:/m.test(data.sdp)) {
        throw new Error('接続コードの中身が不足しています');
      }
      const desc = {
        type: data.t === 'o' ? 'offer' : 'answer',
        sdp: data.sdp,
      };
      desc.nameEntryMode = data.n === 'b' ? 'blank' : 'default';
      return desc;
    }
    if (!data.u || !data.p || !data.f) {
      throw new Error('接続コードの中身が不足しています');
    }
    const desc = expandDescription(data);
    desc.nameEntryMode = data.n === 'b' ? 'blank' : 'default';
    return desc;
  }

  // Wait until ICE gathering finishes so the code carries all candidates
  // (there is no trickle channel to send them later).
  function waitIceComplete(pc, timeoutMs) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve(true);
    return new Promise((resolve) => {
      // Gathering can take a while on machines with many interfaces
      // (VPN, virtual adapters). Giving up too early produced codes
      // whose candidate list was still empty or missing the working
      // interface, which then hung at "接続中…" on both sides.
      const timer = setTimeout(() => done(false), timeoutMs || 10000);
      function done(complete) {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', check);
        pc.removeEventListener('icecandidate', onCandidate);
        resolve(complete);
      }
      function check() {
        if (pc.iceGatheringState === 'complete') done(true);
      }
      function onCandidate(e) {
        if (!e.candidate) done(true); // end-of-candidates
      }
      pc.addEventListener('icegatheringstatechange', check);
      pc.addEventListener('icecandidate', onCandidate);
    });
  }

  // --- connection diagnostics (no IP addresses) ---------------------------
  function candidateSummary(sdp) {
    const counts = new Map();
    let total = 0;
    for (const line of String(sdp || '').split(/\r?\n/)) {
      const m = line.match(
        /^a=candidate:\S+ \d+ (\S+) \d+ (\S+) \d+ typ (\S+)/);
      if (!m) continue;
      total++;
      const address = m[2];
      const kind = address.endsWith('.local') ? 'mDNS'
        : address.includes(':') ? 'IPv6'
        : /^\d+\.\d+\.\d+\.\d+$/.test(address) ? 'IPv4' : 'その他';
      const key = kind + '/' + m[3] + '/' + m[1].toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (!total) return '0件';
    return total + '件（' +
      Array.from(counts, ([k, n]) => k + ' ' + n).join('、') + '）';
  }

  async function connectionDiagnostic(pc, dc) {
    if (!pc) return '接続なし';
    let pairText = '候補ペアなし';
    try {
      const stats = await pc.getStats();
      let pairs = 0;
      let selected = false;
      let selectedState = '';
      let succeeded = 0;
      let dtlsState = '';
      stats.forEach((v) => {
        if (v.type === 'transport') {
          dtlsState = v.dtlsState || '';
          return;
        }
        if (v.type !== 'candidate-pair') return;
        pairs++;
        if (v.selected || v.nominated) {
          selected = true;
          selectedState = v.state || '';
        }
        if (v.state === 'succeeded') succeeded++;
      });
      pairText = pairs
        ? '候補ペア' + pairs + '組（選択' +
          (selected ? 'あり・状態=' + selectedState : 'なし') +
          '、成功' + succeeded + '）'
        : '候補ペアなし';
      if (dtlsState) pairText += ' / DTLS=' + dtlsState;
    } catch (e) { /* stats unavailable */ }
    return '接続状態=' + pc.connectionState +
      ' / ICE=' + pc.iceConnectionState +
      ' / 候補収集=' + pc.iceGatheringState +
      ' / 自分の候補=' +
      candidateSummary(pc.localDescription && pc.localDescription.sdp) +
      ' / 相手の候補=' +
      candidateSummary(pc.remoteDescription && pc.remoteDescription.sdp) +
      ' / ' + pairText +
      ' / データチャネル=' + (dc ? dc.readyState : '未作成');
  }

  // --- chunked JSON over a data channel -------------------------------------
  // Screenshots are far larger than one SCTP message should carry, so long
  // JSON strings are split into numbered chunks and reassembled on arrival.
  function createSender(sendRaw) {
    let seq = 0;
    return function send(msg) {
      const text = JSON.stringify(msg);
      if (text.length <= CHUNK_SIZE) {
        sendRaw(text);
        return;
      }
      const id = 'c' + (++seq);
      const total = Math.ceil(text.length / CHUNK_SIZE);
      for (let i = 0; i < total; i++) {
        sendRaw(JSON.stringify({
          __chunk: id,
          i,
          n: total,
          d: text.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
        }));
      }
    };
  }

  function createReceiver(onMessage) {
    const pending = new Map(); // id -> {parts, received, total}
    return function receive(text) {
      let msg;
      try { msg = JSON.parse(text); } catch (e) { return; }
      if (!msg || !msg.__chunk) {
        onMessage(msg);
        return;
      }
      let entry = pending.get(msg.__chunk);
      if (!entry) {
        entry = { parts: new Array(msg.n), received: 0, total: msg.n };
        pending.set(msg.__chunk, entry);
      }
      if (entry.parts[msg.i] === undefined) entry.received++;
      entry.parts[msg.i] = msg.d;
      if (entry.received === entry.total) {
        pending.delete(msg.__chunk);
        try { onMessage(JSON.parse(entry.parts.join(''))); } catch (e) { /* drop */ }
      }
    };
  }

  window.MPWebRTC = {
    encodeCode,
    decodeCode,
    waitIceComplete,
    createSender,
    createReceiver,
    candidateSummary,
    connectionDiagnostic,
    // Exposed for automated checks.
    _minify: minifyDescription,
    _expand: expandDescription,
  };
})();
