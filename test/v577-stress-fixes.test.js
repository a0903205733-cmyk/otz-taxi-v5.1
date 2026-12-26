// v5.7.7 大型壓力測試修正（10000 司機/100000 訂單本機 mock）回歸測試。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rankDispatchCandidates } from "../src/v570.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const db = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(
  new URL("../package.json", import.meta.url), "utf8"));

test("版號 5.8.3", () => assert.equal(pkg.version, "5.11.52"));

test("rankDispatchCandidates 接受錢包物件 {id:{balance}} 與數字對照表等價", () => {
  const drivers = [
    { id: 1, is_active: true, status: "available",
      current_latitude: 25.04, current_longitude: 121.56 },
    { id: 2, is_active: true, status: "available",
      current_latitude: 25.05, current_longitude: 121.57 },
    { id: 3, is_active: true, status: "available",
      current_latitude: 25.06, current_longitude: 121.58 }
  ];
  const order = { pickup_latitude: 25.04, pickup_longitude: 121.56,
    estimated_fare: 970 };
  // SYD 應收 970 回金 130：餘額 100 不足、200 足夠、0 不可接
  const byNumber = rankDispatchCandidates(drivers, order, {
    walletBalances: { 1: 100, 2: 200, 3: 0 },
    rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 });
  const byObject = rankDispatchCandidates(drivers, order, {
    walletBalances: { 1: { balance: 100 }, 2: { balance: 200 },
      3: { balance: 0 } },
    rebateMultiplier: 10, rebateFixedAdd: 40, minFare: 150 });
  assert.deepEqual(byObject, byNumber);
  assert.deepEqual(byNumber.map(r => r.driver_id), [2]);
});

test("db 分頁讀取避免 PostgREST 列數上限靜默截斷", () => {
  assert.match(db, /async function listAllRows/);
  assert.match(db, /\.range\(from, from \+ PAGE_SIZE - 1\)/);
  assert.match(db, /export async function listDrivers\(\) \{\s+return listAllRows\("drivers", "name"\);/);
  assert.match(db, /export async function getSettingsByKeys/);
  assert.match(db, /export async function listPendingOrders/);
  assert.match(server, /await listPendingOrders\(500\)/);
});

test("settings 讀-改-寫只讀指定 key，不全表下載 blob", () => {
  assert.match(server, /async function loadSettingsKeys/);
  assert.match(server, /loadSettingsKeys\(\[DRIVER_MISS_STATE_SETTING\]\)/);
  assert.match(server, /loadSettingsKeys\(\s+\[DRIVER_WALLETS_SETTING, ORDER_EXTRAS_SETTING\]\)/);
  assert.match(server, /loadSettingsKeys\(\[DISPATCH_OFFERS_SETTING\]\)/);
});

test("findNext 並行 ETA、月費只遍歷有紀錄者、錢包物件直傳", () => {
  assert.match(server, /const etaResults = await Promise\.all\(top\.map/);
  assert.match(server, /Object\.entries\(feeState\.records \|\| \{\}\)/);
  assert.match(server, /walletBalances: v570State\.wallets \|\| \{\}/);
  assert.doesNotMatch(server, /drivers\.find\(d => Number\(d\.id\) === candidate\.driver_id\)/);
});

test("sendDriverEvent 索引直達、drivers ping 不廣播全員", () => {
  assert.match(server, /const driverClients = new Map\(\)/);
  assert.match(server, /driverClients\.get\(Number\(driverId\)\)/);
  assert.match(server, /const isPing = event\?\.table === "drivers"/);
});

test("派單掃描最舊優先、監控每掃描處置上限、ETA 快取硬上限", () => {
  assert.match(server, /const oldestFirst = \[\.\.\.pending\]\.sort/);
  assert.match(server, /oldestFirst\.slice\(0, 50\)/);
  assert.match(server, /const actionable = \[\.\.\.result\.findings\]/);
  assert.match(server, /\.slice\(0, 50\);/);
  assert.match(server, /while \(pickupEtaCache\.size > 5000\)/);
});

test("同單 ensure 序列化防重派競態", () => {
  assert.match(server, /const ensureDispatchChains = new Map\(\)/);
  assert.match(server, /function ensureDispatchOffer\(order, options = \{\}\)/);
  assert.match(server, /async function ensureDispatchOfferInner/);
});

test("批次加值端點一次鎖寫入且須 confirm", () => {
  assert.match(server, /app\.post\("\/api\/admin\/wallet\/topup-bulk", adminAuth/);
  assert.match(server, /req\.body\.confirm !== true/);
  assert.match(server, /wallet\.topup_bulk/);
});
