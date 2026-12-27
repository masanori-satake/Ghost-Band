// Cloudflare Workers エントリポイントと Durable Objects ラッパー。
// secret / pepper / app key は環境変数（wrangler secret）から読む。
// 実値をこのリポジトリへ書かないこと。
import { LIMITS } from "./limits.js";
import { RegistryCore, emptyRegistryState } from "./registry.js";
import { MeetingCore } from "./meeting.js";
import { AuthService } from "./service.js";

const CORS_HEADERS = {
  // Cookie は使わず Bearer トークンと参加コードで認証するため、
  // 参加者ページ（任意オリジン）と拡張（chrome-extension://）の
  // 両方から呼べるようオリジンは開く。
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(result) {
  const headers = { ...CORS_HEADERS, ...(result.headers ?? {}) };
  if (result.body === null || result.status === 204) {
    return new Response(null, { status: result.status, headers });
  }
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

async function readJsonBody(request) {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > LIMITS.maxBodyBytes) return null;
  if (text === "") return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function bearerToken(request) {
  const header = request.headers.get("Authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
}

function makePorts(env) {
  const call = async (stub, method, args) => {
    const response = await stub.fetch(`https://durable-object/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    return response.json();
  };
  return {
    registry: (method, args) =>
      call(env.REGISTRY.get(env.REGISTRY.idFromName("registry")), method, args),
    meeting: (meetingId, method, args) =>
      call(env.MEETING.get(env.MEETING.idFromName(meetingId)), method, args),
  };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (!env.PUSHER_KEY || !env.PUSHER_SECRET || !env.CODE_PEPPER) {
      return jsonResponse({ status: 500, body: { error: "not_configured" } });
    }
    if (request.method !== "POST") {
      return jsonResponse({ status: 404, body: { error: "not_found" } });
    }
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const service = new AuthService({
      ports: makePorts(env),
      env: {
        pusherKey: env.PUSHER_KEY,
        pusherSecret: env.PUSHER_SECRET,
        pepper: env.CODE_PEPPER,
      },
      log: (entry) => console.log(JSON.stringify(entry)),
    });
    const body = await readJsonBody(request);
    if (body === null) {
      return jsonResponse({ status: 400, body: { error: "bad_request" } });
    }

    if (url.pathname === "/v1/meetings") {
      return jsonResponse(await service.createMeeting(ip, body.codeTtlMinutes));
    }
    const meetingAction = url.pathname.match(
      /^\/v1\/meetings\/([^/]+)\/(reissue|close)$/,
    );
    if (meetingAction) {
      const [, meetingId, action] = meetingAction;
      const token = bearerToken(request);
      return jsonResponse(
        action === "reissue"
          ? await service.reissue(meetingId, token, ip, body.codeTtlMinutes)
          : await service.close(meetingId, token, ip),
      );
    }
    if (url.pathname === "/v1/join") {
      return jsonResponse(
        await service.join({ code: body.code, meetingId: body.meetingId }, ip),
      );
    }
    if (url.pathname === "/v1/pusher/auth") {
      return jsonResponse(
        await service.pusherAuth(
          { socketId: body.socket_id, channelName: body.channel_name },
          bearerToken(request),
          ip,
        ),
      );
    }
    return jsonResponse({ status: 404, body: { error: "not_found" } });
  },
};

// Durable Object 共通ラッパー。状態を storage から読み、
// コアのメソッドを実行して書き戻す。DO は単一スレッドで直列に処理する。
class CoreDurableObject {
  constructor(ctx, createCore, emptyState) {
    this.ctx = ctx;
    this.createCore = createCore;
    this.emptyState = emptyState;
    this.corePromise = ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get("state");
      return createCore(stored ?? emptyState());
    });
  }

  async fetch(request) {
    const core = await this.corePromise;
    const method = new URL(request.url).pathname.slice(1);
    if (typeof core[method] !== "function") {
      return Response.json({ ok: false, reason: "unknown_method" }, { status: 404 });
    }
    const args = await request.json();
    const before = JSON.stringify(core.state);
    const result = core[method](args);
    // 無変更の呼び出し（読み取り専用メソッド等）と、存在しない
    // 会議への問い合わせ（stateがnull）では書き戻さない。
    // 後者は認証なしで会議DOのstorageを増やせる経路でもある。
    if (core.state !== null && JSON.stringify(core.state) !== before) {
      await this.ctx.storage.put("state", core.state);
    }
    // 会議終了・期限切れ後の掃除用アラームは将来の最適化。
    // 現状は参照時の期限判定と登録DOの prune で失効を担保する。
    return Response.json(result ?? { ok: true });
  }
}

export class RegistryDO extends CoreDurableObject {
  constructor(ctx) {
    super(ctx, (state) => new RegistryCore(state), emptyRegistryState);
  }
}

export class MeetingDO extends CoreDurableObject {
  constructor(ctx) {
    super(ctx, (state) => new MeetingCore(state), () => null);
  }
}
