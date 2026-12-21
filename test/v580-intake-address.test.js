import test from "node:test";
import assert from "node:assert/strict";
import { parseIntakeOrderText, parseIntakeMention, formatIntakeDispatch, isIntakeOrder } from "../src/group-intake.js";

const PICKUP = "屏東縣甲鄉乙村丙路100號";
const DEST = "屏東縣丁鄉戊村己路200之7號";

function intakeEvent(text) {
  return {
    destination: "main-bot",
    source: { type: "group", groupId: process.env.LINE_INTAKE_GROUP_IDS?.split(",")[0] || "C0b0d5b3bce8b7d9cfe8eb2e133afeafa" },
    message: { type: "text", text, mention: { mentionees: [{ type: "user", userId: "main-bot", index: 0, length: 4 }] } }
  };
}

test("v5.8.0 群組收單：+金額 付款代碼首行不當地址", () => {
  const parsed = parseIntakeOrderText(`+30 街口123456789\n${PICKUP}\n下車：${DEST}`);
  assert.equal(parsed.pickup, PICKUP);
  assert.equal(parsed.destination, DEST);
  assert.deepEqual(parsed.notes, ["加價+30", "付款街口", "代碼123456789"]);
});

test("v5.8.0 變體：無下車標籤兩行地址", () => {
  const parsed = parseIntakeOrderText(`+50 現金\n${PICKUP}\n${DEST}`);
  assert.equal(parsed.pickup, PICKUP);
  assert.equal(parsed.destination, DEST);
  assert.deepEqual(parsed.notes, ["加價+50", "付款現金"]);
});

test("v5.8.0 變體：地址同一行含下車標籤", () => {
  const parsed = parseIntakeOrderText(`+30 LINE Pay 987654321 ${PICKUP} 下車：${DEST}`);
  assert.equal(parsed.pickup, PICKUP);
  assert.equal(parsed.destination, DEST);
  assert.deepEqual(parsed.notes, ["加價+30", "付款LINE Pay", "代碼987654321"]);
});

test("v5.8.0 變體：上車/下車標籤行與付款行", () => {
  const parsed = parseIntakeOrderText(`街口\n上車：${PICKUP}\n下車地點：${DEST}`);
  assert.equal(parsed.pickup, PICKUP);
  assert.equal(parsed.destination, DEST);
  assert.deepEqual(parsed.notes, ["付款街口"]);
});

test("v5.8.0 一般地址不誤觸發", () => {
  assert.equal(parseIntakeOrderText(PICKUP), null);
  assert.equal(parseIntakeOrderText(`${PICKUP}到${DEST}`), null);
});

test("v5.8.0 intake 備註進 rideDetails 且派單格式保留", () => {
  const parsed = parseIntakeMention(intakeEvent(`@OTZ +30 街口123456789\n${PICKUP}\n下車：${DEST}`), "main-bot");
  assert.equal(parsed.pickup, PICKUP);
  assert.equal(parsed.destination, DEST);
  assert.match(parsed.rideDetails, /^百回\+30\n備註：加價\+30、付款街口、代碼123456789$/u);
  const order = { id: 375, pickup: parsed.pickup, destination: parsed.destination, ride_details: parsed.rideDetails };
  assert.equal(isIntakeOrder(order), true);
  const dispatch = formatIntakeDispatch(order);
  assert.match(dispatch, new RegExp(`上車地點：${PICKUP}`));
  assert.match(dispatch, /備註：加價\+30/);
  assert.match(dispatch, /百回\+30$/u);
});
