import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync} from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
import {
normalizeFleet, fleetBrand, fleetCode, getFleetChannelConfig,
fleetFareSettings, fleetCustomerLineId, fleetScopedKey, applyFleetBrand,
fleetCancellationPolicyText, fleetWaitingPolicyText,
fleetReservationCancelReminder, fleetDispatchSettings, orderFleet
} from "../src/fleets.js";
import { calculateFare, calculateDonggangTownFare} from "../src/fare.js";
import { orderNo, quoteFlex, pickupOnlyFlex} from "../src/messages.js";
import { sanitizeAiResult} from "../src/ai.js";
import { isRideRequestOnlyText, formatTaipeiScheduleLabel} from "../src/parser.js";
import { computeVehicleSurcharge, formatSurchargeLines} from "../src/vehicle-surcharge.js";

// v5.6.3 十輪嚴格測試第 3-4 輪回歸：
// 第3輪歷史重播（種子 2026122034，60 對話/1,260 則，AI 關/開 mock）修復；
// 第4輪三車隊一致性與隔離。情境皆去識別化，不含客人個資。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
function loadFunctions(context, names) {
for (const name of names) {
const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
assert.ok(start >= 0, name);
const rest = serverSource.slice(start + 1);
const next = rest.search(/^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const |^let /m);
vm.runInContext(serverSource.slice(start, next < 0? undefined: start + 1 + next), context);
}
return context;
}
const currentFleet = event => normalizeFleet(event?.fleet);

// ---- 第3輪：重播發現 ----

test("round3: luggage FAQ renders surcharge amounts, no literal template", () => {
const context = loadFunctions(vm.createContext({
currentFareSettings: () => fleetFareSettings({}, "otz", {}),
fleetWaitingPolicyText, fleetCancellationPolicyText
}), ["generalFaqReplyText"]);
const reply = context.generalFaqReplyText("行李兩件可以嗎");
assert.match(reply, /七人座 \+350 元/);
assert.match(reply, /五人以上 \+100 元/);
assert.ok(!reply.includes("${"), reply);
});

test("round3: booking-intent-only texts get the form, not silence", async () => {
for (const text of ["預約叫車", "訂車", "約車", "幫我派車", "需要用車", "我要叫車"]) {
assert.equal(isRideRequestOnlyText(text), true, text);
}
// 裸「預約」走既有預約流程問時間（v549），不進表單
for (const text of ["我要預約", "想預約", "我要預約明天早上8點",
"預約明天東港到左營高鐵", "派車到東港"]) {
assert.equal(isRideRequestOnlyText(text), false, text);
}
const replies = [];
const context = loadFunctions(vm.createContext({
console: { log() {}, error() {}},
currentFleet: () => "otz",
loadSettings: async () => ({}),
isHumanServiceRequest: () => false,
isOversizeVehicleOrBargainRequest: () => false,
isDispatchBotTagged: () => false,
isPaymentNoticeText: () => false,
isCustomerCancelIntent: () => false,
isFareQuoteKeyword: () => false,
isFareQuoteInlineRequest: () => false,
extractMapsLink: () => null,
getPendingDispatchSearchPrompt: () => null,
getPendingRideConfirmation: () => null,
clearPendingRideConfirmation() {}, clearPendingMapsPickup() {},
rememberPendingRideFormReply() {},
reply: async (_t, text) => replies.push(text)
}), ["rideRequestFormText", "isFareQuoteKeyword", "isFareQuoteInlineRequest", "handleText", "continueVerifiedRoute"]);
// handleText 內部以全域 isRideRequestOnlyText 判定，補上真函式
context.isRideRequestOnlyText = isRideRequestOnlyText;
await context.handleText({ type: "message", message: { type: "text", text: "訂車"},
source: { type: "user", userId: "u1"}, replyToken: "r"});
assert.equal(replies.length, 1);
assert.match(replies[0], /上車地點（必填）/);
});

// ---- 第4輪：費率/品牌/編號一致性 ----

test("round4: fare settings per fleet, global settings do not pollute NTR/SYD base/min", () => {
const global = { base_fare: 70, min_fare: 80, per_km: 25};
const otz = fleetFareSettings(global, "otz", {});
const ntr = fleetFareSettings(global, "ntr", {});
const syd = fleetFareSettings(global, "syd", {});
assert.deepEqual([otz.base_fare, otz.min_fare], [70, 80]); // OTZ 沿用全域
assert.deepEqual([ntr.base_fare, ntr.min_fare, ntr.per_km], [100, 120, 20]);
assert.deepEqual([syd.base_fare, syd.min_fare, syd.per_km], [90, 150, 20]);
// 短程低消 / 長程起跳差
assert.deepEqual(["otz", "ntr", "syd"].map(f =>
calculateFare(0.5, 2, 0, fleetFareSettings({}, f, {})).estimatedFare), [100, 120, 150]);
assert.deepEqual(["otz", "ntr", "syd"].map(f =>
calculateFare(40, 50, 0, fleetFareSettings({}, f, {})).estimatedFare), [960, 1000, 990]);
// fleet_fares JSON 字串與 env 覆寫僅影響該車隊
const settings = { fleet_fares: JSON.stringify({ ntr: { base_fare: "110"}})};
assert.equal(fleetFareSettings(settings, "ntr", {}).base_fare, 110);
assert.equal(fleetFareSettings(settings, "syd", {}).base_fare, 90);
assert.equal(fleetFareSettings({}, "syd", { FARE_SYD_MIN_FARE: "180"}).min_fare, 180);
assert.equal(fleetFareSettings({}, "ntr", { FARE_SYD_MIN_FARE: "180"}).min_fare, 120);
});

test("round4: fare NaN settings fall back, never NaN fare", () => {
const fare = calculateFare(10, 10, 0, { base_fare: "abc", min_fare: "xyz", per_km: NaN});
assert.ok(Number.isFinite(fare.estimatedFare));
assert.equal(calculateDonggangTownFare({ donggang_night_fare: "abc"}).estimatedFare, 150);
});

test("round4: orderFleet marker fallback drives prefix/brand/quote", () => {
const marker = { id: 9, pickup: "東港", destination: "左營高鐵", estimated_fare: 500,
distance_km: 10, duration_min: 20, ride_details: "備註：安靜\n來源車隊：NTR",
is_reservation: true};
assert.equal(orderFleet(marker), "ntr");
assert.equal(orderFleet({ fleet: "syd", ride_details: "來源車隊：NTR"}), "syd");
assert.equal(orderFleet({}), "otz");
assert.equal(orderNo(marker), "NTR-000009");
assert.equal(orderNo({ id: 9, fleet: "syd"}), "SYD-000009");
assert.equal(orderNo({ id: 9}), "OTZ-000009");
const flex = JSON.stringify(quoteFlex(marker));
assert.match(flex, /NTR車隊/);
assert.match(flex, /"text":"120 元"/); // NTR 低消，非 OTZ 100
assert.match(flex, /取消提醒：預約如需取消請在出發前 20 分鐘告知/);
assert.match(JSON.stringify(pickupOnlyFlex(marker)), /NTR車隊/);
// 已解析費率（含 env 覆寫）顯示低消與實際一致
const resolved = fleetFareSettings({}, "ntr", { FARE_NTR_MIN_FARE: "180"});
const flex2 = JSON.stringify(quoteFlex(
{ id: 1, fleet: "ntr", pickup: "A", destination: "B", estimated_fare: 500,
distance_km: 1, duration_min: 1}, resolved));
assert.match(flex2, /"text":"180 元"/);
});

test("round4: dispatch params/header per fleet incl. marker orders", () => {
const context = loadFunctions(vm.createContext({
console: { log() {}}, cachedSettings: {},
fleetBrand, fleetDispatchSettings, orderFleet, orderNo,
formatTaipeiScheduleLabel,
sanitizeDispatchField: v => String(v?? ""),
sanitizeRideDetailsForDispatch: v => String(v || "")
.split("\n").filter(line =>!/^來源車隊[：:]/.test(line)).join("\n"),
formatIntakeDispatch: () => null,
normalizeLineText: t => t
}), ["dispatchFleetHeader", "dispatchSettings", "dispatchRateLine",
"formatRideRequestTemplate", "compactDispatchDetails","formatDispatchOrderText", "formatDispatchGroupOrderText"]);
const dedicated = "C72bb1066c19a12f1655218370fb7f30a";
const cases = [
[{ id: 1, fleet: "otz", pickup: "東港", destination: "左營"}, "", "60/20/2", "50/20/2", "+20回"],
[{ id: 2, fleet: "ntr", pickup: "東港", destination: "左營"}, "", "50/20/2", "50/20/2", "+50回"],
[{ id: 3, fleet: "syd", pickup: "東港", destination: "左營"}, "", "50/20/2", "50/20/2", "+40回"],
[{ id: 4, pickup: "東港", destination: "左營", ride_details: "來源車隊：SYD"},
"", "50/20/2", "50/20/2", "+40回"]
];
for (const [order, header, rate, groupRate, bonus] of cases) {
const text = context.formatDispatchOrderText(order);
assert.ok(text.startsWith(header), text);
assert.ok(text.includes(` ${rate}\n`), text);
const group = context.formatDispatchGroupOrderText(order, dedicated, text);
assert.ok(group.includes(` ${groupRate} ${bonus}\n`), group);
assert.ok(group.split("\n")[0].endsWith(bonus), group);
}
});

test("round4: FAQ waiting/cancel/fare wording per fleet", () => {
for (const [fleet, cancelPattern, waitPattern, farePattern] of [
["otz", /不收取消費/, null, /起跳 60 元.*低消 100 元/],
["ntr", /出發前 20 分鐘告知.*取消費 200 元/, /免費 5 分鐘.*超過 15 分鐘.*取消費 200 元/, /起跳 100 元.*低消 120 元/],
["syd", /出發前 20 分鐘告知.*取消費 200 元/, /免費 5 分鐘.*超過 15 分鐘.*取消費 200 元/, /起跳 90 元.*低消 150 元/]
]) {
const context = loadFunctions(vm.createContext({
currentFareSettings: () => fleetFareSettings({}, fleet, {}),
fleetWaitingPolicyText, fleetCancellationPolicyText
}), ["generalFaqReplyText"]);
assert.match(context.generalFaqReplyText("取消要收費嗎"), cancelPattern, fleet);
assert.match(context.generalFaqReplyText("怎麼收費"), farePattern, fleet);
const waiting = context.generalFaqReplyText("司機到了要等多久");
if (waitPattern) assert.match(waiting, waitPattern, fleet);
}
// 預約摘要取消提醒：NTR/SYD 有、OTZ 無
for (const [fleet, expected] of [["otz", false], ["ntr", true], ["syd", true]]) {
const context = loadFunctions(vm.createContext({
formatTaipeiScheduleLabel, formatSurchargeLines,
fleetSurcharge: req => computeVehicleSurcharge(req),
fleetReservationCancelReminder,
currentFareSettings: (_s, f) => fleetFareSettings({}, f || fleet, {})
}), ["formatCustomerRideSummary"]);
const summary = context.formatCustomerRideSummary({
pickup: "東港", destination: "左營高鐵", estimatedFare: 900,
scheduledAt: "2026-12-21T00:00:00.000Z", isReservation: true, fleet});
assert.equal(summary.includes("取消提醒"), expected, fleet);
}
});

test("round4: AI guard amounts/brand/cancel-free are fleet-scoped", () => {
const ntrCfg = fleetFareSettings({}, "ntr", {});
for (const amount of [60, 150]) { // OTZ 起跳/東港深夜、SYD 低消不得借用
const out = sanitizeAiResult(
{ reply: `起跳 ${amount} 元喔`, intent: "other", escalate: false},
"怎麼收費", { fleet: "ntr", fareSettings: ntrCfg});
assert.ok(!out.reply.includes(`${amount} 元`), out.reply);
}
const ok = sanitizeAiResult(
{ reply: "我們 OTZ 車隊起跳 100 元、低消 120 元喔", intent: "other", escalate: false},
"怎麼收費", { fleet: "ntr", fareSettings: ntrCfg});
assert.match(ok.reply, /NTR車隊起跳 100 元/);
const cancel = sanitizeAiResult(
{ reply: "取消免費喔", intent: "other", escalate: false},
"取消", { fleet: "syd", fareSettings: fleetFareSettings({}, "syd", {})});
assert.match(cancel.reply, /取消費 200 元/);
assert.equal(applyFleetBrand("OTZ優質多元車隊 OTZ-000001", "syd"), "SYD車隊 OTZ-000001");
});

// ---- 第4輪：隔離 ----

test("round4: webhook signature wrong fleet rejected, missing secret 503", async () => {
const env = {
LINE_CHANNEL_SECRET: "otz-secret", LINE_CHANNEL_ACCESS_TOKEN: "otz-token",
LINE_CHANNEL_SECRET_NTR: "ntr-secret", LINE_CHANNEL_ACCESS_TOKEN_NTR: "ntr-token"
};
const handled = [];
const context = loadFunctions(vm.createContext({
process: { env}, crypto, Buffer, console: { error() {}, log() {}},
getFleetChannelConfig: fleet => getFleetChannelConfig(fleet, env),
fleetCode, rememberLineWebhookEvent() {}, rememberLineWebhookEvents() {},
handleLineEvent: async (event, fleet) => handled.push(fleet)
}), ["getLineChannelSecrets", "isValidLineSignature", "lineWebhookHandler"]);
const body = Buffer.from(JSON.stringify({ events: [{ type: "message"}]}));
const sign = secret => crypto.createHmac("sha256", secret).update(body).digest("base64");
const mockRes = () => ({ statusCode: 200,
status(code) { this.statusCode = code; return this;},
json() { return this;}, end() { return this;}});
const req = secret => ({ body, get: () => sign(secret)});
// OTZ 簽章打 NTR webhook → 401；NTR 簽章打 OTZ → 401
let res = mockRes();
await context.lineWebhookHandler("ntr")(req("otz-secret"), res);
assert.equal(res.statusCode, 401);
res = mockRes();
await context.lineWebhookHandler("otz")(req("ntr-secret"), res);
assert.equal(res.statusCode, 401);
// SYD 未設定 secret → 503，不影響其他車隊
res = mockRes();
await context.lineWebhookHandler("syd")(req("syd-secret"), res);
assert.equal(res.statusCode, 503);
res = mockRes();
await context.lineWebhookHandler("ntr")(req("ntr-secret"), res);
assert.equal(res.statusCode, 200);
assert.deepEqual(handled, ["ntr"]);
// 通用別名不外漏到 NTR/SYD
assert.equal(getFleetChannelConfig("ntr",
{ LINE_CHANNEL_SECRET: "x", LINE_CHANNEL_ACCESS_TOKEN: "y"}).configured, false);
});

function postbackHarness(orders) {
const replies = [];
let dispatchCount = 0;
const context = loadFunctions(vm.createContext({
console: { error() {}}, URLSearchParams,
currentFleet, normalizeFleet, fleetCustomerLineId, orderFleet, orderNo,
getOrder: async id => {
const order = orders.find(o => o.id === id);
if (!order) throw new Error("ORDER_NOT_FOUND");
return {...order};
},
updateOrder: async (id, values) => {
const order = orders.find(o => o.id === id);
Object.assign(order, values); return {...order};
},
updateOrderIfStatus: async (id, expected, values) => {
const order = orders.find(o => o.id === id);
if (!order || order.status!== expected) return null;
Object.assign(order, values); return {...order};
},
clearPendingQuoteOrder() {}, clearDispatchSearchPromptForOrder() {},
createAuditLog: async () => {},
pushOrderToDispatchGroup: async () => { dispatchCount += 1; return true;},
scheduleDispatchSearchNotice() {},
isBlacklistedLineCustomer: async () => false,
getRecentRideDispatch: () => null, rememberRecentRideDispatch() {},
reply: async (_t, text) => replies.push(text),
formatCustomerRideSummary: () => "摘要",
getRideSearchNotice: () => "尋車中",
logLinePushError() {}
}), ["isOrderOwnedByEvent", "handlePostback"]);
const event = (fleet, action, id, userId = "owner") => ({
type: "postback", fleet, postback: { data: `action=${action}&id=${id}`},
source: { type: "user", userId}, replyToken: "r"});
return { context, replies, event, dispatches: () => dispatchCount};
}

test("round4: cross-fleet postback confirm/cancel rejected (incl. marker & legacy)", async () => {
const orders = [
{ id: 1, fleet: "ntr", status: "awaiting_customer", customer_line_id: "owner", pickup: "東港", destination: "左營"},
{ id: 2, status: "awaiting_customer", customer_line_id: "owner", pickup: "東港", destination: "左營", ride_details: "來源車隊：SYD"},
{ id: 3, status: "awaiting_customer", customer_line_id: "owner", pickup: "東港", destination: "左營"}
];
const { context, replies, event, dispatches} = postbackHarness(orders);
// A 車隊客人（同 userId）不能確認/取消 B 車隊訂單
await context.handlePostback(event("otz", "confirm", 1));
await context.handlePostback(event("syd", "cancel", 1));
await context.handlePostback(event("otz", "confirm", 2)); // marker SYD 單
await context.handlePostback(event("ntr", "confirm", 3)); // OTZ 舊單
assert.equal(dispatches(), 0);
assert.ok(orders.every(o => o.status === "awaiting_customer"));
assert.ok(replies.every(text => text.includes("已處理")), replies.join("|"));
// 本車隊可確認（含 marker 單）
await context.handlePostback(event("ntr", "confirm", 1));
await context.handlePostback(event("syd", "cancel", 2));
await context.handlePostback(event("otz", "confirm", 3));
assert.equal(dispatches(), 2);
assert.deepEqual(orders.map(o => o.status), ["pending", "cancelled", "pending"]);
});

test("round4: cancel-by-text only cancels own fleet order", async () => {
const orders = [
{ id: 5, status: "pending", customer_line_id: "owner", pickup: "東港",
ride_details: "來源車隊：NTR", created_at: "2026-12-20T00:00:00Z"},
{ id: 6, status: "pending", customer_line_id: "owner", pickup: "東港",
created_at: "2026-12-19T00:00:00Z"}
];
const replies = [];
const context = loadFunctions(vm.createContext({
console: { error() {}},
currentFleet, normalizeFleet, fleetCustomerLineId, orderFleet, orderNo,
listOrders: async () => orders.map(o => ({...o})),
updateOrder: async (id, values) => {
const order = orders.find(o => o.id === id);
Object.assign(order, values); return {...order};
},
updateDriver: async () => {}, createAuditLog: async () => {},
clearDispatchSearchPromptForOrder() {}, clearPendingQuoteOrder() {},
startHumanHandoff: async () => {},
getLineSourceKey: event => `${event.fleet}:user:owner`,
pushDispatchLineMessages: async () => [],
getDispatchGroupIds: () => ["G1"],
sanitizeDispatchField: v => String(v?? ""),
logLinePushError() {},
reply: async (_t, text) => replies.push(text)
}), ["handleCustomerCancelIntent"]);
const event = fleet => ({ type: "message", fleet,
message: { type: "text", text: "取消叫車"},
source: { type: "user", userId: "owner"}, replyToken: "r"});
// SYD 事件：兩筆都不是 SYD 單，不得取消，轉真人
await context.handleCustomerCancelIntent(event("syd"));
assert.ok(orders.every(o => o.status === "pending"));
assert.match(replies.at(-1), /真人客服/);
// NTR 事件取消 marker NTR 單；OTZ 事件取消 OTZ 舊單
await context.handleCustomerCancelIntent(event("ntr"));
assert.equal(orders[0].status, "cancelled");
assert.match(replies.at(-1), /NTR-000005/);
await context.handleCustomerCancelIntent(event("otz"));
assert.equal(orders[1].status, "cancelled");
assert.match(replies.at(-1), /OTZ-000006/);
});

test("round4: human-only/blacklist/state keys isolated per fleet", async () => {
const context = loadFunctions(vm.createContext({
console: { error() {}, log() {}},
HUMAN_ONLY_CUSTOMERS_SETTING: "human_only_customers",
normalizeFleet, fleetCustomerLineId, fleetScopedKey, currentFleet,
loadSettings: async () => ({ human_only_customers: ["otz:Uabc", { line_user_id: "ntr:Uxyz"}]}),
listSettings: async () => ({}),
upsertCustomerByLineId: async id => ({
line_user_id: id,
customer_type: id === "ntr:Uabc"? "blacklist": "regular"
})
}), ["normalizeHumanOnlyEntry", "humanOnlyCustomerKey", "isHumanOnlyListed",
"toggleHumanOnlyList", "isHumanOnlyLineCustomer", "isBlacklistedLineCustomer",
"getLineSourceKey", "getRideConfirmationKey"]);
const settings = { human_only_customers: ["otz:Uabc", { line_user_id: "ntr:Uxyz"}]};
assert.equal(context.isHumanOnlyListed(settings, "otz", "Uabc"), true);
assert.equal(context.isHumanOnlyListed(settings, "ntr", "Uabc"), false);
assert.equal(context.isHumanOnlyListed(settings, "syd", "Uabc"), false);
// 物件條目 ID 帶前綴、fleet 未給 → 以前綴車隊為準
assert.equal(context.isHumanOnlyListed(settings, "ntr", "Uxyz"), true);
assert.equal(context.isHumanOnlyListed(settings, "otz", "Uxyz"), false);
const event = fleet => ({ fleet, source: { type: "user", userId: "Uabc"}});
assert.equal(await context.isHumanOnlyLineCustomer(event("otz")), true);
assert.equal(await context.isHumanOnlyLineCustomer(event("ntr")), false);
// 黑名單僅 NTR 列：OTZ/SYD 同一人不受影響
assert.equal(await context.isBlacklistedLineCustomer(event("ntr")), true);
assert.equal(await context.isBlacklistedLineCustomer(event("otz")), false);
assert.equal(await context.isBlacklistedLineCustomer(event("syd")), false);
// pending/靜音狀態 key 三車隊互不干擾
const keys = ["otz", "ntr", "syd"].map(f => context.getRideConfirmationKey(event(f)));
assert.equal(new Set(keys).size, 3);
assert.equal(fleetCustomerLineId("otz", "Uabc"), "Uabc");
assert.equal(fleetCustomerLineId("ntr", "Uabc"), "ntr:Uabc");
});
