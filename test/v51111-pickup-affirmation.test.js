import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.11.21：客人給上車地點、機器人問「請問要叫車嗎」，客人回
// 要／要叫車／好（含引用回覆）時保留上車點，只問下車地點，
// 不丟完整表單重問上下車、不被短確認詞/引用回覆靜默攔截。

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

function harness() {
  const replies = [];
  const confirmations = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: {} },
    getRideConfirmationKey: () => "test-key",
    pendingMapsPickups: new Map(),
    RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
    upsertCustomerByLineId: async () => ({}),
    attachRideTime: (_event, parsed) => parsed,
    attachVehicleRequirement: (_event, parsed) => parsed,
    rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
    formatCustomerRideSummary: values =>
      `上車地點:${values.pickup}\n下車地點:${values.destination || "尚未提供"}\n車資待提供下車地點後試算`,
    reply: async (_token, text) => replies.push(text)
  });
  for (const name of ["isPickupAffirmationText", "getPendingMapsPickup",
    "clearPendingMapsPickup", "handleMapsPickupDestination"]) {
    loadFunction(context, name);
  }
  const label = "高雄市苓雅區三多四路106之13號";
  context.pendingMapsPickups.set("test-key", {
    verified: { query: label }, label, createdAt: Date.now(), source: "address"
  });
  const event = (text, extra = {}) => ({
    type: "message", message: { type: "text", text, ...extra },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
  });
  return { context, replies, confirmations, event, label };
}

test("affirmation words recognized", () => {
  const { context } = harness();
  for (const text of ["要", "要叫車", "我要叫車", "好", "好的", "叫車"]) {
    assert.equal(context.isPickupAffirmationText(text), true, text);
  }
  for (const text of ["不要", "左營高鐵站", "謝謝", ""]) {
    assert.equal(context.isPickupAffirmationText(text), false, text);
  }
});

test("要叫車進叫車確認，下車點可選不卡等", async () => {
  for (const text of ["要叫車", "要", "好"]) {
    const { context, replies, confirmations, event, label } = harness();
    await context.handleMapsPickupDestination(event(text), text);
    assert.equal(replies.length, 1, text);
    assert.ok(replies[0].includes(label), text);
    assert.ok(replies[0].includes("下車地點:尚未提供"), text);
    assert.ok(replies[0].includes("下車地點可選"), text);
    assert.ok(replies[0].includes("是否要叫車"), text);
    assert.ok(!replies[0].includes("上車地點（必填）"), text);
    assert.equal(confirmations.length, 1, text);
    assert.equal(confirmations[0].pickup, label, text);
    assert.equal(confirmations[0].destination, "", text);
    assert.ok(!context.pendingMapsPickups.has("test-key"), text);
  }
});

test("handleText routes affirmation to pending pickup, not form/silence", () => {
  // rideRequestOnly（要叫車）分支：有 pending 上車點先接續流程
  assert.match(source,
    /if \(rideRequestOnly\) \{[\s\S]*?pendingPickupForAffirmation[\s\S]*?return handleMapsPickupDestination\(event, incomingText\);/u);
  // 短確認詞（好）與引用回覆（要）靜默攔截都有 pending 例外
  assert.match(source, /!pickupAffirmation &&\s*\n?\s*\(inFormState/u);
  assert.match(source, /quotedReply && !phrase && !pickupAffirmation/u);
  assert.match(source,
    /isShortAckText\(incomingText\) &&[\s\S]{0,200}isPickupAffirmationText\(incomingText\)\) &&/u);
});

test("v5.11.21 version", () => {
  assert.equal(pkg.version, "5.11.36");
  assert.ok(source.includes('version: "5.11.36"'));
});
