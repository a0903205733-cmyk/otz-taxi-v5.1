import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isRideRequestOnlyText } from "../src/parser.js";

// v5.11.47 手動聊天插話（2026-12-25 台北時間實例）：
// 14:45 客人問跑腿機器人回（真人同時手動聊天，OA 手動聊天不讓
// webhook 事件變 standby，機器人無從得知）；14:46 載腳踏車
// 機器人回＋轉真人；之後靜音；14:53「耶 太感謝了」機器人又
// 插話評估轉真人。根因：轉真人靜音只有 3 分鐘（約 14:49 到期），
// 遠短於手動聊天一次 60 分鐘。修復：靜音 60 分鐘＋客人繼續
// 傳訊滑動延長（總上限 2 小時）、明確叫車關鍵字可解除；
// v5.11.69 使用者指定靜音改 5 分鐘，滑動延長保留（每則訊息
// 重新起算 5 分鐘），總上限與其他機制不動。
// standby/AI 全路徑靜音、到期不主動發訊。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = server.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = server.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(server.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

function handoffContext(extra = {}) {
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
      mutedCalls.push({ sourceKey, muted, untilMs }),
    ...extra
  });
  for (const name of ["startHumanHandoff", "refreshHumanHandoffSilence",
    "stopHumanHandoff"]) loadFunction(context, name);
  return { context, mutedCalls };
}

test("v5.11.47 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.73");
});

test("handoff silence is 5 minutes, capped at 2 hours (v5.11.69)", () => {
  assert.match(server, /const HUMAN_HANDOFF_AUTO_RESUME_MS = 5 \* 60 \* 1000;/u);
  assert.match(server, /const HUMAN_HANDOFF_MAX_SILENCE_MS = 2 \* 60 \* 60 \* 1000;/u);
  assert.doesNotMatch(server, /const HUMAN_HANDOFF_AUTO_RESUME_MS = 60 \* 60/u);
});

test("transfer silences ~5 minutes (expiry ~5min out)", async () => {
  const { context, mutedCalls } = handoffContext();
  const before = Date.now();
  await context.startHumanHandoff("otz:user:u1", "ai-escalate");
  assert.equal(mutedCalls.length, 1);
  assert.equal(mutedCalls[0].muted, true);
  const silenceMs = mutedCalls[0].untilMs - before;
  // 靜音約 5 分鐘：4 分鐘後仍靜音、7 分鐘後已到期
  assert.ok(silenceMs > 4 * 60 * 1000, `silence ${silenceMs}ms`);
  assert.ok(silenceMs <= 5 * 60 * 1000 + 1000, `silence ${silenceMs}ms`);
  await context.stopHumanHandoff("otz:user:u1");
});

test("customer keeps messaging: silence slides, throttled, capped at 2h", async () => {
  const { context, mutedCalls } = handoffContext();
  const key = "otz:user:u2";
  const now = Date.now();
  // 已靜音 4 分鐘、原到期剩 1 分鐘，客人又傳訊 -> 重新起算 now+5
  context.humanHandoffStartedAt.set(key, now - 4 * 60 * 1000);
  context.humanHandoffExpiryAt.set(key, now + 1 * 60 * 1000);
  assert.equal(await context.refreshHumanHandoffSilence(key), true);
  const extended = mutedCalls.at(-1).untilMs;
  assert.ok(extended > now + 4 * 60 * 1000 + 59000, "extended to ~now+5min");
  assert.ok(extended <= now + 5 * 60 * 1000 + 1000, "not beyond now+5min");
  // 立即再傳訊：每則訊息重新起算 5 分鐘（到期往後推）
  const writes = mutedCalls.length;
  assert.equal(await context.refreshHumanHandoffSilence(key), true);
  assert.equal(mutedCalls.length, writes + 1);
  assert.ok(mutedCalls.at(-1).untilMs >= extended);
  // 已靜音 115 分鐘：只能延長到起始+2h（約 now+5min），不整天靜音
  context.humanHandoffStartedAt.set(key, now - 115 * 60 * 1000);
  context.humanHandoffExpiryAt.set(key, now + 1 * 60 * 1000);
  assert.equal(await context.refreshHumanHandoffSilence(key), true);
  assert.ok(mutedCalls.at(-1).untilMs <= now + 5 * 60 * 1000 + 1000,
    "capped at start+2h");
  // 超過上限：不再延長，到期必恢復
  context.humanHandoffStartedAt.set(key, now - 121 * 60 * 1000);
  context.humanHandoffExpiryAt.set(key, now - 60 * 1000);
  assert.equal(await context.refreshHumanHandoffSilence(key), false);
  await context.stopHumanHandoff(key);
  assert.equal(context.humanHandoffStartedAt.has(key), false);
  assert.equal(context.humanHandoffExpiryAt.has(key), false);
});

test("restart residual mute is not extended (settings expiry bounds it)", async () => {
  const { context, mutedCalls } = handoffContext();
  // 無起始錨點（重啟後 settings 殘留）-> 不延長
  assert.equal(await context.refreshHumanHandoffSilence("otz:user:u3"), false);
  assert.equal(mutedCalls.length, 0);
});

test("expiry only unmutes, never proactively messages the customer", async () => {
  const { context, mutedCalls } = handoffContext({
    HUMAN_HANDOFF_AUTO_RESUME_MS: 10,
    HUMAN_HANDOFF_MAX_SILENCE_MS: 20
  });
  await context.startHumanHandoff("otz:user:u4", "keyword");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(mutedCalls.map(call => call.muted), [true, false]);
  assert.equal(context.humanHandoffStartedAt.size, 0);
  // timer 區塊不得有 reply/push
  const timerBlock = server.slice(server.indexOf("到期只解除靜音"),
    server.indexOf("到期只解除靜音") + 1200);
  assert.doesNotMatch(timerBlock, /reply\(|pushLineMessage/u);
});

test("explicit ride keyword releases handoff mute, thanks does not", () => {
  for (const text of ["我要叫車", "我想叫車", "叫車", "預約叫車"]) {
    assert.equal(isRideRequestOnlyText(text), true, text);
  }
  for (const text of ["耶 太感謝了", "謝謝", "好的", "可以載腳踏車嗎"]) {
    assert.equal(isRideRequestOnlyText(text), false, text);
  }
  // 閘門：明確叫車＋僅靜音名單才解除；手動聊天旗標/已接單不解除
  assert.match(server,
    /explicitRideRequest && handoffMuted && !manualChat && !acceptedOrder/u);
  assert.match(server, /Explicit ride request released handoff silence/u);
  // 靜音期間其他訊息滑動延長
  assert.match(server, /await refreshHumanHandoffSilence\(sourceKey\)/u);
});

test("standby gate is before every reply path including AI", () => {
  const gate = server.indexOf('event.mode === "standby"');
  assert.ok(gate > 0);
  assert.ok(gate < server.indexOf("return handleText(event)"));
  assert.ok(gate < server.indexOf("await isCustomerFullySilenced(event)"));
  // mode:"active" 不清轉真人靜音（v5.11.44 行為保留）
  const activeBlock = server.slice(server.indexOf('event.mode === "active"'),
    server.indexOf('event.mode === "active"') + 900);
  assert.match(activeBlock, /line-standby-mode\|manual-chat-message\|chat-control:/u);
});

test("AI reply rechecks silence before sending (takeover during AI call)", async () => {
  const sent = [];
  const handoffs = [];
  const makeContext = muted => {
    const context = vm.createContext({
      console: { log() {}, warn() {}, error() {} },
      setTimeout, clearTimeout, Date,
      listRecentMessages: async () => [],
      currentFleet: () => "otz",
      currentFareSettings: () => null,
      askAiCustomerService: async () =>
        ({ reply: "好的，我幫您確認", escalate: true, intent: "general" }),
      getLineSourceKey: () => "otz:user:u5",
      isLineSourceMuted: async () => muted,
      isManualChatLineCustomer: async () => false,
      startHumanHandoff: async (key, reason) => handoffs.push({ key, reason }),
      reply: async (token, text) => sent.push(text)
    });
    loadFunction(context, "replyAiCustomerService");
    return context;
  };
  const event = {
    type: "message", message: { type: "text", text: "耶 太感謝了" },
    source: { type: "user", userId: "u5" }, replyToken: "tok", mode: "active"
  };
  // 已靜音：AI 回覆整則不送、不重複轉真人、回 true 擋歡迎文
  assert.equal(await makeContext(true).replyAiCustomerService(event, "耶 太感謝了"), true);
  assert.equal(sent.length, 0);
  assert.equal(handoffs.length, 0);
  // 未靜音正常客人：照常回覆（反方向不誤殺）
  assert.equal(await makeContext(false).replyAiCustomerService(event, "耶 太感謝了"), true);
  assert.equal(sent.length, 1);
  assert.equal(handoffs.length, 1);
});

test("muted list expiry: past/legacy entries ignored, normal customer free", () => {
  const context = vm.createContext({ console, Date });
  loadFunction(context, "parseMutedLineSources");
  const now = Date.now();
  const map = context.parseMutedLineSources([
    { key: "otz:user:expired", until: new Date(now - 1000).toISOString() },
    { key: "otz:user:active", until: new Date(now + 60 * 60 * 1000).toISOString() },
    "otz:user:legacy-no-expiry"
  ], now);
  assert.deepEqual([...map.keys()], ["otz:user:active"]);
});

test("insurance: any reply mentioning human handoff mutes after sending", async () => {
  // 字眼判定
  const patternContext = vm.createContext({ console });
  loadFunction(patternContext, "replyTextMentionsHumanHandoff");
  const mentions = patternContext.replyTextMentionsHumanHandoff;
  for (const text of [
    "已轉真人客服，請稍等喔", "好的，我轉真人客服跟您確認",
    "我幫您轉接客服", "已轉接真人客服協助", "真人客服會回覆您",
    "已切換人工處理，機器人先靜音", "不好意思，已通知真人客服確認"
  ]) {
    assert.equal(mentions([{ type: "text", text }]), true, text);
  }
  for (const text of [
    "收到上車地點，請提供下車地點", "已恢復機器人自動回覆。",
    "需要協助請輸入「聯絡客服」", "司機已抵達，請上車"
  ]) {
    assert.equal(mentions([{ type: "text", text }]), false, text);
  }

  // replyMessages 行為：送出成功後才靜音；群組/一般回覆不靜音
  const order = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => "otz",
    getReplyLineAccounts: () => [{
      name: "main",
      client: { replyMessage: async () => order.push("sent") }
    }],
    getLinePushErrorDetails: error => ({ message: error.message }),
    logOutgoingMessages: async () => {},
    getLineSourceKey: event => `user:${event.source.userId}`,
    startHumanHandoff: async (key, reason) => order.push(`muted:${key}:${reason}`)
  });
  for (const name of ["replyTextMentionsHumanHandoff",
    "muteCustomerAfterHandoffReply", "replyMessages"]) {
    loadFunction(context, name);
  }
  const userEvent = { source: { type: "user", userId: "u9" } };
  await context.replyMessages("tok",
    [{ type: "text", text: "好的，已轉真人客服，請稍等喔" }],
    { event: userEvent });
  assert.deepEqual(order, ["sent", "muted:user:u9:handoff-reply-insurance"]);
  order.length = 0;
  await context.replyMessages("tok",
    [{ type: "text", text: "收到，請提供上下車地點" }], { event: userEvent });
  assert.deepEqual(order, ["sent"]);
  order.length = 0;
  await context.replyMessages("tok",
    [{ type: "text", text: "已轉真人客服" }],
    { event: { source: { type: "group", groupId: "C123" } } });
  assert.deepEqual(order, ["sent"]);
});

test("insurance: push to customer mentioning handoff mutes, group/admin-test does not", async () => {
  const order = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => "ntr",
    fleetScopedKey: (fleet, key) => fleet === "otz" ? key : `${fleet}:${key}`,
    getFleetLineClient: () => ({
      pushMessage: async () => order.push("pushed")
    }),
    logOutgoingMessages: async () => {},
    startHumanHandoff: async (key, reason) => order.push(`muted:${key}:${reason}`)
  });
  for (const name of ["brandMessages", "replyTextMentionsHumanHandoff",
    "muteCustomerAfterHandoffReply", "pushLineMessage"]) {
    loadFunction(context, name);
  }
  await context.pushLineMessage("Uabc",
    [{ type: "text", text: "已轉真人客服協助確認" }], { fleet: "ntr" });
  assert.deepEqual(order, ["pushed", "muted:ntr:user:Uabc:handoff-reply-insurance"]);
  order.length = 0;
  await context.pushLineMessage("Cgroup",
    [{ type: "text", text: "已轉真人客服" }], { fleet: "otz" });
  await context.pushLineMessage("Uabc",
    [{ type: "text", text: "已轉真人客服" }],
    { fleet: "otz", meta: { admin_test: true } });
  await context.pushLineMessage("Uabc",
    [{ type: "text", text: "司機已抵達" }], { fleet: "otz" });
  assert.deepEqual(order, ["pushed", "pushed", "pushed"]);
});
