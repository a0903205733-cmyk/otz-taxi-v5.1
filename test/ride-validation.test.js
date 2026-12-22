import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, classifyRideSchedule, stripRouteFareQuestion, stripAddressPostalCode, parseReservationText, formatTaipeiScheduleLabel } from "../src/parser.js";
import { validateRideLocations, validateLocation, validateCoordinates, validateLocationWithAreaFallback, isKnownSinglePickupLocation } from "../src/locations.js";
import { extractMapsLink, resolveMapsLink } from "../src/maps-link.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";
import { isIntakeGroup, parseIntakeMention, formatIntakeDispatch, extractIntakeText, assessIntakeConfidence, isIntakeFollowUpText } from "../src/group-intake.js";
import { getRoute, getRouteBetweenLocations } from "../src/maps.js";
import { shouldEscalateByRule } from "../src/ai.js";
import { calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip } from "../src/fare.js";
import { ADDRESS, TEMPLE, geocodeResult, placeResult, mapsFetch, transportPlaces } from "./fixtures/locations.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunctions(context, names) {
  for (const name of names) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const next = source.slice(start + 1).search(/^(?:async )?function |^app\./m);
    vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
}

test("unified OTZ sends and replies only through main even with legacy tokens configured", () => {
  const mainClient = {};
  const env = { LINE_CHANNEL_ACCESS_TOKEN: "main-token", LINE_CHANNEL_SECRET: "main-secret",
    LINE_DISPATCH_TOKENS: "a1,a2,a3,a4", LINE_CHANNEL_SECRETS: "a1-secret,a2-secret" };
  const context = vm.createContext({ process: { env }, line: mainClient });
  loadFunctions(context, ["getDispatchLineAccounts", "getReplyLineAccounts", "getLineChannelSecrets"]);
  for (const accounts of [context.getDispatchLineAccounts(), context.getReplyLineAccounts()]) {
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].name, "OTZ");
    assert.equal(accounts[0].client, mainClient);
  }
  assert.equal(context.getLineChannelSecrets().join(","), "main-secret");
  env.LINE_CHANNEL_ACCESS_TOKEN = "";
  assert.equal(context.getDispatchLineAccounts().length, 0);
});

test("OTZ routing separates intake, reports and cancellations and ignores A1 webhooks", async t => {
  const { context, calls } = harness(t);
  loadFunctions(context, ["isDispatchBotTagged", "normalizeMainBotMention", "isOnlyDispatchBotMention", "isDispatchArrivalText"]);
  const reports = [], cancellations = [];
  context.handleDispatchBotTagged = async event => reports.push(event);
  context.cancelIntakeRide = async (_, command) => cancellations.push(command);
  context.BOT_RESUME_KEYWORDS = new Set();
  context.HUMAN_HANDOFF_KEYWORDS = new Set();
  context.isRideDetectionDisabledSource = () => true;
  await context.handleLineEvent(intakeEvent());
  assert.equal(calls.orders.length, 1);
  await context.handleLineEvent(intakeEvent("@OTZ 訂單：01-00123\n9820/白/15"));
  await context.handleLineEvent(intakeEvent("@OTZ 取消 01-00123"));
  assert.equal(reports.length, 1);
  assert.equal(cancellations.length, 1);
  assert.equal(calls.orders.length, 1);
  const dispatch = intakeEvent("@OTZ車隊\n抵達\n訂單：OTZ-000123");
  dispatch.source.groupId = "test-group";
  dispatch.message.mention.mentionees[0].length = 6;
  await context.handleLineEvent(dispatch);
  assert.equal(reports.length, 2);
  assert.equal(context.isDispatchArrivalText(context.normalizeMainBotMention(dispatch, dispatch.message.text)), true);
  dispatch.message.text = "@OTZ車隊";
  assert.equal(context.isOnlyDispatchBotMention(context.normalizeMainBotMention(dispatch, dispatch.message.text)), true);
  await context.handleLineEvent(dispatch);
  assert.equal(reports.length, 3);
  dispatch.destination = "a1";
  await context.handleLineEvent(dispatch);
  assert.equal(reports.length, 3);
  dispatch.destination = "main-bot";
  dispatch.message.text = "@A1 訂單：OTZ-000123\n9820/白/15";
  dispatch.message.mention.mentionees[0].userId = "a1";
  await context.handleLineEvent(dispatch);
  delete dispatch.message.mention;
  dispatch.message.text = "@OTZ 訂單：OTZ-000123\n抵達";
  await context.handleLineEvent(dispatch);
  assert.equal(reports.length, 3);
  assert.equal(calls.orders.length, 1);
});

test("postal cleanup preserves house numbers and cleans the reported malformed input", () => {
  const pickup = "屏東縣崁頂鄉園寮村南州路1-2號";
  const destination = "屏東縣屏東市建民路104-3號";
  for (const value of [pickup + "924號", "924" + pickup, "924001 " + pickup, pickup + " 郵遞區號：924"]) {
    assert.equal(stripAddressPostalCode(value), pickup);
  }
  for (const value of [destination, "屏東縣崁頂鄉南州路924號", "屏東縣屏東市建民路104-3號2樓", pickup + "925號"]) {
    assert.equal(stripAddressPostalCode(value), value);
  }
  const parsed = parseRideRequest(`${pickup}924號\n${destination}`);
  assert.equal(parsed.pickup, pickup);
  assert.equal(parsed.destination, destination);
  const intake = parseIntakeMention(intakeEvent(`@OTZ 上車地點：${pickup}924號\n下車地點：${destination}`), "main-bot");
  assert.equal(intake.pickup, pickup);
  assert.equal(intake.destination, destination);
});

test("intake dispatch uses 01 numbers and omits missing destinations", () => {
  const order = { id: 123, pickup: TEMPLE, destination: "尚未提供", ride_details: "百回+30" };
  assert.equal(formatIntakeDispatch(order), `訂單：01-00123\n60/20/2\n上車地點：${TEMPLE}\n百回+30`);
  assert.equal(formatIntakeDispatch({ ...order, destination: ADDRESS }),
    `訂單：01-00123\n60/20/2\n上車地點：${TEMPLE}\n下車地點：${ADDRESS}\n百回+30`);
  assert.equal(formatIntakeDispatch({ ...order, ride_details: null }), null);
});

test("completion parser resolves both intake and regular order numbers", () => {
  const context = vm.createContext({});
  for (const name of ["parseDispatchCompletionText", "parseDispatchCompletionSegment"]) {
    const start = source.indexOf(`function ${name}(`);
    const rest = source.slice(start + 1);
    const next = rest.search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, start + 1 + next), context);
  }
  for (const number of ["01-00123", "OTZ-000123"]) {
    for (const text of [`訂單：${number}\n60/20/2\n9820/白/15`,
      `${number}\n50/20/2\n上車地點 : 東港碼頭\n下車地點 : 左營高鐵\n+20回\n9820/白/15`]) {
      const result = context.parseDispatchCompletionText(text);
      assert.equal(result.orderId, 123);
      assert.equal(result.fourDigits, "9820");
      assert.equal(result.twoDigits, "15");
    }
  }
});

function intakeEvent(text = `@OTZ ${TEMPLE}`) {
  return { type: "message", destination: "main-bot", replyToken: "test-reply",
    source: { type: "group", groupId: "C0b0d5b3bce8b7d9cfe8eb2e133afeafa", userId: "sender" },
    message: { id: "intake-message", type: "text", text, mention: { mentionees: [{ type: "user", userId: "main-bot", index: 0, length: 4 }] } } };
}

test("only the replacement intake group is enabled by default", async t => {
  const original = process.env.LINE_INTAKE_GROUP_IDS;
  process.env.LINE_INTAKE_GROUP_IDS = "";
  t.after(() => {
    if (original === undefined) delete process.env.LINE_INTAKE_GROUP_IDS;
    else process.env.LINE_INTAKE_GROUP_IDS = original;
  });
  const { context, calls } = harness(t);
  for (const groupId of ["C0b0d5b3bce8b7d9cfe8eb2e133afeafa"]) {
    const event = intakeEvent();
    event.source.groupId = groupId;
    assert.equal(isIntakeGroup(event), true);
    await context.handleLineEvent(event);
    assert.equal(calls.intakeSource.source.groupId, groupId);
    assert.deepEqual(calls.intakeSource.dispatchGroupIds, ["test-group"]);
  }
  assert.equal(calls.orders.length, 1);
  assert.deepEqual(calls.replies, ["好"]);
  const previous = intakeEvent();
  previous.source.groupId = "C24304391da7434a2bc0ff5d1dd8c9413";
  assert.equal(isIntakeGroup(previous), false);
  assert.equal(parseIntakeMention(previous, "main-bot"), null);
  assert.equal(calls.google.length, 0);
  assert.equal(isIntakeGroup({ source: { type: "group", groupId: "unrelated" } }), false);
});

test("intake cancellation is a command, never a pickup address", async t => {
  for (const text of ["@OTZ 取消", "@OTZ 取消 01-00304", "@OTZ 不要取消", "@OTZ 取消 01-00304 01-00305"]) {
    const parsed = parseIntakeMention(intakeEvent(text), "main-bot");
    assert.equal(parsed.intakeCommand, "cancel");
    assert.equal(parsed.pickup, undefined);
  }
  assert.equal(parseIntakeMention(intakeEvent("@OTZ 取消 01-00304"), "main-bot").orderId, 304);
  assert.equal(parseIntakeMention(intakeEvent("@OTZ 不要取消"), "main-bot").invalid, true);
  const { context, calls } = harness(t);
  let cancellations = 0;
  context.cancelIntakeRide = async () => { cancellations += 1; };
  await context.handleLineEvent(intakeEvent("@OTZ 取消"));
  assert.equal(cancellations, 1);
  assert.equal(calls.orders.length, 0);
});

test("quoted intake cancellation targets saved groups and refuses ambiguous or arrived orders", async () => {
  const replies = [], pushes = [];
  let match = { orderId: 304, groupIds: ["original-dispatch"] }, cancelled = false, fail = false;
  let lookupArgs;
  const context = vm.createContext({
    console: { error() {} },
    findIntakeCancellation: async (...args) => { lookupArgs = args; return match; },
    cancelIntakeBeforeArrival: async () => {
      if (cancelled) return null;
      cancelled = true;
      return { order: { id: 304, pickup: "原上車點" } };
    },
    clearDispatchSearchPromptForOrder() {}, createAuditLog: async () => {}, logLinePushError() {},
    pushDispatchLineMessages: async (ids, text) => { if (fail) throw new Error("push failed"); pushes.push({ ids, text }); },
    reply: async (_, text) => replies.push(text)
  });
  const start = source.indexOf("async function cancelIntakeRide(");
  const end = source.indexOf("\nasync function handleDispatchBotTagged", start);
  vm.runInContext(source.slice(start, end), context);
  const event = intakeEvent("@OTZ 取消");
  event.message.quotedMessageId = "original-message";
  await context.cancelIntakeRide(event, { orderId: null });
  assert.deepEqual(lookupArgs, [event.source.groupId, null, "original-message"]);
  assert.equal(pushes[0].ids[0], "original-dispatch");
  assert.match(pushes[0].text, /01-00304.*\n此單已取消/);
  await context.cancelIntakeRide(event, { orderId: 304 });
  assert.equal(pushes.length, 1);
  assert.match(replies.at(-1), /已取消、已抵達/);
  match = null;
  await context.cancelIntakeRide(event, {});
  assert.match(replies.at(-1), /找不到/);
  match = { orderId: 304, groupIds: [] };
  await context.cancelIntakeRide(event, {});
  assert.match(replies.at(-1), /舊單/);
  match.groupIds = ["original-dispatch"];
  cancelled = false;
  fail = true;
  await context.cancelIntakeRide(event, {});
  assert.match(replies.at(-1), /部分派單群組通知失敗/);
  delete event.message.quotedMessageId;
  await context.cancelIntakeRide(event, {});
  assert.match(replies.at(-1), /請引用原叫車訊息/);
});

test("second completion accepts only standalone arrival and not the ETA label", async () => {
  const pushes = [], replies = [], statuses = [];
  let claimed = false, failure = false;
  let order = { id: 123, status: "completed", customer_line_id: "customer" };
  const context = vm.createContext({
    console: { error() {} }, formatIntakeDispatch, isIntakeGroup,
    isOnlyDispatchBotMention: () => false,
    getOrder: async () => order,
    orderNo: () => "OTZ-000123",
    getIntakeSource: async () => intakeEvent().source,
    claimDispatchArrival: async () => { if (claimed) return null; claimed = true; return 7; },
    finishDispatchArrival: async (_, __, status) => statuses.push(status),
    line: { pushMessage: async value => { if (failure) throw new Error("429"); pushes.push(value); } },
    pushLineMessage: async (to, messages) => { if (failure) throw new Error("429"); pushes.push({ to, messages }); },
    reply: async (_, text) => replies.push(text),
    replyMentionUser: async (_, user, __, text) => replies.push({ user, text }),
    getLineNickname: async () => "driver", logLinePushError() {}
  });
  for (const name of ["normalizeMainBotMention", "handleDispatchBotTagged", "handleDispatchArrival", "isDispatchArrivalText", "parseDispatchCompletionText", "parseDispatchCompletionSegment"]) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const next = source.slice(start + 1).search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, start + 1 + next), context);
  }
  for (const text of ["抵達時間：15", "尚未抵達", "快抵達", "車牌/顏色/抵達時間：9820/白/15"]) {
    assert.equal(context.isDispatchArrivalText(text), false);
  }
  const event = { replyToken: "reply", source: { type: "group", groupId: "C72bb1066c19a12f1655218370fb7f30a", userId: "driver-id" } };
  const message = "訂單：OTZ-000123\n抵達 @派單機器人2";
  await context.handleDispatchBotTagged(event, message);
  assert.equal(pushes[0].to, "customer");
  assert.equal(pushes[0].messages[0].text, "訂單：OTZ-000123\n司機已抵達。");
  assert.equal(replies[0].user, "driver-id");
  await context.handleDispatchBotTagged(event, message);
  assert.equal(pushes.length, 1);
  assert.match(replies.at(-1), /不重複發送/);
  claimed = false;
  order = { ...order, ride_details: "百回+30" };
  await context.handleDispatchBotTagged(event, "訂單：01-00123\n抵達\n@A1");
  assert.equal(pushes[1].to, intakeEvent().source.groupId);
  assert.match(pushes[1].messages[0].text, /01-00123/);
  claimed = false;
  failure = true;
  await context.handleDispatchBotTagged(event, message);
  assert.equal(statuses.at(-1), "failed_or_unknown");
  assert.match(replies.at(-1), /未確認送達/);
  order = { ...order, status: "pending" };
  await context.handleDispatchBotTagged(event, message);
  assert.match(replies.at(-1), /資料不完整/);
  assert.equal(pushes.length, 2);
  order = { ...order, status: "cancelled", cancelled_at: "2026-10-19" };
  for (const body of [message, "訂單：01-00123\n9820/白/15\n@A1"]) {
    await context.handleDispatchBotTagged(event, body);
    assert.match(replies.at(-1), /已取消，不接受/);
  }
  assert.equal(pushes.length, 2);
});

function quotedReportHarness(options = {}) {
  const groupId = "C72bb1066c19a12f1655218370fb7f30a";
  const pushes = [], replies = [], audits = [];
  let order = options.order || { id: 123, status: "pending", customer_line_id: options.noCustomer ? null : "customer",
    ride_details: options.intake ? "百回+30" : null };
  let arrivalClaimed = false;
  const context = vm.createContext({ console: { error() {}, warn() {} },
    formatIntakeDispatch, isIntakeGroup, getIntakeSource: async () => intakeEvent().source,
    findDispatchQuotedOrder: async (group, messageId) => group === groupId && messageId === "dispatch-message" ? 123 : null,
    getOrder: async () => order,
    completeDispatchOrder: async () => {
      if (order.status !== "pending") return null;
      order = { ...order, status: "completed", completed_at: "now" };
      return order;
    },
    clearDispatchSearchPromptForOrder() {}, createAuditLog: async entry => audits.push(entry),
    claimDispatchArrival: async () => { if (arrivalClaimed) return null; arrivalClaimed = true; return 1; },
    finishDispatchArrival: async (_, __, status) => audits.push({ arrivalStatus: status }),
    line: { pushMessage: async message => {
      if (options.failNotification) throw Object.assign(new Error("LINE rejected"), { status: 429 });
      pushes.push(message);
    } },
    pushLineMessage: async (to, messages) => {
      if (options.failNotification) throw Object.assign(new Error("LINE rejected"), { status: 429 });
      pushes.push({ to, messages });
    },
    reply: async (_, text) => replies.push({ text }),
    replyMentionUser: async (_, userId, __, text) => replies.push({ userId, text }),
    getLineNickname: async () => "driver", logLinePushError() {}, normalizeLineText: text => text,
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`
  });
  loadFunctions(context, ["handleDispatchBotTagged", "handleDispatchArrival", "normalizeMainBotMention",
    "isOnlyDispatchBotMention", "parseDispatchCompletionText", "parseDispatchCompletionSegment", "isDispatchArrivalText",
    "notifyCustomer", "getLinePushErrorDetails"]);
  const event = (body, quote = "dispatch-message") => {
    const text = `${body}\n@OTZ車隊`;
    return { replyToken: "reply", destination: "main-bot", source: { type: "group", groupId, userId: "driver-id" },
      message: { type: "text", text, quotedMessageId: quote, mention: { mentionees: [
        { type: "user", userId: "main-bot", isSelf: true, index: text.indexOf("@OTZ車隊"), length: 6 }
      ] } } };
  };
  return { context, event, pushes, replies, audits };
}

for (const intake of [false, true]) {
  test(`quoted report and arrival notify the correct recipient and mention the driver (intake ${intake})`, async () => {
    const { context, event, pushes, replies, audits } = quotedReportHarness({ intake });
    const report = event("白/5/9820");
    await context.handleDispatchBotTagged(report, report.message.text);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].to, intake ? intakeEvent().source.groupId : "customer");
    assert.match(pushes[0].messages[0].text, /9820\/白\/5/u);
    assert.equal(replies[0].userId, "driver-id");
    assert.equal(replies[0].text, "已通知");
    assert.ok(audits.some(entry => entry.action === "order.dispatch_tag_complete"));
    await context.handleDispatchBotTagged(report, report.message.text);
    assert.equal(pushes.length, 1);
    assert.match(replies.at(-1).text, /不接受第二位/u);
    const arrival = event("抵達");
    await context.handleDispatchBotTagged(arrival, arrival.message.text);
    assert.equal(pushes.length, 2);
    assert.equal(pushes[1].to, pushes[0].to);
    assert.match(pushes[1].messages[0].text, /司機已抵達/u);
    assert.equal(replies.at(-1).userId, "driver-id");
    assert.equal(replies.at(-1).text, "已通知");
    await context.handleDispatchBotTagged(arrival, arrival.message.text);
    assert.equal(pushes.length, 2);
    assert.match(replies.at(-1).text, /不重複發送/u);
  });
}

test("quoted report refuses conflicting order numbers and unknown quotes", async () => {
  const { context, event, pushes, replies, audits } = quotedReportHarness();
  for (const request of [event("OTZ-000124\n9820/白/5"), event("9820/白/5", "unknown-message")]) {
    await context.handleDispatchBotTagged(request, request.message.text);
  }
  assert.equal(pushes.length, 0);
  assert.equal(audits.length, 0);
  assert.match(replies[0].text, /單號不同/u);
  assert.match(replies[1].text, /包含訂單編號/u);
});

for (const options of [{ failNotification: true }, { noCustomer: true }]) {
  test(`quoted report never acknowledges delivery when customer notification fails (${JSON.stringify(options)})`, async () => {
    const { context, event, pushes, replies, audits } = quotedReportHarness(options);
    const report = event("9820/白/準時");
    await context.handleDispatchBotTagged(report, report.message.text);
    assert.equal(pushes.length, 0);
    assert.equal(replies[0].userId, "driver-id");
    assert.match(replies[0].text, /通知未確認送達/u);
    assert.notEqual(replies[0].text, "已通知");
    assert.ok(audits.some(entry => entry.details?.notification_status === "failed_or_unknown"));
  });
}

test("new group still accepts a copied order number for old dispatch messages", async () => {
  const { context, event, pushes, replies } = quotedReportHarness();
  const report = event("OTZ-000123\n9820/白/15", undefined);
  delete report.message.quotedMessageId;
  await context.handleDispatchBotTagged(report, report.message.text);
  assert.equal(pushes.length, 1);
  assert.equal(replies[0].text, "已通知");
});

for (const sourceType of ["user", "group"]) {
  test(`test order notifies its initiator on driver report and arrival (${sourceType})`, async t => {
    const { context, calls, event } = harness(t);
    const request = event(`測試派單 ${ADDRESS}到${TEMPLE}`);
    request.source = { type: sourceType, userId: "test-initiator", ...(sourceType === "group" ?
      { groupId: "C72bb1066c19a12f1655218370fb7f30a" } : {}) };
    await context.dispatchTestOrder(request, request.message.text);
    assert.equal(calls.orders.length, 1);
    assert.equal(calls.orders[0].customer_line_id, "test-initiator");
    assert.equal(calls.dispatches.length, 1);
    const reports = quotedReportHarness({ order: { ...calls.orders[0], id: 123 } });
    const driverReport = reports.event("9820/白/5");
    await reports.context.handleDispatchBotTagged(driverReport, driverReport.message.text);
    assert.equal(reports.pushes[0].to, "test-initiator");
    assert.match(reports.pushes[0].messages[0].text, /9820\/白\/5/u);
    assert.equal(reports.replies.at(-1).userId, "driver-id");
    assert.equal(reports.replies.at(-1).text, "已通知");
    const arrival = reports.event("抵達");
    await reports.context.handleDispatchBotTagged(arrival, arrival.message.text);
    assert.equal(reports.pushes.length, 2);
    assert.equal(reports.pushes[1].to, "test-initiator");
    assert.match(reports.pushes[1].messages[0].text, /司機已抵達/u);
    assert.equal(reports.replies.at(-1).text, "已通知");
  });
}

test("test order without an identifiable initiator cannot create an unnotifiable order", async t => {
  const { context, calls, event } = harness(t);
  const request = event(`測試派單 ${ADDRESS}`);
  delete request.source.userId;
  await context.dispatchTestOrder(request, request.message.text);
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.dispatches.length, 0);
  assert.equal(calls.google.length, 0);
  assert.match(calls.replies[0], /無法取得測試發起人/u);
});

test("cancel after driver report closes immediately and tags the original driver in their group", async () => {
  const pushes = [], replies = [];
  const context = vm.createContext({
    console: { error() {} },
    findIntakeCancellation: async () => ({ orderId: 304, groupIds: ["dispatch-one", "driver-group"] }),
    cancelIntakeBeforeArrival: async () => ({
      order: { id: 304, status: "cancelled", pickup: "原上車點" },
      driverSource: { type: "group", groupId: "driver-group", userId: "original-driver" }
    }),
    clearDispatchSearchPromptForOrder() {}, createAuditLog: async () => {}, logLinePushError() {},
    pushDispatchLineMessage: async (group, text, options) => {
      pushes.push({ group, text, options }); return { name: "A1" };
    },
    withDispatchMentionAll: text => `@All\n${text}`,
    reply: async (_, text) => replies.push(text)
  });
  for (const name of ["cancelIntakeRide", "pushDispatchLineMessages"]) {
    const start = source.indexOf(`async function ${name}(`);
    const next = source.slice(start + 1).search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, start + 1 + next), context);
  }
  await context.cancelIntakeRide(intakeEvent("@OTZ 取消 01-00304"), { orderId: 304 });
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].options.mentionUserId, null);
  assert.equal(pushes[1].options.mentionUserId, "original-driver");
  assert.equal(pushes[1].group, "driver-group");
  assert.match(pushes[1].text, /此單已取消，請勿前往/);
  assert.match(replies[0], /已取消，已通知派單群組/);
});

test("driver cancellation uses textV2 user mention and does not silently fall back to plain text", async () => {
  const messages = [];
  let fail = false;
  const context = vm.createContext({
    dispatchTokenCursor: 0, console: { error() {}, warn() {} },
    normalizeLineText: text => text,
    getDispatchLineAccounts: () => [{ name: "A1", client: { pushMessage: async value => {
      messages.push(value); if (fail) throw new Error("bad request");
    } } }],
    getLinePushErrorDetails: () => ({ status: 400 }),
    logOutgoingMessages() {}
  });
  for (const name of ["createUserMentionMessage", "pushDispatchLineMessage"]) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const next = source.slice(start + 1).search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, start + 1 + next), context);
  }
  await context.pushDispatchLineMessage("driver-group", "此單已取消", { mentionUserId: "original-driver" });
  const message = messages[0].messages[0];
  assert.equal(message.type, "textV2");
  assert.equal(message.substitution.user.mentionee.userId, "original-driver");
  fail = true;
  await assert.rejects(context.pushDispatchLineMessage("driver-group", "取消", { mentionUserId: "original-driver" }));
  assert.equal(messages.length, 2);
});

test("intake completion sends sorted driver data to the original group through main LINE client", async () => {
  const pushes = [];
  let savedSource = intakeEvent().source;
  const context = vm.createContext({
    formatIntakeDispatch, isIntakeGroup,
    getIntakeSource: async () => savedSource,
    line: { pushMessage: async message => pushes.push(message) },
    pushLineMessage: async (to, messages) => pushes.push({ to, messages }),
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    normalizeLineText: text => text
  });
  for (const name of ["notifyCustomer", "parseDispatchCompletionText", "parseDispatchCompletionSegment"]) {
    const start = source.indexOf(`${name === "notifyCustomer" ? "async " : ""}function ${name}(`);
    const next = source.slice(start + 1).search(/^(?:async )?function /m);
    vm.runInContext(source.slice(start, start + 1 + next), context);
  }
  const order = { id: 123, customer_line_id: "customer", ride_details: "百回+30" };
  for (const segment of ["9820/15/白", "白/9820/5", "準時/白/9820"]) {
    const completion = context.parseDispatchCompletionText(`訂單：01-00123\n60/20/2\n百回+30\n${segment}\n@派單機器人2`);
    await context.notifyCustomer(order, "complete", { dispatchCompletion: completion });
    const sent = pushes.at(-1);
    assert.equal(sent.to, savedSource.groupId);
    assert.ok(sent.messages[0].text.includes("訂單：01-00123"));
    assert.ok(sent.messages[0].text.includes(`9820/白/${completion.twoDigits}`));
  }
  const completion = { fourDigits: "9820", color: "白", twoDigits: "15" };
  await context.notifyCustomer({ ...order, ride_details: null }, "complete", { dispatchCompletion: completion });
  assert.equal(pushes.at(-1).to, "customer");
  assert.ok(pushes.at(-1).messages[0].text.includes("OTZ-000123"));
  for (const invalid of [null, { type: "group", groupId: "unrelated" }]) {
    savedSource = invalid;
    await assert.rejects(context.notifyCustomer(order, "complete", { dispatchCompletion: completion }), /source group/);
  }
  assert.equal(pushes.length, 4);
});

test("intake group only accepts real mentions of the receiving main bot", () => {
  const event = intakeEvent();
  assert.equal(parseIntakeMention(event, "main-bot").pickup, TEMPLE);
  for (const change of [
    e => { e.destination = "a1"; },
    e => { e.source.groupId = "other-group"; },
    e => { e.message.mention.mentionees[0].userId = "a1"; },
    e => { delete e.message.mention; },
    e => { e.message.mention.mentionees[0].length = 999; }
  ]) {
    const altered = structuredClone(event);
    change(altered);
    assert.equal(parseIntakeMention(altered, "main-bot"), null);
  }
  assert.equal(parseIntakeMention(intakeEvent("@OTZ"), "main-bot"), null);
});

test("intake follow-up mentions never create or dispatch a new order", async t => {
  const { context, calls } = harness(t);
  for (const message of ["有嗎？", "有車嗎", "請問有車嗎？", "還有嗎", "有司機了嗎？", "找到了嗎", "車多久到", "收到", "謝謝", "沒關係", "上車地點：有嗎？"]) {
    const event = intakeEvent(`@OTZ車隊 ${message}`);
    event.message.mention.mentionees[0].length = 6;
    assert.equal(parseIntakeMention(event, "main-bot"), null, message);
    await context.handleLineEvent(event);
  }
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.intakeSource, undefined);
  assert.equal(calls.replies.length, 0);
  assert.equal(calls.google.length, 0);
  assert.equal(parseIntakeMention(intakeEvent("@OTZ 上車地點：有嗎餐廳"), "main-bot").pickup, "有嗎餐廳");
  assert.equal(parseIntakeMention(intakeEvent("@OTZ 謝謝咖啡店"), "main-bot").pickup, "謝謝咖啡店");
});

test("intake group copies addresses without Google and only acknowledges with 好", async t => {
  const { context, calls } = harness(t);
  await context.handleLineEvent(intakeEvent());
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].status, "pending");
  assert.equal(calls.intakeSource.id, 123);
  assert.equal(calls.intakeSource.source.groupId, intakeEvent().source.groupId);
  assert.equal(calls.intakeSource.messageId, "intake-message");
  assert.deepEqual(calls.intakeSource.dispatchGroupIds, ["test-group"]);
  assert.equal(calls.orders[0].ride_details, "百回+30");
  assert.equal(calls.orders[0].pickup, TEMPLE);
  assert.equal(calls.orders[0].destination, "尚未提供");
  assert.equal(calls.confirmations.length, 0);
  assert.deepEqual(calls.replies, ["好"]);
  assert.equal(calls.orders[0].pickup_latitude, null);
  await context.handleLineEvent(intakeEvent(`@OTZ 上車地點：${TEMPLE}\n下車地點：${ADDRESS}`));
  assert.equal(calls.orders.length, 2);
  assert.equal(calls.orders[1].destination, ADDRESS);
  await context.handleLineEvent(intakeEvent("@OTZ 上車地點：自訂集合點\n下車地點：另一個集合點"));
  assert.equal(calls.orders[2].pickup, "自訂集合點");
  assert.equal(calls.orders[2].destination, "另一個集合點");
  assert.equal(calls.google.length, 0);
  assert.deepEqual(calls.replies, ["好", "好", "好"]);
});

test("semicolon pickup label with trailing real OTZ mention creates and dispatches an intake order", async t => {
  for (const separator of [";", "；"]) {
    const body = `上${separator}屏東縣竹田鄉竹田村自強路37-9號\n下:內埔新時代\n+30回\n@OTZ車隊`;
    const event = intakeEvent(body);
    event.message.mention.mentionees[0].index = body.indexOf("@OTZ車隊");
    event.message.mention.mentionees[0].length = 6;
    const { context, calls } = harness(t);
    const sent = [];
    context.pushOrderToDispatchGroup = async order => { sent.push(order); return true; };
    await context.handleLineEvent(event);
    assert.equal(calls.orders.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].pickup, "屏東縣竹田鄉竹田村自強路37-9號");
    assert.equal(sent[0].destination, "內埔新時代");
    assert.equal(sent[0].ride_details, "百回+30");
    assert.deepEqual(calls.replies, ["好"]);
    assert.equal(calls.google.length, 0);
    assert.match(formatIntakeDispatch({ ...sent[0], id: 999 }), /訂單：01-00999/u);
  }
});

test("intake group ignores untagged and empty messages but permits ID lookup", async t => {
  const { context, calls } = harness(t);
  const untagged = intakeEvent();
  delete untagged.message.mention;
  await context.handleLineEvent(untagged);
  await context.handleLineEvent(intakeEvent("@OTZ"));
  const dispatch = intakeEvent();
  dispatch.destination = "a1";
  await context.handleLineEvent(dispatch);
  assert.equal(calls.orders.length, 0);
  const lookup = intakeEvent("查群組ID");
  await context.handleLineEvent(lookup);
  assert.deepEqual(calls.replies, ["group-id"]);
});

test("group ID lookup accepts both query wordings in intake and dispatch groups", async t => {
  const { context, calls } = harness(t);
  for (const groupId of ["C0b0d5b3bce8b7d9cfe8eb2e133afeafa", "test-group"]) {
    for (const text of ["查詢群組ID", "查群組ID", "查詢群組 ID", "查ID"]) {
      const event = intakeEvent(text);
      event.source.groupId = groupId;
      delete event.message.mention;
      await context.handleLineEvent(event);
    }
  }
  assert.equal(calls.replies.length, 8);
  assert.ok(calls.replies.every(text => text === "group-id"));
  assert.equal(calls.orders.length, 0);
});

test("dispatch template retains the fixed intake note", () => {
  const start = source.indexOf("function formatRideRequestTemplate(");
  const end = source.indexOf("\nfunction ", start + 1);
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  assert.equal(context.formatRideRequestTemplate({ pickup: TEMPLE, destination: ADDRESS, rideDetails: "百回+30" }),
    `60/20/2\n上車地點:${TEMPLE}\n下車地點:${ADDRESS}\n百回+30`);
});

test("short pickup/dropoff labels preserve the two locations", () => {
  const pickup = "高雄市左營區尾西里實踐路18號";
  for (const separator of [" ", "：", ": "]) {
    const text = `上${separator}${pickup}\n下${separator}新左營火車站`;
    for (const parsed of [parseRideRequest(text), parseRideFormSubmission(text)]) {
      assert.equal(parsed.pickup, pickup);
      assert.equal(parsed.destination, "新左營火車站");
    }
  }
  assert.equal(parseRideRequest("下厝街91號").pickup, "下厝街91號");
  assert.equal(parseRideRequest("上班\n下班").destination, "");
});

test("exactly two unlabeled location lines mean pickup then destination", () => {
  const pickup = "屏東縣竹田鄉大湖村大平路62-1號";
  const destination = "屏東縣新園鄉聖心路106巷2號";
  for (const text of [`${pickup}\n${destination}`, `${pickup}\\\r\n${destination}`, `\n${pickup}\n\n${destination}\n`]) {
    for (const parsed of [parseRideRequest(text), parseRideFormSubmission(text)]) {
      assert.equal(parsed.pickup, pickup);
      assert.equal(parsed.destination, destination);
    }
  }
  assert.equal(parseRideRequest(`${pickup}\n2人`).destination, "");
  assert.equal(parseRideRequest(`${pickup}\n${destination}\n${TEMPLE}`).destination, "");
});

// Run the actual handlers with isolated LINE/DB dependencies, without starting
// Express, loading production secrets, or sending customer messages.
function harness(t, options = {}) {
  const calls = { google: [], replies: [], orders: [], confirmations: [], dispatches: [], dispatchAudits: [], customerWrites: 0, formCleared: 0, handoffs: [] };
  let fareIntent = Boolean(options.fareIntent);
  let pendingForm = options.form ? { allowLocationNotice: false } : null;
  t.mock.method(globalThis, "fetch", mapsFetch(calls.google, options));
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, parseRideFormSubmission, classifyRideSchedule, stripRouteFareQuestion,
    parseReservationText, formatTaipeiScheduleLabel, shouldEscalateByRule,
    checkReservationTime: reservation => reservation?.scheduledAt
      ? { scheduledAt: reservation.scheduledAt, rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt), isReservation: true }
      : { error: "請問要預約什麼時間？" },
    rememberPendingRideTime() {}, getPendingRideTime: () => null, clearPendingRideTime() {},
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null }),
    replyPendingReservationTime: async () => {}, replyQuoteReservationTime: async () => {},
    isIntakeGroup, parseIntakeMention, extractIntakeText, assessIntakeConfidence, isIntakeFollowUpText, askAiIntakeParse: async () => null, emitAdminEvent() {}, getMainBotId: async () => "main-bot",
    rememberLineWebhookEvent() {},
    lineEventContext: { run: (_event, fn) => fn() },
    logIncomingMessage() {},
    logOutgoingMessages() {},
    askAiCustomerService: async () => options.aiReply || null,
    listRecentMessages: async () => [],
    fareQuoteFailureCounts: new Map(), locationValidationFailureCounts: new Map(), pendingMapsPickups: new Map(),
    humanHandoffUnanswered: new Map(), handoffNoteEvents: new WeakSet(),
    locationDiagnosticsByEvent: new WeakMap(), getRideConfirmationKey: () => "test-key",
    RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
    dailyFareQuoteIntents: new Map(),
    startHumanHandoff: async (sourceKey, reason) => calls.handoffs.push({ sourceKey, reason }),
    getLineSourceKey: () => "group:intake", replyLineSourceId: () => calls.replies.push("group-id"),
    validateRideLocations, validateLocation, validateCoordinates, validateLocationWithAreaFallback, isKnownSinglePickupLocation, extractMapsLink, resolveMapsLink,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    getPendingQuoteOrder: () => null, clearPendingQuoteOrder() {},
    rememberPendingQuoteOrder() {}, rememberPendingVehicleRequirement() {},
    getPendingVehicleRequirement: () => null,
    replyQuoteVehicleChange: async () => {}, replyPendingVehicleChange: async () => {},
    vehicleGuidanceText: () => "車型加價引導",
    resolveVehicleRequirement: (event, parsed) => mergeVehicleRequirement(
      parsed?.vehicleRequirement || null,
      parseVehicleRequirement(event?.message?.text || "")),
    attachVehicleRequirement: (event, parsed) => parsed,
    getRoute, getRouteBetweenLocations, calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip,
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => options.pendingConfirmation || null,
    getPendingRideFormReply: () => pendingForm,
    rememberPendingRideFormReply: (_, allowLocationNotice = false) => { pendingForm = { allowLocationNotice, locationNoticeSent: false }; context.locationValidationFailureCounts?.clear(); },
    getLineNickname: async () => "測試客人",
    clearPendingRideConfirmation() {},
    clearPendingRideFormReply: () => { calls.formCleared += 1; pendingForm = null; },
    hasFareQuoteIntentToday: () => fareIntent,
    rememberFareQuoteIntent: () => { fareIntent = true; },
    clearFareQuoteIntent: () => { fareIntent = false; },
    listSettings: async () => ({}),
    saveIntakeSource: async (id, source, messageId, dispatchGroupIds) => { calls.intakeSource = { id, source, messageId, dispatchGroupIds }; },
    upsertCustomerByLineId: async () => { calls.customerWrites += 1; return {}; },
    getRecentRideDispatch: () => null,
    rememberRecentRideDispatch() {},
    rememberPendingRideConfirmation: (_, parsed) => calls.confirmations.push(parsed),
    reply: async (_, text) => calls.replies.push(text),
    line: { replyMessage: async data => calls.replies.push(data) },
    replyMessages: async (replyToken, messages) => calls.replies.push({ replyToken, messages }),
    createOrder: async order => { calls.orders.push(order); return { ...order, id: 123 }; },
    pushOrderToDispatchGroup: async () => true,
    quoteFlex: order => ({ type: "flex", order }),
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${o && typeof o === "object" ? o.id : o}`,
    formatRideRequestTemplate: values => `${values.pickup}\n${values.destination}`,
    formatCustomerRideSummary: values => `${values.pickup}\n${values.destination}`,
    estimateRideFare: async () => null,
    replyPendingPriceQuestion: async () => {},
    getRideSearchNotice: () => "searching",
    getDispatchGroupIds: () => options.dispatchGroups || ["test-group"],
    logLinePushError() {},
    recordOrderDispatch: async (order, groups, results, error) => calls.dispatchAudits.push({ orderId: order.id, groups, results, error }),
    pushDispatchLineMessages: async (groups, text, dispatchOptions = {}) => {
      calls.dispatches.push({ groups, text, options: dispatchOptions });
      if (options.dispatchError) throw new Error("LINE push rejected");
      return options.emptyDispatchResult ? [] : groups.map(groupId => ({ groupId, account: "OTZ" }));
    },
    normalizeLineText: text => text,
    fleetBrand: fleet => `${String(fleet || "otz").toUpperCase()}車隊`,
    fleetDispatchSettings: (_settings, fleet) => fleet === "syd"
      ? { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 40 }
      : { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 }
  });
  for (const name of ["resolveIntakeOrder", "handleLineEvent", "handleLineEventInner", "handleText", "createLineRideOrder", "handleMutedText", "classifyMutedText", "getVerifiedRideInput",
    "isFareQuoteKeyword", "isFareQuoteInlineRequest", "getValidatedCapturedRoute", "extractCapturedRoute", "dispatchTestOrder", "dispatchFleetHeader", "dispatchSettings", "dispatchRateLine",
    "replyLocationClarificationOnce", "isDispatchTestCommand", "isPriceQuestion",
    "getDailyFareQuoteIntentKey", "getTaipeiDateKey", "noteFareQuoteFailure", "resetFareQuoteFailures",
    "noteLocationValidationFailure", "resetLocationValidationFailures",
    "replyAiCustomerService", "replyAiOrWelcome", "replyFareQuoteGuidance",
    "isGeneralQuestionText", "generalFaqReplyText", "replyPendingGeneralMessage",
    "replyEscalationByRule", "replyUnverifiedRideGuidance", "isReservationOnlyText",
    "getPendingMapsPickup", "clearPendingMapsPickup", "handleMapsLinkText", "handleSingleAddressPickup", "handlePickupFormStep", "handleMapsPickupDestination"]) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = source.slice(start + 1);
    const next = rest.search(/^(?:async )?function |^app\./m);
    const declaration = source.slice(start, next < 0 ? undefined : start + 1 + next);
    vm.runInContext(declaration, context, { filename: `server.js:${name}` });
  }
  const event = text => ({ type: "message", message: { type: "text", text }, source: { type: "user", userId: "test-user" }, replyToken: "test-reply" });
  return { context, calls, event };
}

for (const fareIntent of [false, true]) {
  test(`invalid fragments cannot write addresses (fare intent ${fareIntent})`, async t => {
    const { context, calls, event } = harness(t, { fareIntent });
    for (const text of ["1", "2", "好", "謝謝", "我家", "試算車資 1到2", `試算車資 ${TEMPLE}到謝謝`]) {
      await context.handleText(event(text));
    }
    assert.equal(calls.orders.length, 0);
    // fare-intent/試算請求解析不出地點改回引導文字，不再沉默；仍不寫入任何地址。
    // 第8輪：無 pending 的裸 1/2 也回引導（pending 遺失/過期不沉默），各多 2 則。
    assert.equal(calls.replies.length, fareIntent ? 7 : 4);
    for (const text of calls.replies) assert.ok(/(?:上車|下車|上下車)地點|真人客服/u.test(text), text);
    assert.equal(calls.confirmations.length, 0);
    assert.equal(calls.customerWrites, 0);
    assert.equal(calls.google.some(call => call.url.includes("computeRoutes")), false);
  });
}

test("fare keyword followed by a partial address produces no quote or order", async t => {
  // v5.11.3：partial 但全佐證的完整地址改接受；此處門牌不佐證仍擋下。
  const mismatching = geocodeResult({ partial_match: true,
    formatted_address: "928台灣屏東縣東港鎮中山路99號" });
  mismatching.address_components[4].long_name = "99";
  const { context, calls, event } = harness(t, { geocode: [mismatching] });
  await context.handleText(event("試算車資"));
  assert.equal(calls.replies.length, 1);
  await context.handleText(event(`${ADDRESS}到${TEMPLE}`));
  assert.equal(calls.replies.length, 2); // 引導補完整地點，不沉默
  assert.ok(calls.replies[1].match(/無法確認(?:上車|下車|上下車)地點/u));
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.customerWrites, 0);
});

test("existing fare intent and inline keyword cannot bypass ambiguous Places", async t => {
  const { context, calls, event } = harness(t, { fareIntent: true, places: [placeResult(), placeResult({ id: "other" })] });
  await context.handleText(event(`${ADDRESS}到${TEMPLE}`));
  await context.handleText(event(`試算車資 ${ADDRESS}到${TEMPLE}`));
  assert.equal(calls.replies.length, 2); // 兩次都回引導文字，不沉默、不繞過驗證
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.google.some(call => call.url.includes("computeRoutes")), false);
});

test("valid fare endpoints produce a quote only after validation", async t => {
  const { context, calls, event } = harness(t);
  await context.handleText(event(`試算車資 ${ADDRESS}到${TEMPLE}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].status, "awaiting_customer");
  assert.equal(calls.orders[0].pickup, ADDRESS);
  assert.equal(calls.orders[0].destination, TEMPLE);
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.confirmations.length, 0);
});

test("location notices require the exact ride keyword and appear once per flow", async t => {
  const { context, calls, event } = harness(t, { places: [] });
  await context.handleText(event("沒關係"));
  await context.handleText(event("一樣20:30左右到嗎"));
  // v5.4.10：明確問題（到嗎）改回覆引導，不再沉默；地點澄清通知仍只在叫車表單流程出現。
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies.some(text => text.includes("請確認地點")), false);
  await context.handleText(event("我要叫車"));
  assert.equal(calls.replies.length, 2);
  await context.handleText(event("不明地點"));
  await context.handleText(event("另一個不明地點"));
  assert.equal(calls.replies.filter(text => text.includes("請確認地點")).length, 1);
  assert.equal(calls.orders.length, 0);
  await context.handleText(event("我要叫車"));
  await context.handleText(event("不明地點"));
  assert.equal(calls.replies.filter(text => text.includes("請確認地點")).length, 2);
});

test("alternative ride keyword does not enable validation notices", async t => {
  const { context, calls, event } = harness(t, { places: [] });
  await context.handleText(event("我想叫車"));
  await context.handleText(event("不明地點"));
  // v5.4.15：表單單一地點驗證不過回引導不沉默，但不啟用地點澄清通知。
  assert.equal(calls.replies.length, 2);
  assert.ok(calls.replies[1].includes("無法確認上車地點"), calls.replies[1]);
  assert.equal(calls.replies.some(text => text.includes("請確認地點")), false);
});

test("concurrent validation notices consume the permission before sending", async t => {
  const { context, calls, event } = harness(t);
  await context.handleText(event("我要叫車"));
  await Promise.all([
    context.replyLocationClarificationOnce(event("a"), "請確認地點甲"),
    context.replyLocationClarificationOnce(event("b"), "請確認地點乙")
  ]);
  assert.equal(calls.replies.filter(text => text.includes("請確認地點")).length, 1);
});

test("unclear place stays silent without ride keyword; standalone 1 cannot create an order", async t => {
  const place = placeResult({ displayName: { text: "測試餐廳" }, primaryType: "restaurant" });
  const other = placeResult({ id: "other", displayName: { text: "測試餐廳" },
    primaryType: "restaurant", formattedAddress: "屏東縣潮州鎮中山路1號" });
  other.addressComponents[2].longText = "潮州鎮";
  const { context, calls, event } = harness(t, { places: [place, other] });
  await context.handleText(event("測試餐廳"));
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.replies.length, 0);
  await context.handleText(event("1"));
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.customerWrites, 0);
  await context.handleText(event("東港鎮測試餐廳"));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.orders.length, 0);
});

test("fare intent survives clarification and quotes only after complete locations", async t => {
  const place = placeResult({ displayName: { text: "測試餐廳" }, primaryType: "restaurant" });
  const other = placeResult({ id: "other", displayName: { text: "測試餐廳" },
    primaryType: "restaurant", formattedAddress: "屏東縣潮州鎮中山路1號" });
  other.addressComponents[2].longText = "潮州鎮";
  const { context, calls, event } = harness(t, { fareIntent: true, places: [place, other] });
  await context.handleText(event(`${ADDRESS}到測試餐廳`));
  // 小地標 fallback（v5.4.13）：以上車鄉鎮再查可唯一確認，直接報價。
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].status, "awaiting_customer");
});

test("unique place without township works for ride confirmation and fare quote", async t => {
  const place = placeResult({ displayName: { text: "測試餐廳" }, primaryType: "restaurant" });
  const { context, calls, event } = harness(t, { places: [place] });
  await context.handleText(event("測試餐廳"));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.orders.length, 0);
  await context.handleText(event(`試算車資 ${ADDRESS}到測試餐廳`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].destination, "測試餐廳");
});

test("scenic names enter ride confirmation and validated fare routes", async t => {
  const names = ["東港鎮測試沙灘", "東港鎮測試觀景台"];
  const places = names.map((name, index) => placeResult({ id: `scenic-${index}`,
    displayName: { text: name }, primaryType: index ? "observation_deck" : "beach" }));
  const { context, calls, event } = harness(t, { places });
  for (const name of names) await context.handleText(event(name));
  assert.equal(calls.confirmations.length, 2);
  await context.handleText(event(`試算車資\n${names.join("\n")}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, names[0]);
  assert.equal(calls.orders[0].destination, names[1]);
});

test("organizations enter ride and fare flows only after unique place validation", async t => {
  const query = "東港鎮測試發展協會";
  const organization = placeResult({ id: "organization", displayName: { text: query },
    primaryType: "association_or_organization", types: ["association_or_organization"] });
  const { context, calls, event } = harness(t, { places: [organization, placeResult()] });
  await context.handleText(event(query));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.confirmations[0].pickup, query);
  await context.handleText(event(`試算車資 ${query}到${TEMPLE}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, query);
});

test("customer temple routes and bare HSR shorthand reach confirmation", async t => {
  const places = [placeResult({ id: "donglong", displayName: { text: "東港東隆宮" },
    formattedAddress: "928屏東縣東港鎮東隆里東隆街21-1號", primaryType: "place_of_worship" }),
    placeResult({ primaryType: "association_or_organization",
      formattedAddress: "42之, No. 5號鎮海路鎮海里東港鎮屏東縣92845" }),
    transportPlaces.find(item => item.query === "左營高鐵").place];
  const { context, calls, event } = harness(t, { places });
  for (const text of ["東港東隆宮到東港鎮海宮", "東隆宮到高鐵", "鎮海宮到高鐵"]) {
    await context.handleText(event(text));
  }
  assert.equal(calls.confirmations.length, 3);
  for (const parsed of calls.confirmations.slice(1)) {
    assert.equal(parsed.verifiedLocations.destination.placeId, places[2].id);
  }
  assert.equal(calls.orders.length, 0);
});

test("religious places enter ride and fare flows without an alias", async t => {
  const names = ["測試寺", "測試教堂", "測試清真寺", "測試宗祠", "測試精舍"].map(name => "東港鎮" + name);
  const places = names.map((name, index) => placeResult({ id: `religion-${index}`,
    displayName: { text: name }, primaryType: "place_of_worship", types: ["place_of_worship"] }));
  const { context, calls, event } = harness(t, { places });
  for (const name of names) await context.handleText(event(name));
  // v5.4.15：單一明確地標先確認上車並問下車，不直接進待確認。
  assert.equal(calls.confirmations.length, 0);
  assert.ok(calls.replies[0].includes("收到上車地點"), calls.replies[0]);
  await context.handleText(event(`試算車資 ${names[0]}到${names[1]}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, names[0]);
  assert.equal(calls.orders[0].destination, names[1]);
});

test("Xishi to Linbian works for ride confirmation and fare calculation", async t => {
  const places = [placeResult({ id: "xishi", displayName: { text: "西勢火車站" },
    formattedAddress: "屏東縣竹田鄉西勢村西豐路2號", primaryType: "train_station",
    addressComponents: [{ longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "竹田鄉", types: ["administrative_area_level_3"] }] }),
    transportPlaces.find(item => item.query === "林邊火車站").place];
  const { context, calls, event } = harness(t, { places });
  await context.handleText(event("竹田鄉西勢車站到林邊車站"));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.confirmations[0].pickup, "竹田鄉西勢車站");
  assert.equal(calls.confirmations[0].destination, "林邊車站");
  await context.handleText(event("試算車資 竹田鄉西勢車站到林邊車站"));
  assert.equal(calls.orders.length, 1);
});

for (const fareIntent of [false, true]) {
  test(`route price questions remove only the fare suffix (prior intent ${fareIntent})`, async t => {
    const places = [placeResult({ id: "xishi", displayName: { text: "西勢火車站" }, primaryType: "train_station" }),
      transportPlaces.find(item => item.query === "林邊火車站").place];
    const { context, calls, event } = harness(t, { places, fareIntent });
    for (const suffix of ["多少", "多少錢？", "要多少錢", "車資多少", "大概要多少錢？"]) {
      await context.handleText(event(`東港鎮西勢車站到林邊車站${suffix}`));
    }
    assert.equal(calls.orders.length, 5);
    assert.equal(calls.confirmations.length, 0);
    for (const order of calls.orders) {
      assert.equal(order.pickup, "東港鎮西勢車站");
      assert.equal(order.destination, "林邊車站");
      assert.equal(order.status, "awaiting_customer");
    }
    await context.handleText(event("西勢車站到謝謝多少"));
    assert.equal(calls.orders.length, 5);
    assert.equal(stripRouteFareQuestion("多少錢"), "多少錢");
    assert.equal(stripRouteFareQuestion("西勢車站到多少錢餐廳"), "西勢車站到多少錢餐廳");
  });
}

test("fare intent then route price question produces a quote reply", async t => {
  const donggang = placeResult({ id: "donggang", displayName: { text: "東港鎮" },
    formattedAddress: "屏東縣東港鎮", primaryType: "locality", types: ["locality", "political"],
    addressComponents: [{ longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "東港鎮", types: ["administrative_area_level_3"] }] });
  const zuoying = transportPlaces.find(item => item.query === "左營高鐵").place;
  const { context, calls, event } = harness(t, { places: [donggang, zuoying] });
  await context.handleText(event("試算車資"));
  assert.deepEqual(calls.replies, ["請問上下車地點"]);
  await context.handleText(event("東港到左營高鐵多少錢"));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].status, "awaiting_customer");
  assert.equal(calls.orders[0].pickup, "東港");
  assert.equal(calls.orders[0].destination, "左營高鐵");
  assert.equal(calls.replies.length, 2); // 報價 flex 回覆，不再沉默
  assert.equal(calls.confirmations.length, 0);
});

test("fare intent parse failure replies guidance and keeps intent; third failure escalates", async t => {
  const { context, calls, event } = harness(t, { places: [] });
  await context.handleText(event("試算車資"));
  await context.handleText(event("你好"));
  await context.handleText(event("東港到左營高鐵多少錢"));
  assert.equal(calls.replies.length, 3);
  assert.ok(calls.replies[1].includes("請提供上下車地點"), calls.replies[1]);
  assert.ok(calls.replies[2].match(/無法確認(?:上車|下車|上下車)地點/u), calls.replies[2]);
  assert.equal(calls.orders.length, 0);
  // 第三次失敗：AI 未啟用（stub 回 null）→ 轉人工提示，不讓客人卡死。
  await context.handleText(event("還是不知道"));
  assert.equal(calls.replies.length, 4);
  assert.ok(calls.replies[3].includes("轉真人客服"), calls.replies[3]);
  assert.equal(calls.handoffs.length, 1);
  assert.equal(calls.handoffs[0].reason, "fare-quote-unresolved");
});

test("second fare validation failure escalates to human even when AI enabled", async t => {
  const { context, calls, event } = harness(t, {
    places: [],
    aiReply: { reply: "您好，請告訴我上下車地點，我幫您試算喔", intent: "fare", escalate: false }
  });
  await context.handleText(event("試算車資"));
  await context.handleText(event("你好"));
  await context.handleText(event("多少錢"));
  await context.handleText(event("東港到左營高鐵多少錢"));
  // v5.11.3：第一次驗證失敗先引導/AI；第二次直接轉真人（AI 無法
  // 驗證地址，不再讓客人在 AI 引導與驗證失敗之間迴圈）。
  assert.equal(calls.replies.length, 4);
  assert.ok(calls.replies[3].includes("上下車地點"), calls.replies[3]);
  assert.equal(calls.handoffs.length, 0);
  await context.handleText(event("東港到左營高鐵多少錢"));
  assert.equal(calls.replies.length, 5);
  assert.ok(calls.replies[4].includes("轉真人客服"), calls.replies[4]);
  assert.equal(calls.handoffs.length, 1);
});

test("general state route price question quotes without fare intent or ride confirmation", async t => {
  const { context, calls, event } = harness(t, { places: transportPlaces.map(item => item.place) });
  await context.handleText(event("請問東港碼頭到左營高鐵怎麼算，謝謝"));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].status, "awaiting_customer");
  assert.equal(calls.orders[0].pickup, "東港碼頭");
  assert.equal(calls.orders[0].destination, "左營高鐵");
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.replies.length, 1);
});

test("greeting alone is answered, not treated as a place", async t => {
  const { context, calls, event } = harness(t);
  await context.handleText(event("你好"));
  assert.equal(calls.replies.length, 1);
  assert.ok(calls.replies[0].includes("下車地點（必填）"), calls.replies[0]);
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.confirmations.length, 0);
});

test("common transport names work for both ride confirmation and fare quotes", async t => {
  const { context, calls, event } = harness(t, { places: transportPlaces.map(item => item.place) });
  for (const { query } of transportPlaces) await context.handleText(event(query));
  // v5.4.15：單一交通地標先確認上車並問下車，不直接進待確認。
  assert.equal(calls.confirmations.length, 0);
  assert.ok(calls.replies[0].includes("收到上車地點"), calls.replies[0]);
  await context.handleText(event("試算車資 左營高鐵到小港機場"));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, "左營高鐵");
  assert.equal(calls.orders[0].destination, "小港機場");
});

for (const form of [false, true]) {
  test(`short labels work through the actual handler (pending form ${form})`, async t => {
    const pickup = "高雄市左營區尾西里實踐路18號";
    const result = geocodeResult({ formatted_address: `台灣${pickup}` });
    result.address_components[1].long_name = "高雄市";
    result.address_components[2].long_name = "左營區";
    result.address_components[3].long_name = "實踐路";
    result.address_components[4].long_name = "18";
    const { context, calls, event } = harness(t, { form, geocode: [result], places: transportPlaces.map(item => item.place) });
    await context.handleText(event(`上 ${pickup}\n下 新左營火車站`));
    assert.equal(calls.confirmations.length, 1);
    assert.equal(calls.confirmations[0].pickup, pickup);
    assert.equal(calls.confirmations[0].destination, "新左營火車站");
    assert.equal(calls.orders.length, 0);
  });
}

for (const form of [false, true]) {
  test(`postal suffix repair accepts the customer form (pending ${form})`, async t => {
    const pickup = "屏東縣崁頂鄉園寮村南州路1-2號";
    const destination = "屏東縣屏東市建民路104-3號";
    const target = geocodeResult({ place_id: "target", formatted_address: `900台灣${destination}` });
    target.address_components[2].long_name = "屏東市";
    target.address_components[3].long_name = "建民路";
    target.address_components[4].long_name = "104-3號";
    const { context, calls, event } = harness(t, { form, geocode: query => query === destination ? [target] : [postalSuffixResult()] });
    await context.handleText(event(`上車地點：${pickup}\n下車地點：${destination}`));
    assert.equal(calls.confirmations.length, 1);
    assert.equal(calls.confirmations[0].pickup, pickup);
    assert.equal(calls.confirmations[0].destination, destination);
    assert.equal(calls.orders.length, 0);
  });
}

test("two unlabeled address lines are verified before fare calculation", async t => {
  const pickup = "屏東縣竹田鄉大湖村大平路62-1號";
  const destination = "屏東縣新園鄉聖心路106巷2號";
  const origin = geocodeResult({ formatted_address: `台灣${pickup}` });
  origin.address_components[2].long_name = "竹田鄉";
  origin.address_components[3].long_name = "大平路";
  origin.address_components[4].long_name = "62-1";
  const target = geocodeResult({ place_id: "destination", formatted_address: `台灣${destination}` });
  target.address_components[2].long_name = "新園鄉";
  target.address_components[3].long_name = "聖心路106巷";
  target.address_components[4].long_name = "2";
  const { context, calls, event } = harness(t, { geocode: query => query === destination ? [target] : [origin] });
  await context.handleText(event(`試算車資\n${pickup}\n${destination}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, pickup);
  assert.equal(calls.orders[0].destination, destination);
});

test("village-form address works for both ride confirmation and fare calculation", async t => {
  const query = "屏東縣長治鄉德榮村下厝街91號";
  const result = geocodeResult({ formatted_address: "台灣屏東縣長治鄉下厝街91號" });
  result.address_components[2].long_name = "長治鄉";
  result.address_components[3].long_name = "下厝街";
  result.address_components[4].long_name = "91";
  const { context, calls, event } = harness(t, { geocode: [result] });
  await context.handleText(event(query));
  // 單一完整地址視為上車地點（v5.4.13）：回收到並等補下車，不直接建待確認單。
  assert.equal(calls.confirmations.length, 0);
  assert.ok(calls.replies.some(text => String(text.text || text).includes("收到上車地點")));
  assert.equal(calls.orders.length, 0);
  await context.handleText(event(`試算車資 ${query}到${TEMPLE}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup, query);
  assert.equal(calls.orders[0].status, "awaiting_customer");
});

test("customer Wanluan to Donggang form can retry a differing village without changing the house", async t => {
  const pickup = "屏東縣萬巒鄉萬巒村褒忠路156號";
  const destination = "屏東縣東港鎮共和里中山路5號";
  const origin = geocodeResult({ formatted_address: `台灣${pickup}` });
  origin.address_components[2].long_name = "萬巒鄉";
  origin.address_components[3].long_name = "褒忠路";
  origin.address_components[4].long_name = "156";
  const target = geocodeResult({ place_id: "hospital", formatted_address: "台灣屏東縣東港鎮興台里中山路5號" });
  target.address_components[4].long_name = "5";
  target.address_components.push({ long_name: "興台里", types: ["neighborhood"] });
  const { context, calls, event } = harness(t, { geocode: query => query.includes("褒忠路") ? [origin] : [target] });
  await context.handleText(event(`${pickup}到 ${destination}`));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.confirmations[0].pickup, pickup);
  assert.equal(calls.confirmations[0].destination, destination);
  assert.equal(calls.orders.length, 0);
  await context.handleText(event(`試算車資 ${pickup}到 ${destination}`));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].destination, destination);
});

test("single pickup is allowed for rides but cannot produce a fare quote", async t => {
  const { context, calls, event } = harness(t);
  await context.handleText(event(TEMPLE));
  // v5.4.15：單一地標確認上車後問下車，不直接待確認/報價。
  assert.equal(calls.confirmations.length, 0);
  assert.equal(calls.orders.length, 0);
  assert.ok(calls.replies[0].includes("下車地點"), calls.replies[0]);
  await context.handleText(event(`試算車資 ${TEMPLE}`));
  assert.equal(calls.replies.length, 2); // 同一地點不當下車，仍請補下車地點
  assert.ok(calls.replies[1].includes("請提供下車地點"));
  assert.equal(calls.orders.length, 0);
});

test("form replies validate both addresses and retain raw non-address fields", async t => {
  const { context, calls, event } = harness(t, { form: true });
  await context.handleText(event(`上車地點：${TEMPLE}\n下車地點：謝謝\n人數：一人`));
  assert.equal(calls.formCleared, 0);
  assert.equal(calls.confirmations.length, 0);
  await context.handleText(event(`上車地點：${TEMPLE}\n下車地點：${ADDRESS}\n人數：一人\n行李：兩件`));
  assert.equal(calls.confirmations.length, 1);
  assert.equal(calls.confirmations[0].rideDetails, "人數：一人\n行李：兩件");
  assert.equal(calls.formCleared, 1);
});

test("old confirmations revalidate before any order write", async t => {
  const { context, calls, event } = harness(t, { pendingConfirmation: { parsed: { pickup: "1", destination: "" } } });
  await context.handleText(event("1"));
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.replies.length, 0);
});

test("valid single-pickup confirmation writes verified coordinates", async t => {
  const { context, calls, event } = harness(t, { pendingConfirmation: { parsed: { pickup: TEMPLE, destination: "", rideDetails: "行李：兩件" } } });
  await context.handleText(event("1"));
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0].pickup_latitude, 22.465);
  assert.equal(calls.orders[0].pickup_longitude, 120.45);
  assert.equal(calls.orders[0].ride_details, "行李：兩件");
});

test("muted quote handler applies the same strict validation", async t => {
  const { context, calls, event } = harness(t, { geocode: [geocodeResult({ partial_match: true })] });
  await context.handleMutedText(event(`試算車資 ${ADDRESS}到${TEMPLE}`));
  // v5.8.0 真人接手完全靜音：不回引導、不建單、不算路線。
  assert.equal(calls.replies.length, 0);
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.google.some(call => call.url.includes("computeRoutes")), false);
});

test("test orders and capture forwarding cannot write unverified locations", async t => {
  const { context, calls, event } = harness(t);
  await context.dispatchTestOrder(event("測試派單 1"), "測試派單 1");
  assert.equal(calls.orders.length, 0);
  const invalid = `上車地點：${TEMPLE}\n下車地點：謝謝`;
  assert.equal(await context.getValidatedCapturedRoute(event(invalid), invalid), null);
  const destinationOnly = `下車地址：${TEMPLE}`;
  assert.equal(await context.getValidatedCapturedRoute(event(destinationOnly), destinationOnly), null);
});

test("explicit test dispatch runs in a group with automatic ride detection disabled", async t => {
  const { context, calls, event } = harness(t);
  context.isRideDetectionDisabledSource = () => true;
  const request = event(`測試派單：${ADDRESS}到${TEMPLE}`);
  request.source = { type: "group", groupId: "test-group", userId: "test-user" };
  request.destination = "main-bot";
  await context.handleLineEvent(request);
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.dispatches.length, 1);
  assert.equal(calls.dispatches[0].groups.join(","), "test-group");
  assert.match(calls.dispatches[0].text, /【OTZ車隊】測試單\n訂單:OTZ-123/u);
  assert.match(calls.replies[0], /測試單已派出/u);
});

test("test dispatch without targets does not create an order", async t => {
  const { context, calls, event } = harness(t, { dispatchGroups: [] });
  await context.dispatchTestOrder(event("測試派單"), `測試派單 ${ADDRESS}`);
  assert.equal(calls.orders.length, 0);
  assert.equal(calls.dispatches.length, 0);
  assert.match(calls.replies[0], /未設定派單群組/u);
});

for (const options of [{ dispatchError: true }, { emptyDispatchResult: true }]) {
  test(`failed test dispatch cannot report delivery success (${JSON.stringify(options)})`, async t => {
    const { context, calls, event } = harness(t, options);
    await context.dispatchTestOrder(event("測試派單"), `測試派單 ${ADDRESS}`);
    assert.equal(calls.orders.length, 1);
    assert.equal(calls.dispatches.length, 1);
    assert.equal(calls.replies.length, 1);
    assert.match(calls.replies[0], /已建立，但派送未完成\n訂單：OTZ-123/u);
    assert.doesNotMatch(calls.replies[0], /測試單已派出/u);
  });
}

test("dispatch helper rejects an empty destination list before any LINE call", async () => {
  const context = vm.createContext({});
  loadFunctions(context, ["pushDispatchLineMessages"]);
  await assert.rejects(context.pushDispatchLineMessages([], "test"), /No LINE dispatch groups configured/u);
});

test("dispatch destinations retain the original group and include the added group once", () => {
  const original = "Cebe9050e93e50d49a29f58cdc28a2fe2";
  const added = "C72bb1066c19a12f1655218370fb7f30a";
  const env = {};
  const context = vm.createContext({ process: { env } });
  loadFunctions(context, ["getDispatchGroupIds"]);
  assert.equal(context.getDispatchGroupIds().join(","), `${original},${added}`);
  env.LINE_DISPATCH_GROUP_ID = original;
  assert.equal(context.getDispatchGroupIds().join(","), `${original},${added}`);
  env.LINE_DISPATCH_GROUP_ID = `${original}, ${added},${added}`;
  assert.equal(context.getDispatchGroupIds().join(","), `${original},${added}`);
});

test("formal dispatch records success and failures without retrying the order", async () => {
  const audits = [], notices = [];
  let fail = false;
  let sends = 0;
  const context = vm.createContext({ console: { log() {}, error() {} },
    getDispatchGroupIds: () => ["target"], formatDispatchOrderText: () => "order content",
    pushDispatchLineMessages: async () => {
      sends += 1;
      if (fail) throw Object.assign(new Error("LINE rejected"), { status: 429 });
      return [{ groupId: "target", account: "OTZ" }];
    },
    createAuditLog: async entry => audits.push(entry),
    scheduleDispatchSearchNotice: order => notices.push(order.id),
    orderNo: o => String(o && typeof o === "object" ? o.id : o)
  });
  loadFunctions(context, ["pushOrderToDispatchGroup", "recordOrderDispatch", "getLinePushErrorDetails"]);
  assert.equal(await context.pushOrderToDispatchGroup({ id: 331 }), true);
  assert.equal(audits[0].action, "order.dispatch_sent");
  assert.equal(audits[0].details.deliveries[0].groupId, "target");
  fail = true;
  await assert.rejects(context.pushOrderToDispatchGroup({ id: 332 }), /LINE rejected/u);
  assert.equal(audits[1].action, "order.dispatch_failed");
  assert.equal(audits[1].details.error.status, 429);
  assert.equal(sends, 2);
  assert.equal(notices.length, 1);
});

test("formal orders use the dedicated new-group format while keeping the original message", async () => {
  const original = "Cebe9050e93e50d49a29f58cdc28a2fe2";
  const added = "C72bb1066c19a12f1655218370fb7f30a";
  const sent = [];
  const context = vm.createContext({ normalizeLineText: text => text,
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    fleetBrand: fleet => `${String(fleet || "otz").toUpperCase()}車隊`,
    fleetDispatchSettings: () => ({ rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 }),
    getLinePushErrorDetails: error => ({ message: error.message }),
    pushDispatchLineMessage: async (groupId, text) => { sent.push({ groupId, text }); return { name: "OTZ" }; }
  });
  loadFunctions(context, ["pushDispatchLineMessages", "formatDispatchGroupOrderText", "dispatchFleetHeader", "dispatchSettings", "dispatchRateLine", "withDispatchMentionAll"]);
  for (const rideDetails of [null, "百回+30"]) {
    const order = { id: 343, pickup: "東港碼頭", destination: "左營高鐵", ride_details: rideDetails };
    sent.length = 0;
    const result = await context.pushDispatchLineMessages([original, added], "原群組單訊", { order });
    assert.equal(result.length, 2);
    assert.equal(sent[0].text, "@All\n原群組單訊");
    const code = rideDetails ? "01-00343" : "OTZ-000343";
    assert.equal(sent[1].text, `【OTZ車隊】\n${code}\n50/20/2\n上車地點 : 東港碼頭\n下車地點 : 左營高鐵\n+20回`);
    assert.equal(order.ride_details, rideDetails);
  }
  assert.match(context.formatDispatchGroupOrderText({ id: 343, pickup: "東港碼頭" }, added, "unused"), /下車地點 : 尚未提供\n\+20回$/u);
  sent.length = 0;
  await context.pushDispatchLineMessages([added], "訂單已取消");
  assert.equal(sent[0].text, "訂單已取消");
});

test("test orders reach LINE in the fixed new-group format without any all mention", async t => {
  const original = "Cebe9050e93e50d49a29f58cdc28a2fe2";
  const added = "C72bb1066c19a12f1655218370fb7f30a";
  const { context, calls, event } = harness(t);
  const requests = [];
  context.getDispatchGroupIds = () => [original, added];
  context.getDispatchLineAccounts = () => [{ name: "OTZ", client: {
    pushMessage: async request => { requests.push(request); return { sentMessages: [{ id: `sent-${request.to}` }] }; }
  } }];
  context.dispatchTokenCursor = 0;
  loadFunctions(context, ["pushDispatchLineMessages", "pushDispatchLineMessage", "formatDispatchGroupOrderText", "dispatchFleetHeader", "dispatchSettings", "dispatchRateLine",
    "withDispatchMentionAll", "createDispatchTextMessage", "createDispatchPlainTextMessage", "getLinePushErrorDetails"]);
  await context.dispatchTestOrder(event("測試派單"), `測試派單 ${ADDRESS}到${TEMPLE}`);
  assert.equal(calls.orders.length, 1);
  assert.equal(requests.length, 2);
  const oldMessage = requests[0].messages[0];
  assert.equal(oldMessage.type, "textV2");
  assert.match(oldMessage.text, /【OTZ車隊】測試單\n訂單:OTZ-123\n60\/20\/2/u);
  assert.equal(oldMessage.substitution.all.mentionee.type, "all");
  const newMessage = requests[1].messages[0];
  assert.equal(requests[1].to, added);
  assert.equal(newMessage.type, "text");
  assert.equal(newMessage.text, `【OTZ車隊】測試單\nOTZ-123\n50/20/2\n上車地點 : ${ADDRESS}\n下車地點 : ${TEMPLE}\n+20回`);
  assert.equal(newMessage.substitution, undefined);
  assert.doesNotMatch(newMessage.text, /@all|\{all\}/iu);
  assert.equal(calls.dispatchAudits.length, 1);
  assert.equal(calls.dispatchAudits[0].results[1].groupId, added);
  assert.equal(calls.dispatchAudits[0].results[1].messageIds[0], `sent-${added}`);
  requests.length = 0;
  await context.pushDispatchLineMessage(added, "@All\n正式派單內容");
  assert.equal(requests[0].messages[0].text, "正式派單內容");
  assert.equal(requests[0].messages[0].type, "text");
});

test("quoted order lookup binds the saved LINE message ID to its group and refuses ambiguity", async () => {
  const filters = [];
  let data = [{ entity_id: "123" }], error = null;
  const builder = {
    select() { return this; }, eq() { return this; }, in() { return this; },
    contains(column, value) { filters.push({ column, value }); return this; },
    limit: async () => ({ data, error })
  };
  const context = vm.createContext({ db: { from: () => builder } });
  const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
  const start = dbSource.indexOf("async function findDispatchQuotedOrder(");
  const end = dbSource.indexOf("export async function cancelIntakeBeforeArrival", start);
  vm.runInContext(dbSource.slice(start, end), context);
  assert.equal(await context.findDispatchQuotedOrder("target-group", "message-id"), 123);
  assert.equal(filters[0].column, "details");
  assert.equal(JSON.stringify(filters[0].value), JSON.stringify({ deliveries: [{ groupId: "target-group", messageIds: ["message-id"] }] }));
  for (const rows of [[], [{ entity_id: "123" }, { entity_id: "456" }]]) {
    data = rows;
    assert.equal(await context.findDispatchQuotedOrder("target-group", "message-id"), null);
  }
  error = new Error("Database unavailable");
  await assert.rejects(context.findDispatchQuotedOrder("target-group", "message-id"), /Database unavailable/u);
  assert.equal(await context.findDispatchQuotedOrder("target-group", null), null);
});

test("dispatch diagnostics read membership and quota without sending messages or returning credentials", async () => {
  const requests = [];
  const context = vm.createContext({ process: { env: { LINE_CHANNEL_ACCESS_TOKEN: "private-token" } },
    AbortSignal, encodeURIComponent, getIntakeGroupIds: () => ["intake-group"], getDispatchGroupIds: () => ["configured-group"],
    fetch: async (url, init) => {
      requests.push({ url, init });
      const data = url.endsWith("consumption") ? { totalUsage: 200 } :
        url.endsWith("quota") ? { type: "limited", value: 200 } : { groupId: "configured-group" };
      return { status: 200, ok: true, json: async () => data };
    }
  });
  loadFunctions(context, ["getLineDispatchStatus"]);
  const result = await context.getLineDispatchStatus();
  assert.equal(result.groups[0].accessible, true);
  assert.equal(result.quota.exhausted, true);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => !r.init.method && !r.init.body));
  assert.ok(!JSON.stringify(result).includes("private-token"));
});

test("order-specific dispatch diagnostics validate the payload without invoking push", async () => {
  const requests = [];
  const context = vm.createContext({ process: { env: { LINE_CHANNEL_ACCESS_TOKEN: "private-token" } },
    AbortSignal, encodeURIComponent, getIntakeGroupIds: () => ["intake-group"], getDispatchGroupIds: () => ["configured-group"],
    getOrder: async id => ({ id }), formatDispatchOrderText: order => `訂單:${order.id}`,
    createDispatchTextMessage: text => ({ type: "textV2", text }),
    fetch: async (url, init) => {
      requests.push({ url, init });
      return { status: 200, ok: true, json: async () => ({}) };
    }
  });
  loadFunctions(context, ["getLineDispatchStatus"]);
  const result = await context.getLineDispatchStatus(331);
  assert.equal(result.validation.orderId, 331);
  assert.equal(result.validation.status, 200);
  const posts = requests.filter(r => r.init.method === "POST");
  assert.equal(posts.length, 1);
  assert.ok(posts[0].url.endsWith("/message/validate/push"));
  assert.equal(JSON.parse(posts[0].init.body).messages[0].text, "訂單:331");
  assert.ok(requests.every(r => !r.url.endsWith("/message/push")));
});
import { postalSuffixResult } from "./fixtures/locations.js";
