import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";
import { parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, stripRouteFareQuestion, parseReservationText, formatTaipeiScheduleLabel } from "../src/parser.js";
import { shouldEscalateByRule } from "../src/ai.js";
import { quoteFlex } from "../src/messages.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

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
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    URLSearchParams,
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, stripRouteFareQuestion,
    parseReservationText, formatTaipeiScheduleLabel, parseRideFormSubmission, shouldEscalateByRule, isKnownSinglePickupLocation: () => false,
    isGeneralQuestionText: () => false, isReservationOnlyText: () => false,
    replyPendingGeneralMessage: async () => {}, replyEscalationByRule: async () => {},
    replyUnverifiedRideGuidance: async () => {},
    checkReservationTime: reservation => reservation?.scheduledAt
      ? { scheduledAt: reservation.scheduledAt, rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt), isReservation: true }
      : { error: "請問要預約什麼時間？" },
    rememberPendingRideTime() {}, getPendingRideTime: () => null, clearPendingRideTime() {},
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null }),
    replyPendingReservationTime: async () => {}, replyQuoteReservationTime: async () => {},
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    extractMapsLink: () => null,
    getPendingMapsPickup: () => null, getPendingRideFormReply: () => null, clearPendingRideFormReply() {}, clearPendingMapsPickup() {},
    listSettings: async () => ({}),
    reply: async (_token, text, options) => replies.push({ text, options }),
    replyMessages: async (_token, messages, options) => replies.push({ messages, options }),
    quoteFlex,
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    ...extra
  });
  for (const name of [
    "formatCustomerRideSummary", "isPriceQuestion", "isFareQuoteInlineRequest",
    "vehicleGuidanceText", "replyPendingVehicleChange", "replyPendingPriceQuestion"
  ]) loadFunction(context, name);
  return { context, replies };
}

test("vehicle surcharge rules: seven-seater 350, SUV 100, 5+ passengers 100, no stacking on seven-seater", () => {
  assert.equal(computeVehicleSurcharge({ vehicleType: "seven_seater" }).total, 350);
  assert.equal(computeVehicleSurcharge({ vehicleType: "suv" }).total, 100);
  assert.equal(computeVehicleSurcharge({ passengers: 5 }).total, 100);
  assert.equal(computeVehicleSurcharge({ passengers: 4 }).total, 0);
  // 七人座已含大車：6 人坐七人座只收 350，不另收五人 100
  const sevenSix = computeVehicleSurcharge({ vehicleType: "seven_seater", passengers: 6 });
  assert.equal(sevenSix.total, 350);
  assert.ok(formatSurchargeLines({ vehicleType: "seven_seater", passengers: 6 }, sevenSix)
    .some(line => line.includes("不另收")));
  // 休旅 + 五人以上各自成立，疊加 200
  assert.equal(computeVehicleSurcharge({ vehicleType: "suv", passengers: 6 }).total, 200);
  // 改車型以最新為準，不疊加舊加價；改回一般車移除
  let req = mergeVehicleRequirement(null, parseVehicleRequirement("七人座多少錢"));
  assert.equal(computeVehicleSurcharge(req).total, 350);
  req = mergeVehicleRequirement(req, parseVehicleRequirement("改休旅車"));
  assert.equal(computeVehicleSurcharge(req).total, 100);
  req = mergeVehicleRequirement(req, parseVehicleRequirement("改一般車就好"));
  assert.equal(computeVehicleSurcharge(req).total, 0);
  // 七人座不是人數
  assert.equal(parseVehicleRequirement("七人座多少錢").passengers, null);
  assert.equal(parseVehicleRequirement("五個人").passengers, 5);
  assert.equal(parseRideRequest("東港到小港機場七人座多少錢").destination, "小港機場");
  assert.equal(parseRideRequest("東港到小港機場七人座多少錢").passengers, null);
});

test("pending confirmation: asking seven-seater replies 950 and keeps state; switching back removes surcharge", async () => {
  const pending = {
    parsed: { pickup: "東港", destination: "小港機場", estimatedFare: 600 },
    createdAt: Date.now() - 60_000
  };
  let cleared = 0;
  const { context, replies } = baseContext({
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => pending,
    clearPendingRideConfirmation: () => { cleared += 1; },
    getPendingQuoteOrder: () => null,
    replyQuoteVehicleChange: async () => {},
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {},
    estimateRideFare: async () => null
  });
  loadFunction(context, "handleText");
  loadFunction(context, "continueVerifiedRoute");

  await context.handleText(event("七人座多少錢"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("基本車資：約 600 元"), replies[0].text);
  assert.ok(replies[0].text.includes("七人座加價：+350 元"), replies[0].text);
  assert.ok(replies[0].text.includes("更新後預估總價：約 950 元"), replies[0].text);
  assert.ok(replies[0].text.includes("要叫車請輸入\"1\""), replies[0].text);
  assert.equal(cleared, 0);
  assert.equal(pending.parsed.vehicleRequirement.vehicleType, "seven_seater");
  assert.ok(pending.parsed.rideDetails.includes("車型需求：七人座（加價 350 元）"));

  await context.handleText(event("改一般車"));
  assert.ok(replies[1].text.includes("更新後預估總價：約 600 元"), replies[1].text);
  assert.ok(!replies[1].text.includes("+350"), replies[1].text);
  assert.equal(pending.parsed.vehicleRequirement.vehicleType, null);

  await context.handleText(event("休旅車多少錢"));
  assert.ok(replies[2].text.includes("指定休旅車加價：+100 元"), replies[2].text);
  assert.ok(replies[2].text.includes("更新後預估總價：約 700 元"), replies[2].text);

  await context.handleText(event("改一般車，我們五個人"));
  assert.ok(replies[3].text.includes("五人以上加價（5人）：+100 元"), replies[3].text);
  assert.ok(replies[3].text.includes("更新後預估總價：約 700 元"), replies[3].text);
  assert.equal(pending.parsed.passengers, 5);
  assert.equal(cleared, 0);
});

test("quote card pending: seven-seater updates order to 950, confirm dispatch carries surcharge", async () => {
  const order = {
    id: 368, pickup: "東港", destination: "小港機場", ride_time: null,
    passengers: null, distance_km: 22.8, duration_min: 41,
    base_fare: 60, mileage_fare: 456, time_fare: 81, toll: 0,
    night_surcharge: 0, estimated_fare: 600, status: "awaiting_customer",
    ride_details: null
  };
  const pendingQuote = {
    orderId: 368, baseEstimatedFare: 600,
    requirement: { vehicleType: null, passengers: null }, createdAt: Date.now()
  };
  const updates = [];
  const dispatched = [];
  const { context, replies } = baseContext({
    getPendingQuoteOrder: () => pendingQuote,
    clearPendingQuoteOrder() {},
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {},
    getOrder: async () => ({ ...order }),
    updateOrder: async (id, values) => {
      updates.push(values);
      Object.assign(order, values);
      return { ...order };
    },
    pushOrderToDispatchGroup: async dispatchedOrder => {
      dispatched.push(dispatchedOrder);
      return true;
    },
    createAuditLog: async () => {},
    getRideSearchNotice: () => "searching",
    clearDispatchSearchPromptForOrder() {},
    logLinePushError() {}
  });
  loadFunction(context, "replyQuoteVehicleChange");
  loadFunction(context, "handlePostback");

  await context.replyQuoteVehicleChange(event("七人座多少錢"),
    parseVehicleRequirement("七人座多少錢"));
  assert.equal(updates.length, 1);
  assert.equal(updates[0].estimated_fare, 950);
  assert.ok(updates[0].ride_details.includes("車型需求：七人座（加價 350 元）"));
  const [textMessage, flexMessage] = replies[0].messages;
  assert.ok(textMessage.text.includes("更新後預估總價：約 950 元"), textMessage.text);
  const flexText = JSON.stringify(flexMessage);
  assert.ok(flexText.includes("車型加價"), flexText);
  assert.ok(flexText.includes("350 元"), flexText);
  assert.ok(flexText.includes("預估車資：約 950 元"), flexText);

  // 再問一次不重複加價（以基本車資 600 重算）
  await context.replyQuoteVehicleChange(event("七人座"),
    parseVehicleRequirement("七人座"));
  assert.equal(updates[1].estimated_fare, 950);

  await context.handlePostback({
    type: "postback", postback: { data: "action=confirm&id=368" },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
  });
  assert.equal(dispatched.length, 1, JSON.stringify(replies));
  assert.equal(dispatched[0].estimated_fare, 950);
  assert.ok(dispatched[0].ride_details.includes("七人座"));
});

test("no route vehicle question explains surcharge and guides to provide locations", async () => {
  let remembered = null;
  let fareIntent = false;
  const { context, replies } = baseContext({
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => null,
    getPendingQuoteOrder: () => null,
    replyQuoteVehicleChange: async () => {},
    rememberPendingVehicleRequirement: (_event, signal) => { remembered = signal; },
    rememberFareQuoteIntent: () => { fareIntent = true; }
  });
  loadFunction(context, "handleText");
  loadFunction(context, "continueVerifiedRoute");
  await context.handleText(event("七人座多少錢"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("七人座加價 350 元"), replies[0].text);
  assert.ok(replies[0].text.includes("上下車地點"), replies[0].text);
  assert.equal(remembered.vehicleType, "seven_seater");
  assert.equal(fareIntent, true);
});

test("maps pickup destination: strips 下/到 prefixes, price question is not a destination", async () => {
  const candidates = [];
  const confirmations = [];
  const pending = {
    verified: { query: "屏東縣東港鎮鎮海路", formattedAddress: "屏東縣東港鎮鎮海路",
      location: { latitude: 22.46, longitude: 120.45 } },
    label: "屏東縣東港鎮鎮海路",
    createdAt: Date.now()
  };
  const { context, replies } = baseContext({
    getPendingMapsPickup: () => pending,
    clearPendingMapsPickup() {},
    validateLocationWithAreaFallback: async candidate => {
      candidates.push(candidate);
      return { query: candidate, formattedAddress: candidate,
        location: { latitude: 22.46, longitude: 120.45 } };
    },
    upsertCustomerByLineId: async () => ({}),
    hasFareQuoteIntentToday: () => false,
    rememberFareQuoteIntent() {},
    createLineRideOrder: async () => {},
    estimateRideFare: async () => ({ estimatedFare: 200 }),
    rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
    attachVehicleRequirement: (_event, parsed) => parsed
  });
  loadFunction(context, "handleMapsPickupDestination");

  await context.handleMapsPickupDestination(event("下東港"), "下東港");
  assert.equal(candidates[0], "東港");

  await context.handleMapsPickupDestination(event("下東港鎮海宮"), "下東港鎮海宮");
  assert.equal(candidates[1], "東港鎮海宮");

  await context.handleMapsPickupDestination(event("到左營高鐵站"), "到左營高鐵站");
  assert.equal(candidates[2], "左營高鐵站");

  const repliesBefore = replies.length;
  await context.handleMapsPickupDestination(event("多少錢"), "多少錢");
  assert.equal(candidates.length, 3, "price question must not be validated as destination");
  assert.equal(replies.length, repliesBefore + 1);
  assert.ok(replies.at(-1).text.includes("請先提供下車地點"), replies.at(-1).text);
  assert.ok(replies.at(-1).text.includes("試算車資"), replies.at(-1).text);
});
