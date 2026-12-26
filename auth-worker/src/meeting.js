// 会議ごとの Durable Object の中核ロジック。
// コード検証ハッシュ、失敗回数、参加者数、期限、トークンの束縛を持つ。
// コード平文・トークン平文は受け取らず、ハッシュだけを扱う。
import { LIMITS } from "./limits.js";
import { timingSafeEqual } from "./crypto.js";

export class MeetingCore {
  constructor(state, limits = LIMITS) {
    this.state = state ?? null;
    this.limits = limits;
  }

  init({ meetingId, codeHash, codeExpiresAt, hostTokenHash, hostExpiresAt, now }) {
    this.state = {
      meetingId,
      channel: `private-ghost-band-${meetingId}`,
      codeHash,
      codeExpiresAt,
      hostTokenHash,
      hostExpiresAt,
      closed: false,
      failureCount: 0,
      participantsIssued: 0,
      // participantTokenHash -> expiresAt
      participantTokens: {},
      createdAt: now,
    };
    return { ok: true, channel: this.state.channel };
  }

  get exists() {
    return this.state !== null;
  }

  checkHost({ hostTokenHash, now }) {
    if (!this.state || this.state.closed) return { ok: false };
    if (this.state.hostExpiresAt <= now) return { ok: false };
    return { ok: timingSafeEqual(hostTokenHash, this.state.hostTokenHash) };
  }

  // 参加コード検証。失敗理由は外へ出さない（呼び出し側で一律403）。
  // 成功時は参加者トークンのハッシュを登録する。
  verifyJoin({ codeHash, participantTokenHash, participantExpiresAt, now }) {
    if (!this.state || this.state.closed) return { ok: false };
    if (this.state.codeExpiresAt <= now) return { ok: false };
    if (this.state.failureCount >= this.limits.maxJoinFailuresPerCode) {
      return { ok: false };
    }
    if (!timingSafeEqual(codeHash, this.state.codeHash)) {
      this.state.failureCount += 1;
      return { ok: false };
    }
    if (this.state.participantsIssued >= this.limits.maxParticipantsPerCode) {
      return { ok: false };
    }
    this.state.participantsIssued += 1;
    this.state.participantTokens[participantTokenHash] = participantExpiresAt;
    return { ok: true, channel: this.state.channel };
  }

  applyReissue({ hostTokenHash, codeHash, codeExpiresAt, now, reissueSeq }) {
    if (!this.checkHost({ hostTokenHash, now }).ok) return { ok: false };
    // 同時再発行で新しい世代が先に適用されていたら、古い世代は
    // 適用しない（登録DOの索引は新しいコードを指しているため）。
    // 世代番号は必須。渡し忘れで保護が無言で消える形にしない。
    if (typeof reissueSeq !== "number" ||
        reissueSeq <= (this.state.reissueSeq ?? 0)) {
      return { ok: false, reason: "stale" };
    }
    this.state.reissueSeq = reissueSeq;
    this.state.codeHash = codeHash;
    this.state.codeExpiresAt = codeExpiresAt;
    this.state.failureCount = 0;
    this.state.participantsIssued = 0;
    return { ok: true };
  }

  close({ hostTokenHash, now }) {
    if (!this.state) return { ok: false };
    if (this.state.closed) {
      // 終了済みでも正しいホストトークンなら冪等に成功として扱う。
      return { ok: timingSafeEqual(hostTokenHash, this.state.hostTokenHash) };
    }
    if (!this.checkHost({ hostTokenHash, now }).ok) return { ok: false };
    this.state.closed = true;
    this.state.participantTokens = {};
    return { ok: true };
  }

  // Pusher 認証の可否。トークンが束縛された会議のチャネルだけ許可する。
  authorizePusher({ tokenHash, channel, now }) {
    if (!this.state || this.state.closed) return { ok: false };
    if (!timingSafeEqual(channel, this.state.channel)) return { ok: false };
    if (
      this.state.hostExpiresAt > now &&
      timingSafeEqual(tokenHash, this.state.hostTokenHash)
    ) {
      return { ok: true, role: "host" };
    }
    for (const [hash, expiresAt] of Object.entries(this.state.participantTokens)) {
      if (expiresAt <= now) {
        delete this.state.participantTokens[hash];
        continue;
      }
      if (timingSafeEqual(tokenHash, hash)) {
        return { ok: true, role: "participant" };
      }
    }
    return { ok: false };
  }
}
