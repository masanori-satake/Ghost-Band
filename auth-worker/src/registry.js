// 登録用 Durable Object の中核ロジック。
// コード索引（有効コード → 会議ID）、全体の同時会議数、
// IP単位の試行・作成カウンタ、トークン索引を1か所で直列に扱う。
// 状態はプレーンなオブジェクトで、DO 側が storage へ保存する。
// テストではこのクラスを直接使う。
import { LIMITS } from "./limits.js";

export function emptyRegistryState() {
  return {
    // meetingId -> { codeIndexHash, slotExpiresAt }
    // slot はコード有効期間だけ同時会議数の枠を占める。
    meetings: {},
    // codeIndexHash -> meetingId（同時に有効なコードは一意）
    codeIndex: {},
    // tokenHash -> { meetingId, role, expiresAt }
    tokens: {},
    // ipKey -> { failures: [], lockUntil, lockLevel, lastLockAt,
    //            creations: [], joinSuccesses: [], updatedAt }
    ips: {},
  };
}

export class RegistryCore {
  constructor(state, limits = LIMITS) {
    this.state = state ?? emptyRegistryState();
    this.limits = limits;
  }

  // 期限切れの枠・索引・トークン・IP記録を掃除する。
  prune(now) {
    const { meetings, codeIndex, tokens, ips } = this.state;
    for (const [meetingId, entry] of Object.entries(meetings)) {
      if (entry.slotExpiresAt <= now) {
        if (codeIndex[entry.codeIndexHash] === meetingId) {
          delete codeIndex[entry.codeIndexHash];
        }
        delete meetings[meetingId];
      }
    }
    for (const [hash, token] of Object.entries(tokens)) {
      if (token.expiresAt <= now) delete tokens[hash];
    }
    for (const [ipKey, record] of Object.entries(ips)) {
      if (
        now - record.updatedAt > this.limits.ipRecordRetentionMs &&
        record.lockUntil <= now
      ) {
        delete ips[ipKey];
      }
    }
  }

  ipRecord(ipKey, now) {
    let record = this.state.ips[ipKey];
    if (!record) {
      // 状態は単一blobで保存されるため、IP記録が無制限に育つと
      // 全操作の書き戻しが重くなり、保存上限にも届く。件数上限を
      // 超えたら、ロック中でない古い記録から追い出す。
      const keys = Object.keys(this.state.ips);
      if (keys.length >= this.limits.maxIpRecords) {
        // 期限内の制限履歴（作成24時間・成功1時間・失敗10分）を
        // 持つ記録は追い出さない。候補が無ければ上限超過を許容し、
        // 制限履歴を守る側に倒す。
        const evictable = keys
          .filter((key) => {
            const r = this.state.ips[key];
            return r.lockUntil <= now &&
              !r.creations.some((at) => at > now - 24 * 60 * 60 * 1000) &&
              !r.joinSuccesses.some((at) => at > now - 60 * 60 * 1000) &&
              !r.failures.some(
                (at) => at > now - this.limits.joinFailureWindowMs);
          })
          .sort((a, b) => this.state.ips[a].updatedAt -
            this.state.ips[b].updatedAt);
        for (const key of evictable.slice(
          0, keys.length - this.limits.maxIpRecords + 1)) {
          delete this.state.ips[key];
        }
      }
      record = {
        failures: [],
        lockUntil: 0,
        lockLevel: 0,
        lastLockAt: 0,
        creations: [],
        joinSuccesses: [],
        updatedAt: now,
      };
      this.state.ips[ipKey] = record;
    }
    record.updatedAt = now;
    return record;
  }

  // 会議登録の枠取り。コード衝突・上限超過をここで判定する。
  // 戻り値: { ok: true } | { ok: false, reason, retryAfterMs? }
  claimMeeting({ ipKey, meetingId, codeIndexHash, slotExpiresAt, hostTokenHash, hostExpiresAt, now }) {
    this.prune(now);
    const record = this.ipRecord(ipKey, now);
    const hourAgo = now - 60 * 60 * 1000;
    const dayAgo = now - 24 * 60 * 60 * 1000;
    record.creations = record.creations.filter((at) => at > dayAgo);
    const lastHour = record.creations.filter((at) => at > hourAgo);
    if (lastHour.length >= this.limits.creationsPerIpPerHour) {
      return { ok: false, reason: "rate_limited", retryAfterMs: lastHour[0] + 60 * 60 * 1000 - now };
    }
    if (record.creations.length >= this.limits.creationsPerIpPerDay) {
      return { ok: false, reason: "rate_limited", retryAfterMs: record.creations[0] + 24 * 60 * 60 * 1000 - now };
    }
    if (this.state.codeIndex[codeIndexHash]) {
      return { ok: false, reason: "code_taken" };
    }
    if (Object.keys(this.state.meetings).length >= this.limits.maxActiveMeetings) {
      return { ok: false, reason: "capacity" };
    }
    record.creations.push(now);
    this.state.meetings[meetingId] = { codeIndexHash, slotExpiresAt };
    this.state.codeIndex[codeIndexHash] = meetingId;
    this.state.tokens[hostTokenHash] = {
      meetingId,
      role: "host",
      expiresAt: hostExpiresAt,
    };
    return { ok: true };
  }

  // 会議DO初期化に失敗した場合の巻き戻し。
  releaseMeeting({ meetingId, hostTokenHash }) {
    const entry = this.state.meetings[meetingId];
    if (entry) {
      if (this.state.codeIndex[entry.codeIndexHash] === meetingId) {
        delete this.state.codeIndex[entry.codeIndexHash];
      }
      delete this.state.meetings[meetingId];
    }
    if (hostTokenHash) delete this.state.tokens[hostTokenHash];
  }

  // コード再発行時の索引付け替え。枠が期限切れで消えていた場合は
  // 同時会議数の上限を再判定して枠を取り直す。
  claimReissue({ meetingId, newCodeIndexHash, slotExpiresAt, now }) {
    this.prune(now);
    const holder = this.state.codeIndex[newCodeIndexHash];
    if (holder && holder !== meetingId) {
      return { ok: false, reason: "code_taken" };
    }
    const current = this.state.meetings[meetingId];
    if (!current && Object.keys(this.state.meetings).length >= this.limits.maxActiveMeetings) {
      return { ok: false, reason: "capacity" };
    }
    if (current && this.state.codeIndex[current.codeIndexHash] === meetingId) {
      delete this.state.codeIndex[current.codeIndexHash];
    }
    this.state.meetings[meetingId] = { codeIndexHash: newCodeIndexHash, slotExpiresAt };
    this.state.codeIndex[newCodeIndexHash] = meetingId;
    // 同時再発行の順序付け用に単調増加の世代番号を返す。会議DO側は
    // 古い世代の適用を拒否し、索引と会議側コードの食い違いを防ぐ。
    this.state.reissueSeq = (this.state.reissueSeq ?? 0) + 1;
    return { ok: true, reissueSeq: this.state.reissueSeq };
  }

  // 受付終了。枠・索引・その会議のトークンをすべて落とす（冪等）。
  closeMeeting({ meetingId }) {
    const entry = this.state.meetings[meetingId];
    if (entry) {
      if (this.state.codeIndex[entry.codeIndexHash] === meetingId) {
        delete this.state.codeIndex[entry.codeIndexHash];
      }
      delete this.state.meetings[meetingId];
    }
    for (const [hash, token] of Object.entries(this.state.tokens)) {
      if (token.meetingId === meetingId) delete this.state.tokens[hash];
    }
    return { ok: true };
  }

  lookupCode({ codeIndexHash, now }) {
    this.prune(now);
    return { meetingId: this.state.codeIndex[codeIndexHash] ?? null };
  }

  // 参加検証の前段ゲート。ロック中と成功回数上限だけ 429 にする。
  joinGate({ ipKey, now }) {
    this.prune(now);
    // 読み取りだけのゲートでは記録を作らない。形式不正な試行の
    // たびに新規IP記録が増える経路を断つ（失敗記録は
    // recordJoinFailure 側で作る）。
    const record = this.state.ips[ipKey];
    if (!record) return { ok: true };
    record.updatedAt = now;
    if (record.lockUntil > now) {
      return { ok: false, reason: "locked", retryAfterMs: record.lockUntil - now };
    }
    const hourAgo = now - 60 * 60 * 1000;
    record.joinSuccesses = record.joinSuccesses.filter((at) => at > hourAgo);
    if (record.joinSuccesses.length >= this.limits.joinSuccessPerIpPerHour) {
      return {
        ok: false,
        reason: "rate_limited",
        retryAfterMs: record.joinSuccesses[0] + 60 * 60 * 1000 - now,
      };
    }
    return { ok: true };
  }

  // 失敗を数える。10分間に5回でロックし、繰り返すたび倍化（上限24時間）。
  recordJoinFailure({ ipKey, now }) {
    const record = this.ipRecord(ipKey, now);
    if (record.lockUntil > now) {
      return { locked: true, retryAfterMs: record.lockUntil - now };
    }
    const windowStart = now - this.limits.joinFailureWindowMs;
    record.failures = record.failures.filter((at) => at > windowStart);
    record.failures.push(now);
    if (record.failures.length < this.limits.joinFailuresPerIpWindow) {
      return { locked: false };
    }
    // ロック終了から24時間ロックが無ければ倍化レベルを戻す。
    // 開始時刻基準だと上限24時間のロック満了直後にリセットされ、
    // 倍化が15分へ戻ってしまう。
    if (now - record.lockUntil > 24 * 60 * 60 * 1000) record.lockLevel = 0;
    const lockMs = Math.min(
      this.limits.lockBaseMs * 2 ** record.lockLevel,
      this.limits.lockMaxMs,
    );
    record.lockLevel += 1;
    record.lastLockAt = now;
    record.lockUntil = now + lockMs;
    record.failures = [];
    return { locked: true, retryAfterMs: lockMs };
  }

  recordJoinSuccess({ ipKey, now }) {
    const record = this.ipRecord(ipKey, now);
    record.joinSuccesses.push(now);
    // 失敗履歴は全消去せず直近2件だけ残す。全消去だと「誤入力
    // 4回＋自分の会議へ成功」の繰り返しで単一IPから会議単位の
    // 失敗上限（20回）を焼けてしまう。タイプミスの救済は残す。
    record.failures = record.failures.slice(-2);
    return { ok: true };
  }

  registerParticipantToken({ tokenHash, meetingId, expiresAt }) {
    this.state.tokens[tokenHash] = { meetingId, role: "participant", expiresAt };
    return { ok: true };
  }

  lookupToken({ tokenHash, now }) {
    this.prune(now);
    const token = this.state.tokens[tokenHash];
    if (!token) return { token: null };
    return { token: { meetingId: token.meetingId, role: token.role, expiresAt: token.expiresAt } };
  }
}
