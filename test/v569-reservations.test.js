import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.6.9：司機 App v0.4.0 後端契約——預約單專區分流、車牌顏色只讀
// 帳號、抵達分鐘後端 ETA 自動算、預約提前接不受 20 分鐘限制。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\.|^const [A-Z_]+ =/m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

test("version 5.7.5", () => assert.equal(pkg.version, "5.11.60"));

test("isFutureReservation：30 分鐘後預約才進專區", () => {
  const ctx = loadFunctions(vm.createContext({ console }), ["isFutureReservation"]);
  const now = Date.parse("2026-12-21T00:00:00Z");
  const at = min => new Date(now + min * 60000).toISOString();
  assert.equal(ctx.isFutureReservation(
    { is_reservation: true, scheduled_at: at(31) }, now), true);
  assert.equal(ctx.isFutureReservation(
    { is_reservation: true, scheduled_at: at(30) }, now), false);
  assert.equal(ctx.isFutureReservation(
    { is_reservation: true, scheduled_at: at(10) }, now), false);
  assert.equal(ctx.isFutureReservation(
    { is_reservation: true, scheduled_at: at(-5) }, now), false);
  assert.equal(ctx.isFutureReservation(
    { is_reservation: false, scheduled_at: at(120) }, now), false);
  assert.equal(ctx.isFutureReservation({ is_reservation: true }, now), false);
  assert.equal(ctx.isFutureReservation(null, now), false);
});

test("接單車訊只讀帳號：手填車牌/顏色/分鐘一律忽略，ETA 後端給", () => {
  const ctx = loadFunctions(vm.createContext({ console }), ["parseDriverClaimInfo"]);
  const driver = { plate: "ABC-1234" };
  assert.deepEqual({ ...ctx.parseDriverClaimInfo(
    { plate: "XYZ-9876", color: "黑", eta_minutes: 3 }, driver, "白色", 12) },
    { plate: "ABC-1234", color: "白色", vehicle: null, eta_minutes: 12 });
  assert.deepEqual({ ...ctx.parseDriverClaimInfo({}, driver, "白色", "準時") },
    { plate: "ABC-1234", color: "白色", vehicle: null, eta_minutes: "準時" });
  assert.equal(ctx.parseDriverClaimInfo({}, driver, null, 12.2).eta_minutes, 13);
  assert.equal(ctx.parseDriverClaimInfo({}, driver, null).eta_minutes, null);
  assert.ok(ctx.parseDriverClaimInfo({}, { plate: "!!" }, null, 5).error);
  assert.ok(ctx.parseDriverClaimInfo({}, driver, "白2", 5).error);
});

test("預約單專區 API 與分流接線", () => {
  assert.match(serverSource, /app\.get\("\/api\/driver\/reservations", driverJwtAuth/);
  // 即時訂單列表排除未來預約
  assert.match(serverSource,
    /order\.status === "pending" && !isFutureReservation\(order\)/);
  // SSE 推播資格排除未來預約
  assert.match(serverSource, /if \(isFutureReservation\(order\)\) return null;/);
  // 逾時判定排除未來預約
  assert.match(serverSource, /isFutureReservation\(order, now\)/);
  // 預約拒絕不計次
  assert.match(serverSource, /預約單不計未接次數/);
  // 預約提前接跳過車程、ETA 準時；即時單 ETA 用後端 pickup_eta_minutes
  assert.match(serverSource, /parseDriverClaimInfo\(req\.body, driver, vehicleColor, "準時", vehicleModel\)/);
  assert.match(serverSource, /nearby\[0\]\.pickup_eta_minutes/);
});
