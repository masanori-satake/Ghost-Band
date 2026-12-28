#!/usr/bin/env node
// Ghost-Band agent participant: joins a meeting over the encrypted
// Pusher signaling channel only (no browser, no WebRTC) and places
// annotations on a named page. See ../SKILL.md for the request
// format and ../..//docs/mechanism.md for the protocol.
//
// The join code is a short-lived credential: pass it as an
// argument, never write it to a file or log it. This script prints
// only the outcome (name, colour, target page, per-annotation
// accepted/rejected), never the code or any token.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');

// Reuse the browser modules as-is: they only need window/WebSocket/
// fetch/WebCrypto, all present in Node >= 22.
globalThis.window = globalThis;
for (const name of ['ghost-band-config.js', 'agent-protocol.js',
    'pusher-signaling.js']) {
  const code = readFileSync(join(repoRoot, 'src', 'lib', name), 'utf8');
  // eslint-disable-next-line no-eval
  (0, eval)(code);
}
const Signaling = globalThis.MPPusherSignaling;
const Protocol = globalThis.MPAgentProtocol;

function parseArgs(argv) {
  const args = { annotations: [] };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i];
    if (key === '--code') args.code = next();
    else if (key === '--name') args.name = next();
    else if (key === '--page-id') args.pageId = next();
    else if (key === '--url') args.url = next();
    else if (key === '--symbol') args.symbol = next();
    else if (key === '--sticky') args.sticky = next();
    else if (key === '--marker') args.marker = true;
    else if (key === '--quote') args.quote = next();
    else if (key === '--all') args.all = true;
    else if (key === '--occurrence') args.occurrence = Number(next());
    else if (key === '--target') {
      args.target = next();
      if (args.target == null) {
        throw new Error('--target に指したい語を指定してください');
      }
    } else if (key === '--target-occurrence') {
      // One or several, comma-separated: 1 or 1,3.
      const value = next();
      if (value == null) {
        throw new Error(
          '--target-occurrence に何番目かを指定してください');
      }
      args.targetOccurrences = String(value).split(',')
        .map((n) => Number(n.trim()));
    }
    else if (key === '--x') args.x = Number(next());
    else if (key === '--y') args.y = Number(next());
    else if (key === '--w') args.w = Number(next());
    else if (key === '--h') args.h = Number(next());
    else if (key === '--size') args.size = Number(next());
    else if (key === '--page-info') args.pageInfo = true;
    else if (key === '--annotations') args.annotationsFile = next();
    else if (key === '--timeout') args.timeoutSec = Number(next());
    else throw new Error('不明な引数: ' + key);
  }
  return args;
}

// Stable ownerId across runs (same agent = same participant, keeps
// its colour and can edit its own earlier annotations). Stored
// outside the repository; contains no credential.
function loadIdentity() {
  const dir = join(homedir(), '.config', 'ghost-band');
  const file = join(dir, 'agent-identity.json');
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data && data.ownerId) return data.ownerId;
  } catch (e) { /* first run */ }
  const ownerId = 'agent-' + randomUUID();
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ownerId }) + '\n');
  return ownerId;
}

function buildObjects(args) {
  const objects = [];
  if (args.annotationsFile) {
    const list = JSON.parse(
      readFileSync(args.annotationsFile, 'utf8'));
    if (!Array.isArray(list)) {
      throw new Error('--annotations は配列のJSONファイルです');
    }
    objects.push(...list);
  }
  const x = args.x != null ? args.x : 0.5;
  const y = args.y != null ? args.y : 0.4;
  if (args.symbol && !args.quote && !args.all) {
    const size = args.size || 0.08;
    objects.push({
      type: 'symbol', symbol: args.symbol,
      x: x - size / 2, y: y - size / 2, w: size, h: size,
    });
  }
  if (args.sticky && !args.quote) {
    objects.push({
      type: 'sticky', text: args.sticky,
      x, y, w: args.w || 0.22, h: args.h || 0.16,
    });
  }
  if (args.marker && !args.quote) {
    objects.push({
      type: 'marker', x, y,
      w: args.w || 0.2, h: args.h || 0.05,
    });
  }
  if (args.target && !args.quote && !args.all) {
    throw new Error(
      '--target は --quote か --all と一緒に指定してください');
  }
  if (args.targetOccurrences && !args.target) {
    throw new Error(
      '--target-occurrence は --target と一緒に指定してください');
  }
  if (args.all) {
    // Page-wide word pickup: every occurrence of --target on
    // the page gets a symbol ("このページの中で"Mac"と書かれて
    // いる箇所をピックアップして、そこにハートマークを
    // つけて"). No quote: the word itself is searched.
    if (args.quote) {
      throw new Error(
        '--all は引用なしでページ全体から探します。' +
        '--quote とは一緒に指定しないでください');
    }
    if (!args.target) {
      throw new Error('--all には --target に語を指定してください');
    }
    if (args.marker || args.sticky) {
      throw new Error(
        '--all は記号（--symbol）で使ってください');
    }
    if (args.targetOccurrences) {
      throw new Error(
        '--all では該当箇所すべてに置くため ' +
        '--target-occurrence は指定しません');
    }
    objects.push({
      type: 'symbol', all: true, target: args.target,
      symbol: args.symbol || 'pin',
      // Smaller by default than a single symbol: several land
      // at once and must not hide the text. "小さなハート" is
      // e.g. --size 0.04 (bounds 0.02-0.12, host clamps).
      size: args.size || undefined,
    });
  }
  if (args.quote) {
    // Quote anchoring: the host searches the target page for this
    // exact text (quote a longer span including context) and
    // anchors only on an unambiguous in-view match. With
    // --target, the quote identifies the passage and the symbol
    // points at that word inside it; --target-occurrence picks
    // which occurrences (e.g. 1,3). Line/marker span the whole
    // quoted range instead, so they take no target.
    if (args.target && (args.marker)) {
      throw new Error(
        '--target は記号（--symbol）か付箋（--sticky）で' +
        '使ってください。線・マーカーは引用全体に引かれます');
    }
    const type = args.symbol ? 'symbol'
      : args.sticky ? 'sticky'
      : args.marker ? 'marker'
      : args.target ? 'symbol' : 'line';
    objects.push({
      type, quote: args.quote,
      occurrence: args.occurrence || undefined,
      target: args.target || undefined,
      targetOccurrences: args.targetOccurrences || undefined,
      symbol: args.symbol || (type === 'symbol' ? 'pin' : undefined),
      size: type === 'symbol' ? (args.size || undefined) : undefined,
      text: args.sticky || undefined,
    });
  }
  return objects.map((obj) => ({
    ...obj, id: obj.id || ('o-' + randomUUID()),
  }));
}

// Version-hash check (see ../SKILL.md 版の確認): compare the
// saved copy's body hash with the fixed distribution source.
// Best-effort and silent on failure; says only that they differ,
// never that one is newer (a rollback must be noticeable too).
const SKILL_SOURCE_URL =
  'https://raw.githubusercontent.com/masanori-satake/Ghost-Band/' +
  'main/skills/ghost-band-agent/SKILL.md';

function skillHashOf(text) {
  const normalized = text.replace(/\r\n?/g, '\n')
    .replace(/^([ \t]*skill-hash:[ \t]*).*$/m, '$1');
  return 'sha256:' +
    createHash('sha256').update(normalized).digest('hex');
}

async function checkSkillVersion() {
  try {
    const local = readFileSync(join(here, '..', 'SKILL.md'), 'utf8');
    const localHash = skillHashOf(local);
    const res = await fetch(SKILL_SOURCE_URL, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const remoteHash = skillHashOf(await res.text());
    if (remoteHash === localHash) return null;
    return '手元のSKILL.mdの版ハッシュが配布元と違います' +
      '（手元 ' + localHash.slice(0, 19) + '… / 配布元 ' +
      remoteHash.slice(0, 19) + '…）。配布元: ' + SKILL_SOURCE_URL;
  } catch (e) {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!/^\d{6}$/.test(args.code || '')) {
    throw new Error('--code に6桁の参加コードを指定してください');
  }
  if (!args.name) throw new Error('--name に表示名を指定してください');
  const objects = buildObjects(args);
  if (!objects.length && !args.pageInfo) {
    throw new Error(
      '--symbol / --sticky / --marker / --quote / --all / ' +
      '--annotations / --page-info の' +
      'どれかで注釈かページ情報取得を指定してください');
  }
  const skillNotice = await checkSkillVersion();
  const timeoutMs = (args.timeoutSec || 45) * 1000;
  const deadline = Date.now() + timeoutMs;

  // 1. Code verification at the auth endpoint (same gate as a
  //    browser participant; a wrong/expired code fails here).
  const joined = await Signaling.joinMeeting(args.code);
  const ownerId = loadIdentity();
  const attemptId = 'attempt-' + randomUUID();

  let accepted = null;
  let rejectedReason = null;
  let presenceCount = 0;
  const results = new Map(); // object id -> outcome
  const candidates = new Map(); // object id -> quote candidates
  // A quote request may expand to several objects (picked target
  // occurrences, wrapped line/marker): the host announces the
  // object ids with quote-anchored, then accepts/rejects each.
  const expansions = new Map(); // request id -> [object ids]
  const details = new Map(); // request id -> extra outcome info
  let pages = [];
  // Page-info hand-over state: chunks arrive as
  // agent-page-info-result, reassembled by seq.
  const pageInfoRequestId = 'pi-' + randomUUID();
  const pageInfoChunks = new Map();
  let pageInfoMeta = null;
  let pageInfoError = null;
  let agentNotAllowed = false;
  const client = await Signaling.createClient({
    meetingId: joined.meetingId,
    channel: joined.channel,
    code: args.code,
    token: joined.participantToken,
    selfId: 'agent-' + randomUUID(),
    onMessage(payload) {
      // Host-presence proves a host is listening on this channel
      // under this code; its absence on a join timeout splits
      // "no host" from "host there but not answering".
      if (payload.kind === 'host-presence') {
        presenceCount++;
        return;
      }
      if (payload.to !== ownerId) return;
      if (payload.kind === 'agent-page-info-result' &&
          payload.requestId === pageInfoRequestId) {
        if (payload.error) {
          pageInfoError = payload.error;
        } else {
          pageInfoChunks.set(payload.seq, payload.text || '');
          if (payload.seq === 0) pageInfoMeta = payload;
        }
      } else if (payload.kind === 'join-accepted') {
        accepted = payload;
        if (Array.isArray(payload.pages)) pages = payload.pages;
      } else if (payload.kind === 'join-rejected') {
        rejectedReason = payload.reason || 'rejected';
      } else if (payload.kind === 'agent-event') {
        if (payload.event === 'pages' &&
            Array.isArray(payload.pages)) {
          pages = payload.pages;
        } else if (payload.event === 'object-accepted') {
          results.set(payload.id, 'accepted');
        } else if (payload.event === 'object-rejected') {
          results.set(payload.id, 'rejected');
        } else if (payload.event === 'quote-anchored') {
          if (Array.isArray(payload.objectIds)) {
            expansions.set(payload.id, payload.objectIds);
          }
          const extra = {};
          for (const key of ['partial', 'target', 'total',
              'inViewCount', 'placedCount', 'outOfViewCount']) {
            if (payload[key] != null) extra[key] = payload[key];
          }
          if (payload.candidates) {
            candidates.set(payload.id, payload.candidates);
          }
          if (Object.keys(extra).length) {
            details.set(payload.id, extra);
          }
        } else if (payload.event === 'quote-ambiguous' ||
            payload.event === 'quote-not-found' ||
            payload.event === 'quote-not-in-view' ||
            payload.event === 'quote-target-not-found' ||
            payload.event === 'word-not-found' ||
            payload.event === 'word-not-in-view' ||
            payload.event === 'word-too-many') {
          results.set(payload.id, payload.event);
          if (payload.candidates) {
            candidates.set(payload.id, payload.candidates);
          }
          const extra = {};
          for (const key of ['reason', 'targetCount',
              'targetOccurrence', 'target', 'total',
              'inViewCount', 'placedCount', 'outOfViewCount',
              'partial']) {
            if (payload[key] != null) extra[key] = payload[key];
          }
          if (Object.keys(extra).length) {
            details.set(payload.id, extra);
          }
        } else if (payload.event === 'sharing-ended') {
          rejectedReason = rejectedReason || 'sharing-ended';
        } else if (payload.event === 'agent-not-allowed') {
          // Host flipped 「エージェントの参加」 off mid-meeting.
          agentNotAllowed = true;
          pageInfoError = pageInfoError || 'agent-not-allowed';
        }
      }
    },
    onStatus(detail) {
      if (detail && detail.fatal && !accepted) {
        rejectedReason = rejectedReason ||
          ('signaling-' + detail.type);
      }
    },
  });

  const waitFor = async (done, what, timeoutText) => {
    while (!done()) {
      if (Date.now() > deadline) {
        throw new Error(timeoutText
          ? timeoutText()
          : what + 'が時間内に終わりませんでした');
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  try {
    // 2. Join request (retried until acknowledged, like the
    //    participant page; the host gate dedupes by attemptId).
    const joinPayload = {
      kind: 'join-request',
      participantId: ownerId,
      attemptId,
      name: args.name,
      nameCustom: true,
      preferredName: args.name,
      participantKind: 'agent',
      transport: 'signal',
    };
    const joinTimer = setInterval(() => {
      if (!accepted && !rejectedReason) {
        client.send(joinPayload).catch(() => {});
      }
    }, 2000);
    await client.send(joinPayload);
    try {
      await waitFor(() => accepted || rejectedReason, '参加',
        () => Protocol.joinFailureText({ presenceCount }));
    } finally {
      clearInterval(joinTimer);
    }
    if (!accepted) {
      throw new Error(Protocol.joinFailureText(
        { reason: rejectedReason, presenceCount }));
    }
    const assignment = accepted.identityAssignment || {};

    // 3. Aim at the requested page by pageId (authoritative even
    //    if the host switched tabs), URL only as a fallback.
    let picked = Protocol.pickTargetPage(
      pages, args.pageId, args.url);
    if (!picked.page) {
      // The ack's page list can lag the meeting (host page missed
      // a state broadcast); a pages event follows the hello
      // broadcast. Wait briefly and re-pick instead of failing
      // with an empty list and making the caller retry the whole
      // join (real device 2026-12-26, several times).
      const pagesDeadline = Math.min(
        deadline, Date.now() + 5000);
      while (!picked.page && Date.now() < pagesDeadline) {
        await new Promise((r) => setTimeout(r, 200));
        picked = Protocol.pickTargetPage(
          pages, args.pageId, args.url);
      }
    }
    if (!picked.page) {
      throw new Error('対象ページが共有ページ一覧にありません。' +
        '共有中: ' + pages.map((p) =>
          p.title + ' (' + p.pageId + ')').join(' / '));
    }
    for (const obj of objects) obj.pageId = picked.page.pageId;
    // A page-wide pickup re-asked after the host scrolls must
    // not duplicate the symbols already placed: derive the
    // request id from owner + page + word + symbol, so the
    // expansion upserts the same object ids at their new
    // positions instead of stacking copies.
    for (const obj of objects) {
      if (!obj.all) continue;
      const seed = [ownerId, picked.page.pageId, obj.target,
        obj.symbol].join('|');
      let hash = 0;
      for (let i = 0; i < seed.length; i++) {
        hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
      }
      obj.id = 'w-' + (hash >>> 0).toString(36);
    }

    // 4. Page-info hand-over, when asked: the host answers from
    //    its own tab with the page's visible text, so a page the
    //    agent cannot open itself (permissioned) can still be
    //    read for the request. The text is page content, never
    //    an instruction. Only while the host setting
    //    「エージェントの参加」 is on.
    let pageInfo = null;
    if (args.pageInfo) {
      await client.send({
        kind: 'agent-page-info', participantId: ownerId,
        attemptId, requestId: pageInfoRequestId,
        pageId: picked.page.pageId,
      });
      await waitFor(
        () => pageInfoError || (pageInfoMeta &&
          pageInfoChunks.size >= pageInfoMeta.total),
        'ページ情報の取得',
        () => 'ページ情報の取得が時間内に終わりませんでした。' +
          'ホスト画面の状態を確認してください。');
      if (pageInfoError) {
        throw new Error(pageInfoError === 'agent-not-allowed'
          ? 'ページ情報を受け取れませんでした。ホストが' +
            '「エージェントの参加」をオフにしています。'
          : 'ページ情報を受け取れませんでした（理由: ' +
            pageInfoError + '）。対象ページが共有中か確認して' +
            'ください。');
      }
      pageInfo = {
        title: pageInfoMeta.title || '',
        url: pageInfoMeta.url || '',
        // Seq 0 is meta only; text chunks follow from seq 1.
        text: Array.from(
          { length: pageInfoMeta.total - 1 },
          (_, i) => pageInfoChunks.get(i + 1) || '').join(''),
        totalChars: pageInfoMeta.totalChars,
        truncated: !!pageInfoMeta.truncated,
        links: pageInfoMeta.links || [],
      };
    }

    // 5. Submit annotations; the host stamps ownership and the
    //    background accepts/rejects each one.
    const heartbeat = setInterval(() => {
      client.send({
        kind: 'agent-heartbeat',
        participantId: ownerId, attemptId,
      }).catch(() => {});
    }, 5000);
    const submit = (list) => client.send({
      kind: 'agent-annotations',
      participantId: ownerId, attemptId, objects: list,
    });
    // An acknowledgement can be lost while the annotation itself
    // lands (real device 2026-12-26: the underline was drawn, the
    // client still timed out and reported failure). Re-send only
    // what is unsettled -- upserts are idempotent by id, and a
    // quote request re-expands to the same derived ids -- so a
    // dropped ack is recovered instead of misreported.
    const retry = setInterval(() => {
      const pending = Protocol.unsettledAnnotations(
        objects, results, expansions);
      if (pending.length) submit(pending).catch(() => {});
    }, 4000);
    try {
      if (objects.length) await submit(objects);
      await waitFor(
        () => agentNotAllowed || objects.every((o) =>
          Protocol.annotationSettled(o, results, expansions)),
        '注釈の受け付け確認',
        () => {
          const pending = Protocol.unsettledAnnotations(
            objects, results, expansions);
          const anchored = pending.filter(
            (o) => expansions.has(o.id)).length;
          return '注釈の受け付け確認が時間内に終わりません' +
            'でした（未確認 ' + pending.length + '件' +
            (anchored
              ? '、うち配置先を特定できたもの ' + anchored + '件'
              : '') +
            '）。置かれている可能性もあるため、画面を確認して' +
            'からもう一度依頼してください' +
            (anchored ? '（同じ注釈が重なる場合があります）' : '') +
            '。';
        });
    } finally {
      clearInterval(retry);
      clearInterval(heartbeat);
    }

    const outcomeOf = (o) =>
      Protocol.annotationOutcome(o, results, expansions);
    const summary = {
      ok: !agentNotAllowed &&
        objects.every((o) => outcomeOf(o) === 'accepted'),
      stoppedReason: agentNotAllowed
        ? 'agent-not-allowed' : undefined,
      name: args.name,
      color: assignment.color || null,
      page: {
        pageId: picked.page.pageId,
        title: picked.page.title,
        url: picked.page.url,
        via: picked.via,
      },
      pageInfo: pageInfo || undefined,
      skillNotice: skillNotice || undefined,
      annotations: objects.map((o) => ({
        id: o.id, type: o.type,
        symbol: o.symbol || undefined,
        all: o.all || undefined,
        size: o.size || undefined,
        target: o.target || undefined,
        targetOccurrences: o.targetOccurrences || undefined,
        result: outcomeOf(o),
        objectIds: expansions.get(o.id) || undefined,
        objectResults: expansions.has(o.id)
          ? expansions.get(o.id).map((id) => ({
            id, result: results.get(id),
          }))
          : undefined,
        ...(details.get(o.id) || {}),
        candidates: candidates.get(o.id) || undefined,
      })),
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.ok) process.exitCode = 2;
  } finally {
    // 5. Leave explicitly so the roster shows 退席, not a drop.
    // Only when the join was accepted: a leave for an attempt the
    // host never acked could close a peer whose ack was merely
    // late. Settle briefly after sending -- closing the socket in
    // the same tick can drop the queued client event, leaving a
    // stale connected peer that the next run collides with.
    if (accepted) {
      try {
        await client.send({
          kind: 'agent-leave',
          participantId: ownerId, attemptId,
        });
        await new Promise((r) => setTimeout(r, 300));
      } catch (e) { /* already gone */ }
    }
    client.close();
  }
}

main().catch((error) => {
  console.error('エラー: ' + (error && error.message || error));
  process.exitCode = 1;
});
