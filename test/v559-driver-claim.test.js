import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync} from "node:fs";
import vm from "node:vm";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunctions(context, names) {
for (const name of names) {
const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
assert.ok(start >= 0, name);
const rest = serverSource.slice(start + 1);
const next = rest.search(/^(?:async\s+)?function |^app\./m);
vm.runInContext(serverSource.slice(start, next < 0? undefined: start + 1 + next), context);
}
return context;
}

function loadParser() {
return loadFunctions(vm.createContext({}), [
"parseDispatchCompletionText",
"parseDispatchCompletionSegment"
]).parseDispatchCompletionText;
}

test("screenshot regression: copied dispatch plus claim is not swallowed by fleet prefix", () => {
const parse = loadParser();
const text = [
"",
"訂單:NTR-000374",
"等待/取消規則:抵達免費等5分鐘，逾時2元/分，逾15分鐘離開收取消費200元；預約取消需出發前20分鐘告知",
"50/20/2",
"上車地點:東港鎮海宮",
"下車地點:左營高鐵",
"時間：現在",
"特殊要求：測試單",
"備註 ：測試單",
"備註：上車地點由客人提供",
"車型需求：2人",
"來源車隊：NTR",
"1234/白/12@OTZ車隊 "
].join("\n");
assert.deepEqual({...parse(text)}, {
orderId: 374,
fourDigits: "1234",
color: "白",
twoDigits: "12"
});
});

test("claim formats: slash, trailing mention, on-time and whitespace variants", () => {
const parse = loadParser();
for (const [text, expected] of [
["1234/白/12@OTZ車隊", ["1234", "白", "12"]],
["1234/白色/準時 @派單機器人", ["1234", "白色", "準時"]],
["1234 白 12 @OTZ車隊", ["1234", "白", "12"]],
["1234 黑色 準時", ["1234", "黑色", "準時"]],
["白/5/9820 @OTZ車隊", ["9820", "白", "5"]]
]) {
const result = parse(text);
assert.deepEqual([result.fourDigits, result.color, result.twoDigits], expected, text);
}
});

test("all fleet order prefixes bind without eating the plate digits", () => {
const parse = loadParser();
for (const [prefix, id] of [["OTZ", 375], ["SYD", 373], ["NTR", 374]]) {
const result = parse(`\n訂單:${prefix}-000${id}\n來源車隊：${prefix}\n1234/白/12@OTZ車隊`);
assert.equal(result.orderId, id, prefix);
assert.equal(result.fourDigits, "1234", prefix);
assert.equal(result.twoDigits, "12", prefix);
}
});

test("quoted dispatch claim binds quoted order and completes it", async () => {
const groupId = "C72bb1066c19a12f1655218370fb7f30a";
const replies = [];
let order = { id: 374, fleet: "ntr", status: "pending", customer_line_id: "customer"};
const context = loadFunctions(vm.createContext({
console: { error() {}, warn() {}},
formatIntakeDispatch: () => null,
findDispatchQuotedOrder: async (group, messageId) =>
group === groupId && messageId === "dispatch-message"? 374: null,
getOrder: async () => order,
completeDispatchOrder: async () => {
order = {...order, status: "completed", completed_at: "now"};
return order;
},
clearDispatchSearchPromptForOrder() {},
createAuditLog: async () => {},
notifyCustomer: async () => {},
getLineNickname: async () => "driver",
logLinePushError() {},
orderNo: o => `NTR-${String(o.id).padStart(6, "0")}`,
reply: async (_, text) => replies.push(text),
replyMentionUser: async (_, __, ___, text) => replies.push(text)
}), [
"handleDispatchBotTagged",
"normalizeMainBotMention",
"isOnlyDispatchBotMention",
"parseDispatchCompletionText",
"parseDispatchCompletionSegment",
"isDispatchArrivalText"
]);
const text = "1234/白/12@OTZ車隊";
const event = {
replyToken: "reply",
destination: "main-bot",
source: { type: "group", groupId, userId: "driver-id"},
message: {
type: "text",
text,
quotedMessageId: "dispatch-message",
mention: { mentionees: [{ type: "user", userId: "main-bot", isSelf: true, index: text.indexOf("@OTZ車隊"), length: 6}]}
}
};
await context.handleDispatchBotTagged(event, text);
assert.equal(order.status, "completed");
assert.deepEqual(replies, ["已通知"]);
});
