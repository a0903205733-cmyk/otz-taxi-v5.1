import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRideRequest, parseScheduledAt } from "../src/parser.js";
import { parseIntakeOrderText } from "../src/group-intake.js";

// v5.11.73 每日檢討（2026-12-30，依 12-29 10:59–12-30 10:41
// 去識別化紀錄）：
// (1) 全形冒號時間「12/30 16：00」不認，日期時間黏進地點，
//     測試派單連試兩次都建不了單；一般客人預約同樣受影響。
// (2) 群組收單無冒號標籤「上車<地址>／下車<地址>」整行當地址，
//     派單顯示「上車:上車…／下車:下車…」，裝飾付款行
//     「⊹ 🗒️街口<代碼>」黏進下車地點。
// 反方向：上車站等真詞不剝標籤、標籤冒號不誤判時間、
// 真地點回歸不誤殺。

test("v5.11.73 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.79");
});

test("fullwidth colon date-time is extracted, not glued to pickup", () => {
  const parsed = parseRideRequest("12/30 16：00 東港碼頭到東港東隆宮");
  assert.equal(parsed.pickup, "東港碼頭");
  assert.equal(parsed.destination, "東港東隆宮");
  assert.equal(parsed.rideTime, "12/30 16：00");
});

test("fullwidth colon date-time at end is extracted", () => {
  const parsed = parseRideRequest("東港碼頭到東港東隆宮 12/30 16：00");
  assert.equal(parsed.pickup, "東港碼頭");
  assert.equal(parsed.destination, "東港東隆宮");
  assert.equal(parsed.rideTime, "12/30 16：00");
});

test("fullwidth colon relative time and schedule parse", () => {
  const parsed = parseRideRequest("明天早上9：30東港到左營高鐵");
  assert.equal(parsed.pickup, "東港");
  assert.equal(parsed.rideTime, "明天早上9：30");
  assert.equal(
    parseScheduledAt("12/30 16：00", new Date("2026-12-30T00:00:00Z")),
    "2026-12-30T08:00:00.000Z");
});

test("label colon is not a clock", () => {
  const parsed = parseRideRequest("上車：東港碼頭");
  assert.equal(parsed.pickup, "東港碼頭");
  assert.equal(parsed.rideTime, "");
});

test("intake bare labels stripped, decorated payment line to notes", () => {
  const parsed = parseIntakeOrderText(
    "上車屏東縣東港鎮水源路118號\n" +
    "下車屏東縣東港鎮環美七街68號\n+50\n⊹ 🗒️街口902671515");
  assert.equal(parsed.pickup, "屏東縣東港鎮水源路118號");
  assert.equal(parsed.destination, "屏東縣東港鎮環美七街68號");
  assert.deepEqual(parsed.notes, ["加價+50", "付款街口", "代碼902671515"]);
});

test("intake bare label does not eat real words like 上車站", () => {
  const parsed = parseIntakeOrderText("上車站附近\n+30");
  assert.equal(parsed.pickup, "上車站附近");
});

test("real route regression", () => {
  const parsed = parseRideRequest("東港到左營高鐵");
  assert.equal(parsed.pickup, "東港");
  assert.equal(parsed.destination, "左營高鐵");
  assert.equal(parsed.rideTime, "");
});
