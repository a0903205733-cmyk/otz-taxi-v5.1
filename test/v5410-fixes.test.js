import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, parseReservationText,
  formatTaipeiScheduleLabel, stripRouteFareQuestion
} from "../src/parser.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";
import { shouldEscalateByRule } from "../src/ai.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
// 固定「現在」：2026-12-20（週日）台北時間 19:21。
const NOW = new Date("2026-12-20T11:21:00Z");

function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

const event = text => ({
  type: "message", message: { type: "text", text },
  source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
});

function baseContext(extra = {}) {
  const replies = [];
  const calls = { handoffs: [], confirmations: [], cleared: 0, aiTexts: [] };
  let pending = extra.pending || null;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, parseReservationText,
    formatTaipeiScheduleLabel, stripRouteFareQuestion, shouldEscalateByRule, isKnownSinglePickupLocation: () => false,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    pendingRideTimes: new Map(),
    locationDiagnosticsByEvent: new WeakMap(),
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    extractMapsLink: () => null,
    getPendingRideConfirmation: () => pending,
    clearPendingRideConfirmation: () => { calls.cleared += 1; pending = null; },
    replyPendingVehicleChange: async () => {},
    getPendingQuoteOrder: () => null,
    replyQuoteReservationTime: async () => {},
    replyQuoteVehicleChange: async () => {},
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {},
    vehicleGuidanceText: () => "車型加價引導",
    getPendingMapsPickup: () => null, clearPendingMapsPickup() {},
    handleMapsPickupDestination: async () => {},
    isDispatchTestCommand: () => false,
    getPendingRideFormReply: () => null,
    rememberPendingRideFormReply() {},
    clearPendingRideFormReply() {},
    hasFareQuoteIntentToday: () => false,
    listSettings: async () => ({}),
    upsertCustomerByLineId: async () => ({}),
    getRecentRideDispatch: () => null,
    getRideConfirmationKey: () => "user:test-user",
    rememberPendingRideConfirmation: (_event, parsed) => {
      calls.confirmations.push(parsed);
      pending = { parsed, createdAt: Date.now() };
    },
    attachVehicleRequirement: (_event, parsed) => parsed,
    estimateRideFare: async () => ({ estimatedFare: 150, distanceKm: 3, durationMin: 8 }),
    getVerifiedRideInput: async parsed => parsed,
    createLineRideOrder: async () => {},
    startHumanHandoff: async (sourceKey, reason) => calls.handoffs.push({ sourceKey, reason }),
    askAiCustomerService: async ({ text }) => {
      calls.aiTexts.push(text);
      return extra.aiReply || null;
    },
    listRecentMessages: async () => [],
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    reply: async (_token, text, options) => replies.push({ text, options }),
    replyMessages: async (_token, messages, options) => replies.push({ messages, options }),
    ...extra.context
  });
  for (const name of [
    "formatCustomerRideSummary", "isPriceQuestion", "checkReservationTime",
    "rememberPendingRideTime", "getPendingRideTime", "clearPendingRideTime",
    "attachRideTime", "replyPendingReservationTime", "getLineSourceKey",
    "isGeneralQuestionText", "generalFaqReplyText", "replyPendingGeneralMessage",
    "replyEscalationByRule", "replyUnverifiedRideGuidance", "isReservationOnlyText",
    "replyAiCustomerService", "replyAiOrWelcome", "replyFareQuoteGuidance",
    "isFareQuoteKeyword", "isFareQuoteInlineRequest",
    "noteFareQuoteFailure", "resetFareQuoteFailures", "handleText", "continueVerifiedRoute"
  ]) loadFunction(context, name);
  // replyFareQuoteGuidance 依賴的計數器 stub（本檔不測 fare 失敗次數）。
  context.fareQuoteFailureCounts = new Map();
  context.getDailyFareQuoteIntentKey = () => "test-key";
  return { context, replies, calls, getPending: () => pending };
}

const pendingRide = () => ({
  parsed: {
    pickup: "屏東縣屏東市長春里林森路1巷14號", destination: "屏東火車站",
    estimatedFare: 130
  },
  createdAt: Date.now() - 60_000
});

test("labeled forms parse in any format: labels, origin/destination, address line", () => {
  const cases = [
    ["上車 葉巡府\n下車 東港鎮魚鮮生", "葉巡府", "東港鎮魚鮮生"],
    ["上車：葉巡府\n下車：東港鎮魚鮮生", "葉巡府", "東港鎮魚鮮生"],
    ["上車地點 葉巡府\n下車地點 東港鎮魚鮮生", "葉巡府", "東港鎮魚鮮生"],
    ["起點：東港碼頭\n終點：左營高鐵", "東港碼頭", "左營高鐵"],
    ["起點 東港碼頭\n終點 左營高鐵", "東港碼頭", "左營高鐵"],
    ["上車：東港碼頭 下車：左營高鐵", "東港碼頭", "左營高鐵"],
    ["928屏東縣東港鎮內關帝里興安二街36號\n\n下車 魚鮮生",
      "屏東縣東港鎮內關帝里興安二街36號", "魚鮮生"]
  ];
  for (const [text, pickup, destination] of cases) {
    for (const parsed of [parseRideFormSubmission(text), parseRideRequest(text)]) {
      assert.equal(parsed.pickup, pickup, text);
      assert.equal(parsed.destination, destination, text);
    }
  }
  // 摘要文字與一般詞彙不誤判成表單。
  assert.equal(parseRideFormSubmission("上車地點由 Google Maps 連結提供").pickup, "");
  assert.equal(parseRideFormSubmission("上班\n下班").destination, "");
});

test("pending: round-trip price question escalates to human with reply, pending kept", async () => {
  const { context, replies, calls } = baseContext({ pending: pendingRide() });
  await context.handleText(event("東港鎮內來回是300嗎"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("來回由專人為您確認"), replies[0].text);
  assert.ok(replies[0].text.includes("已轉真人客服"), replies[0].text);
  assert.ok(replies[0].text.includes("待確認的叫車先保留"), replies[0].text);
  assert.equal(calls.handoffs.length, 1);
  assert.equal(calls.handoffs[0].reason, "rule-escalate");
  assert.equal(calls.cleared, 0);
});

test("pending: labeled form replaces old pending and quotes directly", async () => {
  const { context, replies, calls } = baseContext({ pending: pendingRide() });
  await context.handleText(event("上車 葉巡府\n下車 東港鎮魚鮮生"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("上車地點:葉巡府"), replies[0].text);
  assert.ok(replies[0].text.includes("下車地點:東港鎮魚鮮生"), replies[0].text);
  assert.ok(replies[0].text.includes("預估車資：約 150 元"), replies[0].text);
  assert.ok(replies[0].text.includes("要叫車請輸入\"1\""), replies[0].text);
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.confirmations[0].pickup, "葉巡府");
  assert.equal(calls.cleared, 0);
});

test("pending: address line plus destination label becomes new ride", async () => {
  const { context, replies, calls } = baseContext({ pending: pendingRide() });
  await context.handleText(event("928屏東縣東港鎮內關帝里興安二街36號\n\n下車 魚鮮生"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("上車地點:屏東縣東港鎮內關帝里興安二街36號"), replies[0].text);
  assert.ok(replies[0].text.includes("下車地點:魚鮮生"), replies[0].text);
  assert.ok(replies[0].text.includes("預估車資：約 150 元"), replies[0].text);
  assert.equal(calls.confirmations.length, 1);
});

test("pending: 24-hour question answered with reminder, pending kept", async () => {
  const { context, replies, calls } = baseContext({ pending: pendingRide() });
  await context.handleText(event("車隊是24小時的嗎"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("24 小時服務"), replies[0].text);
  assert.ok(replies[0].text.includes("要叫車輸入\"1\""), replies[0].text);
  assert.equal(calls.cleared, 0);
  assert.equal(calls.confirmations.length, 0);
});

test("pending: unclassifiable message and AI question both get replies", async () => {
  const { context, replies, calls } = baseContext({
    pending: pendingRide(),
    aiReply: { reply: "可以帶寵物喔，請提前告知司機。", intent: "other", escalate: false }
  });
  await context.handleText(event("好喔"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("要叫車請輸入\"1\""), replies[0].text);

  await context.handleText(event("可以帶寵物嗎"));
  assert.equal(replies.length, 2);
  // v5.4.11：寵物改由規則 FAQ 直接回（歷史學習），不再等 AI；pending 提醒保留。
  assert.ok(replies[1].text.includes("帶寵物請提前告知"), replies[1].text);
  assert.ok(replies[1].text.includes("要叫車輸入\"1\""), replies[1].text);

  await context.handleText(event("請問附近有便利商店嗎"));
  assert.equal(replies.length, 3);
  assert.ok(replies[2].text.includes("要叫車輸入\"1\""), replies[2].text);
  // AI 有收到 pending 上下文。
  assert.ok(calls.aiTexts[0].includes("待確認叫車"), calls.aiTexts[0]);
  assert.equal(calls.cleared, 0);
});

test("pending: new form that fails verification replies guidance and keeps old pending", async () => {
  const { context, replies, calls } = baseContext({
    pending: pendingRide(),
    context: { getVerifiedRideInput: async () => null }
  });
  await context.handleText(event("上車 葉巡府\n下車 東港鎮魚鮮生"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("無法確認"), replies[0].text);
  assert.ok(replies[0].text.includes("原待確認叫車還在"), replies[0].text);
  assert.equal(calls.cleared, 0);
  assert.equal(calls.confirmations.length, 0);
});

test("bare clock reservation: past time today means tomorrow, future means today", () => {
  const evening = parseReservationText("2:30幫我到上車地點～", NOW);
  assert.equal(evening.scheduledAt, "2026-12-20T18:30:00.000Z");
  assert.equal(formatTaipeiScheduleLabel(evening.scheduledAt), "12月21日（週一）02:30");
  const laterToday = parseReservationText("20:30幫我到上車地點", NOW);
  assert.equal(formatTaipeiScheduleLabel(laterToday.scheduledAt), "12月20日（週日）20:30");
  const earlyMorning = parseReservationText("2:30幫我到上車地點～",
    new Date("2026-12-19T17:00:00Z")); // 台北 12/20 01:00
  assert.equal(formatTaipeiScheduleLabel(earlyMorning.scheduledAt), "12月20日（週日）02:30");
});

test("pending: bare clock time attaches reservation and shows date for confirmation", async () => {
  const pending = pendingRide();
  const { context, replies, calls } = baseContext({ pending });
  await context.handleText(event("2:30幫我到上車地點～"));
  assert.equal(replies.length, 1);
  assert.ok(/已記下預約時間：\d+月\d+日（週.）02:30/u.test(replies[0].text), replies[0].text);
  assert.ok(replies[0].text.includes("上車地點:屏東縣屏東市長春里林森路1巷14號"), replies[0].text);
  assert.ok(replies[0].text.includes("確認請輸入\"1\""), replies[0].text);
  assert.ok(pending.parsed.scheduledAt);
  assert.equal(calls.cleared, 0);
});

test("standalone bare clock time is remembered and asks for locations", async () => {
  const { context, replies } = baseContext();
  await context.handleText(event("2:30幫我到上車地點～"));
  assert.equal(replies.length, 1);
  assert.ok(/已記下預約時間：\d+月\d+日（週.）02:30/u.test(replies[0].text), replies[0].text);
  assert.ok(replies[0].text.includes("請傳上下車地點"), replies[0].text);
});

test("general state: 24-hour question and round-trip question both answered", async () => {
  const { context, replies, calls } = baseContext();
  await context.handleText(event("車隊是24小時的嗎"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("24 小時服務"), replies[0].text);
  assert.ok(!replies[0].text.includes("輸入\"1\""), replies[0].text);

  await context.handleText(event("東港鎮內來回是300嗎"));
  assert.equal(replies.length, 2);
  assert.ok(replies[1].text.includes("來回由專人為您確認"), replies[1].text);
  assert.equal(calls.handoffs.length, 1);
});
