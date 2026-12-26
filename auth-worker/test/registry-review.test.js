// PR #5〜#7事後レビューで見つけた点の回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { RegistryCore } from "../src/registry.js";
import { MeetingCore } from "../src/meeting.js";
import { LIMITS } from "../src/limits.js";

const MIN = 60 * 1000;

function failTimes(core, ipKey, now, times) {
  let result;
  for (let i = 0; i < times; i += 1) {
    result = core.recordJoinFailure({ ipKey, now: now + i });
  }
  return result;
}

test("ロック倍化は上限24時間の満了直後にリセットされない", () => {
  const core = new RegistryCore(null);
  let now = 0;
  const locks = [];
  for (let round = 0; round < 9; round += 1) {
    const result = failTimes(core, "ip", now, 5);
    locks.push(result.retryAfterMs / MIN);
    now = core.state.ips.ip.lockUntil + 1;
  }
  assert.deepEqual(locks,
    [15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
});

test("参加成功で失敗履歴が全消去されず、繰り返しでロックに届く", () => {
  const core = new RegistryCore(null);
  let now = 0;
  // 誤入力4回＋成功を繰り返しても、2周目でロックする。
  failTimes(core, "ip", now, 4);
  core.recordJoinSuccess({ ipKey: "ip", now: now + 10 });
  const result = failTimes(core, "ip", now + 20, 4);
  assert.equal(result.locked, true);
});

test("joinGateは新規IPの記録を作らない", () => {
  const core = new RegistryCore(null);
  assert.deepEqual(core.joinGate({ ipKey: "new", now: 1000 }),
    { ok: true });
  assert.equal(Object.keys(core.state.ips).length, 0);
});

test("IP記録は件数上限を超えたら古い順に追い出される", () => {
  const limits = { ...LIMITS, maxIpRecords: 3 };
  const core = new RegistryCore(null, limits);
  for (let i = 0; i < 6; i += 1) {
    core.recordJoinFailure({ ipKey: "ip" + i, now: i * 11 * MIN });
  }
  assert.equal(Object.keys(core.state.ips).length, 3);
  assert.ok(core.state.ips.ip5);
  assert.equal(core.state.ips.ip0, undefined);
});

test("applyReissueは世代番号なしをstaleとして拒否する", () => {
  const core = new MeetingCore(null);
  core.init({
    meetingId: "m", codeHash: "h1", codeExpiresAt: 10000,
    hostTokenHash: "host", hostExpiresAt: 10000, now: 0,
  });
  const applied = core.applyReissue({
    hostTokenHash: "host", codeHash: "h2", codeExpiresAt: 20000,
    now: 100,
  });
  assert.deepEqual(applied, { ok: false, reason: "stale" });
  assert.equal(core.state.codeHash, "h1");
});
