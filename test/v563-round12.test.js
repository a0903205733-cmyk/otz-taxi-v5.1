import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  isOversizeVehicleOrBargainRequest, isHumanServiceRequest, shouldEscalateByRule
} from "../src/ai.js";
import {
  parseScheduledAt, parseReservationText, parseRideRequest, isPaymentNoticeText
} from "../src/parser.js";
import { parseVehicleRequirement, computeVehicleSurcharge } from "../src/vehicle-surcharge.js";
import { calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip } from "../src/fare.js";
import { parseMapsUrl, extractMapsLink } from "../src/maps-link.js";
import { normalizeFleet, fleetCustomerLineId } from "../src/fleets.js";

// v5.6.3 十輪嚴格測試第 1-2 輪回歸：客人叫車全流程探針修復。
// 情境皆為去識別化文字，不含客人個資。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const [A-Z_]+ =/m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}
const NOW = new Date("2026-12-20T13:00:00+08:00"); // 週日台北 13:00

test("oversize: 10+ seats and 8+ passengers escalate; 7-seater/7 passengers do not", () => {
  for (const text of ["8人座", "10人座", "十一人座", "12人座", "20人座", "8位乘客",
    "我們8個人", "人數：8", "東港到左營高鐵 8個人", "5大3小", "7-8人座"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), true, text);
    assert.equal(shouldEscalateByRule(text), true, text);
  }
  for (const text of ["七人座", "7人座", "東港到左營高鐵 7個人", "人數：7", "5大2小",
    "東港到左營高鐵", "中山路10號到東港"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), false, text);
  }
});

test("bargain offers escalate: 直接N/算我N/N就好/N可以嗎", () => {
  for (const text of ["直1000", "直接1000", "算我800", "800就好", "1000可以嗎",
    "東港到左營高鐵 算我800"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), true, text);
  }
  for (const text of ["直接到東港", "明天8點可以嗎", "東港到左營高鐵多少錢"]) {
    assert.equal(isOversizeVehicleOrBargainRequest(text), false, text);
  }
});

test("vehicle negation: alternative vehicle wins, no double surcharge", () => {
  assert.equal(parseVehicleRequirement("不要七人座，要休旅").vehicleType, "suv");
  assert.equal(parseVehicleRequirement("取消七人座改一般車").vehicleType, "standard");
  assert.equal(parseVehicleRequirement("不要休旅，要七人座").vehicleType, "seven_seater");
  assert.equal(parseVehicleRequirement("不用七人座").vehicleType, "standard");
  assert.equal(parseVehicleRequirement("不要七人座也不要休旅").vehicleType, "standard");
  assert.equal(computeVehicleSurcharge(parseVehicleRequirement("不要七人座，要休旅")).total, 100);
  assert.equal(parseVehicleRequirement("一般來說多少錢"), null);
  assert.equal(parseVehicleRequirement("人數：8").passengers, 8);
  assert.equal(parseVehicleRequirement("人數：5").passengers, 5);
});

test("reservation: nonexistent dates rejected, not rolled over", () => {
  for (const text of ["2月30日早上8點", "13月1日8點", "12月32日8點", "2027/2/29 8:00"]) {
    assert.equal(parseScheduledAt(text, NOW), null, text);
    assert.equal(parseReservationText(text, NOW).scheduledAt, null, text);
  }
  assert.equal(parseScheduledAt("2028/2/29 8:00", NOW), "2028-02-29T00:00:00.000Z");
  // 明天晚上12點＝明天結束的午夜（後天 00:00 台北），不是中午
  assert.equal(parseScheduledAt("明天晚上12點", NOW), "2026-12-21T16:00:00.000Z");
  assert.equal(parseScheduledAt("明天下午12點", NOW), "2026-12-21T04:00:00.000Z");
});

test("payment notice: completion variants caught, 請確認收到預約 not payment", () => {
  for (const text of ["已轉帳", "轉帳了", "我轉帳囉", "匯款了", "付錢了", "已付",
    "街口付好了", "錢轉過去了", "後五碼12345", "請確認收款"]) {
    assert.equal(isPaymentNoticeText(text), true, text);
  }
  for (const text of ["請確認收到", "麻煩確認收到我的預約", "可以轉帳嗎",
    "東港到左營高鐵", "轉車到東港"]) {
    assert.equal(isPaymentNoticeText(text), false, text);
  }
});

test("human service variants escalate; places/routes untouched", () => {
  for (const text of ["聯絡客服", "請客服聯絡我", "客服人員在嗎", "我要真人",
    "人工服務", "聯絡客服人員謝謝", "麻煩轉客服", "找真人"]) {
    assert.equal(isHumanServiceRequest(text), true, text);
  }
  for (const text of ["東港到左營高鐵", "客服中心到東港", "客服電話多少", "東港鎮海宮"]) {
    assert.equal(isHumanServiceRequest(text), false, text);
  }
});

test("passengers overflow and fare NaN guards", () => {
  assert.equal(parseRideRequest("東港到左營高鐵 100大100小").passengers, null);
  assert.equal(parseRideRequest("東港到左營高鐵 4大2小").passengers, 6);
  const fare = calculateFare(NaN, undefined, NaN, {});
  assert.ok(Number.isFinite(fare.estimatedFare));
  assert.equal(fare.estimatedFare, 100); // 低消
  assert.equal(calculateFare(-5, -10, -100, {}).estimatedFare, 100);
});

test("maps dir link: origin is pickup, map center is not", () => {
  const dir = parseMapsUrl("https://www.google.com/maps/dir/%E6%9D%B1%E6%B8%AF%E7%A2%BC%E9%A0%AD/%E5%B7%A6%E7%87%9F%E9%AB%98%E9%90%B5/@22.5,120.3,12z");
  assert.equal(dir.placeName, "東港碼頭");
  assert.equal(dir.location, null);
  const dirCoords = parseMapsUrl("https://www.google.com/maps/dir/22.46,120.45/%E5%B7%A6%E7%87%9F%E9%AB%98%E9%90%B5/@22.5,120.3,12z");
  assert.deepEqual(dirCoords.location, { latitude: 22.46, longitude: 120.45 });
  const api = parseMapsUrl("https://www.google.com/maps/dir/?api=1&origin=%E6%9D%B1%E6%B8%AF&destination=%E5%B7%A6%E7%87%9F%E9%AB%98%E9%90%B5");
  assert.equal(api.placeName, "東港");
  assert.equal(extractMapsLink("https://google.com.evil.com/maps"), null);
});

test("cancel intent: bare 取消/取消預約 yes; 取消七人座/取消費詢問 no", () => {
  const context = loadFunctions(vm.createContext({ console: { log() {} } }),
    ["isCustomerCancelIntent"]);
  for (const text of ["取消", "取消了", "取消預約", "取消叫車", "不要車了", "不用車了"]) {
    assert.equal(context.isCustomerCancelIntent(text), true, text);
  }
  for (const text of ["取消七人座", "取消費多少", "可以取消嗎", "不要取消"]) {
    assert.equal(context.isCustomerCancelIntent(text), false, text);
  }
});

test("donggang night fare judged by scheduled time, not booking time", async () => {
  const replies = [];
  const context = loadFunctions(vm.createContext({
    console: { error() {}, log() {} },
    process: { env: {} },
    currentFleet: () => "otz",
    currentFareSettings: settings => settings || {},
    parseReservationText,
    getRoute: async () => ({
      distanceKm: 3, durationMin: 10,
      originAddress: "屏東縣東港鎮中山路", destinationAddress: "屏東縣東港鎮沿海路"
    }),
    getRouteBetweenLocations: async () => { throw new Error("unused"); },
    calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip,
    reply: async (_t, text) => replies.push(text)
  }), ["estimateRideFare"]);
  const settings = { donggang_night_fare_enabled: true, donggang_night_fare: 150 };
  // 預約明天凌晨 2 點（深夜時段）→ 150；預約明天中午 → 里程計費
  const night = await context.estimateRideFare(
    { pickup: "東港鎮中山路", destination: "東港鎮沿海路", scheduledAt: "2026-12-21T18:00:00.000Z" }, settings);
  assert.equal(night.estimatedFare, 150);
  const noon = await context.estimateRideFare(
    { pickup: "東港鎮中山路", destination: "東港鎮沿海路", scheduledAt: "2026-12-22T04:00:00.000Z" }, settings);
  assert.equal(noon.estimatedFare, 140); // 里程計費，非深夜固定150
  // 建立訂單路徑同樣以預約時間判定（source 檢查，避免回退成現在時間）
  assert.match(serverSource, /isDonggangNightFareTime\(schedule\.scheduledAt/u);
});

test("postback confirm race: second confirm already-processed, dispatch once", async () => {
  const replies = [];
  let order = { id: 10, fleet: "otz", status: "awaiting_customer",
    customer_line_id: "owner", pickup: "東港", destination: "左營高鐵", ride_details: null };
  let dispatchCount = 0;
  const context = loadFunctions(vm.createContext({
    console: { error() {} }, URLSearchParams,
    currentFleet: () => "otz", normalizeFleet, fleetCustomerLineId,
    getOrder: async () => ({ ...order }),
    updateOrder: async (id, values) => { order = { ...order, ...values }; return { ...order }; },
    updateOrderIfStatus: async (id, expected, values) => {
      if (order.status !== expected) return null;
      order = { ...order, ...values }; return { ...order };
    },
    clearPendingQuoteOrder() {}, clearDispatchSearchPromptForOrder() {},
    createAuditLog: async () => {},
    pushOrderToDispatchGroup: async () => { dispatchCount += 1; return true; },
    scheduleDispatchSearchNotice() {},
    isBlacklistedLineCustomer: async () => false,
    getRecentRideDispatch: () => null,
    rememberRecentRideDispatch() {},
    reply: async (_t, text) => replies.push(text),
    orderNo: o => `OTZ-${String(o.id).padStart(6, "0")}`,
    formatCustomerRideSummary: () => "摘要",
    getRideSearchNotice: () => "尋車中提示",
    logLinePushError() {}
  }), ["isOrderOwnedByEvent", "handlePostback"]);
  const event = () => ({ type: "postback", postback: { data: "action=confirm&id=10" },
    source: { type: "user", userId: "owner" }, replyToken: "r" });
  // 連點兩次（兩則都先讀到 awaiting_customer 的競態以條件更新擋下）
  await Promise.all([context.handlePostback(event()), context.handlePostback(event())]);
  assert.equal(dispatchCount, 1);
  assert.equal(order.status, "pending");
  assert.ok(replies.some(text => text.includes("已處理")), replies.join("|"));
  assert.ok(replies.some(text => text.includes("叫車已確認")), replies.join("|"));
});

test("handleText: fullwidth １ confirms pending, ２。 cancels", async () => {
  const replies = [];
  let confirmation = { parsed: { pickup: "東港", destination: "左營高鐵" }, createdAt: Date.now() };
  const created = [];
  const context = loadFunctions(vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => "otz",
    listSettings: async () => ({}),
    isDispatchBotTagged: () => false,
    extractMapsLink: () => null,
    isHumanServiceRequest, isOversizeVehicleOrBargainRequest, shouldEscalateByRule,
    isPaymentNoticeText,
    getPendingRideConfirmation: () => confirmation,
    clearPendingRideConfirmation: () => { confirmation = null; },
    getPendingDispatchSearchPrompt: () => null,
    clearPendingRideFormState() {},
    clearPendingMapsPickup() {},
    createLineRideOrder: async (_e, parsed) => created.push(parsed),
    replyEscalationByRule: async () => replies.push("escalate"),
    reply: async (_t, text) => replies.push(text)
  }), ["isCustomerCancelIntent", "isFareQuoteKeyword", "isFareQuoteInlineRequest", "handleText", "continueVerifiedRoute"]);
  const event = text => ({ type: "message", message: { type: "text", text },
    source: { type: "user", userId: "u1" }, replyToken: "r" });
  await context.handleText(event("１"));
  assert.equal(created.length, 1);
  confirmation = { parsed: { pickup: "東港", destination: "左營高鐵" }, createdAt: Date.now() };
  await context.handleText(event("2。"));
  assert.ok(replies.includes("已取消叫車。"));
  assert.equal(confirmation, null);
});
