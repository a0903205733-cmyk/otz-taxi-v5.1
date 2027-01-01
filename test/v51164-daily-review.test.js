import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseRideRequest, parseRideFormSubmission, parseReservationText,
  extractSinglePickupCandidate, isPlaceholderPlace, isLikelyLocation,
  classifyNonLocationPhrase
} from "../src/parser.js";
import { extractLocationCandidate } from "../src/locations.js";
import { sanitizeAiResult } from "../src/ai.js";

// v5.11.64 每日檢討（2026-12-29，依 12-28 13:55–12-29 10:13
// 去識別化紀錄）：
// (1)「東港碼頭全家」被判佔位地點（某某家），連地圖驗證都沒進
//     就回無法確認上車地點；接著客人補「下大寮」又被當上車驗證
//     計第二次失敗轉真人。
// (2) 補下車地點「地址＋下車」後綴舊版當上車地點驗證、回錯邊。
// (3)「地址 1800預約一台」四位數時間不認、整串黏進地點掉進 AI，
//     AI 宣稱「已為您記錄預約需求」但系統未建單。
// 反方向：朋友家/我家仍佔位、下雨/下午/下營不誤判下車、
// 裸四位數不當時間、真地點回歸不誤殺。

test("v5.11.64 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.81");
});

test("convenience-store landmark ending 全家 is not a placeholder", () => {
  assert.equal(isPlaceholderPlace("東港碼頭全家"), false);
  assert.equal(isPlaceholderPlace("東港全家"), false);
  assert.equal(isLikelyLocation("東港碼頭全家"), true);
  assert.equal(extractLocationCandidate("東港碼頭全家")?.query, "東港碼頭全家");
  assert.equal(
    extractSinglePickupCandidate("東港碼頭全家", { formPending: true })?.explicit,
    true);
  // 反方向：佔位地點仍擋
  for (const text of ["我家", "朋友家", "客人家", "某某家"]) {
    assert.equal(isPlaceholderPlace(text), true, text);
  }
});

test("destination-only suffix and shorthand parse as destination", () => {
  assert.deepEqual(
    (({ pickup, destination }) => ({ pickup, destination }))(
      parseRideFormSubmission("鳳林一路34巷80-1號下車")),
    { pickup: "", destination: "鳳林一路34巷80-1號" });
  assert.equal(parseRideFormSubmission("下大寮").destination, "大寮");
  assert.equal(parseRideFormSubmission("下大寮").pickup, "");
  assert.equal(parseRideFormSubmission("下東港鎮海宮").destination, "東港鎮海宮");
  assert.equal(parseRideFormSubmission("下車林邊火車站").destination, "林邊火車站");
  assert.equal(parseRideFormSubmission("下車林邊火車站").pickup, "");
  // 路線尾綴下車剝除，上下車不互填
  const route = parseRideRequest("東港到左營高鐵下車");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
});

test("non-location 下 phrases are not destinations", () => {
  for (const text of ["下雨", "下午", "下週", "下營", "客人下車", "下車了", "下車通知"]) {
    assert.equal(parseRideFormSubmission(text).destination, "", text);
  }
});

test("HHMM adjacent to 預約 is a reservation time", () => {
  const text = "屏東縣東港鎮興和里興和路221號 1800預約一台";
  const parsed = parseRideRequest(text);
  assert.equal(parsed.pickup, "屏東縣東港鎮興和里興和路221號");
  assert.equal(parsed.rideTime, "18:00");
  const reservation = parseReservationText(text, new Date("2026-12-29T08:00:00Z"));
  assert.equal(reservation.rideTime, "18:00");
  assert.ok(reservation.scheduledAt);
  assert.equal(
    extractSinglePickupCandidate(text, { formPending: true })?.pickup,
    "屏東縣東港鎮興和里興和路221號");
  assert.equal(parseRideRequest("預約1800 東港鎮海宮").rideTime, "18:00");
  // 反方向：裸四位數（門牌）不當時間、不合法時分不認
  assert.equal(parseReservationText("興和路221號"), null);
  assert.equal(parseRideRequest("東港鎮海宮 2561預約").rideTime, "");
});

test("AI recorded-reservation claim is rewritten to human", () => {
  const result = sanitizeAiResult(
    { reply: "好的，已為您記錄預約需求，稍後會由真人客服與您確認細節喔。",
      intent: "booking", escalate: true },
    "屏東縣東港鎮興和里興和路221號 1800預約一台");
  assert.equal(result.escalate, true);
  assert.doesNotMatch(result.reply, /已為您記錄/u);
});

test("real places not killed", () => {
  for (const text of ["通知路", "有間餐廳", "東港到左營高鐵", "東海到佳冬"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  const route = parseRideRequest("東港到左營高鐵");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
});
