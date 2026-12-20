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
    "noteFareQuoteFailure", "resetFareQuoteFailures", "handleText",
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

test("muted: labeled form quotes directly with human tail note", async () => {
  const { texts, calls, muted } = baseContext();
  await muted("上車 葉巡府\n下車 東港鎮魚鮮生");
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].includes("上車地點:葉巡府"), texts()[0]);
  assert.ok(texts()[0].includes("預估車資：約 150 元"), texts()[0]);
  assert.ok(texts()[0].includes("真人客服也會一併確認"), texts()[0]);
  assert.equal(calls.confirmations.length, 1);
});

test("muted: maps link, route quote, vehicle and reservation all handled", async () => {
  const { texts, calls, muted } = baseContext();
  await muted("https://maps.app.goo.gl/abc123 這裡上車");
  assert.ok(texts()[0].includes("收到上車地點"), texts()[0]);
  assert.ok(texts()[0].includes("真人客服也會一併確認"), texts()[0]);

  await muted("東港到左營高鐵多少錢");
  assert.ok(texts()[1].includes("預估車資：約 970 元"), texts()[1]);
  assert.ok(texts()[1].includes("真人客服也會一併確認"), texts()[1]);
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].isFareQuote, true);

  await muted("七人座多少錢");
  assert.ok(texts()[2].includes("七人座加價 350"), texts()[2]);
  assert.ok(texts()[2].includes("真人客服也會一併確認"), texts()[2]);

  await muted("想預約明天早上4:30");
  assert.ok(/已記下預約時間：\d+月\d+日（週.）04:30/u.test(texts()[3]), texts()[3]);
  assert.ok(texts()[3].includes("真人客服也會一併確認"), texts()[3]);
});

test("muted: pending confirmation 1/2 still processed", async () => {
  const { texts, calls, muted } = baseContext({ pending: pendingRide() });
  await muted("1");
  assert.equal(calls.orders.length, 1);
  assert.ok(texts()[0].includes("叫車已確認"), texts()[0]);
  assert.ok(texts()[0].includes("真人客服也會一併確認"), texts()[0]);
});

test("muted: FAQ answered, including Zuoying HSR fourth-floor meeting point", async () => {
  const { context, texts, muted } = baseContext();
  await muted("車隊是24小時的嗎");
  assert.ok(texts()[0].includes("24 小時服務"), texts()[0]);
  assert.ok(texts()[0].includes("真人客服也會一併確認"), texts()[0]);

  await muted("左營高鐵哪裡上車");
  assert.ok(texts()[1].includes("高鐵四樓集合上車"), texts()[1]);
  assert.ok(texts()[1].includes("真人客服也會一併確認"), texts()[1]);

  // 一般狀態（非靜音）同樣回答高鐵四樓；知識庫同步寫入。
  assert.match(context.generalFaqReplyText("請問左營高鐵哪裡集合"), /高鐵四樓/);
  assert.match(context.generalFaqReplyText("高鐵站哪裡等"), /高鐵四樓/);
  assert.ok(knowledge.includes("高鐵四樓"), "ai-knowledge 應寫入高鐵四樓集合點");
});

test("muted: chitchat held for human, reminder once per handoff period", async () => {
  const { context, texts, muted } = baseContext();
  await muted("在嗎");
  assert.equal(texts().length, 0);
  await muted("好喔");
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].includes("已通知真人客服，請稍等"), texts()[0]);
  await muted("嗯嗯");
  await muted("謝謝");
  assert.equal(texts().length, 1, "同一靜音期提醒只回一次");

  // 機器人有回覆後連續計數重置，但提醒仍只回一次。
  await muted("車隊是24小時的嗎");
  assert.equal(texts().length, 2);
  await muted("在嗎");
  await muted("好喔");
  assert.equal(texts().length, 2, "同一靜音期不再提醒");

  // 新的 handoff 期間重置，連續兩則未回應會再提醒。
  await context.startHumanHandoff("user:test-user", "rule-escalate");
  await muted("在嗎");
  await muted("好喔");
  assert.equal(texts().length, 3);
  assert.ok(texts()[2].includes("已通知真人客服"), texts()[2]);
  await context.stopHumanHandoff("user:test-user");
  assert.equal(context.humanHandoffUnanswered.size, 0);
});

test("muted: round-trip topic stays with human, no quote given", async () => {
  const { texts, calls, muted } = baseContext();
  await muted("東港鎮內來回是300嗎");
  assert.equal(texts().length, 0);
  await muted("來回可以便宜一點嗎");
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].includes("已通知真人客服"), texts()[0]);
  assert.ok(!texts()[0].includes("300"), texts()[0]);
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.orders.length, 0);
});

test("muted: quote-card postback confirm still works with tail note", async () => {
  const { context, texts, setCurrentEvent } = baseContext();
  // 靜音期間 postback 路由放行（原始碼斷言）且回覆帶尾註。
  assert.match(source, /if \(event\.type === "postback"\) \{\s*\n\s*handoffNoteEvents\.add\(event\);/u);
  const postbackEvent = {
    type: "postback", postback: { data: "action=confirm&id=123" },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
  };
  context.handoffNoteEvents.add(postbackEvent);
  setCurrentEvent(postbackEvent); // 模擬 lineEventContext ALS
  await context.handlePostback(postbackEvent);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].includes("叫車已確認"), texts()[0]);
  assert.ok(texts()[0].includes("真人客服也會一併確認"), texts()[0]);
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
