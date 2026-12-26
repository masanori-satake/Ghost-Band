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
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');

// Reuse the browser modules as-is: they only need window/WebSocket/
// fetch/WebCrypto, all present in Node >= 22.
globalThis.window = globalThis;
for (const name of ['ghost-band-config.js', 'agent-protocol.js',
    'pusher-signaling.js']) {
  const code = readFileSync(join(repoRoot, name), 'utf8');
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
    else if (key === '--line') args.line = true;
    else if (key === '--quote') args.quote = next();
    else if (key === '--occurrence') args.occurrence = Number(next());
    else if (key === '--x') args.x = Number(next());
    else if (key === '--y') args.y = Number(next());
    else if (key === '--w') args.w = Number(next());
    else if (key === '--h') args.h = Number(next());
    else if (key === '--size') args.size = Number(next());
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
  if (args.symbol && !args.quote) {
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
  if (args.quote) {
    // Quote anchoring: the host searches the target page for this
    // exact text (quote a longer span including context) and
    // anchors only on an unambiguous in-view match.
    const type = args.symbol ? 'symbol'
      : args.sticky ? 'sticky'
      : args.marker ? 'marker' : 'line';
    objects.push({
      type, quote: args.quote,
      occurrence: args.occurrence || undefined,
      symbol: args.symbol || undefined,
      text: args.sticky || undefined,
    });
  }
  return objects.map((obj) => ({
    ...obj, id: obj.id || ('o-' + randomUUID()),
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!/^\d{6}$/.test(args.code || '')) {
    throw new Error('--code に6桁の参加コードを指定してください');
  }
  if (!args.name) throw new Error('--name に表示名を指定してください');
  const objects = buildObjects(args);
  if (!objects.length) {
    throw new Error(
      '--symbol / --sticky / --marker / --quote / ' +
      '--annotations の' +
      'どれかで注釈を指定してください');
  }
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
  let pages = [];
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
      if (payload.kind === 'join-accepted') {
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
        } else if (payload.event === 'quote-ambiguous' ||
            payload.event === 'quote-not-found' ||
            payload.event === 'quote-not-in-view') {
          results.set(payload.id, payload.event);
          if (payload.candidates) {
            candidates.set(payload.id, payload.candidates);
          }
        } else if (payload.event === 'sharing-ended') {
          rejectedReason = rejectedReason || 'sharing-ended';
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
      throw new Error('参加できませんでした（理由: ' +
        rejectedReason + '）。コードの期限（10分）と、' +
        'ホストが受付を開いているかを確認してください');
    }
    const assignment = accepted.identityAssignment || {};

    // 3. Aim at the requested page by pageId (authoritative even
    //    if the host switched tabs), URL only as a fallback.
    const picked = Protocol.pickTargetPage(
      pages, args.pageId, args.url);
    if (!picked.page) {
      throw new Error('対象ページが共有ページ一覧にありません。' +
        '共有中: ' + pages.map((p) =>
          p.title + ' (' + p.pageId + ')').join(' / '));
    }
    for (const obj of objects) obj.pageId = picked.page.pageId;

    // 4. Submit annotations; the host stamps ownership and the
    //    background accepts/rejects each one.
    const heartbeat = setInterval(() => {
      client.send({
        kind: 'agent-heartbeat',
        participantId: ownerId, attemptId,
      }).catch(() => {});
    }, 5000);
    try {
      await client.send({
        kind: 'agent-annotations',
        participantId: ownerId, attemptId, objects,
      });
      await waitFor(
        () => objects.every((o) => results.has(o.id)),
        '注釈の受け付け確認');
    } finally {
      clearInterval(heartbeat);
    }

    const summary = {
      ok: objects.every((o) => results.get(o.id) === 'accepted'),
      name: args.name,
      color: assignment.color || null,
      page: {
        pageId: picked.page.pageId,
        title: picked.page.title,
        url: picked.page.url,
        via: picked.via,
      },
      annotations: objects.map((o) => ({
        id: o.id, type: o.type,
        symbol: o.symbol || undefined,
        result: results.get(o.id),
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
