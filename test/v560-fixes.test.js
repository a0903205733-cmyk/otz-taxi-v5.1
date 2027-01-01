import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync} from "node:fs";
import vm from "node:vm";
import { sanitizeAiResult, extractAiAmounts} from "../src/ai.js";
import { getMainBotId, sanitizeDispatchField} from "../src/group-intake.js";
import { quoteFlex} from "../src/messages.js";
import { normalizeFleet, fleetCustomerLineId} from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const driverHtml = readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");

function loadFunctions(context, names) {
for (const name of names) {
const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
assert.ok(start >= 0, name);
const rest = serverSource.slice(start + 1);
const next = rest.search(/^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const [A-Z_]+ =/m);
vm.runInContext(serverSource.slice(start, next < 0? undefined: start + 1 + next), context);
}
return context;
}
const orderNoStub = (o, f) =>
`${String(f || (o && typeof o === "object"? o.fleet: "") || "otz").toUpperCase()}-${String(o && typeof o === "object"? o.id: o).padStart(6, "0")}`;

// ---- B4/B9 AI 護欄 ----
test("B4 AI guard: fullwidth/NT$/chinese/no-unit amounts and dispatch claims blocked", () => {
for (const reply of ["這趟是６００", "NT$600 喔", "$600", "六百元", "車資約六百",
"車資約600", "600就好，這趟載您去", "司機在路上囉", "快到了",
"幫您訂好車了", "派車中請稍等", "尋車中", "派得到車放心"]) {
const result = sanitizeAiResult({ reply, intent: "x", escalate: false}, "問", { fleet: "otz"});
assert.doesNotMatch(result.reply, /600|六百|在路上|快到了|訂好|派車中|尋車中|派得到/u, reply);
}
assert.ok(extractAiAmounts("NT$1,200").includes(1200));
// 非金額數字不誤攔
const ok = sanitizeAiResult(
{ reply: "左營高鐵四樓集合，免費等5分鐘", intent: "x", escalate: false}, "問", { fleet: "otz"});
assert.match(ok.reply, /四樓/u);
});

test("B9 AI allowlist is per-fleet only", () => {
const otz = sanitizeAiResult(
{ reply: "起跳90元、低消120元、取消費200元", intent: "x", escalate: false}, "問", { fleet: "otz"});
assert.doesNotMatch(otz.reply, /90元/u);
const syd = sanitizeAiResult(
{ reply: "起跳90元、低消150元、取消費200元", intent: "x", escalate: false}, "問", { fleet: "syd"});
assert.match(syd.reply, /90元/u);
const ntr = sanitizeAiResult(
{ reply: "起跳100元、低消120元", intent: "x", escalate: false}, "問", { fleet: "ntr"});
assert.match(ntr.reply, /120元/u);
const ntrBorrow = sanitizeAiResult(
{ reply: "低消150元", intent: "x", escalate: false}, "問", { fleet: "ntr"});
assert.doesNotMatch(ntrBorrow.reply, /150元/u);
});

// ---- D10 / quoteFlex settings ----
test("D10 getMainBotId uses fleet config token and degrades to empty on failure", async () => {
const saved = {...process.env};
const savedFetch = globalThis.fetch;
try {
process.env.LINE_CHANNEL_ACCESS_TOKEN_OTZ = "token-v560-a";
delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
let seenAuth = "";
globalThis.fetch = async (_url, init) => {
seenAuth = init.headers.Authorization;
return { ok: true, json: async () => ({ userId: "main-bot-v560"})};
};
assert.equal(await getMainBotId(), "main-bot-v560");
assert.equal(seenAuth, "Bearer token-v560-a");
process.env.LINE_CHANNEL_ACCESS_TOKEN_OTZ = "token-v560-b";
globalThis.fetch = async () => { throw new Error("network down");};
assert.equal(await getMainBotId(), "");
} finally {
process.env = saved;
globalThis.fetch = savedFetch;
}
assert.match(serverSource, /mainBotId && event/u);
});

test("quoteFlex uses passed settings for min fare", () => {
const order = { id: 1, fleet: "otz", pickup: "東港", destination: "左營高鐵",
estimated_fare: 600, distance_km: 20, duration_min: 30, base_fare: 60,
mileage_fare: 400, time_fare: 60, toll: 0, night_surcharge: 0};
assert.match(JSON.stringify(quoteFlex(order, { min_fare: 180})), /180 元/u);
assert.match(JSON.stringify(quoteFlex(order)), /100 元/u);
});

// ---- B1/B5/D8/D4 postback ----
function postbackContext(options = {}) {
const replies = [], updates = [], audits = [], remembered = [];
let order = options.order || { id: 10, fleet: "otz", status: "awaiting_customer",
customer_line_id: "owner", pickup: "東港", destination: "左營高鐵", ride_details: null};
const context = loadFunctions(vm.createContext({
console: { error() {}}, URLSearchParams,
currentFleet: () => "otz", normalizeFleet, fleetCustomerLineId,
getOrder: async () => ({...order}),
updateOrder: async (id, values) => { updates.push(values); order = {...order,...values}; return {...order};},
clearPendingQuoteOrder() {}, clearDispatchSearchPromptForOrder() {},
createAuditLog: async entry => audits.push(entry),
pushOrderToDispatchGroup: options.push || (async () => true),
scheduleDispatchSearchNotice() {},
isBlacklistedLineCustomer: async () => Boolean(options.blacklist),
getRecentRideDispatch: () => options.recent || null,
rememberRecentRideDispatch: (_e, o) => remembered.push(o.id),
reply: async (_t, text) => replies.push(text),
orderNo: orderNoStub,
formatCustomerRideSummary: () => "摘要",
getRideSearchNotice: () => "尋車中提示",
logLinePushError() {}
}), ["isOrderOwnedByEvent", "handlePostback"]);
const event = (action, userId = "owner") => ({
type: "postback", postback: { data: `action=${action}&id=10`},
source: { type: "user", userId}, replyToken: "r"
});
return { context, replies, updates, audits, remembered, event, getOrder: () => order};
}

test("B1 quote cancel: owner+awaiting only, prefixed id accepted, audit written", async () => {
let h = postbackContext();
await h.context.handlePostback(h.event("cancel", "stranger"));
assert.deepEqual(h.replies, ["這筆訂單已處理。"]);
assert.equal(h.updates.length, 0);

h = postbackContext({ order: { id: 10, fleet: "ntr", status: "pending", customer_line_id: "ntr:owner"}});
await h.context.handlePostback(h.event("cancel"));
assert.deepEqual(h.replies, ["這筆訂單已處理。"]);
assert.equal(h.updates.length, 0);

h = postbackContext({ order: { id: 10, fleet: "ntr", status: "awaiting_customer", customer_line_id: "NTR:owner"}});
// fleet mismatch (event otz vs order ntr) must reject even with prefixed id
await h.context.handlePostback(h.event("cancel"));
assert.deepEqual(h.replies, ["這筆訂單已處理。"]);

h = postbackContext();
await h.context.handlePostback(h.event("cancel"));
assert.match(h.replies[0], /已取消訂單 OTZ-000010/u);
assert.equal(h.getOrder().status, "cancelled");
assert.ok(h.audits.some(a => a.action === "order.cancel_quote"));
});

test("B1/B5/D8/D4 confirm: ownership, blacklist, recent guard, dispatch failure honesty", async () => {
let h = postbackContext();
await h.context.handlePostback(h.event("confirm", "stranger"));
assert.deepEqual(h.replies, ["這筆訂單已處理。"]);
assert.equal(h.updates.length, 0);

h = postbackContext({ blacklist: true});
await h.context.handlePostback(h.event("confirm"));
assert.match(h.replies[0], /無法使用自動叫車/u);
assert.equal(h.updates.length, 0);

h = postbackContext({ recent: { orderId: 9, fleet: "otz"}});
await h.context.handlePostback(h.event("confirm"));
assert.match(h.replies[0], /5 分鐘內已建立派單/u);
assert.equal(h.updates.length, 0);

h = postbackContext({ push: async () => { throw Object.assign(new Error("fail"), { results: []});}});
await h.context.handlePostback(h.event("confirm"));
assert.match(h.replies[0], /派單群組通知失敗/u);
assert.doesNotMatch(h.replies[0], /已進入派單系統/u);
assert.deepEqual(h.remembered, [10]);

h = postbackContext({ push: async () => { throw Object.assign(new Error("fail"), { results: [{ groupId: "g1"}]});}});
await h.context.handlePostback(h.event("confirm"));
assert.match(h.replies[0], /通知部分失敗/u);

h = postbackContext();
await h.context.handlePostback({ type: "postback", postback: { data: "action=bogus&id=10"},
source: { type: "user", userId: "owner"}, replyToken: "r"});
assert.match(h.replies[0], /重新提供上下車地點/u);
});

// ---- B2 cancel intent ----
test("B2 cancel intent detection excludes fee questions and negations", () => {
const context = loadFunctions(vm.createContext({}), ["isCustomerCancelIntent"]);
for (const text of ["取消叫車", "我要取消", "取消訂單", "先不用了", "不用車了", "幫我取消這筆"]) {
assert.equal(context.isCustomerCancelIntent(text), true, text);
}
for (const text of ["取消費多少", "怎麼取消", "不要取消", "可以取消嗎"]) {
assert.equal(context.isCustomerCancelIntent(text), false, text);
}
});

test("B2 text cancel: latest active cancelled + dispatch notified; none escalates", async () => {
const replies = [], pushes = [], handoffs = [], updates = [];
const orders = [
{ id: 5, fleet: "otz", status: "completed", customer_line_id: "owner", created_at: "2026-12-20T03:00:00Z"},
{ id: 6, fleet: "otz", status: "pending", customer_line_id: "owner", pickup: "東港", created_at: "2026-12-20T02:00:00Z"},
{ id: 7, fleet: "otz", status: "awaiting_customer", customer_line_id: "other", created_at: "2026-12-20T04:00:00Z"}
];
const context = loadFunctions(vm.createContext({
console: { error() {}},
currentFleet: () => "otz", normalizeFleet, fleetCustomerLineId,
listOrders: async () => orders,
updateOrder: async (id, values) => { updates.push([id, values]); return {...orders.find(o => o.id === id),...values};},
clearDispatchSearchPromptForOrder() {}, clearPendingQuoteOrder() {},
createAuditLog: async () => {},
pushDispatchLineMessages: async (ids, text) => pushes.push({ ids, text}),
getDispatchGroupIds: () => ["dispatch-group"],
startHumanHandoff: async (key, reason) => handoffs.push([key, reason]),
getLineSourceKey: () => "user:owner",
reply: async (_t, text) => replies.push(text),
orderNo: orderNoStub, logLinePushError() {}
}), ["sanitizeDispatchField", "handleCustomerCancelIntent"]);
const event = { source: { type: "user", userId: "owner"}, replyToken: "r"};
await context.handleCustomerCancelIntent(event);
assert.equal(updates[0][0], 6);
assert.equal(pushes.length, 1);
assert.match(pushes[0].text, /此單已取消/u);
assert.match(replies[0], /已取消訂單 OTZ-000006/u);

orders.length = 0;
await context.handleCustomerCancelIntent(event);
assert.equal(handoffs.length, 1);
assert.match(replies[1], /已通知真人客服/u);
});

// ---- B3 location / B6 ignored / pending cancel=2 ----
function handleTextContext(options = {}) {
const replies = [];
const context = loadFunctions(vm.createContext({
console: { log() {}, error() {}},
listSettings: async () => options.settings || {},
isDispatchBotTagged: () => false,
isDispatchTestCommand: () => false,
getPendingDispatchSearchPrompt: () => null,
extractMapsLink: () => null,
getPendingRideConfirmation: () => options.pending || null,
clearPendingRideConfirmation() {},
clearPendingMapsPickup() {},
isFareQuoteKeyword: text => text === "試算車資",
isFareQuoteInlineRequest: () => false,
isRideRequestOnlyText: () => false,
extractSingleAddressPickup: () => null,
getPendingMapsPickup: () => null,
parseRideFormSubmission: () => ({ pickup: "", destination: ""}),
shouldEscalateByRule: () => false,
getPendingRideFormReply: () => null,
extractSinglePickupCandidate: () => null,
parseReservationText: () => null,
getPendingRideTime: () => null,
parseVehicleRequirement: () => null,
parseRideRequest: () => ({ pickup: "", destination: ""}),
isPriceQuestion: () => false,
isGeneralQuestionText: () => false,
getPendingQuoteOrder: () => null,
rememberFareQuoteIntent() {},
reply: async (_t, text) => replies.push(text)
}), ["isCustomerCancelIntent", "handleText", "continueVerifiedRoute"]);
const event = text => ({ type: "message", message: { type: "text", text},
source: { type: "user", userId: "owner"}, replyToken: "r"});
return { context, replies, event};
}

test("B6 ignored keywords at handleText start; fare keyword still guides", async () => {
const h = handleTextContext({ settings: { ignored_keywords: ["常見問題", "試算車資"]}});
await h.context.handleText(h.event("常見問題"));
assert.equal(h.replies.length, 0);
await h.context.handleText(h.event("試算車資"));
assert.deepEqual(h.replies, ["請問上下車地點"]);
assert.doesNotMatch(serverSource, /\["常見問題", "試算車資", "應徵司機"\]/u);
});

test("B2 pending-confirmation cancel intent acts as reply 2", async () => {
const h = handleTextContext({ pending: { parsed: { pickup: "東港"}, createdAt: Date.now()}});
await h.context.handleText(h.event("我要取消"));
assert.deepEqual(h.replies, ["已取消叫車。"]);
});

test("B3 LINE location sets pickup via validateCoordinates; muted classifies ride", async () => {
const replies = [];
const pendingMapsPickups = new Map();
const context = loadFunctions(vm.createContext({
console: { error() {}},
process: { env: {}},
pendingMapsPickups,
getRideConfirmationKey: () => "k",
validateCoordinates: async (lat, lng, _key, label) => {
if (lat > 26) throw Object.assign(new Error("outside"), { diagnostics: { reason: "outside"}});
return { query: label, formattedAddress: "屏東縣東港鎮", location: { latitude: lat, longitude: lng}};
},
reply: async (_t, text) => replies.push(text)
}), ["isCustomerCancelIntent", "classifyMutedText", "handleLocationMessage"]);
const event = { type: "message", source: { type: "user", userId: "owner"}, replyToken: "r",
message: { type: "location", latitude: 22.46, longitude: 120.45, title: "東港碼頭", address: "屏東縣東港鎮"}};
await context.handleLocationMessage(event);
assert.match(replies[0], /收到上車地點：東港碼頭/u);
assert.equal(pendingMapsPickups.get("k").label, "東港碼頭（屏東縣東港鎮）");
assert.equal(context.classifyMutedText(event, ""), "ride");
event.message = {...event.message, latitude: 35};
await context.handleLocationMessage(event);
assert.match(replies[1], /不在我們的服務範圍/u);
});

// ---- B5/D8/D4 createLineRideOrder ----
function createContext(options = {}) {
const replies = [], orders = [], remembered = [];
const context = loadFunctions(vm.createContext({
console: { error() {}},
process: { env: {}},
currentFleet: () => "otz",
currentFareSettings: settings => settings || {},
isIntakeGroup: () => Boolean(options.intake),
isBlacklistedLineCustomer: async () => Boolean(options.blacklist),
getRecentRideDispatch: () => options.recent || null,
rememberRecentRideDispatch: (_e, o) => remembered.push(o.id),
getVerifiedRideInput: async parsed => parsed,
classifyRideSchedule: () => ({ isReservation: false, scheduledAt: null}),
getRouteBetweenLocations: async () => ({ distanceKm: 10, durationMin: 15,
originLocation: { latitude: 22.4, longitude: 120.4}, destinationLocation: null}),
getRoute: async () => ({ distanceKm: 10, durationMin: 15, originLocation: null, destinationLocation: null}),
isDonggangTownTrip: () => false, isDonggangNightFareTime: () => false,
calculateDonggangTownFare: () => ({ estimatedFare: 150, baseFare: 60, mileageFare: 0, timeFare: 0, nightSurcharge: 0}),
calculateFare: () => ({ estimatedFare: 300, baseFare: 60, mileageFare: 200, timeFare: 40, nightSurcharge: 0}),
resolveVehicleRequirement: () => ({ passengers: null}),
fleetSurcharge: () => ({ total: 0, items: []}),
computeVehicleSurcharge: () => ({ total: 0, items: []}),
mergeRideDetailsWithVehicle: details => details || "",
fleetCode: () => "OTZ",
createOrder: async values => { orders.push(values); return {...values, id: 42};},
clearFareQuoteIntent() {},
saveIntakeSource: async () => {},
getDispatchGroupIds: () => ["dispatch-group"],
pushOrderToDispatchGroup: options.push || (async () => true),
scheduleDispatchSearchNotice() {},
formatCustomerRideSummary: () => "摘要",
getRideSearchNotice: () => "尋車提示",
reply: async (_t, text) => replies.push(text),
replyMessages: async (_t, messages) => replies.push(messages),
rememberPendingQuoteOrder() {},
quoteFlex: order => ({ type: "flex", order}),
vehicleRequirementLabel: () => "",
orderNo: orderNoStub, logLinePushError() {}
}), ["createLineRideOrder"]);
const parsed = { pickup: "東港", destination: "左營高鐵", rideDetails: options.rideDetails || "",
verifiedLocations: { pickup: { location: { latitude: 22.4, longitude: 120.4}},
destination: { location: { latitude: 22.6, longitude: 120.3}}}};
const event = { source: options.intake
? { type: "group", groupId: "intake", userId: "sender"}
: { type: "user", userId: "owner"},
replyToken: "r", message: { type: "text", text: "東港到左營高鐵", id: "m1"}};
return { context, replies, orders, remembered, parsed, event};
}

test("B5/D8 create order: blacklist and 5-min guard sunk into createLineRideOrder", async () => {
let h = createContext({ blacklist: true});
await h.context.createLineRideOrder(h.event, h.parsed, false, {});
assert.match(h.replies[0], /無法使用自動叫車/u);
assert.equal(h.orders.length, 0);

h = createContext({ recent: { orderId: 9, fleet: "otz"}});
await h.context.createLineRideOrder(h.event, h.parsed, false, {});
assert.match(h.replies[0], /5 分鐘內已建立派單/u);
assert.equal(h.orders.length, 0);
});

test("D4 create order dispatch failure is explicit and recent recorded on creation", async () => {
const h = createContext({ push: async () => {
throw Object.assign(new Error("fail"), { results: [{ groupId: "g1"}]});
}});
await h.context.createLineRideOrder(h.event, h.parsed, false, {});
assert.match(h.replies[0], /派單群組通知部分失敗/u);
assert.deepEqual(h.remembered, [42]);

const intake = createContext({ intake: true, rideDetails: "百回+30",
push: async () => { throw Object.assign(new Error("fail"), { results: []});}});
await intake.context.createLineRideOrder(intake.event,
{ pickup: "東港", destination: "", rideDetails: "百回+30"}, false, {}, { intake: true});
assert.match(intake.replies[0], /已建立，但派單群組通知失敗/u);
assert.notEqual(intake.replies[0], "好");
});

// ---- D1/D2 dispatch format ----
test("D1 sanitize: literal newline, braces, @All, 百回+30, fullwidth forgery", () => {
const context = loadFunctions(vm.createContext({}),
["sanitizeDispatchField", "sanitizeRideDetailsForDispatch"]);
const cleaned = context.sanitizeRideDetailsForDispatch(
"備註：正常\n訂單：OTZ-999999\\n上車地點:假地點\n{all}集合\n@All 出發\n百回+30\nＯＴＺ-１２３４５６\n５０／２０／２");
for (const line of cleaned.split("\n").slice(1)) {
assert.ok(!/^(?:訂單|上車地點|@|百回)/u.test(line), line);
}
assert.ok(!cleaned.includes("{all}"), cleaned);
assert.ok(cleaned.includes("備註：正常"), cleaned);
assert.equal(context.sanitizeDispatchField("東港\\n訂單:OTZ-1 {all}"), "東港 訂單:OTZ-1 all");
assert.equal(sanitizeDispatchField("東港\r\n碼頭"), "東港 碼頭");
});

test("D2 dedicated group format includes reservation time and passengers", () => {
const context = loadFunctions(vm.createContext({
normalizeLineText: text => text,
formatTaipeiScheduleLabel: () => "12月21日（週一）04:30",
orderNo: orderNoStub,
fleetBrand: () => "OTZ車隊",
fleetDispatchSettings: () => ({ rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20}),
cachedSettings: {}
}), ["sanitizeDispatchField", "sanitizeRideDetailsForDispatch", "dispatchFleetHeader",
"dispatchSettings", "dispatchRateLine", "compactDispatchDetails", "formatDispatchGroupOrderText"]);
const text = context.formatDispatchGroupOrderText({
id: 7, fleet: "otz", pickup: "東港\\n假行", destination: "左營高鐵",
is_reservation: true, scheduled_at: "2026-12-20T20:30:00Z", passengers: 3,
ride_details: "特殊要求：安靜"
}, "C72bb1066c19a12f1655218370fb7f30a", "");
assert.match(text, /預約:/u);
assert.match(text, /需求:安靜、3人/u);
assert.ok(!text.includes("\n假行"), text);
});

// ---- D3 test dispatch ----
test("D3 test dispatch permission and ride_details marker", async () => {
const replies = [], orders = [];
const make = env => loadFunctions(vm.createContext({
console: { error() {}, log() {}},
process: { env},
getDispatchGroupIds: () => ["dispatch-group"],
isIntakeGroup: () => false,
getVerifiedRideInput: async parsed => parsed,
parseRideRequest: () => ({ pickup: "東港", destination: "左營高鐵", passengers: null, rideTime: ""}),
listSettings: async () => ({}),
currentFleet: () => "otz",
currentFareSettings: settings => settings || {},
calculateFare: () => ({ baseFare: 60, estimatedFare: 100}),
createOrder: async values => { orders.push(values); return {...values, id: 3};},
dispatchFleetHeader: () => "測試單",
dispatchRateLine: () => "60/20/2",
normalizeLineText: text => text,
pushDispatchLineMessages: async () => [{ groupId: "dispatch-group", account: "OTZ"}],
recordOrderDispatch: async () => {},
reply: async (_t, text) => replies.push(text),
orderNo: orderNoStub, logLinePushError: (label, error) => { throw error; }
}), ["envIdSet", "sanitizeDispatchField", "isDispatchTestAllowed", "dispatchTestOrder"]);
const privateEvent = { source: { type: "user", userId: "customer"}, replyToken: "r"};
await make({}).dispatchTestOrder(privateEvent, "測試派單 東港到左營高鐵");
assert.match(replies[0], /僅限派單群組或授權帳號/u);
assert.equal(orders.length, 0);
await make({ TEST_DISPATCH_USER_IDS: "boss, other"})
.dispatchTestOrder({ source: { type: "user", userId: "boss"}, replyToken: "r"}, "測試派單 東港");
assert.equal(orders.length, 1);
assert.equal(orders[0].ride_details, "測試單");
});

// ---- D5/D6 claim parsing and groups ----
test("D5 claim parsing: minutes 1-60, 7-digit seq, pink/rice colors, no cross-line loose", () => {
const context = loadFunctions(vm.createContext({}),
["parseDispatchCompletionText", "parseDispatchCompletionSegment"]);
const parse = context.parseDispatchCompletionText;
assert.equal(parse("OTZ-1234567\n1234/粉/60").orderId, 1234567);
assert.equal(parse("OTZ-1234567\n1234/粉/60").color, "粉");
assert.equal(parse("1234/米/5").color, "米");
assert.equal(parse("1234/白/0").fourDigits, "");
assert.equal(parse("1234/白/61").fourDigits, "");
assert.equal(parse("1234/白/60").twoDigits, "60");
// loose data scattered across lines must not combine
assert.equal(parse("車牌1234\n白色\n12分鐘").fourDigits, "");
// slash claim on earlier line accepted, loose non-last rejected
assert.equal(parse("1234/白/12\n謝謝").fourDigits, "1234");
assert.equal(parse("1234 白 12\n謝謝").fourDigits, "");
// fullwidth digits/slash
assert.equal(parse("１２３４／白／１２").fourDigits, "1234");
});

test("D6 claim only in dispatch/intake groups; awaiting cannot complete; intake prompt", async () => {
const replies = [];
let order = { id: 10, fleet: "otz", status: "awaiting_customer", customer_line_id: "owner"};
const context = loadFunctions(vm.createContext({
console: { error() {}},
getDispatchGroupIds: () => ["dispatch-group"],
isIntakeGroup: event => event.source?.groupId === "intake-group",
formatIntakeDispatch: () => null,
findDispatchQuotedOrder: async () => null,
getOrder: async () => ({...order}),
completeDispatchOrder: async () => ({...order, status: "completed"}),
clearDispatchSearchPromptForOrder() {},
createAuditLog: async () => {},
notifyCustomer: async () => {},
getLineNickname: async () => "driver",
logLinePushError() {},
orderNo: orderNoStub,
reply: async (_t, text) => replies.push(text),
replyMentionUser: async (_t, _u, _l, text) => replies.push(text)
}), ["handleDispatchBotTagged", "normalizeMainBotMention", "isOnlyDispatchBotMention",
"parseDispatchCompletionText", "parseDispatchCompletionSegment", "isDispatchArrivalText",
"isDispatchBotTagged"]);
const event = groupId => ({ replyToken: "r", destination: "main-bot",
source: { type: "group", groupId, userId: "driver"},
message: { type: "text", text: "OTZ-000010 1234/白/12",
mention: { mentionees: [{ type: "user", userId: "main-bot", isSelf: true, index: 0, length: 4}]}}});
assert.equal(context.isDispatchBotTagged(event("random-group"), "OTZ-000010"), false);
await context.handleDispatchBotTagged(event("random-group"), "OTZ-000010 1234/白/12");
assert.match(replies[0], /派單群組/u);
await context.handleDispatchBotTagged(event("dispatch-group"), "OTZ-000010 1234/白/12");
assert.match(replies[1], /報價待確認/u);
order = {...order, status: "pending"};
await context.handleDispatchBotTagged(event("intake-group"), "1234/白/12");
assert.match(replies[2], /缺少訂單編號/u);
assert.match(replies[2], /不會建立新單/u);
assert.match(dbSource, /\.eq\("status", "pending"\)/u);
});

// ---- D7 search notice ----
test("D7 reservation search notice starts in 30-min window; intake excluded; cancel notifies", async t => {
t.mock.timers.enable({ apis: ["setTimeout"]});
const notices = [], pushes = [], replies = [];
const order = { id: 8, fleet: "otz", status: "pending", customer_line_id: "owner",
is_reservation: true, scheduled_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
pickup: "東港"};
const context = loadFunctions(vm.createContext({
console: { error() {}}, setTimeout, clearTimeout,
dispatchSearchTimers: new Map(),
pendingDispatchSearchPrompts: new Map(),
DISPATCH_SEARCH_NOTICE_MS: 10 * 60 * 1000,
DISPATCH_SEARCH_PROMPT_TTL_MS: 30 * 60 * 1000,
getOrder: async () => ({...order}),
updateOrder: async (id, values) => ({...order,...values}),
notifyCustomer: async () => notices.push(1),
createAuditLog: async () => {},
pushDispatchLineMessages: async (ids, text) => pushes.push(text),
getDispatchGroupIds: () => ["dispatch-group"],
clearPendingDispatchSearchPrompt() {},
reply: async (_t, text) => replies.push(text),
orderNo: orderNoStub, logLinePushError() {},
getLineCustomerKey: userId => `user:${userId}`,
currentFleet: () => "otz"
}), ["sanitizeDispatchField", "scheduleDispatchSearchNotice", "rememberPendingDispatchSearchPrompt",
"clearDispatchSearchPromptForOrder", "cleanupPendingDispatchSearchPrompts", "cancelDispatchSearch"]);
context.scheduleDispatchSearchNotice(order);
t.mock.timers.tick(10 * 60 * 1000);
await Promise.resolve();
assert.equal(notices.length, 0);
t.mock.timers.tick(80 * 60 * 1000);
for (let i = 0; i < 10; i += 1) await Promise.resolve();
assert.equal(notices.length, 1);

context.scheduleDispatchSearchNotice({...order, id: 9, ride_details: "百回+30"});
t.mock.timers.tick(3 * 60 * 60 * 1000);
await Promise.resolve();
assert.equal(notices.length, 1);

await context.cancelDispatchSearch(
{ source: { type: "user", userId: "owner"}, replyToken: "r"}, { orderId: 8});
assert.equal(pushes.length, 1);
assert.match(pushes[0], /此單已取消/u);
assert.match(replies[0], /已取消訂單/u);
});

// ---- D9 capture ----
test("D9 capture whitelist by CAPTURE_USER_IDS, nickname fallback with warning", async () => {
const pushes = [], warnings = [];
const make = env => loadFunctions(vm.createContext({
console: { log() {}, warn: msg => warnings.push(msg), error() {}},
process: { env},
DEFAULT_LINE_TEST_ALLOWED_NAMES: ["輝”>Σ", "甯", "K", "EP"],
currentFleet: () => "otz",
getLineNickname: async () => "K",
getLineMessageBody: () => "東港到左營高鐵",
getValidatedCapturedRoute: async () => ({ pickup: "東港", destination: "左營高鐵"}),
formatCapturedLineMessage: values => `${values.pickup}到${values.destination}`,
normalizeLineText: text => text,
pushLineMessage: async (to, messages) => pushes.push({ to, messages}),
logLinePushError: (label, error) => { throw error; }
}), ["envIdSet", "getLineCaptureAllowedNames", "forwardAllowedWindowMessage"]);
const event = userId => ({ type: "message", source: { type: "user", userId},
message: { type: "text", text: "東港到左營高鐵"}});
await make({ CAPTURE_USER_IDS: "allowed-id"}).forwardAllowedWindowMessage(event("someone-else"));
assert.equal(pushes.length, 0);
await make({ CAPTURE_USER_IDS: "allowed-id"}).forwardAllowedWindowMessage(event("allowed-id"));
assert.equal(pushes.length, 1);
await make({}).forwardAllowedWindowMessage(event("anyone"));
assert.equal(pushes.length, 2);
assert.ok(warnings.some(msg => msg.includes("CAPTURE_USER_IDS")));
});

// ---- A1/A2/A3/A5/A10 + source guards ----
test("A1 root legacy server.js removed; version 5.6.6", () => {
assert.equal(existsSync(new URL("../server.js", import.meta.url)), false);
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(pkg.version, "5.11.80");
assert.match(serverSource, /V5\.11\.80/u);
});

test("A2 stripPasswordHash recurses arrays and SSE payloads", () => {
const context = loadFunctions(vm.createContext({}), ["stripPasswordHash"]);
const cleaned = context.stripPasswordHash({
table: "drivers", new: { id: 1, password_hash: "secret"},
old: [{ id: 2, password_hash: "secret2"}]
});
assert.ok(!JSON.stringify(cleaned).includes("password_hash"));
assert.ok(!JSON.stringify(cleaned).includes("secret"));
assert.match(serverSource, /stripPasswordHash\(drivers\.map/u); // v5.6.6 後台司機附定位欄位後仍去除 password_hash
assert.match(serverSource, /stripPasswordHash\(await enrichDriverFleet\(updated\)\)/u); // v5.7.2 附車隊後仍去除
});

test("A3 driverJwtAuth checks DB is_active", async () => {
const make = active => loadFunctions(vm.createContext({
jwt: { verify: () => ({ driverId: 1})},
process: { env: {}},
getDriverById: async () => ({ id: 1, is_active: active})
}), ["driverJwtAuth"]);
const run = async context => {
let status = 0, nexted = false;
const req = { get: () => "Bearer token"};
const res = { status(code) { status = code; return this;}, json() { return this;}};
await context.driverJwtAuth(req, res, () => { nexted = true;});
return { status, nexted};
};
assert.deepEqual(await run(make(false)), { status: 401, nexted: false});
assert.deepEqual(await run(make(true)), { status: 0, nexted: true});
});

test("A5 driver page nav uses data-attribute delegation, no inline nav onclick", () => {
assert.doesNotMatch(driverHtml, /onclick="nav\(/u);
assert.match(driverHtml, /data-nav=/u);
assert.match(driverHtml, /addEventListener\("click"/u);
});

test("A10 nearby filter rejects null coordinates before Number conversion", async () => {
let etaCalls = 0;
const context = loadFunctions(vm.createContext({
console: { error() {}},
process: { env: {}},
pickupEtaCache: new Map(),
LOCATION_MAX_AGE_MS: 120000, ETA_CACHE_MS: 300000, PICKUP_ETA_LIMIT_MINUTES: 20,
getPickupEtaMinutes: async () => { etaCalls += 1; return { durationMin: 5, distanceKm: 2};}
}), ["filterNearbyPickupOrders"]);
const driver = { current_latitude: 22.4, current_longitude: 120.4,
last_location_at: new Date().toISOString()};
assert.equal((await context.filterNearbyPickupOrders(driver, [{ id: 1, pickup_latitude: null, pickup_longitude: null}])).length, 0);
assert.equal((await context.filterNearbyPickupOrders({...driver, current_latitude: null}, [{ id: 1, pickup_latitude: 22.4, pickup_longitude: 120.4}])).length, 0);
assert.equal(etaCalls, 0);
});

test("A4/A6/A7 admin guards present in routes", () => {
assert.match(serverSource, /車牌已存在，請聯絡管理員確認/u);
assert.match(serverSource, /自助註冊直接啟用[\s\S]*?is_active: true/u);
assert.match(serverSource, /fleet: source\.fleet \|\| "otz",\s*\n\s*ride_details: source\.ride_details/u);
assert.match(serverSource, /pushOrderToDispatchGroup\(duplicate\)/u);
assert.match(serverSource, /already_paid: true/u);
assert.match(serverSource, /收款金額須為大於 0 的整數/u);
assert.match(serverSource, /最終車資須為大於 0 的整數/u);
assert.match(serverSource, /車資須為大於 0 的整數/u);
assert.match(serverSource, /allowedFrom/u);
assert.match(serverSource, /numericRules/u);
assert.match(serverSource, /line\.resume_all/u);
assert.match(serverSource, /line\.dispatch_test/u);
assert.match(serverSource, /line\.main_push_test/u);
assert.match(serverSource, /找不到車輛/u);
});
