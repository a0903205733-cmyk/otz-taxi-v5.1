import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseRideRequest, parseRideFormSubmission, parseReservationText,
  formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup,
  extractSinglePickupCandidate, isRideRequestOnlyText
} from "../src/parser.js";
import { isKnownSinglePickupLocation } from "../src/locations.js";
import { sanitizeAiResult, shouldEscalateByRule } from "../src/ai.js";
import { AI_KNOWLEDGE } from "../src/ai-knowledge.js";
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
const event = text => ({
  type: "message", message: { type: "text", text },
  source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
});

function formContext() {
  const replies = [];
  const confirmations = [];
  let pendingForm = null;
  let pendingVehicle = null;
  let aiCalls = 0;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, parseRideFormSubmission, parseReservationText,
    formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup,
    extractSinglePickupCandidate, isRideRequestOnlyText, isKnownSinglePickupLocation,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    shouldEscalateByRule, sanitizeAiResult,
    extractMapsLink: () => null,
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => null,
    clearPendingRideConfirmation() {},
    getPendingQuoteOrder: () => null,
    rememberPendingVehicleRequirement: (_event, signal) => {
      pendingVehicle = mergeVehicleRequirement(pendingVehicle, signal);
    },
    getPendingVehicleRequirement: () => pendingVehicle,
    rememberFareQuoteIntent() {},
    vehicleGuidanceText: () => "車型引導",
    pendingMapsPickups: new Map(),
    pendingRideTimes: new Map(),
    locationDiagnosticsByEvent: new WeakMap(),
    RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
    getRideConfirmationKey: () => "user:test-user",
    getPendingRideFormReply: () => pendingForm,
    rememberPendingRideFormReply: (_event, allowLocationNotice = false) => {
      pendingForm = { allowLocationNotice, locationNoticeSent: false, createdAt: Date.now() };
    },
    clearPendingRideFormReply: () => { pendingForm = null; },
    validateLocation: async address => ({
      query: address, formattedAddress: `屏東縣東港鎮${address}`,
      location: { latitude: 22.46, longitude: 120.45 }
    }),
    validateLocationWithAreaFallback: async candidate => ({
      query: candidate, formattedAddress: `屏東縣東港鎮${candidate}`,
      location: { latitude: 22.46, longitude: 120.45 }
    }),
    validateRideLocations: async parsed => ({
      ...parsed,
      verifiedLocations: {
        pickup: parsed.verifiedLocations?.pickup || {
          query: parsed.pickup, formattedAddress: parsed.pickup,
          location: { latitude: 22.46, longitude: 120.45 }
        },
        destination: parsed.verifiedLocations?.destination || {
          query: parsed.destination, formattedAddress: parsed.destination,
          location: { latitude: 22.47, longitude: 120.46 }
        }
      }
    }),
    listSettings: async () => ({}),
    upsertCustomerByLineId: async () => ({}),
    hasFareQuoteIntentToday: () => false,
    attachRideTime: (_event, parsed) => {
      const remembered = context.getPendingRideTime();
      const scheduledAt = parsed.scheduledAt || remembered?.scheduledAt || null;
      if (remembered) context.clearPendingRideTime();
      return {
        ...parsed,
        rideTime: scheduledAt ? formatTaipeiScheduleLabel(scheduledAt) : parsed.rideTime || "",
        scheduledAt,
        isReservation: scheduledAt ? true : parsed.isReservation,
        rideTimeError: null
      };
    },
    attachVehicleRequirement: (_event, parsed, text) => {
      const requirement = mergeVehicleRequirement(
        pendingVehicle, parseVehicleRequirement(text));
      return { ...parsed, vehicleRequirement: requirement,
        passengers: requirement.passengers ?? parsed.passengers };
    },
    estimateRideFare: async () => ({ estimatedFare: 970, distanceKm: 38, durationMin: 45 }),
    rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
    replyPendingVehicleChange: async () => {},
    replyQuoteVehicleChange: async () => {},
    replyQuoteReservationTime: async () => {},
    replyPendingReservationTime: async () => {},
    replyPendingGeneralMessage: async () => {},
    replyEscalationByRule: async () => {},
    replyUnverifiedRideGuidance: async () => {},
    replyFareQuoteGuidance: async () => {},
    isDispatchTestCommand: () => false,
    getRecentRideDispatch: () => null,
    createLineRideOrder: async () => {},
    askAiCustomerService: async () => {
      aiCalls += 1;
      return { reply: "好的，已為您安排尋車，請稍候喔！", intent: "booking", escalate: false };
    },
    listRecentMessages: async () => [],
    startHumanHandoff: async () => {},
    getLineSourceKey: () => "user:test-user",
    reply: async (_token, text, options) => replies.push({ text, options })
  });
  for (const name of [
    "isPriceQuestion", "isGeneralQuestionText", "generalFaqReplyText",
    "isFareQuoteKeyword", "isFareQuoteInlineRequest", "isReservationOnlyText",
    "formatCustomerRideSummary", "getPendingMapsPickup", "clearPendingMapsPickup",
    "checkReservationTime", "rememberPendingRideTime", "getPendingRideTime",
    "clearPendingRideTime", "handleSingleAddressPickup",
    "handleReservationSingleLocation", "reservationLocationReminder",
    "completeReservationRoute", "handleReservationLocationSide",
    "handleReservationAwaitPickup", "handlePickupFormStep",
    "handleMapsPickupDestination", "classifyMutedText", "replyAiCustomerService",
    "handleText", "continueVerifiedRoute"
  ]) loadFunction(context, name);
  return { context, replies, confirmations, aiCalls: () => aiCalls };
}

test("single pickup candidate and ride-request-only parsing", () => {
  assert.equal(extractSinglePickupCandidate("潮州火車站").explicit, true);
  assert.equal(extractSinglePickupCandidate("東港碼頭").explicit, true);
  assert.equal(extractSinglePickupCandidate("東港").explicit, false);
  assert.equal(isKnownSinglePickupLocation("東港"), true);
  assert.equal(isKnownSinglePickupLocation("左營高鐵"), true);
  assert.equal(extractSinglePickupCandidate("不明地點").explicit, false);
  assert.equal(extractSinglePickupCandidate("不明地點", { formPending: true }).pickup, "不明地點");
  for (const text of ["我要叫車", "我想叫車", "幫我叫車喔", "請幫我叫車", "可以叫車嗎"]) {
    assert.equal(isRideRequestOnlyText(text), true, text);
  }
  assert.equal(isRideRequestOnlyText("我要叫車去東港"), false);
});

test("form reply single landmark becomes pickup and stepwise quotes", async () => {
  const { context, replies, confirmations } = formContext();
  await context.handleText(event("我想叫車"));
  assert.ok(replies[0].text.includes("上車地點（必填）"), replies[0].text);

  await context.handleText(event("潮州火車站"));
  assert.ok(replies[1].text.includes("收到上車地點：潮州火車站"), replies[1].text);
  assert.ok(replies[1].text.includes("下車地點"), replies[1].text);

  await context.handleText(event("東港碼頭"));
  assert.ok(replies[2].text.includes("立即出發"), replies[2].text);
  await context.handleText(event("立即"));
  assert.ok(replies[3].text.includes("幾個人"), replies[3].text);
  await context.handleText(event("2人"));
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].pickup, "潮州火車站");
  assert.equal(confirmations[0].destination, "東港碼頭");
  assert.ok(replies[4].text.includes("預估車資：約 970 元"), replies[4].text);
});

test("general single explicit landmark and township ask destination, not silence", async () => {
  for (const place of ["東港碼頭", "東港", "左營高鐵"]) {
    const { context, replies } = formContext();
    await context.handleText(event(place));
    assert.equal(replies.length, 1, place);
    assert.ok(replies[0].text.includes(`收到上車地點：${place}`), replies[0].text);
    assert.ok(replies[0].text.includes("下車地點"), replies[0].text);
  }
});

test("ride request only replies form template without AI", async () => {
  for (const text of ["我要叫車", "幫我叫車喔", "請幫我叫車"]) {
    const { context, replies, aiCalls } = formContext();
    await context.handleText(event(text));
    assert.equal(aiCalls(), 0, text);
    assert.ok(replies[0].text.includes("上車地點（必填）"), replies[0].text);
  }
});

test("AI dispatch completion claims are rewritten; knowledge forbids them", () => {
  for (const reply of [
    "好的，已為您安排尋車，請稍候喔！",
    "已派車了，司機馬上到",
    "司機已出發，請在路邊等",
    "車輛抵達囉",
    "正在為您尋車"
  ]) {
    const result = sanitizeAiResult(
      { reply, intent: "booking", escalate: false }, "我要叫車");
    assert.ok(result.reply.includes("上車和下車地點"), reply);
    assert.doesNotMatch(result.reply, /已為您安排尋車|已派車|司機已出發|車輛抵達|正在為您尋車/u);
  }
  assert.match(AI_KNOWLEDGE, /絕不可宣稱「已安排尋車」/u);
  assert.doesNotMatch(AI_KNOWLEDGE, /好的稍等，馬上幫您尋車/u);
});

test("muted classification keeps single landmark, reservation location and ride request as ride", () => {
  const { context } = formContext();
  assert.equal(context.classifyMutedText(event("x"), "潮州火車站"), "ride");
  assert.equal(context.classifyMutedText(event("x"), "明天早上4:30\n左營高鐵"), "ride");
  assert.equal(context.classifyMutedText(event("x"), "我要叫車"), "ride");
});

test("reservation time plus single location clarifies side then quotes with time", async () => {
  const { context, replies, confirmations } = formContext();
  await context.handleText(event("我想預約"));
  assert.ok(replies[0].text.includes("預約什麼時間"), replies[0].text);

  await context.handleText(event("明天早上4:30\n左營高鐵"));
  const label = formatTaipeiScheduleLabel(
    parseReservationText("明天早上4:30").scheduledAt);
  assert.ok(replies[1].text.includes(`已記下預約時間：${label}`), replies[1].text);
  assert.ok(replies[1].text.includes("「左營高鐵」是上車還是下車地點"), replies[1].text);
  assert.ok(replies[1].text.includes("補另一邊地點"), replies[1].text);
  assert.equal(confirmations.length, 0);

  await context.handleText(event("下車：東港碼頭"));
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].pickup, "左營高鐵");
  assert.equal(confirmations[0].destination, "東港碼頭");
  assert.ok(confirmations[0].scheduledAt);
  assert.ok(replies[2].text.includes(label), replies[2].text);
  assert.ok(replies[2].text.includes("上車地點:左營高鐵"), replies[2].text);
  assert.ok(replies[2].text.includes("下車地點:東港碼頭"), replies[2].text);
  assert.ok(replies[2].text.includes("預估車資：約 970 元"), replies[2].text);
});

test("reservation single location complements in either direction", async () => {
  {
    const { context, replies, confirmations } = formContext();
    await context.handleText(event("明天早上4:30\n左營高鐵"));
    await context.handleText(event("上車：東港碼頭"));
    assert.equal(confirmations[0].pickup, "東港碼頭");
    assert.equal(confirmations[0].destination, "左營高鐵");
    assert.ok(replies[1].text.includes("預估車資"), replies[1].text);
  }
  {
    const { context, replies, confirmations } = formContext();
    await context.handleText(event("明天早上4:30\n左營高鐵"));
    await context.handleText(event("下車"));
    assert.ok(replies[1].text.includes("是下車地點"), replies[1].text);
    assert.ok(replies[1].text.includes("上車地點"), replies[1].text);
    await context.handleText(event("東港碼頭"));
    assert.equal(confirmations[0].pickup, "東港碼頭");
    assert.equal(confirmations[0].destination, "左營高鐵");
  }
  {
    const { context, replies, confirmations } = formContext();
    await context.handleText(event("明天早上4:30\n左營高鐵"));
    await context.handleText(event("上車"));
    assert.ok(replies[1].text.includes("是上車地點"), replies[1].text);
    await context.handleText(event("東港碼頭"));
    assert.equal(confirmations[0].pickup, "左營高鐵");
    assert.equal(confirmations[0].destination, "東港碼頭");
  }
  {
    const { context, replies, confirmations } = formContext();
    await context.handleText(event("明天早上4:30\n左營高鐵"));
    await context.handleText(event("東港碼頭"));
    assert.equal(confirmations.length, 0);
    assert.ok(replies[1].text.includes("確認方向"), replies[1].text);
    await context.handleText(event("下車：東港碼頭"));
    assert.equal(confirmations[0].pickup, "左營高鐵");
    assert.equal(confirmations[0].destination, "東港碼頭");
  }
});
