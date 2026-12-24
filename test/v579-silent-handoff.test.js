import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { classifyNonLocationPhrase } from "../src/parser.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function loadFunction(context, name) {
  const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async\s+)?function |^app\.|^const [A-Za-z_]+ =/m);
  vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

test("version 5.8.4", () => assert.equal(pkg.version, "5.11.43"));

test("progress/time inquiries classified, locations not", () => {
  for (const text of ["到底15還是25", "15還是25", "到底15分還是25分", "還要多久",
    "多久到", "幾分鐘到", "什麼時候到", "到哪了", "司機到了嗎", "有嗎"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
  for (const loc of ["東港", "左營高鐵站", "東港到左營高鐵", "15號", "25分鐘車程"]) {
    assert.equal(classifyNonLocationPhrase(loc), null, loc);
  }
});

test("screenshot flow: manual chat, quoted reply, time question all silent", async () => {
  const replies = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    getLineSourceKey: e => `otz:user:${e.source.userId}`,
    humanHandoffUnanswered: new Map(),
    reply: async (...args) => replies.push(args),
    handleText: async () => replies.push(["handleText"])
  });
  loadFunction(context, "handleMutedText");
  const ev = (text, extra = {}) => ({
    type: "message",
    message: { type: "text", text, ...extra },
    source: { type: "user", userId: "Uwang" },
    replyToken: "t"
  });
  // 截圖：真人手動聊天中，客人引用回覆「出」→「到底15還是25」，
  // 舊版第二則跳「已通知真人客服，請稍等喔。叫車可以…」插話。
  await context.handleMutedText(ev("出", { quotedMessageId: "m1" }));
  await context.handleMutedText(ev("到底15還是25"));
  await context.handleMutedText(ev("有嗎"));
  await context.handleMutedText(ev("東港到左營高鐵多少錢"));
  await context.handleMutedText(ev("車隊是24小時的嗎"));
  await context.handleMutedText(ev("1"));
  assert.equal(replies.length, 0);
});

test("muted routing holds text/location/postback silent; no reminder text", () => {
  assert.match(serverSource, /Muted LINE source held silent for human/u);
  assert.doesNotMatch(serverSource, /已通知真人客服，請稍等喔/u);
  assert.doesNotMatch(serverSource, /handoff_unanswered_reminder/u);
  // 引用回覆靜默與進度詢問靜默在 handleText 攔截
  assert.match(serverSource, /quotedMessageId/u);
  assert.match(serverSource, /客人引用回覆真人訊息/u);
  // 首次轉真人一句通知保留（關鍵字轉人工）
  assert.match(serverSource, /已切換人工處理，機器人先靜音不插話/u);
});

test("判定1+4: manual flag sync and accepted-order silence helpers", async () => {
  const updates = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => "otz",
    fleetCustomerLineId: (fleet, id) => fleet === "otz" ? id : `${fleet}:${id}`,
    getCustomerByLineId: async () => ({ id: 7 }),
    updateCustomer: async (id, values) => updates.push({ id, values }),
    listAcceptedOrdersForCustomer: async ids => {
      assert.ok(ids.includes("Uwang"));
      return [{ id: 1, status: "accepted", customer_line_id: "Uwang", fleet: "otz" }];
    },
    isOrderOwnedByEvent: () => true,
    getLineSourceKey: e => `otz:user:${e.source.userId}`,
    isLineSourceMuted: async () => false,
    isManualChatLineCustomer: async () => false
  });
  for (const name of ["syncManualChatFlag", "hasAcceptedOrderForCustomer",
    "isCustomerFullySilenced"]) loadFunction(context, name);
  const event = { source: { type: "user", userId: "Uwang" } };
  await context.syncManualChatFlag(event, true);
  assert.equal(updates[0].values.is_manual_chat, true);
  assert.ok(updates[0].values.manual_chat_updated_at);
  await context.syncManualChatFlag(event, false);
  assert.equal(updates[1].values.is_manual_chat, false);
  // 判定4：司機已接單 → 完全靜音
  assert.equal(await context.hasAcceptedOrderForCustomer(event), true);
  assert.equal(await context.isCustomerFullySilenced(event), true);
  // 路由：chatControl/manual 同步旗標、靜音閘門在文字處理前
  assert.match(serverSource, /syncManualChatFlag\(event, true\)/u);
  assert.match(serverSource, /isCustomerFullySilenced\(event\)/u);
  assert.match(serverSource, /listAcceptedOrdersForCustomer/u);
});
