import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  isShortAckText, isBareReservationTimeText, parseRideRequest,
  parseRideFormSubmission, isRideRequestOnlyText, extractSingleAddressPickup,
  extractSinglePickupCandidate, parseReservationText, isPaymentNoticeText
} from "../src/parser.js";
import { sanitizeAiResult } from "../src/ai.js";
import { normalizeFleet } from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const [A-Z_]+ =/m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

test("version 5.6.6", () => assert.equal(pkg.version, "5.11.49"));

test("short ack alone: bot stays quiet; ride words are not ack", () => {
  for (const text of ["好", "好的", "謝謝", "謝謝喔".slice(0, 2), "嗯", "OK", "ok", "收到", "好。", "感謝", "沒問題"]) {
    assert.equal(isShortAckText(text), true, text);
  }
  for (const text of ["好我要叫車", "東港到左營高鐵", "1", "謝謝咖啡店", "好多少錢", ""]) {
    assert.equal(isShortAckText(text), false, text);
  }
  // handleText 短確認詞攔截在叫車解析前，待確認/報價卡/尋車例外
  assert.match(serverSource, /isShortAckText\(incomingText\) &&[\s\S]{0,300}!getPendingRideConfirmation\(event\) && !getPendingQuoteOrder\(event\)/u);
});

test("bare date/time detection; explicit reservation words excluded", () => {
  for (const text of ["12/21 12:00", "12/21", "12:00", "明天4:30", "下午3點", "明天早上4:30"]) {
    assert.equal(isBareReservationTimeText(text), true, text);
  }
  for (const text of ["想預約明天早上4:30", "預約12/21 12:00", "東港到左營高鐵", "幫我叫車", "500", "好"]) {
    assert.equal(isBareReservationTimeText(text), false, text);
  }
  // 有近期對話時裸時間不觸發預約引導
  assert.match(serverSource, /isBareReservationTimeText\(incomingText\) &&[\s\S]{0,700}listRecentMessages/u);
});

test("muted classification: ack and bare time held for human, explicit reservation rides", () => {
  const context = loadFunctions(vm.createContext({
    console, isPaymentNoticeText, isShortAckText, isBareReservationTimeText,
    extractSingleAddressPickup, parseRideFormSubmission, isRideRequestOnlyText,
    extractSinglePickupCandidate, parseReservationText, parseRideRequest,
    isCustomerCancelIntent: () => false,
    shouldEscalateByRule: () => false,
    extractMapsLink: () => null,
    getPendingRideFormReply: () => null,
    isKnownSinglePickupLocation: () => false,
    getPendingRideConfirmation: () => null,
    parseVehicleRequirement: () => null,
    getPendingQuoteOrder: () => null,
    getPendingDispatchSearchPrompt: () => null,
    getPendingMapsPickup: () => null,
    generalFaqReplyText: () => null,
    isPriceQuestion: () => false,
    hasFareQuoteIntentToday: () => false
  }), ["isFareQuoteKeyword", "isFareQuoteInlineRequest", "isReservationOnlyText", "classifyMutedText"]);
  const event = { source: { type: "user", userId: "U1" }, message: { type: "text" } };
  // 截圖情境：真人聊到一半，客人回「好」再傳「12/21 12:00」
  assert.equal(context.classifyMutedText(event, "好"), "human");
  assert.equal(context.classifyMutedText(event, "12/21 12:00"), "human");
  assert.equal(context.classifyMutedText(event, "想預約明天早上4:30"), "ride");
  assert.equal(context.classifyMutedText(event, "東港到左營高鐵多少錢"), "ride");
  // 短確認詞靜默不插話（v5.8.3 完全靜音，無未回應提醒）
  assert.doesNotMatch(serverSource, /已通知真人客服，請稍等喔/u);
});

test("AI greeting banned with context, kept without context", () => {
  const greeting = { reply: "好的，請問有什麼我可以幫您的嗎？", intent: "other", escalate: false };
  assert.equal(sanitizeAiResult(greeting, "好", { hasContext: true }), null);
  assert.ok(sanitizeAiResult(greeting, "你好", { hasContext: false }));
  const mixed = sanitizeAiResult(
    { reply: "您好，請問有什麼我可以幫您的嗎？我們是24小時服務喔", intent: "faq", escalate: false },
    "營業時間", { hasContext: true });
  assert.ok(mixed && !/有什麼我可以幫/u.test(mixed.reply) && /24小時/u.test(mixed.reply));
  assert.match(serverSource, /hasContext: history\.length > 0/u);
});

test("bot pause list: fleet scoped, expiry, toggle", () => {
  const context = vm.createContext({ console, normalizeFleet });
  vm.runInContext('const HUMAN_ONLY_CUSTOMERS_SETTING="human_only_customers";' +
    'const BOT_PAUSED_CUSTOMERS_SETTING="bot_paused_customers";', context);
  loadFunctions(context, ["normalizeHumanOnlyEntry", "humanOnlyCustomerKey",
    "botPausedUntil", "toggleBotPausedList"]);
  const now = Date.parse("2026-12-20T14:00:00Z");
  const until = new Date(now + 2 * 60 * 60 * 1000).toISOString();
  let list = context.toggleBotPausedList([], "otz", "Uabc", until, now);
  assert.equal(context.botPausedUntil({ bot_paused_customers: list }, "otz", "Uabc", now), until);
  assert.equal(context.botPausedUntil({ bot_paused_customers: list }, "ntr", "Uabc", now), null);
  // 到期自動恢復
  assert.equal(context.botPausedUntil({ bot_paused_customers: list }, "otz", "Uabc", now + 3 * 3600e3), null);
  // 取消暫停
  list = context.toggleBotPausedList(list, "otz", "Uabc", null, now);
  assert.equal(context.botPausedUntil({ bot_paused_customers: list }, "otz", "Uabc", now), null);
  // webhook 閘門與後台 API/UI
  assert.match(serverSource, /isBotPausedLineCustomer\(event\)/u);
  assert.match(serverSource, /\/api\/admin\/customers\/:id\/bot-pause/u);
  assert.match(serverSource, /customer\.bot_pause/u);
  assert.match(serverSource, /buildAdminCustomers/u);
  assert.match(readFileSync(new URL("../src/customer-identity.js", import.meta.url), "utf8"),
    /recent_message:/u);
  assert.match(adminHtml, /暫停機器人2小時/u);
  assert.match(adminHtml, /最近訊息/u);
});
