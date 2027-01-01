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
import { extractMapsLink } from "../src/maps-link.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const knowledge = readFileSync(new URL("../src/ai-knowledge.js", import.meta.url), "utf8");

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
  const sent = [];
  const calls = { handoffs: [], confirmations: [], cleared: 0, orders: [], muted: [] };
  let pending = extra.pending || null;
  let currentEvent = null;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, URLSearchParams,
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, parseReservationText,
    formatTaipeiScheduleLabel, stripRouteFareQuestion, shouldEscalateByRule, isKnownSinglePickupLocation: () => false,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    extractMapsLink,
    pendingRideTimes: new Map(),
    locationDiagnosticsByEvent: new WeakMap(),
    humanHandoffTimers: new Map(),
    humanHandoffUnanswered: new Map(),
    handoffNoteEvents: new WeakSet(),
    HUMAN_HANDOFF_AUTO_RESUME_MS: 60_000,
    lineEventContext: { getStore: () => currentEvent },
    normalizeLineText: text => text,
    getReplyLineAccounts: () => [{
      name: "main",
      client: { replyMessage: async data => sent.push(data) }
    }],
    getLinePushErrorDetails: error => ({ message: error.message }),
    logOutgoingMessages: async () => {},
    setLineSourceMuted: async (sourceKey, muted) => calls.muted.push({ sourceKey, muted }),
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => pending,
    clearPendingRideConfirmation: () => { calls.cleared += 1; pending = null; },
    replyPendingVehicleChange: async () => {},
    getPendingQuoteOrder: () => null,
    clearPendingQuoteOrder() {},
    replyQuoteReservationTime: async () => {},
    replyQuoteVehicleChange: async () => {},
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {},
    vehicleGuidanceText: () => "七人座加價 350 元，請提供上下車地點。",
    getPendingMapsPickup: () => extra.mapsPickup || null,
    handleMapsPickupDestination: async ev => context.reply(ev.replyToken,
      "偵測到叫車地址：\n預估車資：約 600 元\n要叫車請輸入\"1\"", { event: ev }),
    handleMapsLinkText: async ev => context.reply(ev.replyToken,
      "收到上車地點：屏東縣東港鎮\n請問要到哪裡？", { event: ev }),
    isDispatchTestCommand: () => false,
    getPendingRideFormReply: () => null, clearPendingMapsPickup() {},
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
    createLineRideOrder: async (ev, parsed, isFareQuote) => {
      calls.orders.push({ parsed, isFareQuote });
      return context.reply(ev.replyToken,
        isFareQuote ? "預估車資：約 970 元" : "叫車已確認", { event: ev });
    },
    startHumanHandoff: async (sourceKey, reason) => calls.handoffs.push({ sourceKey, reason }),
    askAiCustomerService: async () => null,
    listRecentMessages: async () => [],
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    getOrder: async id => ({
      id, status: "awaiting_customer", pickup: "東港", destination: "左營高鐵",
      scheduled_at: null, is_reservation: false, ride_details: ""
    }),
    updateOrder: async (id, values) => ({ id, ...values, pickup: "東港", destination: "左營高鐵" }),
    createAuditLog: async () => {},
    pushOrderToDispatchGroup: async () => true,
    clearDispatchSearchPromptForOrder() {},
    getRideSearchNotice: () => "已進入尋車",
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
    "noteFareQuoteFailure", "resetFareQuoteFailures", "handleText", "continueVerifiedRoute",
    "classifyMutedText", "handleMutedText", "reply", "replyMessages",
    "startHumanHandoff", "stopHumanHandoff", "handlePostback"
  ]) loadFunction(context, name);
  context.fareQuoteFailureCounts = new Map();
  context.getDailyFareQuoteIntentKey = () => "test-key";
  const texts = () => sent.flatMap(data =>
    data.messages.filter(m => m.type === "text").map(m => m.text));
  const muted = async text => {
    currentEvent = event(text);
    await context.handleMutedText(currentEvent);
  };
  return { context, sent, texts, calls, muted, getPending: () => pending,
    setCurrentEvent: ev => { currentEvent = ev; } };
}

const pendingRide = () => ({
  parsed: { pickup: "東港鎮海宮", destination: "左營高鐵", estimatedFare: 970 },
  createdAt: Date.now() - 60_000
});

// v5.8.0：真人接手期間完全靜音，取代 v5.4.12 主題式靜音放行。
test("muted: ride form, maps link, quote, vehicle, reservation all silent", async () => {
  const { texts, calls, muted } = baseContext();
  await muted("上車 葉巡府\n下車 東港鎮魚鮮生");
  await muted("https://maps.app.goo.gl/abc123 這裡上車");
  await muted("東港到左營高鐵多少錢");
  await muted("七人座多少錢");
  await muted("想預約明天早上4:30");
  assert.equal(texts().length, 0);
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.orders.length, 0);
});

test("muted: pending confirmation 1/2 held silent for human", async () => {
  const { texts, calls, muted } = baseContext({ pending: pendingRide() });
  await muted("1");
  await muted("2");
  assert.equal(calls.orders.length, 0);
  assert.equal(texts().length, 0);
});

test("muted: FAQ silent; general state still answers Zuoying HSR point", async () => {
  const { context, texts, muted } = baseContext();
  await muted("車隊是24小時的嗎");
  await muted("左營高鐵哪裡上車");
  assert.equal(texts().length, 0);
  assert.match(context.generalFaqReplyText("請問左營高鐵哪裡集合"), /高鐵四樓/);
  assert.match(context.generalFaqReplyText("高鐵站哪裡等"), /高鐵四樓/);
  assert.ok(knowledge.includes("高鐵四樓"), "ai-knowledge 應寫入高鐵四樓集合點");
});

test("muted: chitchat and progress questions never get reminder", async () => {
  const { context, texts, muted } = baseContext();
  for (const text of ["在嗎", "好喔", "嗯嗯", "謝謝", "到底15還是25", "有嗎", "還要多久"]) {
    await muted(text);
  }
  assert.equal(texts().length, 0, "接手期間絕不回已通知真人客服提醒");
  await context.startHumanHandoff("user:test-user", "rule-escalate");
  await muted("在嗎");
  await muted("好喔");
  assert.equal(texts().length, 0);
  await context.stopHumanHandoff("user:test-user");
  assert.equal(context.humanHandoffUnanswered.size, 0);
});

test("muted: round-trip topic stays with human, no quote given", async () => {
  const { texts, calls, muted } = baseContext();
  await muted("東港鎮內來回是300嗎");
  await muted("來回可以便宜一點嗎");
  assert.equal(texts().length, 0);
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.orders.length, 0);
});

test("muted: postback routing held silent in source", async () => {
  assert.match(source, /真人接手\/轉真人\/手動聊天期間機器人完全靜音/u);
  assert.doesNotMatch(source, /已通知真人客服，請稍等喔/u);
});

test("handoff auto-resume clears unanswered state", async () => {
  const { context, calls } = baseContext();
  context.HUMAN_HANDOFF_AUTO_RESUME_MS = 10;
  await context.startHumanHandoff("user:test-user", "keyword");
  context.humanHandoffUnanswered.get("user:test-user").count = 2;
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(context.humanHandoffUnanswered.size, 0);
  assert.deepEqual(calls.muted, [
    { sourceKey: "user:test-user", muted: true },
    { sourceKey: "user:test-user", muted: false }
  ]);
});
