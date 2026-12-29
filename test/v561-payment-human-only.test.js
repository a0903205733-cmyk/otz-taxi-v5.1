import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseRideRequest, isPaymentNoticeText, hasExplicitRideSignal,
  extractSingleAddressPickup, parseRideFormSubmission, isRideRequestOnlyText,
  extractSinglePickupCandidate, parseReservationText
} from "../src/parser.js";
import { normalizeFleet } from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");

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

const PAYMENT = "Hi，我已經轉帳$400至你的街口帳戶，請再看看有沒有收到喔！（我的街口帳號後五碼為99784）";

test("payment notice is never a ride route; payment-method question stays FAQ", () => {
  assert.equal(isPaymentNoticeText(PAYMENT), true);
  assert.equal(hasExplicitRideSignal(PAYMENT, parseRideRequest(PAYMENT)), false);
  for (const text of ["已匯款了", "付款完成了", "請確認收款", "後五碼12345", "錢轉過去了"]) {
    assert.equal(isPaymentNoticeText(text), true, text);
  }
  for (const text of ["可以轉帳嗎", "收街口嗎", "付款方式有哪些"]) {
    assert.equal(isPaymentNoticeText(text), false, text);
  }
  // handleText 付款攔截在叫車解析前，轉真人並回確認收款
  assert.match(serverSource, /isPaymentNoticeText\(incomingText\)\) \{[\s\S]{0,600}已通知真人客服確認收款/u);
});

test("unrelated messages have no ride signal; normal rides keep signal", () => {
  for (const text of ["哈哈", "不好意思今天比較晚", "沒事的", "謝謝喔", "我昨天去東港玩得很開心"]) {
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text)), false, text);
  }
  for (const text of ["東港到左營高鐵多少錢", "葉巡府到魚鮮生", "東港鎮海宮到潮州火車站", "我要叫車東港到左營"]) {
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text)), true, text);
  }
  assert.equal(hasExplicitRideSignal("隨便啦", parseRideRequest("隨便啦"),
    { formPending: true }), true);
  assert.match(serverSource, /hasExplicitRideSignal\(incomingText, parsed/u);
});

test("muted/manual classification: payment held for human, explicit ride processed", () => {
  const context = loadFunctions(vm.createContext({
    console, isPaymentNoticeText, extractSingleAddressPickup,
    parseRideFormSubmission, isRideRequestOnlyText, extractSinglePickupCandidate,
    parseReservationText, parseRideRequest,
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
  }), ["isFareQuoteKeyword", "isFareQuoteInlineRequest", "classifyMutedText"]);
  const event = { source: { type: "user", userId: "U1" }, message: { type: "text" } };
  assert.equal(context.classifyMutedText(event, PAYMENT), "human");
  assert.equal(context.classifyMutedText(event, "哈哈"), "human");
  assert.equal(context.classifyMutedText(event, "東港到左營高鐵多少錢"), "ride");
  assert.equal(context.classifyMutedText(event, "我要叫車"), "ride");
});

test("human-only list: fleet scoped, toggle add/remove, object entries", () => {
  const context = loadFunctions(vm.createContext({
    console, normalizeFleet,
    HUMAN_ONLY_CUSTOMERS_SETTING: "human_only_customers",
    MANUAL_CHAT_ACTIVE_MS: 2 * 60 * 60 * 1000
  }), ["normalizeHumanOnlyEntry", "humanOnlyCustomerKey", "isHumanOnlyListed",
       "toggleHumanOnlyList", "isManualChatActive"]);
  let list = context.toggleHumanOnlyList([], "otz", "Uabc", true);
  assert.deepEqual([...list], ["otz:Uabc"]);
  assert.equal(context.isHumanOnlyListed({ human_only_customers: list }, "otz", "Uabc"), true);
  assert.equal(context.isHumanOnlyListed({ human_only_customers: list }, "ntr", "Uabc"), false);
  list = context.toggleHumanOnlyList(list, "otz", "Uabc", false);
  assert.deepEqual([...list], []);
  assert.equal(context.isHumanOnlyListed(
    { human_only_customers: [{ fleet: "syd", line_user_id: "Uxyz" }] }, "syd", "Uxyz"), true);
  // 名單內只紀錄不回復：logIncoming 後、任何回覆前 return
  assert.match(serverSource, /logIncomingMessage\(event\);[\s\S]{0,1600}永久真人專屬名單[\s\S]{0,200}isHumanOnlyLineCustomer\(event\)/u);
  // 後台一鍵切換
  assert.match(serverSource, /\/api\/admin\/customers\/:id\/human-only/u);
  assert.match(adminHtml, /toggleHumanOnly/u);
  assert.match(adminHtml, /設為真人專屬/u);
});

test("manual chat active window: recent flag holds, stale flag releases", () => {
  const context = loadFunctions(vm.createContext({
    console, normalizeFleet,
    HUMAN_ONLY_CUSTOMERS_SETTING: "human_only_customers",
    MANUAL_CHAT_ACTIVE_MS: 2 * 60 * 60 * 1000
  }), ["isManualChatActive"]);
  const now = Date.parse("2026-12-20T13:15:00Z");
  assert.equal(context.isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-20T13:00:00Z" }, now), true);
  assert.equal(context.isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-20T08:00:00Z" }, now), false);
  assert.equal(context.isManualChatActive({ is_manual_chat: true }, now), false); // v5.11.69 無時間戳視為過期，不永久靜音
  // v5.11.2：false 一律非手動聊天（active 同步寫新時間戳不可誤判靜音）
  assert.equal(context.isManualChatActive(
    { is_manual_chat: false, manual_chat_updated_at: "2026-12-20T12:50:00Z" }, now), false);
  assert.equal(context.isManualChatActive(null, now), false);
  // 手動聊天進行中走主題式靜音（明確叫車才處理）
  assert.match(serverSource, /isManualChatLineCustomer\(event\)/u);
});
