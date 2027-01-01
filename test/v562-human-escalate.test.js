import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  isHumanServiceRequest, isOversizeVehicleOrBargainRequest, shouldEscalateByRule
} from "../src/ai.js";
import {
  parseRideRequest, parseRideFormSubmission, parseReservationText,
  extractSingleAddressPickup, extractSinglePickupCandidate,
  isRideRequestOnlyText, isPaymentNoticeText, hasExplicitRideSignal
} from "../src/parser.js";
import { parseVehicleRequirement } from "../src/vehicle-surcharge.js";
import { isKnownSinglePickupLocation } from "../src/locations.js";

// v5.6.2：真人客服關鍵字不可被 pending form 當上車地點；
// ignored_keywords 清 pending 後維持不回覆；
// 多行路線＋8 人座以上/議價出價轉真人，不回地點引導。
// 情境皆為去識別化文字，不含客人個資。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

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

function harness(options = {}) {
  const replies = [];
  const handoffs = [];
  const state = {
    fareIntent: Boolean(options.fareIntent),
    formPending: options.formPending ? { createdAt: Date.now() } : null,
    mapsPending: options.mapsPending ? { createdAt: Date.now() } : null,
    confirmation: options.confirmation
      ? { parsed: { pickup: "東港", destination: "左營高鐵" }, createdAt: Date.now() }
      : null,
    rememberedConfirmation: null
  };
  const context = loadFunctions(vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => options.fleet || "otz",
    listSettings: async () => options.settings || {},
    isDispatchBotTagged: () => false,
    isDispatchTestCommand: () => false,
    getPendingDispatchSearchPrompt: () => null,
    extractMapsLink: () => null,
    isHumanServiceRequest,
    isOversizeVehicleOrBargainRequest,
    shouldEscalateByRule,
    isPaymentNoticeText,
    hasExplicitRideSignal,
    isKnownSinglePickupLocation,
    parseRideRequest,
    parseRideFormSubmission,
    parseReservationText,
    extractSingleAddressPickup,
    extractSinglePickupCandidate,
    isRideRequestOnlyText,
    parseVehicleRequirement,
    generalFaqReplyText: () => null,
    getPendingRideConfirmation: () => state.confirmation,
    clearPendingRideConfirmation: () => { state.confirmation = null; },
    getPendingRideFormReply: () => state.formPending,
    clearPendingRideFormReply: () => { state.formPending = null; },
    getPendingMapsPickup: () => state.mapsPending,
    clearPendingMapsPickup: () => { state.mapsPending = null; },
    clearFareQuoteIntent: () => { state.fareIntent = false; },
    rememberFareQuoteIntent: () => { state.fareIntent = true; },
    hasFareQuoteIntentToday: () => state.fareIntent,
    getPendingQuoteOrder: () => null,
    getPendingRideTime: () => null,
    rememberPendingVehicleRequirement() {},
    rememberPendingRideFormReply: () => { state.formPending = { createdAt: Date.now() }; },
    vehicleGuidanceText: () => "車型引導",
    getVerifiedRideInput: async parsed => parsed,
    getRecentRideDispatch: () => null,
    estimateRideFare: async () => null,
    attachVehicleRequirement: (_event, parsed) => parsed,
    attachRideTime: (_event, parsed) => parsed,
    rememberPendingRideConfirmation: (_event, parsed) => {
      state.rememberedConfirmation = parsed;
      state.confirmation = { parsed, createdAt: Date.now() };
    },
    formatCustomerRideSummary: parsed => `${parsed.pickup}到${parsed.destination}`,
    upsertCustomerByLineId: async () => ({ customer_type: "normal" }),
    fleetCustomerLineId: (_fleet, userId) => userId,
    startHumanHandoff: async (key, reason) => handoffs.push([key, reason]),
    getLineSourceKey: () => "user:test-user",
    reply: async (_token, text) => replies.push(text)
  }), [
    "isCustomerCancelIntent", "isFareQuoteKeyword", "isFareQuoteInlineRequest",
    "isGeneralQuestionText", "isPriceQuestion", "clearPendingRideFormState",
    "replyEscalationByRule", "handleText", "continueVerifiedRoute"
  ]);
  const event = text => ({
    type: "message", message: { type: "text", text },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
  });
  return { context, replies, handoffs, state, event };
}

test("isHumanServiceRequest: explicit keywords only, routes/places untouched", () => {
  for (const text of ["聯絡客服", "聯絡真人客服", "真人客服", "找客服", "人工客服",
    "客服", "我要找客服", "請轉真人", "聯絡客服。"]) {
    assert.equal(isHumanServiceRequest(text), true, text);
  }
  for (const text of ["東港到左營高鐵", "客服中心到東港", "東港到客服中心",
    "客服電話多少", "東港鎮海宮", "我想試算車資", "應徵司機"]) {
    assert.equal(isHumanServiceRequest(text), false, text);
  }
});

test("SYD repro: fare-quote pending then 聯絡真人客服 escalates, not a pickup", async () => {
  const h = harness({ fleet: "syd" });
  await h.context.handleText(h.event("我想試算車資"));
  assert.deepEqual(h.replies, ["請問上下車地點"]);
  assert.equal(h.state.fareIntent, true);
  await h.context.handleText(h.event("聯絡真人客服"));
  assert.equal(h.replies.length, 2);
  assert.match(h.replies[1], /已轉真人客服/u);
  assert.doesNotMatch(h.replies[1], /無法確認上車地點/u);
  assert.equal(h.handoffs.length, 1);
  assert.equal(h.state.fareIntent, false);
});

test("NTR repro: fare-quote pending then 聯絡客服 escalates, not a pickup", async () => {
  const h = harness({ fleet: "ntr" });
  await h.context.handleText(h.event("我想試算車資"));
  await h.context.handleText(h.event("聯絡客服"));
  assert.match(h.replies[1], /已轉真人客服/u);
  assert.doesNotMatch(h.replies[1], /無法確認上車地點/u);
  assert.equal(h.handoffs.length, 1);
  assert.equal(h.state.fareIntent, false);
});

test("non-pending 聯絡客服 escalates; pending form cleared; confirmation retained", async () => {
  let h = harness();
  await h.context.handleText(h.event("聯絡客服"));
  assert.match(h.replies[0], /已轉真人客服/u);
  assert.equal(h.handoffs.length, 1);

  h = harness({ formPending: true, mapsPending: true, fareIntent: true });
  await h.context.handleText(h.event("真人客服"));
  assert.match(h.replies[0], /已轉真人客服/u);
  assert.equal(h.state.formPending, null);
  assert.equal(h.state.mapsPending, null);
  assert.equal(h.state.fareIntent, false);

  h = harness({ confirmation: true });
  await h.context.handleText(h.event("找客服"));
  assert.match(h.replies[0], /已轉真人客服/u);
  assert.match(h.replies[0], /待確認的叫車先保留/u);
  assert.match(h.replies[0], /輸入"1"/u);
  assert.ok(h.state.confirmation, "pending confirmation retained");
});

test("normal route 東港到左營高鐵 unaffected", async () => {
  const h = harness();
  await h.context.handleText(h.event("東港到左營高鐵"));
  assert.equal(h.handoffs.length, 0);
  assert.match(h.replies[0], /偵測到叫車地址/u);
  assert.match(h.replies[0], /東港到左營高鐵/u);
  assert.equal(h.state.rememberedConfirmation.pickup, "東港");
  assert.equal(h.state.rememberedConfirmation.destination, "左營高鐵");
});

test("ignored keyword in pending clears state, stays silent, next ride not eaten", async () => {
  const h = harness({ fareIntent: true, formPending: true });
  await h.context.handleText(h.event("應徵司機"));
  assert.equal(h.replies.length, 0, "ignored keyword must not reply");
  assert.equal(h.state.fareIntent, false);
  assert.equal(h.state.formPending, null);
  await h.context.handleText(h.event("東港到左營高鐵"));
  assert.match(h.replies[0], /偵測到叫車地址/u);
  assert.equal(h.state.rememberedConfirmation.destination, "左營高鐵");

  const faq = harness({ fareIntent: true });
  await faq.context.handleText(faq.event("常見問題"));
  assert.equal(faq.replies.length, 0);
  assert.equal(faq.state.fareIntent, false);
});

test("multi-line route + luggage + 直1000 + 8-9人座 escalates to human", async () => {
  const text = "1/23 4:30\n東港到小港機場\n五位大人\n" +
    "五個大咖28吋行李箱及3個登機箱\n直 1000 要8-9人座";
  assert.equal(isOversizeVehicleOrBargainRequest(text), true);
  assert.equal(shouldEscalateByRule(text), true);
  // 路線本身可正確解析（細節不再污染下車地點），但仍須轉真人。
  const parsed = parseRideRequest(text);
  assert.equal(parsed.pickup, "東港");
  assert.equal(parsed.destination, "小港機場");
  assert.equal(parsed.passengers, 5);

  const h = harness();
  await h.context.handleText(h.event(text));
  assert.equal(h.replies.length, 1);
  assert.match(h.replies[0], /已轉真人客服/u);
  assert.doesNotMatch(h.replies[0], /無法確認上車地點|請提供更完整的地點/u);
  assert.doesNotMatch(h.replies[0], /1000|8-9|八人座|九人座/u);
  assert.equal(h.handoffs.length, 1);
  assert.equal(h.state.rememberedConfirmation, null, "no quote/confirmation created");
});

test("multi-line route with luggage only (no bargain/oversize) parses normally", async () => {
  const text = "東港到小港機場\n五位大人\n五個行李箱";
  assert.equal(shouldEscalateByRule(text), false);
  const parsed = parseRideRequest(text);
  assert.equal(parsed.pickup, "東港");
  assert.equal(parsed.destination, "小港機場");
  assert.equal(parsed.passengers, 5);
  const h = harness();
  await h.context.handleText(h.event(text));
  assert.equal(h.handoffs.length, 0);
  assert.match(h.replies[0], /偵測到叫車地址/u);
});

test("oversize/bargain signals escalate; seven-seater and normal route do not", () => {
  for (const text of ["要8人座", "九人座", "8-9人座", "直1000", "直一千",
    "東港到小港機場 直800"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), true, text);
    assert.equal(shouldEscalateByRule(text), true, text);
  }
  for (const text of ["東港到左營高鐵", "東港到小港機場 要七人座", "七人座多少錢"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), false, text);
  }
});
