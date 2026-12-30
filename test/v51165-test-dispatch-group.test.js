import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TEST_DISPATCH_GROUP_ID, getTestDispatchGroupId, stripTestOrderPrefix,
  isTestDispatchOrder, getDispatchGroupIdsForOrder, parseIntakeMention
} from "../src/group-intake.js";
import {
  normalizeGuestRideInput, buildGuestRideDetails
} from "../src/guest.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const NORMAL = ["Cebe9050e93e50d49a29f58cdc28a2fe2",
  "C72bb1066c19a12f1655218370fb7f30a"];

test("v5.11.69 version and test group id", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.74");
  assert.equal(TEST_DISPATCH_GROUP_ID,
    "C0a3744b616c726b4dbea17e6378196ee");
  assert.equal(getTestDispatchGroupId(), TEST_DISPATCH_GROUP_ID);
});

test("test-prefix orders route only to test group", () => {
  for (const order of [
    { ride_details: "測試單" },
    { ride_details: "測試單\n服務類型：叫車" },
    { ride_details: "百回+30\n測試單" },
    { ride_details: "備註：測試單 請勿派正式群" },
    { pickup: "測試單 東港鎮海宮" },
    { is_test_order: true }
  ]) {
    assert.equal(isTestDispatchOrder(order), true, JSON.stringify(order));
    assert.deepEqual(getDispatchGroupIdsForOrder(order, NORMAL),
      [TEST_DISPATCH_GROUP_ID]);
  }
});

test("normal orders never route to test group", () => {
  const normal = { ride_details: "服務類型：叫車", pickup: "東港鎮海宮" };
  assert.equal(isTestDispatchOrder(normal), false);
  assert.deepEqual(getDispatchGroupIdsForOrder(normal, NORMAL), NORMAL);
  // 即使測試群組誤填進一般派單設定，也排除。
  assert.deepEqual(
    getDispatchGroupIdsForOrder(normal, [...NORMAL, TEST_DISPATCH_GROUP_ID]),
    NORMAL);
  // 反方向：不是開頭的測試字樣不誤判。
  assert.equal(isTestDispatchOrder(
    { ride_details: "備註：客人說這不是測試單" }), false);
  assert.equal(stripTestOrderPrefix("測試單獨出發").isTest, false);
});

test("strip prefix keeps route text", () => {
  assert.deepEqual(stripTestOrderPrefix("測試單 東港到左營高鐵"),
    { isTest: true, text: "東港到左營高鐵" });
  assert.deepEqual(stripTestOrderPrefix("測試單：東港到左營高鐵"),
    { isTest: true, text: "東港到左營高鐵" });
  assert.deepEqual(stripTestOrderPrefix("東港到左營高鐵"),
    { isTest: false, text: "東港到左營高鐵" });
});

test("intake mention test order is marked and route parsed", () => {
  const event = {
    destination: "bot-id",
    source: { type: "group", groupId: "C0b0d5b3bce8b7d9cfe8eb2e133afeafa",
      userId: "u1" },
    message: { type: "text",
      text: "@OTZ車隊 測試單 東港鎮海宮到左營高鐵" }
  };
  const parsed = parseIntakeMention(event, "bot-id");
  assert.equal(parsed.isTestOrder, true);
  assert.match(parsed.rideDetails, /^百回\+30\n測試單/u);
  assert.doesNotMatch(parsed.pickup, /測試單/u);
  assert.deepEqual(getDispatchGroupIdsForOrder(
    { ride_details: parsed.rideDetails, pickup: parsed.pickup }, NORMAL),
    [TEST_DISPATCH_GROUP_ID]);
});

test("guest note/pickup test prefix marks order, pickup cleaned", () => {
  const byNote = normalizeGuestRideInput({
    pickup: "東港鎮海宮", destination: "左營高鐵",
    phone: "0912345678", note: "測試單 請勿派正式群"
  });
  assert.equal(byNote.error, undefined);
  assert.equal(byNote.value.is_test_order, true);
  assert.equal(byNote.value.note, "請勿派正式群");
  assert.match(buildGuestRideDetails(byNote.value, "hash"), /^測試單\n/u);

  const byPickup = normalizeGuestRideInput({
    pickup: "測試單 東港鎮海宮", destination: "左營高鐵",
    phone: "0912345678"
  });
  assert.equal(byPickup.value.is_test_order, true);
  assert.equal(byPickup.value.pickup, "東港鎮海宮");

  const normal = normalizeGuestRideInput({
    pickup: "東港鎮海宮", destination: "左營高鐵",
    phone: "0912345678", note: "一般備註"
  });
  assert.equal(normal.value.is_test_order, false);
  assert.doesNotMatch(buildGuestRideDetails(normal.value, "hash"),
    /^測試單/u);
});

test("all dispatch entry points use order routing", () => {
  // 中央派單、取消通知、App 接走通知、測試派單都走測試群組路由。
  assert.match(server, /pushOrderToDispatchGroup\(order\)/u);
  assert.match(server, /getDispatchGroupIdsForOrder :/u);
  assert.ok((server.match(/getDispatchGroupIdsForOrder/gu) || []).length >= 6);
  assert.match(server, /const groupIds = \[\(typeof getTestDispatchGroupId/u);
  // 一般派單群組排除測試群組。
  assert.match(server,
    /\.filter\(groupId => groupId !== \(typeof getTestDispatchGroupId/u);
  // 私訊開頭測試單剝除並帶標記進訂單。
  assert.match(server, /stripTestOrderPrefix[^\n]*normalizedIncomingText/u);
  assert.match(server, /parsed\.isTestOrder \? "測試單" : null/u);
});
