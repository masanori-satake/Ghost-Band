// ローカルE2E用ハーネス。実Worker入口（src/index.js）をNodeで動かし、
// Durable Objects は「単一インスタンス直列処理＋storage永続化」を
// 再現するフェイクで差し込む。wrangler/miniflare はこの環境に無いため、
// 実Cloudflareランタイムそのものではない点に注意（docs/auth-e2e-test-cases.md）。
import worker, { RegistryDO, MeetingDO } from "../src/index.js";

export const TEST_ENV_VALUES = {
  PUSHER_KEY: "test-app-key",
  PUSHER_SECRET: "test-pusher-secret-value",
  CODE_PEPPER: "test-pepper-value",
};

function makeNamespace(Cls, storages) {
  const instances = new Map();
  return {
    idFromName: (name) => name,
    get: (id) => {
      if (!instances.has(id)) {
        if (!storages.has(id)) storages.set(id, new Map());
        const storage = storages.get(id);
        const ctx = {
          storage: {
            get: async (key) => structuredClone(storage.get(key)),
            put: async (key, value) => storage.set(key, structuredClone(value)),
          },
          blockConcurrencyWhile: async (fn) => fn(),
        };
        instances.set(id, { obj: new Cls(ctx), queue: Promise.resolve() });
      }
      const entry = instances.get(id);
      return {
        fetch: (url, init) => {
          // DOは単一スレッドで直列に処理する。その性質をキューで再現する。
          const run = entry.queue.then(() => entry.obj.fetch(new Request(url, init)));
          entry.queue = run.catch(() => {});
          return run;
        },
      };
    },
    // DOインスタンスだけ作り直す（storageは残る）= 再起動の再現。
    restart: () => instances.clear(),
  };
}

export function makeWorker() {
  const registryStorages = new Map();
  const meetingStorages = new Map();
  const registryNs = makeNamespace(RegistryDO, registryStorages);
  const meetingNs = makeNamespace(MeetingDO, meetingStorages);
  const env = {
    ...TEST_ENV_VALUES,
    REGISTRY: registryNs,
    MEETING: meetingNs,
  };
  return {
    env,
    restartDurableObjects: () => {
      registryNs.restart();
      meetingNs.restart();
    },
    storedStateText: () =>
      JSON.stringify({
        registry: [...registryStorages.values()].map((m) => [...m.values()]),
        meetings: [...meetingStorages.values()].map((m) => [...m.values()]),
      }),
  };
}

export async function callApi(env, path, options = {}) {
  const { body = {}, token, ip = "203.0.113.1", method = "POST", rawBody } = options;
  const headers = { "CF-Connecting-IP": ip };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (method !== "GET" && method !== "OPTIONS") {
    headers["Content-Type"] = "application/json";
    payload = rawBody ?? JSON.stringify(body);
  }
  const response = await worker.fetch(
    new Request(`https://auth.example.test${path}`, { method, headers, body: payload }),
    env,
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    headers: response.headers,
  };
}

// Date.now をずらして期限・ロックの境界を検証する。
export function installClock() {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  return {
    advance: (ms) => {
      offset += ms;
    },
    restore: () => {
      Date.now = realNow;
    },
  };
}

export function captureConsoleLog() {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  return {
    lines,
    restore: () => {
      console.log = original;
    },
  };
}
