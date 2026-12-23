import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync} from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
import {
fleetBrand, fleetDispatchSettings, fleetScopedKey, orderFleet
} from "../src/fleets.js";
import { orderNo} from "../src/messages.js";
import { formatIntakeDispatch} from "../src/group-intake.js";

// v5.6.3 十輪嚴格測試第 5-6 輪回歸：
// 第5輪派單/接單/完成/百回/尋車/防重複/跨群組權限；
// 第6輪後台/司機端 API 安全。情境皆去識別化。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const driverHtml = readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");
const DEDICATED = "C72bb1066c19a12f1655218370fb7f30a";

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
function dispatchFormatContext() {
return loadFunctions(vm.createContext({
console: { log() {}}, cachedSettings: {},
fleetBrand, fleetDispatchSettings, orderFleet, orderNo, formatIntakeDispatch,
formatTaipeiScheduleLabel: value => String(value),
normalizeLineText: text => text
}), ["sanitizeDispatchField", "sanitizeRideDetailsForDispatch",
"dispatchFleetHeader", "dispatchSettings", "dispatchRateLine",
"formatRideRequestTemplate", "compactDispatchDetails","formatDispatchOrderText",
"formatDispatchGroupOrderText",
"parseDispatchCompletionText", "parseDispatchCompletionSegment",
"isDispatchArrivalText"]);
}

// ---- 第5輪：接單格式變體/錯誤單號/歧義 ----

test("round5: claim format variants accepted, invalid minutes/plate rejected", () => {
const { parseDispatchCompletionText: parse} = dispatchFormatContext();
for (const [text, plate, color, eta] of [
["OTZ-000123 1234/白/12", "1234", "白", "12"],
["１２３４／白／１２ OTZ-000123", "1234", "白", "12"],
["OTZ-000123 1234/白色/12分鐘", "1234", "白色", "12"],
["OTZ-000123 1234-白-12", "1234", "白", "12"],
["OTZ-000123 白色 1234 準時", "1234", "白色", "準時"],
["OTZ-000123 1234/粉紅/5\n謝謝", "1234", "粉紅", "5"]
]) {
const result = parse(text);
assert.deepEqual([result.orderId, result.fourDigits, result.color, result.twoDigits],
[123, plate, color, eta], text);
}
for (const text of [
"OTZ-000123 1234/白/0", "OTZ-000123 1234/白/61",
"OTZ-000123 12345/白/12", "OTZ-000123 123/白/12",
"OTZ-000123 1234/透明/12"
]) {
assert.equal(parse(text).fourDigits, "", text);
}
// 0/超大單號不綁單；兩不同單號歧義；同號重複不歧義
assert.equal(parse("OTZ-000000 1234/白/12").orderId, null);
assert.equal(parse("OTZ-999999999999999999 1234/白/12").orderId, null);
assert.equal(parse("OTZ-000123 OTZ-000456 1234/白/12").ambiguousOrderIds, true);
assert.equal(parse("訂單:NTR-000374\n1234/白/12").ambiguousOrderIds, undefined);
assert.equal(parse("訂單:NTR-000374\n1234/白/12").orderId, 374);
});

test("round5: arrival variants accepted, negations rejected", () => {
const { isDispatchArrivalText} = dispatchFormatContext();
for (const text of ["抵達", "@OTZ 抵達", "已抵達", "抵達了",
"OTZ-000123 抵達", "抵達 OTZ-000123", "1234/白/12 抵達",
"OTZ-000123\n抵達"]) {
assert.equal(isDispatchArrivalText(text), true, text);
}
for (const text of ["尚未抵達", "還沒抵達", "未抵達", "到達", "抵達東港"]) {
assert.equal(isDispatchArrivalText(text), false, text);
}
});

// ---- 第5輪：接單狀態/跨群組/引用綁單/重複接單 ----

function dispatchHarness(options = {}) {
const replies = [];
let order = options.order || { id: 123, fleet: "otz", status: "pending", customer_line_id: "cust"};
const context = loadFunctions(vm.createContext({
console: { error() {}},
getDispatchGroupIds: () => ["G1", DEDICATED],
isIntakeGroup: () => false,
findDispatchQuotedOrder: async (groupId, messageId) =>
options.quoted?.[`${groupId}:${messageId}`]?? null,
getOrder: async id => {
if (Number(id)!== order.id) throw new Error("ORDER_NOT_FOUND");
return {...order};
},
completeDispatchOrder: async () => {
if (order.status!== "pending") return null;
order = {...order, status: "completed", completed_at: "now"};
return {...order};
},
clearDispatchSearchPromptForOrder() {},
createAuditLog: async () => {},
notifyCustomer: async () => {},
getLineNickname: async () => "driver",
logLinePushError() {},
orderNo,
formatIntakeDispatch: () => null,
reply: async (_t, text) => replies.push(text),
replyMentionUser: async (_t, _u, _n, text) => replies.push(text)
}), ["handleDispatchBotTagged", "normalizeMainBotMention",
"isOnlyDispatchBotMention", "parseDispatchCompletionText",
"parseDispatchCompletionSegment", "isDispatchArrivalText"]);
const event = (text, extra = {}) => ({
replyToken: "r", destination: "bot",
source: { type: "group", groupId: extra.groupId || "G1", userId: "driver1"},
message: {
type: "text", text,
...(extra.quotedMessageId? { quotedMessageId: extra.quotedMessageId}: {}),
mention: { mentionees: [{ type: "user", userId: "bot", isSelf: true, index: 0, length: 0}]}
}
});
return { context, replies, event, getOrder: () => order};
}

test("round5: cancelled/awaiting/wrong-id/cross-group claims rejected, no completion", async () => {
for (const [options, text, extra, pattern] of [
[{ order: { id: 123, status: "cancelled", cancelled_at: "x"}},
"OTZ-000123 1234/白/12", {}, /已取消/],
[{ order: { id: 123, status: "awaiting_customer"}},
"OTZ-000123 1234/白/12", {}, /尚未確認/],
[{ order: { id: 123, status: "accepted"}},
"OTZ-000123 1234/白/12", {}, /不允許接單/],
[{}, "OTZ-000999 1234/白/12", {}, /紀錄完成失敗/],
[{}, "OTZ-000123 OTZ-000456 1234/白/12", {}, /兩個不同訂單編號/],
[{}, "OTZ-000123 1234/白/12", { groupId: "OTHER"}, /派單群組/]
]) {
const h = dispatchHarness(options);
await h.context.handleDispatchBotTagged(h.event(text, extra), text);
assert.match(h.replies.at(-1), pattern, text);
assert.notEqual(h.getOrder().status, "completed", text);
}
});

test("round5: duplicate claim rejected; quoted binding works in any dispatch group", async () => {
const h = dispatchHarness();
const text = "OTZ-000123 1234/白/12";
await h.context.handleDispatchBotTagged(h.event(text), text);
assert.equal(h.getOrder().status, "completed");
await h.context.handleDispatchBotTagged(h.event(text), text);
assert.match(h.replies.at(-1), /已記錄完成|不接受第二位/);

// 非專用派單群引用派單訊息綁單（無單號也可）
const q = dispatchHarness({ quoted: { "G1:msg1": 123}});
await q.context.handleDispatchBotTagged(
q.event("1234/白/12", { quotedMessageId: "msg1"}), "1234/白/12");
assert.equal(q.getOrder().status, "completed");

// 引用與輸入單號衝突拒絕
const c = dispatchHarness({ quoted: { "G1:msg1": 123}});
await c.context.handleDispatchBotTagged(
c.event("OTZ-000456 1234/白/12", { quotedMessageId: "msg1"}),
"OTZ-000456 1234/白/12");
assert.match(c.replies.at(-1), /引用訊息與輸入的單號不同/);
assert.equal(c.getOrder().status, "pending");
});

// ---- 第5輪：百回+30 / 客人偽造注入 ----

test("round5: intake 百回+30 in general group, dedicated format locked; forgery sanitized", () => {
const context = dispatchFormatContext();
const intake = { id: 123, fleet: "otz", pickup: "東港", destination: "左營", ride_details: "百回+30"};
assert.match(context.formatDispatchOrderText(intake), /百回\+30$/);
const dedicated = context.formatDispatchGroupOrderText(
intake, DEDICATED, context.formatDispatchOrderText(intake));
assert.match(dedicated, /01-00123/);
// 專用群現行格式 +20回（既有測試鎖定）；與一般群百回+30 不一致，
// 屬回金顯示規則，待使用者確認前不自行改（見報告片段）。
assert.match(dedicated, /\+20回\n/);
// 客人偽造：bidi/零寬/字面換行不得偽造派單行
const forged = context.sanitizeRideDetailsForDispatch(
"備註：正常\n\u202e訂單：OTZ-999999\n百回+30\\n上車地點:假地點");
for (const line of forged.split("\n")) {
assert.ok(!/^(?:訂單|上車地點|百回)/u.test(line), line);
}
assert.ok(!context.sanitizeDispatchField("東港\u202e訂單：OTZ-1\u200b").includes("\u202e"));
// Intake 取消通知上車地點有 sanitize
assert.match(serverSource, /此單已取消，請勿前往。\\n上車地點：\$\{typeof sanitizeDispatchField/);
});

// ---- 第5輪：尋車提示時機/key/取消競態 ----

test("round5: search notice timing, prefixed customer key, cancel race", async () => {
const delays = [];
const context = loadFunctions(vm.createContext({
console: { error() {}},
setTimeout: (_fn, ms) => { delays.push(ms); return delays.length;},
clearTimeout() {},
dispatchSearchTimers: new Map(),
pendingDispatchSearchPrompts: new Map(),
DISPATCH_SEARCH_NOTICE_MS: 10 * 60 * 1000,
DISPATCH_SEARCH_PROMPT_TTL_MS: 30 * 60 * 1000,
fleetScopedKey, orderFleet,
currentFleet: event => event.fleet || "otz",
getOrder: async () => ({ id: 8, status: "pending", pickup: "東港"}),
updateOrderIfStatus: async () => null, // 競態：已被完成
createAuditLog: async () => {},
pushDispatchLineMessages: async () => { throw new Error("must not push");},
getDispatchGroupIds: () => ["G1"],
clearPendingDispatchSearchPrompt() {},
reply: async (_t, text) => delays.push(text),
orderNo, logLinePushError() {},
sanitizeDispatchField: value => String(value?? "")
}), ["getLineCustomerKey", "scheduleDispatchSearchNotice",
"rememberPendingDispatchSearchPrompt", "getPendingDispatchSearchPrompt",
"clearDispatchSearchPromptForOrder", "cleanupPendingDispatchSearchPrompts",
"cancelDispatchSearch"]);
const now = Date.now();
context.scheduleDispatchSearchNotice(
{ id: 1, status: "pending", customer_line_id: "cust"});
context.scheduleDispatchSearchNotice({ id: 2, status: "pending",
customer_line_id: "cust", is_reservation: true,
scheduled_at: new Date(now + 2 * 60 * 60 * 1000).toISOString()});
context.scheduleDispatchSearchNotice({ id: 3, status: "pending",
customer_line_id: "cust", is_reservation: true,
scheduled_at: new Date(now + 5 * 60 * 1000).toISOString()});
context.scheduleDispatchSearchNotice(
{ id: 4, status: "pending", customer_line_id: "cust", ride_details: "百回+30"});
assert.equal(delays[0], 10 * 60 * 1000); // 即時單 10 分鐘
assert.ok(Math.abs(delays[1] - 90 * 60 * 1000) < 5000); // 預約 T-30
assert.ok(delays[2] <= 5 * 60 * 1000 && delays[2] >= 60 * 1000); // 不晚於上車
assert.equal(delays.length, 3); // Intake 百回不排
// 前綴 customer_line_id 與事件 userId 同 key，尋車回 1/2 對得上
assert.equal(context.getLineCustomerKey("ntr:Uabc", "ntr"),
context.getLineCustomerKey("Uabc", "ntr"));
context.rememberPendingDispatchSearchPrompt(
{ id: 9, fleet: "ntr", customer_line_id: "ntr:Uabc"});
assert.equal(context.getPendingDispatchSearchPrompt(
{ fleet: "ntr", source: { userId: "Uabc"}}).orderId, 9);
// 取消競態：條件更新失敗回已處理、不推播取消
await context.cancelDispatchSearch(
{ source: { type: "user", userId: "cust"}, replyToken: "r"}, { orderId: 8});
assert.match(String(delays.at(-1)), /已處理/);
});

// ---- 第5輪：防重複（webhook 重送）/測試派單權限 ----

test("round5: webhook redelivery deduped per fleet; test dispatch permission", () => {
const context = loadFunctions(vm.createContext({
seenLineWebhookEvents: new Map(),
process: { env: { TEST_DISPATCH_USER_IDS: "boss1"}},
getDispatchGroupIds: () => ["G1"],
isIntakeGroup: event => event.source?.groupId === "INTAKE"
}), ["isDuplicateLineWebhookEvent", "envIdSet", "isDispatchTestAllowed"]);
const event = { webhookEventId: "evt-1"};
assert.equal(context.isDuplicateLineWebhookEvent(event, "otz"), false);
assert.equal(context.isDuplicateLineWebhookEvent(event, "otz"), true);
assert.equal(context.isDuplicateLineWebhookEvent(event, "ntr"), false);
assert.equal(context.isDuplicateLineWebhookEvent({}, "otz"), false);

const allowed = context.isDispatchTestAllowed;
assert.equal(allowed({ source: { type: "user", userId: "guest"}}), false);
assert.equal(allowed({ source: { type: "user", userId: "boss1"}}), true);
assert.equal(allowed({ source: { type: "group", groupId: "G1", userId: "x"}}), true);
assert.equal(allowed({ source: { type: "group", groupId: "INTAKE", userId: "x"}}), true);
assert.equal(allowed({ source: { type: "group", groupId: "OTHER", userId: "x"}}), false);
assert.equal(allowed({ source: { type: "room", roomId: "G1", userId: "x"}}), false);
});

// ---- 第6輪：auth fail-closed/限流/JWT ----

test("round6: admin token fail-closed + failure rate limit", () => {
const make = env => loadFunctions(vm.createContext({
crypto, Buffer, process: { env}, authFailureWindows: new Map()
}), ["authRateLimited", "recordAuthFailure", "clearAuthFailures",
"clientIpKey", "isAdminToken", "adminAuth"]);
assert.equal(make({}).isAdminToken("anything"), false);
assert.equal(make({ ADMIN_TOKEN: "s3cret"}).isAdminToken(""), false);
assert.equal(make({ ADMIN_TOKEN: "s3cret"}).isAdminToken("s3cret"), true);
assert.equal(make({ ADMIN_TOKEN: "s3cret"}).isAdminToken("s3creu"), false);

const context = make({ ADMIN_TOKEN: "s3cret"});
const run = token => {
let status = 0, nexted = false;
const req = { ip: "1.2.3.4", get: () => token};
const res = { status(code) { status = code; return this;}, json() { return this;}};
context.adminAuth(req, res, () => { nexted = true;});
return { status, nexted};
};
for (let i = 0; i < 60; i += 1) assert.equal(run("wrong").status, 401);
assert.equal(run("wrong").status, 429);
assert.equal(run("s3cret").status, 429); // 限流期間正確 token 也擋（同 IP）
});

test("round6: driver JWT forged/expired/inactive rejected, HS256 pinned", async () => {
const make = (verify, active = true) => loadFunctions(vm.createContext({
jwt: { verify}, process: { env: { JWT_SECRET: "x"}},
getDriverById: async () => ({ id: 1, is_active: active})
}), ["driverJwtAuth"]);
const run = async context => {
let status = 0, nexted = false;
const req = { get: () => "Bearer token"};
const res = { status(code) { status = code; return this;}, json() { return this;}};
await context.driverJwtAuth(req, res, () => { nexted = true;});
return { status, nexted};
};
assert.equal((await run(make(() => { throw new Error("expired");}))).status, 401);
assert.equal((await run(make(() => ({ driverId: 1}), false))).status, 401);
assert.equal((await run(make(() => ({ driverId: 1})))).nexted, true);
let seenOptions;
await run(make((_t, _s, options) => { seenOptions = options; return { driverId: 1};}));
assert.deepEqual([...seenOptions.algorithms], ["HS256"]);
// 登入/註冊限流與 dummy compare 存在
assert.match(serverSource, /authRateLimited\(rateKey, 10, 10 \* 60 \* 1000\)/);
assert.match(serverSource, /authRateLimited\(rateKey, 10, 60 \* 60 \* 1000\)/);
assert.match(serverSource, /dummy compare/);
});

// ---- 第6輪：SSE ticket/權限邊界/敏感欄位 ----

test("round6: SSE one-time ticket, driver ping-only, no token in query", () => {
const context = loadFunctions(vm.createContext({
crypto, sseTickets: new Map()
}), ["issueSseTicket", "consumeSseTicket"]);
const ticket = context.issueSseTicket({ isAdmin: false, driverId: 7});
assert.equal(context.consumeSseTicket(ticket).driverId, 7);
assert.equal(context.consumeSseTicket(ticket), null); // 一次性
assert.equal(context.consumeSseTicket("bogus"), null);
assert.doesNotMatch(adminHtml, /adminToken=/);
assert.doesNotMatch(driverHtml, /driverToken=/);
assert.match(adminHtml, /\/api\/admin\/events-ticket/);
assert.match(driverHtml, /\/api\/driver\/events-ticket/);
assert.match(serverSource, /consumeSseTicket\(req\.query\.ticket\)/);
// v5.6.6：司機 SSE 收白名單摘要事件（逐司機派單過濾），完整 payload 僅後台
assert.match(serverSource, /buildDriverRealtimeEvent\(event\)/);
assert.match(serverSource, /identity\?\.isAdmin/);
assert.match(serverSource, /ensureDispatchOffer\(event\.new\)/);
});

test("round6: driver order view strips customer LINE id/phone; id validation", () => {
const context = loadFunctions(vm.createContext({}),
["parsePositiveId", "stripOrderForDriver"]);
const order = { id: 1, assigned_driver_id: 9, customer_line_id: "Uabc",
customer_phone: "0900000000", pickup: "東港"};
const pendingView = context.stripOrderForDriver(order, 5);
assert.equal("customer_line_id" in pendingView, false);
assert.equal("customer_phone" in pendingView, false);
const ownView = context.stripOrderForDriver(order, 9);
assert.equal("customer_line_id" in ownView, false);
assert.equal(ownView.customer_phone, "0900000000");
for (const bad of ["", "abc", "1.5", "-1", "0", "1e3", "1 OR 1=1", "9999999999999999"]) {
assert.equal(context.parsePositiveId(bad), null, bad);
}
assert.equal(context.parsePositiveId("123"), 123);
assert.match(serverSource, /app\.param\("id"/);
// 司機不能改他人單/後台設定：driver 路由皆 driverJwtAuth、admin 路由皆 adminAuth
for (const match of serverSource.matchAll(/app\.(?:get|post|put)\("(\/api\/(?:admin|driver)\/[^"]*)"(?:, (\w+))?/gu)) {
if (match[1].startsWith("/api/admin/")) assert.equal(match[2], "adminAuth", match[1]);
if (match[1].startsWith("/api/driver/") &&
!["/api/driver/login", "/api/driver/register"].includes(match[1])) {
assert.equal(match[2], "driverJwtAuth", match[1]);
}
}
});

// ---- 第6輪：XSS/SQL 注入/付款競態 ----

test("round6: XSS escaping, ilike wildcard escape, payment atomic claim", () => {
assert.match(driverHtml, /esc\(e\.message\)/);
assert.match(driverHtml, /esc\(String\(o\.fleet/);
assert.match(adminHtml, /esc\(String\(o\.fleet/);
assert.doesNotMatch(adminHtml + driverHtml, /\$\{String\(o\.fleet/);
assert.match(dbSource, /replace\(\/\[\\\\%_\]\/gu, "\\\\\$&"\)/);
assert.match(dbSource, /updateOrderIfUnpaid/);
assert.match(serverSource, /await updateOrderIfUnpaid\(order\.id/);
assert.match(serverSource, /已收款或已取消訂單不可修改車資/);
// 安全標頭/body 正規化/JSON 錯誤不洩 stack
assert.match(serverSource, /X-Frame-Options/);
assert.match(serverSource, /entity\.parse\.failed/);
assert.match(serverSource, /express\.json\(\{ limit: "100kb" \}\)/);
});
