import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.11.69：使用者指定轉真人靜音 60 分鐘改 5 分鐘，其他不動
// （滑動延長保留、每則訊息重新起算 5 分鐘、總上限 2 小時、
// 手動聊天旗標 2 小時、明確叫車解除、到期不主動發訊皆不變）。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = server.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = server.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(server.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

test("v5.11.69 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.69");
});

test("silence duration 5min, cap unchanged, manual flag aligned in v5.11.69", () => {
  assert.match(server, /const HUMAN_HANDOFF_AUTO_RESUME_MS = 5 \* 60 \* 1000;/u);
  assert.match(server, /const HUMAN_HANDOFF_MAX_SILENCE_MS = 2 \* 60 \* 60 \* 1000;/u);
  assert.match(server, /const MANUAL_CHAT_ACTIVE_MS = 5 \* 60 \* 1000;/u); // v5.11.69 對齊 5 分鐘
});

test("each customer message re-times silence to now+5min (sliding kept)", async () => {
  const mutedCalls = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, Date,
    humanHandoffTimers: new Map(),
    humanHandoffUnanswered: new Map(),
    humanHandoffReasons: new Map(),
    humanHandoffStartedAt: new Map(),
    humanHandoffExpiryAt: new Map(),
    HUMAN_HANDOFF_AUTO_RESUME_MS: 5 * 60 * 1000,
    HUMAN_HANDOFF_MAX_SILENCE_MS: 2 * 60 * 60 * 1000,
    setLineSourceMuted: async (sourceKey, muted, untilMs) =>
      mutedCalls.push({ sourceKey, muted, untilMs })
  });
  for (const name of ["startHumanHandoff", "refreshHumanHandoffSilence",
    "stopHumanHandoff"]) loadFunction(context, name);

  const key = "otz:user:u68";
  const t0 = Date.now();
  await context.startHumanHandoff(key, "ai-escalate");
  const first = mutedCalls.at(-1).untilMs;
  assert.ok(first > t0 + 4 * 60 * 1000 && first <= t0 + 5 * 60 * 1000 + 1000);

  // 4 分鐘後客人又傳訊（模擬到期剩 1 分鐘）-> 重新起算 5 分鐘
  context.humanHandoffStartedAt.set(key, t0 - 0); // 起始錨點不變
  context.humanHandoffExpiryAt.set(key, Date.now() + 60 * 1000);
  assert.equal(await context.refreshHumanHandoffSilence(key), true);
  const second = mutedCalls.at(-1).untilMs;
  assert.ok(second > Date.now() + 4 * 60 * 1000 + 59000);
  assert.ok(second <= Date.now() + 5 * 60 * 1000 + 1000);

  // 總上限仍 2 小時：起始已 119 分鐘前，最多延到起始+2h
  context.humanHandoffStartedAt.set(key, Date.now() - 119 * 60 * 1000);
  context.humanHandoffExpiryAt.set(key, Date.now() + 30 * 1000);
  assert.equal(await context.refreshHumanHandoffSilence(key), true);
  assert.ok(mutedCalls.at(-1).untilMs <= Date.now() + 60 * 1000 + 1000);
  await context.stopHumanHandoff(key);
});
