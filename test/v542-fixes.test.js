import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  calculateFare, calculateDonggangTownFare,
  isDonggangNightFareTime, isDonggangTownTrip
} from "../src/fare.js";
import { quoteFlex } from "../src/messages.js";
import { parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, stripRouteFareQuestion, parseReservationText, formatTaipeiScheduleLabel } from "../src/parser.js";
import { shouldEscalateByRule } from "../src/ai.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

function baseContext(extra = {}) {
  const replies = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    parseReservationText, formatTaipeiScheduleLabel, parseRideFormSubmission, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, shouldEscalateByRule, isKnownSinglePickupLocation: () => false,
    isGeneralQuestionText: () => false, isReservationOnlyText: () => false,
    replyPendingGeneralMessage: async () => {}, replyEscalationByRule: async () => {},
    replyUnverifiedRideGuidance: async () => {},
    checkReservationTime: reservation => reservation?.scheduledAt
      ? { scheduledAt: reservation.scheduledAt, rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt), isReservation: true }
      : { error: "請問要預約什麼時間？" },
    rememberPendingRideTime() {}, getPendingRideTime: () => null, clearPendingRideTime() {},
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null }),
    replyPendingReservationTime: async () => {}, replyQuoteReservationTime: async () => {},
    getPendingQuoteOrder: () => null, replyQuoteVehicleChange: async () => {},
    replyPendingVehicleChange: async () => {}, rememberPendingVehicleRequirement() {},
    vehicleGuidanceText: () => "車型加價引導",
    getRoute: async () => ({ distanceKm: 10, durationMin: 15 }),
    extractMapsLink: () => null,
    getPendingMapsPickup: () => null, getPendingRideFormReply: () => null, clearPendingRideFormReply() {}, clearPendingMapsPickup() {},
    listSettings: async () => ({}),
    reply: async (_token, text, options) => replies.push({ text, options }),
    ...extra
  });
  for (const name of [
    "formatCustomerRideSummary", "isPriceQuestion", "estimateRideFare",
    "replyPendingPriceQuestion", "isFareQuoteKeyword"
  ]) loadFunction(context, name);
  return { context, replies };
}

const event = text => ({
  type: "message", message: { type: "text", text },
  source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
});

test("customer ride summary shows estimated fare, never fare parameters", () => {
  const { context } = baseContext();
  const withFare = context.formatCustomerRideSummary({
    pickup: "東港鎮海宮", destination: "潮州火車站", estimatedFare: 290
  });
  assert.ok(withFare.includes("預估車資：約 290 元"));
  assert.ok(!withFare.includes("60/20/2"));
  const withoutFare = context.formatCustomerRideSummary({
    pickup: "東港鎮海宮", destination: "潮州火車站", estimatedFare: null
  });
  assert.ok(withoutFare.includes("系統試算中，確認叫車後司機出發前提供金額"));
  assert.ok(!withoutFare.includes("60/20/2"));
});

test("customer-facing replies no longer use the dispatch template", () => {
  // 偵測到叫車地址（確認訊息）與已建立叫車單都改用客人端摘要；
  // formatRideRequestTemplate 只剩派單群組用途。
  const confirmation = source.slice(source.indexOf("偵測到叫車地址"), source.indexOf("偵測到叫車地址") + 400);
  assert.ok(confirmation.includes("formatCustomerRideSummary"));
  assert.ok(!confirmation.includes("formatRideRequestTemplate"));
  const created = source.slice(source.indexOf("✅ 已建立叫車單"), source.indexOf("✅ 已建立叫車單") + 400);
  assert.ok(created.includes("formatCustomerRideSummary"));
  assert.ok(!created.includes("formatRideRequestTemplate"));
});

test("estimateRideFare uses existing fare logic and fails soft", async () => {
  const { context } = baseContext();
  const estimate = await context.estimateRideFare(
    { pickup: "東港鎮海宮", destination: "潮州火車站" }, {}
  );
  assert.equal(estimate.estimatedFare, 290); // 60 + 10km*20 + 15min*2
  assert.equal(await context.estimateRideFare({ pickup: "東港鎮海宮" }, {}), null);

  const failing = baseContext({ getRoute: async () => { throw new Error("maps down"); } });
  const failed = await failing.context.estimateRideFare({ pickup: "甲地", destination: "乙地" }, {});
  assert.equal(failed.estimatedFare, undefined);
  assert.equal(failed.estimateDiagnostics.reason, "fare_estimate_failed");
  assert.equal(failed.estimateDiagnostics.attempts, 2);
});

test("ride form prompt starts with the clean learned greeting, no nickname glue", async () => {
  const { context, replies } = baseContext({
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => null,
    isDispatchTestCommand: () => false,
    clearPendingRideConfirmation() {},
    rememberPendingRideFormReply() {},
    getLineNickname: async () => "輝”>Σ"
  });
  loadFunction(context, "handleText");
  loadFunction(context, "continueVerifiedRoute");
  await context.handleText(event("我想叫車"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.startsWith("請提供上下車地點\n"));
  assert.ok(!replies[0].text.includes("輝"));
});

test("price question during pending confirmation answers fare and keeps state", async () => {
  const pending = {
    parsed: { pickup: "東港鎮海宮", destination: "潮州火車站", estimatedFare: 290 },
    createdAt: Date.now() - 60_000
  };
  let cleared = 0;
  const { context, replies } = baseContext({
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => pending,
    clearPendingRideConfirmation: () => { cleared += 1; }
  });
  loadFunction(context, "handleText");
  loadFunction(context, "continueVerifiedRoute");
  for (const text of ["多少錢", "車資多少", "請問費用", "幾多錢"]) {
    await context.handleText(event(text));
  }
  assert.equal(replies.length, 4);
  for (const { text } of replies) {
    assert.ok(text.includes("預估車資約 290 元"), text);
    assert.ok(text.includes('要叫車請輸入"1"'), text);
    assert.ok(!text.includes("60/20/2"), text);
  }
  assert.equal(cleared, 0); // pending 狀態保留
  assert.ok(Date.now() - pending.createdAt < 5_000); // 效期延長
});

test("pending price question with failed estimate uses calculating wording with diagnostics", async () => {
  const pending = {
    parsed: { pickup: "東港鎮海宮", destination: "潮州火車站" },
    createdAt: Date.now()
  };
  const { context, replies } = baseContext({
    getRoute: async () => { throw new Error("maps down"); }
  });
  await context.replyPendingPriceQuestion(event("多少錢"), pending);
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("系統試算中，確認叫車後司機出發前提供金額"));
  assert.equal(replies[0].options.meta.diagnostics.reason, "fare_estimate_failed");
  assert.ok(!replies[0].text.includes("60/20/2"));
});

test("isPriceQuestion matches price asks only", () => {
  const { context } = baseContext();
  for (const text of ["多少錢", "車資", "費用多少", "價格呢", "幾錢"]) {
    assert.equal(context.isPriceQuestion(text), true, text);
  }
  for (const text of ["1", "2", "謝謝", "我到了", "東港鎮海宮到潮州火車站，謝謝"]) {
    assert.equal(context.isPriceQuestion(text), false, text);
  }
});

function loggingContext() {
  const logged = [];
  const sent = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: {} },
    normalizeLineText: text => text,
    lineEventContext: { getStore: () => null },
    getReplyLineAccounts: () => [{
      name: "main",
      client: { replyMessage: async data => sent.push(data) }
    }],
    getLinePushErrorDetails: error => ({ message: error.message }),
    logMessage: async values => {
      await new Promise(resolve => setTimeout(resolve, 5));
      logged.push(values);
    }
  });
  for (const name of [
    "getEventSourceInfo", "extractMessageContent", "logOutgoingMessages",
    "reply", "replyMessages"
  ]) loadFunction(context, name);
  return { context, logged, sent };
}

test("AI reply is logged with sender_type ai before reply resolves", async () => {
  const { context, logged } = loggingContext();
  await context.reply("token", "可以喔，請告知輪椅類型", {
    event: event("帶輪椅可以嗎"), senderType: "ai", meta: { intent: "wheelchair" }
  });
  assert.equal(logged.length, 1);
  assert.equal(logged[0].sender_type, "ai");
  assert.equal(logged[0].direction, "out");
  assert.equal(logged[0].content, "可以喔，請告知輪椅類型");
});

test("quote flex reply is logged as flex with altText summary and order id", async () => {
  const { context, logged } = loggingContext();
  const order = {
    id: 123, pickup: "東港鎮海宮", destination: "潮州火車站", ride_time: "",
    passengers: 1, distance_km: 10, duration_min: 15, base_fare: 60,
    mileage_fare: 200, time_fare: 30, toll: 0, night_surcharge: 0,
    estimated_fare: 290
  };
  await context.replyMessages("token", [quoteFlex(order)], {
    event: event("試算車資"), orderId: order.id
  });
  assert.equal(logged.length, 1);
  assert.equal(logged[0].message_type, "flex");
  assert.equal(logged[0].content, quoteFlex(order).altText);
  assert.equal(logged[0].order_id, 123);
  assert.equal(logged[0].sender_type, "bot");
});

test("fare question and politeness words are stripped before place parsing", () => {
  for (const text of [
    "東港到左營高鐵多少錢", "東港到左營高鐵幾多錢", "東港到左營高鐵車資多少",
    "東港到左營高鐵費用", "東港到左營高鐵價格多少", "東港到左營高鐵價錢",
    "東港到左營高鐵收費怎麼算", "請問東港到左營高鐵多少錢",
    "你好，東港到左營高鐵多少錢，謝謝"
  ]) {
    const parsed = parseRideRequest(text);
    assert.equal(parsed.pickup, "東港", text);
    assert.equal(parsed.destination, "左營高鐵", text);
  }
  assert.equal(parseRideRequest("你好").pickup, "");
  assert.equal(stripRouteFareQuestion("多少錢"), "多少錢");
  assert.equal(stripRouteFareQuestion("西勢車站到多少錢餐廳"), "西勢車站到多少錢餐廳");
});
