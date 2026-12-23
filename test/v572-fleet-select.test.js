import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseFleetSelection, parseFleetFilter, parseDriverFleetMap,
  driverFleet, withDriverFleet, driverMatchesOrderFleet,
  parseFleetRebateSettings, fleetRebateRule, normalizeFleetRebateInput,
  filterByFleet, summarizeFleetStats, orderFleet,
  fleetDispatchSettings, fleetFareSettings
} from "../src/fleets.js";
import {
  rebateForFare, walletCanAcceptOrder, rankDispatchCandidates
} from "../src/v570.js";
import { meterRatesForFleet } from "../src/meter.js";

// v5.7.2 車隊選擇：司機歸屬（settings 對照表免 migration）、
// 每車隊回金（定案 OTZ ×10+0 / SYD ×10+40 / NTR ×10+50，
// 應收套低消 OTZ100/SYD150/NTR120 後計算）、後台篩選與回金統計、
// API 契約。v5.7.5：司機池三車隊共用（原跨車隊擋單測試改為
// 共用池允許），歸屬僅顯示/統計，費率/低消/回金依訂單車隊。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const driverHtml = readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.7.5", () => {
  assert.equal(pkg.version, "5.11.26");
  assert.match(serverSource, /V5\.11\.26 is running/u);
  assert.match(adminHtml, /V5\.11\.26/u);
  assert.ok(pkg.scripts.test.includes("test/v572-fleet-select.test.js"));
});

// ---- 註冊/新增選車隊與歸屬解析 ----
test("車隊選擇：未給預設 otz、合法值正規化、不合法回 null", () => {
  assert.equal(parseFleetSelection(undefined), "otz");
  assert.equal(parseFleetSelection(""), "otz");
  assert.equal(parseFleetSelection("SYD"), "syd");
  assert.equal(parseFleetSelection(" ntr "), "ntr");
  assert.equal(parseFleetSelection("abc"), null);
  assert.equal(parseFleetSelection("all"), null);
});

test("篩選解析：未給/all=全部、合法車隊、不合法回 null", () => {
  assert.equal(parseFleetFilter(undefined), "all");
  assert.equal(parseFleetFilter("all"), "all");
  assert.equal(parseFleetFilter("SYD"), "syd");
  assert.equal(parseFleetFilter("xyz"), null);
});

test("既有司機預設 otz；對照表優先於 drivers.fleet 欄位", () => {
  assert.equal(driverFleet({ id: 1 }, {}), "otz");
  assert.equal(driverFleet({ id: 1, fleet: "syd" }, {}), "syd");
  assert.equal(driverFleet({ id: 1, fleet: "syd" }, { 1: "ntr" }), "ntr");
  assert.equal(driverFleet({ id: 1, fleet: "bad" }, { 1: "bad" }), "otz");
  assert.deepEqual(withDriverFleet({ id: 2, name: "甲" }, { 2: "syd" }),
    { id: 2, name: "甲", fleet: "syd", fleet_brand: "SYD車隊" });
});

test("對照表解析：JSON 字串/髒值過濾", () => {
  assert.deepEqual(parseDriverFleetMap('{"1":"syd","2":"bad","x":"ntr"}'),
    { 1: "syd" });
  assert.deepEqual(parseDriverFleetMap(null), {});
  assert.deepEqual(parseDriverFleetMap("not json"), {});
});

test("司機與訂單同車隊判定（顯示/統計用，含 ride_details 來源標記）", () => {
  assert.equal(driverMatchesOrderFleet(
    { id: 1 }, { fleet: "syd" }, { 1: "syd" }), true);
  assert.equal(driverMatchesOrderFleet(
    { id: 1 }, { fleet: "syd" }, {}), false);
  assert.equal(driverMatchesOrderFleet(
    { id: 1 }, { ride_details: "來源車隊：NTR" }, { 1: "ntr" }), true);
  assert.equal(orderFleet({}), "otz");
});

// ---- 每車隊回金定案 ----
test("fleet_rebate 預設：OTZ ×10+0、SYD ×10+40、NTR ×10+50", () => {
  assert.deepEqual(parseFleetRebateSettings({}), {
    otz: { multiplier: 10, fixed_add: 0 },
    ntr: { multiplier: 10, fixed_add: 50 },
    syd: { multiplier: 10, fixed_add: 40 }
  });
});

test("回金範例：應收 970 → OTZ 扣90、SYD 扣130、NTR 扣140", () => {
  const rules = parseFleetRebateSettings({});
  assert.equal(rebateForFare(970, rules.otz.multiplier, rules.otz.fixed_add), 90);
  assert.equal(rebateForFare(970, rules.syd.multiplier, rules.syd.fixed_add), 130);
  assert.equal(rebateForFare(970, rules.ntr.multiplier, rules.ntr.fixed_add), 140);
});

test("低消：OTZ100/SYD150/NTR120，應收套低消後算回金", () => {
  assert.equal(meterRatesForFleet("otz").min_fare, 100);
  assert.equal(meterRatesForFleet("syd").min_fare, 150);
  assert.equal(meterRatesForFleet("ntr").min_fare, 120);
  assert.equal(fleetFareSettings({}, "syd", {}).min_fare, 150);
  assert.equal(fleetFareSettings({}, "ntr", {}).min_fare, 120);
  // 應收低於低消時以低消計算：SYD 90→150 扣 10+40=50；
  // NTR 100→120 扣 10+50=60；OTZ 80→100 扣 10。
  assert.equal(walletCanAcceptOrder(1000, 90, 10, 40, 150).estimated_rebate, 50);
  assert.equal(walletCanAcceptOrder(1000, 100, 10, 50, 120).estimated_rebate, 60);
  assert.equal(walletCanAcceptOrder(1000, 80, 10, 0, 100).estimated_rebate, 10);
  // 餘額不足扣預估回金不可接（SYD 低消回金 50）。
  assert.equal(walletCanAcceptOrder(49, 90, 10, 40, 150).ok, false);
  assert.equal(walletCanAcceptOrder(50, 90, 10, 40, 150).ok, true);
});

test("司機派單費率：SYD/NTR 50/20/2、OTZ 維持既有", () => {
  assert.equal(fleetDispatchSettings({}, "syd", {}).rate, "50/20/2");
  assert.equal(fleetDispatchSettings({}, "ntr", {}).rate, "50/20/2");
  assert.equal(fleetDispatchSettings({}, "otz", {}).rate, "60/20/2");
  assert.equal(fleetDispatchSettings({}, "otz", {}).group_rate, "50/20/2");
});

test("fleet_rebate 讀取相容數字/字串/部分設定，髒值退預設", () => {
  const rules = parseFleetRebateSettings({
    fleet_rebate: '{"syd":{"multiplier":15},"ntr":20,"otz":{"multiplier":-1,"fixed_add":"x"}}'
  });
  assert.deepEqual(rules.syd, { multiplier: 15, fixed_add: 40 });
  assert.deepEqual(rules.ntr, { multiplier: 20, fixed_add: 50 });
  assert.deepEqual(rules.otz, { multiplier: 10, fixed_add: 0 });
  assert.deepEqual(fleetRebateRule({}, "syd"),
    { multiplier: 10, fixed_add: 40 });
});

test("後台改回金：部分更新合併、驗證乘數與固定加額", () => {
  const ok = normalizeFleetRebateInput(
    { syd: { fixed_add: 60 }, ntr: { multiplier: 12 } }, {});
  assert.deepEqual(ok.value.syd, { multiplier: 10, fixed_add: 60 });
  assert.deepEqual(ok.value.ntr, { multiplier: 12, fixed_add: 50 });
  assert.deepEqual(ok.value.otz, { multiplier: 10, fixed_add: 0 });
  assert.ok(normalizeFleetRebateInput({ syd: { multiplier: -1 } }, {}).error);
  assert.ok(normalizeFleetRebateInput({ syd: { fixed_add: 1.5 } }, {}).error);
  assert.ok(normalizeFleetRebateInput({ abc: { multiplier: 10 } }, {}).error);
  assert.ok(normalizeFleetRebateInput({}, {}).error);
  assert.ok(normalizeFleetRebateInput({ syd: {} }, {}).error);
});

// ---- 共用司機池派單（v5.7.5）----
const ORDER = { id: 1, status: "pending", estimated_fare: 970,
  pickup_latitude: 22.687, pickup_longitude: 120.307 };
const mkDriver = (id, lat, lng, extra = {}) => ({
  id, is_active: true, status: "available",
  current_latitude: lat, current_longitude: lng, ...extra });
const RICH = { 1: 1000, 2: 1000, 3: 1000 };

test("共用池：SYD 單可派任何車隊司機，依距離排序（最近 OTZ 先）", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308), // 無 fleet = otz，最近
    mkDriver(2, 22.71, 120.32, { fleet: "syd" }),
    mkDriver(3, 22.70, 120.32, { fleet: "ntr" })
  ], { ...ORDER, fleet: "syd" },
  { walletBalances: RICH, rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 });
  assert.deepEqual(ranked.map(r => r.driver_id), [1, 3, 2]);
});

test("共用池：OTZ 舊單跨車隊司機照派，不再排除", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { fleet: "syd" }),
    mkDriver(2, 22.71, 120.32)
  ], ORDER, { walletBalances: RICH });
  assert.deepEqual(ranked.map(r => r.driver_id), [1, 2]);
  assert.deepEqual(rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { fleet: "ntr" })
  ], { ...ORDER, fleet: "syd" },
  { walletBalances: RICH, rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 })
    .map(r => r.driver_id), [1]);
});

test("派單餘額依訂單車隊回金：SYD 970 預估扣130，跨車隊司機餘額不足一樣跳過", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { fleet: "otz" }),
    mkDriver(2, 22.71, 120.32, { fleet: "ntr" })
  ], { ...ORDER, fleet: "syd" },
  { walletBalances: { 1: 129, 2: 130 },
    rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 });
  assert.deepEqual(ranked.map(r => r.driver_id), [2]);
});

// ---- 篩選與統計 ----
test("filterByFleet：all 全回、指定車隊過濾", () => {
  const rows = [{ fleet: "otz" }, { fleet: "syd" }, {}];
  const fleetOf = row => row.fleet || "otz";
  assert.equal(filterByFleet(rows, "all", fleetOf).length, 3);
  assert.equal(filterByFleet(rows, "otz", fleetOf).length, 2);
  assert.equal(filterByFleet(rows, "ntr", fleetOf).length, 0);
});

test("各車隊回金總額統計與篩選彙總", () => {
  const stats = summarizeFleetStats({
    orders: [
      { id: 1, fleet: "otz", status: "completed", final_fare: 970 },
      { id: 2, fleet: "syd", status: "completed", final_fare: 970 },
      { id: 3, fleet: "ntr", status: "completed", final_fare: 970 },
      { id: 4, fleet: "syd", status: "pending", estimated_fare: 300 }
    ],
    drivers: [
      { id: 1, is_active: true, status: "available" },
      { id: 2, is_active: true, status: "busy" },
      { id: 3, is_active: false, status: "offline" }
    ],
    driverFleetMap: { 2: "syd", 3: "ntr" },
    extrasByOrderId: {
      1: { rebate: { amount: 90 } },
      2: { rebate: { amount: 130 } },
      3: { rebate: { amount: 140 } }
    },
    settings: {}
  });
  assert.equal(stats.fleets.otz.rebate_total, 90);
  assert.equal(stats.fleets.syd.rebate_total, 130);
  assert.equal(stats.fleets.ntr.rebate_total, 140);
  assert.equal(stats.totals.rebate_total, 360);
  assert.equal(stats.fleets.syd.rebate_fixed_add, 40);
  assert.equal(stats.fleets.ntr.rebate_fixed_add, 50);
  assert.equal(stats.fleets.syd.orders.pending, 1);
  assert.equal(stats.fleets.otz.drivers.available, 1);
  assert.equal(stats.totals.drivers.total, 3);
});

// ---- API 契約（靜態）----
test("註冊/後台新增選車隊、登入/profile 回 fleet", () => {
  assert.match(serverSource, /parseFleetSelection\(req\.body\.fleet\)/u);
  assert.match(serverSource, /persistDriverFleet\(driver\.id, fleet\)/u);
  assert.match(serverSource, /driver_fleets_v572/u);
  assert.match(serverSource, /fleet_brand: fleetBrand\(driverFleetId\)/u);
  assert.match(serverSource, /can_view_fleets: \["otz", "syd", "ntr"\]/u);
  assert.match(serverSource, /can_take_fleets: \["otz", "syd", "ntr"\]/u);
  assert.match(driverHtml, /id="registerFleet"/u);
  assert.match(driverHtml, /fleet:registerFleet\.value/u);
});

test("共用司機池：派單/預約/接單/後台派單跨車隊不擋", () => {
  assert.ok(!serverSource.includes('code: "FLEET_MISMATCH"'),
    "跨車隊擋單 FLEET_MISMATCH 應已移除");
  assert.ok(!serverSource.includes("orderFleet(order) === ownFleet"));
  assert.ok(!serverSource.includes("driverMatchesOrderFleet(driver, order"));
  assert.match(serverSource, /共用司機池/u);
  assert.match(serverSource, /parseDriverViewFleet\(req, res\)/u);
  assert.match(serverSource, /viewFleet === "all"/u);
  assert.match(adminHtml, /driverData\.filter\(d=>d\.is_active\)/u);
});

test("完成訂單依訂單車隊扣回金、應收套低消", () => {
  assert.match(serverSource, /rebateRuleForFleet\(fleet\)/u);
  assert.match(serverSource, /Math\.max\(Number\(finalFare\) \|\| 0, rule\.min_fare\)/u);
  assert.match(serverSource, /rebateForFare\(effectiveFare, multiplier, rule\.fixed_add\)/u);
  assert.match(serverSource, /meterRatesForFleet\(fleet\)\.min_fare/u);
});

test("後台篩選/統計/改車隊/回金設定 API", () => {
  assert.match(serverSource, /app\.get\("\/api\/admin\/fleet-stats", adminAuth/u);
  assert.match(serverSource, /app\.put\("\/api\/admin\/drivers\/:id\/fleet", adminAuth/u);
  assert.match(serverSource, /parseFleetFilter\(req\.query\?\.fleet\)/u);
  assert.match(serverSource, /normalizeFleetRebateInput\(/u);
  assert.match(serverSource, /summarizeFleetStats\(\{/u);
  assert.match(serverSource, /DRIVER_FLEETS_SETTING, \{\}/u);
});

test("db.js drivers.fleet 欄位未建自動退回（免 migration）", () => {
  assert.match(dbSource, /isMissingFleetColumnError/u);
  assert.match(dbSource, /return \{ \.\.\.retry\.data, fleet \}/u);
});

test("後台 UI：篩選/統計/新增車隊下拉/列表改車隊/回金設定", () => {
  assert.match(adminHtml, /id="fleetFilter"/u);
  assert.match(adminHtml, /id="fleetStatsPanel"/u);
  assert.match(adminHtml, /id="dFleet"/u);
  assert.match(adminHtml, /changeDriverFleet\(/u);
  assert.match(adminHtml, /id="sRebateSydFixed"/u);
  assert.match(adminHtml, /id="sRebateNtrFixed"/u);
  assert.match(adminHtml, /fleet_rebate:\{otz:/u);
  assert.match(adminHtml, /api\("\/api\/admin\/fleet-stats"\)/u);
});
