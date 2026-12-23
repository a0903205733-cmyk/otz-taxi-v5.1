import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  driverFleet, driverCanTakeOrderFleet, SHARED_DRIVER_POOL_FLEETS,
  fleetDispatchSettings, fleetFareSettings, parseFleetRebateSettings
} from "../src/fleets.js";
import {
  rebateForFare, rankDispatchCandidates, makeDispatchOffer,
  markOfferTried, offerIsActive, DISPATCH_OFFER_WINDOW_MS
} from "../src/v570.js";
import { meterRatesForFleet } from "../src/meter.js";

// v5.7.5 司機池全車隊共用：任何車隊訂單可派給任何上線司機
// （單人遞補：一張單同時只派最近一人、拒絕/15 秒逾時遞補下一位、
// 已拒不重派；20 分鐘車程、餘額不足不派規則不變）；費率/低消/回金
// 依訂單所屬車隊（SYD 50/20/2 低消150 回金百位數×10+40、
// NTR 50/20/2 低消120 回金百×10+50、OTZ 60/20/2 低消100 回金百×10）；
// 司機歸屬車隊保留顯示/統計，不限制接單；預約專區全車隊可接。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));

test("version 5.7.5（package/lock/admin/server health）", () => {
  assert.equal(pkg.version, "5.11.27");
  assert.equal(lock.version, "5.11.27");
  assert.equal(lock.packages[""].version, "5.11.27");
  assert.match(serverSource, /V5\.11\.27 is running/u);
  assert.match(serverSource, /version: "5\.11\.27"/u);
  assert.match(adminHtml, /OTZ 車隊管理後台 V5\.11\.27/u);
  assert.ok(pkg.scripts.test.includes("test/v573-shared-pool.test.js"));
});

const ORDER = { id: 1, status: "pending", estimated_fare: 970,
  pickup_latitude: 22.687, pickup_longitude: 120.307 };
const mkDriver = (id, lat, lng, extra = {}) => ({
  id, is_active: true, status: "available",
  current_latitude: lat, current_longitude: lng, ...extra });
const RICH = { 1: 1000, 2: 1000, 3: 1000, 4: 1000 };
// 依訂單車隊的預估回金規則（與 server rebateRuleForFleet 預設一致）
const RULE = {
  otz: { rebateMultiplier: 10, rebateFixedAdd: 0, minFare: 100 },
  syd: { rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 },
  ntr: { rebateMultiplier: 10, rebateFixedAdd: 50, minFare: 120 }
};

test("共用池：三車隊訂單都派給最近的上線司機（不看歸屬）", () => {
  const drivers = [
    mkDriver(1, 22.688, 120.308, { fleet: "ntr" }), // 最近
    mkDriver(2, 22.70, 120.32, { fleet: "syd" }),
    mkDriver(3, 22.71, 120.32, { fleet: "otz" })
  ];
  for (const fleet of ["otz", "syd", "ntr"]) {
    const ranked = rankDispatchCandidates(drivers,
      { ...ORDER, fleet }, { walletBalances: RICH, ...RULE[fleet] });
    assert.deepEqual(ranked.map(r => r.driver_id), [1, 2, 3], fleet);
  }
});

test("共用池：無歸屬（預設 otz）司機可接 SYD/NTR 單", () => {
  for (const fleet of ["syd", "ntr"]) {
    const ranked = rankDispatchCandidates(
      [mkDriver(1, 22.688, 120.308)],
      { ...ORDER, fleet }, { walletBalances: RICH, ...RULE[fleet] });
    assert.deepEqual(ranked.map(r => r.driver_id), [1], fleet);
  }
});

test("單人遞補不變：同時只派一人、15 秒逾時、已拒/逾時不重派", () => {
  const t0 = Date.now();
  const offer = makeDispatchOffer(null, 1, t0);
  assert.equal(offer.current_driver_id, 1);
  assert.equal(Date.parse(offer.deadline_at) - t0, DISPATCH_OFFER_WINDOW_MS);
  assert.equal(DISPATCH_OFFER_WINDOW_MS, 15000);
  assert.equal(offerIsActive(offer, t0 + 1000), true);
  assert.equal(offerIsActive(offer, t0 + 16000), false);
  // 拒絕後遞補下一位，已拒者進 tried 不再派同一張
  const rejected = markOfferTried(offer, 1, "rejected", t0 + 2000);
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { fleet: "syd" }),
    mkDriver(2, 22.70, 120.32, { fleet: "otz" })
  ], { ...ORDER, fleet: "syd" },
  { tried: rejected.tried, walletBalances: RICH, ...RULE.syd });
  assert.deepEqual(ranked.map(r => r.driver_id), [2]);
  const next = makeDispatchOffer(rejected, 2, t0 + 2000);
  assert.equal(next.current_driver_id, 2);
  assert.equal(next.tried["1"], "rejected");
});

test("共用池仍擋：離線/停用/無定位/餘額不足不派", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { fleet: "syd", status: "offline" }),
    mkDriver(2, 22.688, 120.308, { fleet: "ntr", is_active: false }),
    mkDriver(3, null, null, { fleet: "otz" }),
    mkDriver(4, 22.70, 120.32, { fleet: "otz" })
  ], { ...ORDER, fleet: "syd" },
  { walletBalances: RICH, ...RULE.syd });
  assert.deepEqual(ranked.map(r => r.driver_id), [4]);
});

test("餘額門檻依訂單車隊回金（跨車隊司機同規則）：970 單 OTZ90/SYD130/NTR140", () => {
  // 歸屬 OTZ 的司機接三種單，門檻只看訂單車隊
  const driver = [mkDriver(1, 22.688, 120.308, { fleet: "otz" })];
  const cases = [["otz", 89, 90], ["syd", 129, 130], ["ntr", 139, 140]];
  for (const [fleet, short, enough] of cases) {
    assert.deepEqual(rankDispatchCandidates(driver, { ...ORDER, fleet },
      { walletBalances: { 1: short }, ...RULE[fleet] }), [], `${fleet} 不足`);
    assert.deepEqual(rankDispatchCandidates(driver, { ...ORDER, fleet },
      { walletBalances: { 1: enough }, ...RULE[fleet] })
      .map(r => r.driver_id), [1], `${fleet} 足夠`);
  }
});

test("費率/低消/回金依訂單車隊定案值", () => {
  assert.equal(fleetDispatchSettings({}, "syd", {}).rate, "50/20/2");
  assert.equal(fleetDispatchSettings({}, "ntr", {}).rate, "50/20/2");
  assert.equal(fleetDispatchSettings({}, "otz", {}).rate, "60/20/2");
  assert.equal(fleetFareSettings({}, "syd", {}).min_fare, 150);
  assert.equal(fleetFareSettings({}, "ntr", {}).min_fare, 120);
  assert.equal(fleetFareSettings({}, "otz", {}).min_fare, 100);
  assert.equal(meterRatesForFleet("syd").min_fare, 150);
  assert.equal(meterRatesForFleet("ntr").min_fare, 120);
  assert.equal(meterRatesForFleet("otz").min_fare, 100);
  const rules = parseFleetRebateSettings({});
  assert.equal(rebateForFare(970, rules.syd.multiplier, rules.syd.fixed_add), 130);
  assert.equal(rebateForFare(970, rules.ntr.multiplier, rules.ntr.fixed_add), 140);
  assert.equal(rebateForFare(970, rules.otz.multiplier, rules.otz.fixed_add), 90);
});

test("歸屬保留顯示/統計，但不限制接單資格", () => {
  assert.deepEqual([...SHARED_DRIVER_POOL_FLEETS].sort(), ["ntr", "otz", "syd"]);
  assert.equal(driverFleet({ id: 1 }, { 1: "syd" }), "syd");
  for (const own of ["otz", "syd", "ntr"]) {
    for (const fleet of ["otz", "syd", "ntr"]) {
      assert.equal(driverCanTakeOrderFleet(
        { id: 1, fleet: own }, { fleet }, {}), true, `${own}->${fleet}`);
    }
  }
});

test("server 契約：跨車隊不再擋（派單/預約/列表/SSE/接單/後台派單）", () => {
  assert.ok(!serverSource.includes('code: "FLEET_MISMATCH"'));
  assert.ok(!serverSource.includes("不可跨車隊"));
  assert.ok(!serverSource.includes("driverMatchesOrderFleet"));
  assert.ok(!serverSource.includes("orderFleet(order) === ownFleet"));
  assert.ok(!serverSource.includes('"fleet_changed"'),
    "改歸屬不應釋放目前派單");
  // 預約專區與訂單列表：?fleet= 僅顯示篩選，預設 all
  assert.match(serverSource, /parseFleetFilter\(req\.query\?\.fleet\)/u);
  assert.equal((serverSource.match(/viewFleet === "all"/gu) || []).length, 2);
  // 列表/預約逐單依訂單車隊規則查餘額
  assert.match(serverSource, /rebateRules\[orderFleet\(order\)\]/u);
  assert.match(serverSource, /walletCheckForOrder\(wallet\.balance, order\)/u);
  // profile/登入/錢包揭露共用池與回金依訂單車隊
  assert.match(serverSource, /can_view_fleets: \["otz", "syd", "ntr"\]/u);
  assert.match(serverSource, /can_take_fleets: \["otz", "syd", "ntr"\]/u);
  assert.match(serverSource, /shared_pool: true/u);
  assert.match(serverSource, /rebate_scope: "order_fleet"/u);
  assert.match(serverSource, /cross_fleet: crossFleet/u);
  // 後台 UI 派單列全部啟用司機
  assert.match(adminHtml, /driverData\.filter\(d=>d\.is_active\)/u);
  assert.ok(!adminHtml.includes("訂單只派給該車隊司機"));
});
