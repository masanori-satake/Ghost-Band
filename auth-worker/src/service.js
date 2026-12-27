// API の段取り。Durable Object へのアクセスはポート（非同期関数）越しにし、
// テストではインメモリ実装を差し込む。
//   ports.registry(method, args)          -> 登録DOのメソッド結果
//   ports.meeting(meetingId, method, args)-> 会議DOのメソッド結果
import { LIMITS } from "./limits.js";
import { hmacSha256Hex, randomJoinCode, randomToken, sha256Hex } from "./crypto.js";

const MEETING_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const CODE_PATTERN = /^\d{6}$/;
const SOCKET_ID_PATTERN = /^\d+\.\d+$/;

export class AuthService {
  constructor({ ports, env, now = () => Date.now(), log = () => {}, limits = LIMITS }) {
    this.ports = ports;
    this.env = env; // { pusherKey, pusherSecret, pepper } 実値は環境変数から
    this.now = now;
    this.log = log;
    this.limits = limits;
  }

  async codeHash(meetingId, code) {
    return hmacSha256Hex(this.env.pepper, `${meetingId}:${code}`);
  }

  async codeIndexHash(code) {
    return hmacSha256Hex(this.env.pepper, `code-index:${code}`);
  }

  async tokenHash(token) {
    return hmacSha256Hex(this.env.pepper, `token:${token}`);
  }

  async ipKey(ip) {
    // カウンタ用キーは pepper 付き HMAC。日替わり salt にすると
    // 深夜0時にロックが解けてしまうため、こちらは安定キーにし、
    // 記録自体は7日で掃除する。ログ用の IP ハッシュは日替わり（§5.3）。
    return hmacSha256Hex(this.env.pepper, `ip-counter:${ip}`);
  }

  async logEvent(op, result, meetingId, ip) {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    const [meetingHash, ipHash] = await Promise.all([
      meetingId ? sha256Hex(meetingId) : Promise.resolve(""),
      hmacSha256Hex(this.env.pepper, `ip-log:${date}:${ip}`),
    ]);
    this.log({
      at: new Date(this.now()).toISOString(),
      op,
      result,
      meeting: meetingHash.slice(0, 8),
      ip: ipHash.slice(0, 8),
    });
  }

  rateLimited(retryAfterMs) {
    return {
      status: 429,
      body: { error: "rate_limited" },
      headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) },
    };
  }

  // ホスト設定の持続期間（分）。許可値以外は既定の10分に倒す
  // （旧クライアントは指定なし、新クライアントの範囲外指定で
  // 失敗させない）。
  codeTtlMs(codeTtlMinutes) {
    // Only numbers / numeric strings convert; anything else
    // (objects, arrays, booleans) falls back instead of
    // throwing in Number().
    const minutes = typeof codeTtlMinutes === "number" ||
        typeof codeTtlMinutes === "string"
      ? Number(codeTtlMinutes) : NaN;
    return this.limits.codeTtlMinutesAllowed.includes(minutes)
      ? minutes * 60 * 1000 : this.limits.codeTtlMs;
  }

  async createMeeting(ip, codeTtlMinutes) {
    const now = this.now();
    const meetingId = randomToken(16); // 128ビット、base64url 22文字
    const hostToken = randomToken(32); // 256ビット
    const hostTokenHash = await this.tokenHash(hostToken);
    const hostExpiresAt = now + this.limits.hostTokenTtlMs;
    const codeExpiresAt = now + this.codeTtlMs(codeTtlMinutes);
    const ipKey = await this.ipKey(ip);

    let code = null;
    for (let attempt = 0; attempt < 20 && code === null; attempt += 1) {
      const candidate = randomJoinCode();
      const claim = await this.ports.registry("claimMeeting", {
        ipKey,
        meetingId,
        codeIndexHash: await this.codeIndexHash(candidate),
        slotExpiresAt: codeExpiresAt,
        hostTokenHash,
        hostExpiresAt,
        now,
      });
      if (claim.ok) {
        code = candidate;
      } else if (claim.reason === "code_taken") {
        continue; // 有効コード同士の衝突は引き直す
      } else if (claim.reason === "rate_limited") {
        await this.logEvent("create", "rate_limited", null, ip);
        return this.rateLimited(claim.retryAfterMs);
      } else {
        await this.logEvent("create", "capacity", null, ip);
        return this.rateLimited(60 * 1000);
      }
    }
    if (code === null) return this.rateLimited(60 * 1000);

    const init = await this.ports.meeting(meetingId, "init", {
      meetingId,
      codeHash: await this.codeHash(meetingId, code),
      codeExpiresAt,
      hostTokenHash,
      hostExpiresAt,
      now,
    });
    if (!init.ok) {
      await this.ports.registry("releaseMeeting", { meetingId, hostTokenHash });
      return { status: 500, body: { error: "internal" } };
    }
    await this.logEvent("create", "ok", meetingId, ip);
    return {
      status: 201,
      body: {
        meetingId,
        code,
        hostToken,
        channel: init.channel,
        expiresAt: new Date(codeExpiresAt).toISOString(),
      },
    };
  }

  async reissue(meetingId, bearerToken, ip, codeTtlMinutes) {
    const now = this.now();
    if (!MEETING_ID_PATTERN.test(meetingId ?? "") || !bearerToken) {
      return { status: 403, body: { error: "forbidden" } };
    }
    const hostTokenHash = await this.tokenHash(bearerToken);
    const check = await this.ports.meeting(meetingId, "checkHost", { hostTokenHash, now });
    if (!check.ok) {
      await this.logEvent("reissue", "forbidden", meetingId, ip);
      return { status: 403, body: { error: "forbidden" } };
    }
    const codeExpiresAt = now + this.codeTtlMs(codeTtlMinutes);
    // 同時再発行では世代番号の古い適用が会議DOに拒否される。
    // その場合は新しいコードで取り直し、索引と会議側を一致させる。
    // 同時再発行の件数より十分大きく取る。枯渇すると実際は
    // 即再試行で通る状態なのに429を返してしまうため。
    for (let round = 0; round < 50; round += 1) {
      let code = null;
      let reissueSeq = null;
      for (let attempt = 0; attempt < 20 && code === null; attempt += 1) {
        const candidate = randomJoinCode();
        const claim = await this.ports.registry("claimReissue", {
          meetingId,
          newCodeIndexHash: await this.codeIndexHash(candidate),
          slotExpiresAt: codeExpiresAt,
          now,
        });
        if (claim.ok) {
          code = candidate;
          reissueSeq = claim.reissueSeq;
        } else if (claim.reason === "capacity") {
          return this.rateLimited(60 * 1000);
        }
      }
      if (code === null) return this.rateLimited(60 * 1000);
      const applied = await this.ports.meeting(meetingId, "applyReissue", {
        hostTokenHash,
        codeHash: await this.codeHash(meetingId, code),
        codeExpiresAt,
        now,
        reissueSeq,
      });
      if (applied.ok) {
        await this.logEvent("reissue", "ok", meetingId, ip);
        return {
          status: 200,
          body: { code, expiresAt: new Date(codeExpiresAt).toISOString() },
        };
      }
      if (applied.reason !== "stale") {
        await this.ports.registry("closeMeeting", { meetingId });
        return { status: 403, body: { error: "forbidden" } };
      }
    }
    return this.rateLimited(60 * 1000);
  }

  async close(meetingId, bearerToken, ip) {
    const now = this.now();
    if (!MEETING_ID_PATTERN.test(meetingId ?? "") || !bearerToken) {
      return { status: 403, body: { error: "forbidden" } };
    }
    const hostTokenHash = await this.tokenHash(bearerToken);
    const result = await this.ports.meeting(meetingId, "close", { hostTokenHash, now });
    if (!result.ok) {
      await this.logEvent("close", "forbidden", meetingId, ip);
      return { status: 403, body: { error: "forbidden" } };
    }
    await this.ports.registry("closeMeeting", { meetingId });
    await this.logEvent("close", "ok", meetingId, ip);
    return { status: 204, body: null };
  }

  async join({ code, meetingId }, ip) {
    const now = this.now();
    const ipKey = await this.ipKey(ip);
    const gate = await this.ports.registry("joinGate", { ipKey, now });
    if (!gate.ok) {
      await this.logEvent("join", gate.reason, meetingId ?? null, ip);
      return this.rateLimited(gate.retryAfterMs);
    }

    const fail = async () => {
      await this.ports.registry("recordJoinFailure", { ipKey, now });
      await this.logEvent("join", "failed", meetingId ?? null, ip);
      // 理由（コード違い・期限切れ・ロック・会議なし）を区別しない。
      return { status: 403, body: { error: "join_failed" } };
    };

    if (!CODE_PATTERN.test(code ?? "")) {
      // 形式不正も同じ手順（ハッシュ計算）を踏んでから失敗にする。
      await this.codeHash(meetingId ?? "0000000000000000000000", String(code ?? ""));
      return fail();
    }

    let targetMeetingId = meetingId ?? null;
    if (targetMeetingId !== null && !MEETING_ID_PATTERN.test(targetMeetingId)) {
      await this.codeHash("0000000000000000000000", code);
      return fail();
    }
    if (targetMeetingId === null) {
      const lookup = await this.ports.registry("lookupCode", {
        codeIndexHash: await this.codeIndexHash(code),
        now,
      });
      targetMeetingId = lookup.meetingId;
      if (targetMeetingId === null) {
        await this.codeHash("0000000000000000000000", code);
        return fail();
      }
    }

    const participantToken = randomToken(32);
    const participantTokenHash = await this.tokenHash(participantToken);
    const participantExpiresAt = now + this.limits.participantTokenTtlMs;
    const verified = await this.ports.meeting(targetMeetingId, "verifyJoin", {
      codeHash: await this.codeHash(targetMeetingId, code),
      participantTokenHash,
      participantExpiresAt,
      now,
    });
    if (!verified.ok) return fail();

    await this.ports.registry("registerParticipantToken", {
      tokenHash: participantTokenHash,
      meetingId: targetMeetingId,
      expiresAt: participantExpiresAt,
    });
    await this.ports.registry("recordJoinSuccess", { ipKey, now });
    await this.logEvent("join", "ok", targetMeetingId, ip);
    return {
      status: 200,
      body: {
        meetingId: targetMeetingId,
        channel: verified.channel,
        participantToken,
        expiresAt: new Date(participantExpiresAt).toISOString(),
      },
    };
  }

  async pusherAuth({ socketId, channelName }, bearerToken, ip) {
    const now = this.now();
    const fail = async () => {
      // 署名計算は失敗時も行い、応答時間の差を小さくする。
      await hmacSha256Hex(this.env.pusherSecret, `${socketId ?? ""}:${channelName ?? ""}`);
      await this.logEvent("pusher_auth", "failed", null, ip);
      return { status: 403, body: { error: "auth_failed" } };
    };
    if (!bearerToken || !SOCKET_ID_PATTERN.test(socketId ?? "") || !channelName) {
      return fail();
    }
    const tokenHash = await this.tokenHash(bearerToken);
    const { token } = await this.ports.registry("lookupToken", { tokenHash, now });
    if (!token) return fail();
    const authorized = await this.ports.meeting(token.meetingId, "authorizePusher", {
      tokenHash,
      channel: channelName,
      now,
    });
    if (!authorized.ok) return fail();
    const signature = await hmacSha256Hex(
      this.env.pusherSecret,
      `${socketId}:${channelName}`,
    );
    await this.logEvent("pusher_auth", "ok", token.meetingId, ip);
    return { status: 200, body: { auth: `${this.env.pusherKey}:${signature}` } };
  }
}
