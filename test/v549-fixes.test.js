import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, parseReservationText, formatTaipeiScheduleLabel, classifyRideSchedule
} from "../src/parser.js";
import { shouldEscalateByRule } from "../src/ai.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";
import {
  calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip
} from "../src/fare.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
// 固定「現在」：2026-12-20（週日）台北時間 19:17。
const NOW = new Date("2026-12-20T11:17:00Z");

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
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, parseReservationText, formatTaipeiScheduleLabel, classifyRideSchedule,
    shouldEscalateByRule, isKnownSinglePickupLocation: () => false,
    isGeneralQuestionText: () => false,
    replyPendingGeneralMessage: async () => {}, replyEscalationByRule: async () => {},
    replyUnverifiedRideGuidance: async () => {},
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip,
    pendingRideTimes: new Map(),
    extractMapsLink: () => null,
    getPendingMapsPickup: () => null, getPendingRideFormReply: () => null, clearPendingRideFormReply() {}, clearPendingMapsPickup() {},
    listSettings: async () => ({}),
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    reply: async (_token, text, options) => replies.push({ text, options }),
    replyMessages: async (_token, messages, options) => replies.push({ messages, options }),
    ...extra
  });
  for (const name of [
    "formatCustomerRideSummary", "isPriceQuestion", "checkReservationTime",
    "rememberPendingRideTime", "getPendingRideTime", "clearPendingRideTime",
    "attachRideTime", "replyPendingReservationTime", "getRideConfirmationKey", "isReservationOnlyText",
    "getLineSourceKey"
  ]) loadFunction(context, name);
  return { context, replies };
}

test("reservation parsing uses Asia/Taipei relative dates and period words", () => {
  const cases = [
    ["想預約明天早上4:30", "2026-12-20T20:30:00.000Z", "12月21日（週一）04:30"],
    ["今天晚上8點", "2026-12-20T12:00:00.000Z", "12月20日（週日）20:00"],
    ["後天下午3點半", "2026-12-22T07:30:00.000Z", "12月22日（週二）15:30"],
    ["下週一早上9點", "2026-12-21T01:00:00.000Z", "12月21日（週一）09:00"],
    ["下週三16:30", "2026-12-23T08:30:00.000Z", "12月23日（週三）16:30"],
    ["明天凌晨12點半", "2026-12-20T16:30:00.000Z", "12月21日（週一）00:30"],
    ["明天半夜2點", "2026-12-20T18:00:00.000Z", "12月21日（週一）02:00"],
    ["明早四點半", "2026-12-20T20:30:00.000Z", "12月21日（週一）04:30"]
  ];
  for (const [text, iso, label] of cases) {
    const parsed = parseReservationText(text, NOW);
    assert.equal(parsed.scheduledAt, iso, text);
    assert.equal(formatTaipeiScheduleLabel(parsed.scheduledAt), label, text);
  }
  assert.deepEqual(parseReservationText("想預約", NOW),
    { rideTime: "", scheduledAt: null, intent: true });
  assert.equal(parseReservationText("東港到左營高鐵", NOW), null);
  // 路線同句帶預約時間：地點不被「想預約」污染。
  const route = parseRideRequest("想預約明天早上4:30 東港到左營高鐵");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
  assert.equal(route.rideTime, "明天早上4:30");
});

test("summary always lists date/time, pickup, destination and fare", () => {
  const { context } = baseContext();
  const reservation = context.formatCustomerRideSummary({
    pickup: "屏東縣屏東市長春里林森路1巷14號", destination: "屏東火車站",
    estimatedFare: 130, scheduledAt: "2026-12-20T20:30:00.000Z", isReservation: true
  });
  assert.ok(reservation.includes("預約時間:12月21日（週一）04:30"), reservation);
  assert.ok(reservation.includes("上車地點:屏東縣屏東市長春里林森路1巷14號"), reservation);
  assert.ok(reservation.includes("下車地點:屏東火車站"), reservation);
  assert.ok(reservation.includes("預估車資：約 130 元"), reservation);

  const immediate = context.formatCustomerRideSummary({
    pickup: "東港", destination: "小港機場", estimatedFare: 600
  });
  assert.ok(/立即出發（\d+月\d+日（週.）\d{2}:\d{2}）/u.test(immediate), immediate);
  assert.ok(immediate.includes("上車地點:東港"), immediate);
  assert.ok(immediate.includes("下車地點:小港機場"), immediate);
});

test("pending confirmation: reservation time replies summary and keeps state; change and past time handled", async () => {
  const pending = {
    parsed: {
      pickup: "屏東縣屏東市長春里林森路1巷14號", destination: "屏東火車站",
      estimatedFare: 130, rideDetails: "上車地點由 Google Maps 連結提供"
    },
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

  await context.handleText(event("想預約明天早上4:30"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("已記下預約時間："), replies[0].text);
  assert.ok(/預約時間:\d+月\d+日（週.）04:30/u.test(replies[0].text), replies[0].text);
  assert.ok(replies[0].text.includes("上車地點:屏東縣屏東市長春里林森路1巷14號"), replies[0].text);
  assert.ok(replies[0].text.includes("下車地點:屏東火車站"), replies[0].text);
  assert.ok(replies[0].text.includes("預估車資：約 130 元"), replies[0].text);
  assert.ok(replies[0].text.includes("預約不保證有車"), replies[0].text);
  assert.ok(replies[0].text.includes("確認請輸入\"1\""), replies[0].text);
  assert.equal(cleared, 0);
  assert.ok(pending.parsed.scheduledAt);
  assert.equal(pending.parsed.isReservation, true);

  // 改時間：以最新為準。
  const firstScheduledAt = pending.parsed.scheduledAt;
  await context.handleText(event("改後天下午3點半"));
  assert.ok(replies[1].text.includes("15:30"), replies[1].text);
  assert.notEqual(pending.parsed.scheduledAt, firstScheduledAt);
  assert.equal(cleared, 0);

  // 過去時間：禮貌請確認、不覆蓋已記下的時間、不沉默。
  const keptScheduledAt = pending.parsed.scheduledAt;
  await context.handleText(event("2020年1月1日早上9點"));
  assert.ok(replies[2].text.includes("已經過了"), replies[2].text);
  assert.equal(pending.parsed.scheduledAt, keptScheduledAt);
  assert.equal(cleared, 0);

  // 只說預約沒給時間：問時間。
  await context.handleText(event("想預約"));
  assert.ok(replies[3].text.includes("請問要預約什麼時間"), replies[3].text);
  assert.equal(cleared, 0);
});

test("standalone reservation time is remembered and attached to later route", async () => {
  const { context, replies } = baseContext({
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => null,
    clearPendingRideConfirmation() {},
    getPendingQuoteOrder: () => null,
    replyQuoteVehicleChange: async () => {},
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {}
  });
  loadFunction(context, "handleText");
  loadFunction(context, "continueVerifiedRoute");

  await context.handleText(event("想預約明天早上4:30"));
  assert.equal(replies.length, 1);
  assert.ok(replies[0].text.includes("已記下預約時間："), replies[0].text);
  assert.ok(replies[0].text.includes("請傳上下車地點"), replies[0].text);
  assert.ok(replies[0].text.includes("預約不保證有車"), replies[0].text);

  const attached = context.attachRideTime(event("東港到左營高鐵"),
    { pickup: "東港", destination: "左營高鐵", rideTime: "" }, "東港到左營高鐵");
  assert.ok(attached.scheduledAt);
  assert.ok(/（週.）04:30$/u.test(attached.rideTime), attached.rideTime);
  assert.equal(attached.isReservation, true);
  // 記下的時間用過即清，不套到下一趟。
  const again = context.attachRideTime(event("東港到潮州"),
    { pickup: "東港", destination: "潮州", rideTime: "" }, "東港到潮州");
  assert.equal(again.scheduledAt, null);
});

test("confirm creates order with ride_time, scheduled_at and reservation dispatch", async () => {
  const orders = [];
  const dispatched = [];
  const scheduledAt = parseReservationText("明天早上4:30", new Date()).scheduledAt;
  const { context, replies } = baseContext({
    isIntakeGroup: () => false,
    getVerifiedRideInput: async parsed => parsed,
    getRouteBetweenLocations: async () => ({
      distanceKm: 3, durationMin: 8,
      originLocation: { latitude: 22.67, longitude: 120.49 },
      destinationLocation: { latitude: 22.66, longitude: 120.48 }
    }),
    getRoute: async () => { throw new Error("coordinates expected"); },
    resolveVehicleRequirement: (_event, parsed) =>
      mergeVehicleRequirement(parsed?.vehicleRequirement || null, null),
    createOrder: async order => { orders.push(order); return { ...order, id: 369 }; },
    clearFareQuoteIntent() {},
    pushOrderToDispatchGroup: async order => { dispatched.push(order); return true; },
    rememberRecentRideDispatch() {},
    getRideSearchNotice: () => "searching",
    logLinePushError() {},
    replyFareQuoteGuidance: async () => {},
    replyLocationClarificationOnce: async () => {}
  });
  loadFunction(context, "createLineRideOrder");
  loadFunction(context, "dispatchFleetHeader");
  loadFunction(context, "dispatchSettings");
  loadFunction(context, "dispatchRateLine");
  loadFunction(context, "compactDispatchDetails","compactDispatchDetails");
  loadFunction(context, "formatDispatchOrderText");
  loadFunction(context, "formatRideRequestTemplate");
  context.formatIntakeDispatch = () => null;
  context.normalizeLineText = text => text;

  await context.createLineRideOrder(event("1"), {
    pickup: "屏東縣屏東市長春里林森路1巷14號", destination: "屏東火車站",
    passengers: null, rideTime: formatTaipeiScheduleLabel(scheduledAt),
    scheduledAt, isReservation: true,
    verifiedLocations: {
      pickup: { location: { latitude: 22.67, longitude: 120.49 } },
      destination: { location: { latitude: 22.66, longitude: 120.48 } }
    }
  }, false, {});

  assert.equal(orders.length, 1);
  assert.equal(orders[0].scheduled_at, scheduledAt);
  assert.equal(orders[0].is_reservation, true);
  assert.equal(orders[0].ride_time, formatTaipeiScheduleLabel(scheduledAt));
  assert.ok(/（週.）04:30$/u.test(orders[0].ride_time), orders[0].ride_time);
  assert.equal(dispatched.length, 1);
  const dispatchText = context.formatDispatchOrderText(dispatched[0]);
  assert.ok(dispatchText.includes(`預約:${orders[0].ride_time}`), dispatchText);
  assert.ok(replies[0].text.includes("✅ 已建立叫車單"), replies[0].text);
  assert.ok(replies[0].text.includes(`預約時間:${orders[0].ride_time}`), replies[0].text);
  assert.ok(replies[0].text.includes("上車地點:屏東縣屏東市長春里林森路1巷14號"), replies[0].text);
  assert.ok(replies[0].text.includes("下車地點:屏東火車站"), replies[0].text);
  assert.ok(replies[0].text.includes("預約不保證有車"), replies[0].text);
  assert.ok(!replies[0].text.includes("已開始尋車"), replies[0].text);
});

test("past reservation time is rejected by check with polite prompt", () => {
  const { context } = baseContext();
  const past = parseReservationText("今天早上4:30", NOW);
  const checked = context.checkReservationTime(past, NOW);
  assert.ok(checked.error.includes("已經過了"), checked.error);
  assert.ok(checked.error.includes("12月20日（週日）04:30"), checked.error);
  const noTime = context.checkReservationTime({ rideTime: "", scheduledAt: null }, NOW);
  assert.ok(noTime.error.includes("請問要預約什麼時間"), noTime.error);
});
