import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MONITOR_THRESHOLDS, evaluateMonitor, summarizeHealth,
  compareVersions, buildVersionInfo, shouldEmitAlert
} from "../src/monitor.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-21T03:00:00.000Z");
const ago = ms => new Date(NOW - ms).toISOString();
const driver = (id, extra = {}) => ({ id, is_active: true,
  status: "available", ...extra });

test("v5.7.6 版號與監控端點", () => {
  assert.equal(pkg.version, "5.11.45");
  assert.match(server, /version: "5\.11\.45"/);
  assert.match(server, /\/api\/admin\/monitor"/);
  assert.match(server, /\/api\/admin\/monitor\/run/);
  assert.match(server, /\/api\/version/);
  assert.match(server, /runMonitorScan/);
  assert.match(server, /OTZ_MONITOR/);
  assert.match(adminHtml, /監控機器人/);
  assert.match(adminHtml, /monitorPanel/);
  assert.match(adminHtml, /loadMonitor/);
});

test("卡單超過 2 分鐘無派單自動重派，5 分鐘升級 critical", () => {
  const orders = [{ id: 1, status: "pending", created_at: ago(3 * 60000) },
    { id: 2, status: "pending", created_at: ago(6 * 60000) },
    { id: 3, status: "pending", created_at: ago(30000) }];
  const { findings } = evaluateMonitor({ orders, drivers: [driver(1)],
    wallets: { 1: { balance: 500 } }, now: NOW });
  const f1 = findings.find(f => f.order_id === 1);
  assert.equal(f1.type, "stuck_pending");
  assert.equal(f1.action, "redispatch");
  assert.equal(f1.severity, "warn");
  assert.equal(findings.find(f => f.order_id === 2).severity, "critical");
  assert.ok(!findings.some(f => f.order_id === 3));
});

test("有效派單中不重派；offer 逾時 30 秒未遞補修復", () => {
  const orders = [{ id: 1, status: "pending", created_at: ago(5 * 60000) },
    { id: 2, status: "pending", created_at: ago(5 * 60000) }];
  const offers = {
    1: { status: "offering", current_driver_id: 1,
      deadline_at: new Date(NOW + 10000).toISOString() },
    2: { status: "offering", current_driver_id: 1,
      deadline_at: ago(40000) }
  };
  const { findings } = evaluateMonitor({ orders, offers,
    drivers: [driver(1)], wallets: { 1: { balance: 500 } }, now: NOW });
  assert.ok(!findings.some(f => f.order_id === 1));
  const stuck = findings.find(f => f.order_id === 2);
  assert.equal(stuck.type, "offer_stuck");
  assert.equal(stuck.action, "repair_offer");
});

test("被派司機離線自動遞補；殘留 offer 清理", () => {
  const orders = [{ id: 1, status: "pending", created_at: ago(60000) },
    { id: 2, status: "completed", created_at: ago(60000) }];
  const offers = {
    1: { status: "offering", current_driver_id: 9,
      deadline_at: new Date(NOW + 10000).toISOString() },
    2: { status: "offering", current_driver_id: 1,
      deadline_at: new Date(NOW + 10000).toISOString() }
  };
  const { findings } = evaluateMonitor({ orders, offers,
    drivers: [driver(1), driver(9, { status: "offline" })],
    wallets: { 1: { balance: 500 } }, now: NOW });
  assert.equal(findings.find(f => f.order_id === 1).type,
    "offer_driver_offline");
  assert.equal(findings.find(f => f.order_id === 2).type, "stale_offer");
});

test("派完無人接 2 分鐘後重試，剛派完只警示不重試", () => {
  const orders = [{ id: 1, status: "pending", created_at: ago(10 * 60000) },
    { id: 2, status: "pending", created_at: ago(10 * 60000) }];
  const offers = {
    1: { status: "exhausted", updated_at: ago(3 * 60000) },
    2: { status: "exhausted", updated_at: ago(30000) }
  };
  const { findings } = evaluateMonitor({ orders, offers,
    drivers: [driver(1)], wallets: { 1: { balance: 500 } }, now: NOW });
  assert.equal(findings.find(f => f.order_id === 1).action, "redispatch");
  assert.equal(findings.find(f => f.order_id === 2).action, "alert");
});

test("無司機在線＋即時單警示；預約到期/逾時警示", () => {
  const orders = [
    { id: 1, status: "pending", created_at: ago(2 * 60000) },
    { id: 2, status: "pending", is_reservation: true,
      created_at: ago(3600000),
      scheduled_at: new Date(NOW + 20 * 60000).toISOString() },
    { id: 3, status: "pending", is_reservation: true,
      created_at: ago(3600000), scheduled_at: ago(5 * 60000) },
    { id: 4, status: "pending", is_reservation: true,
      created_at: ago(3600000),
      scheduled_at: new Date(NOW + 3 * 3600000).toISOString() }
  ];
  const { findings, summary } = evaluateMonitor({ orders, drivers: [],
    wallets: {}, now: NOW });
  assert.ok(findings.some(f => f.type === "no_driver_online"));
  assert.equal(findings.find(f => f.order_id === 2).type, "reservation_due");
  assert.equal(findings.find(f => f.order_id === 3).type,
    "reservation_overdue");
  assert.ok(!findings.some(f => f.order_id === 4));
  assert.equal(summary.online_drivers, 0);
});

test("待客人確認逾時與錢包異常", () => {
  const orders = [{ id: 1, status: "awaiting_customer",
    created_at: ago(15 * 60000) },
    { id: 2, status: "pending", created_at: ago(30000) }];
  const { findings } = evaluateMonitor({ orders, drivers: [driver(1)],
    wallets: { 1: { balance: -50 }, 2: { balance: -10 } }, now: NOW });
  assert.ok(findings.some(f => f.type === "awaiting_customer_stuck"));
  assert.ok(findings.some(f => f.type === "wallet_negative"));
  assert.ok(findings.some(f => f.type === "online_driver_no_balance"));
});

test("健康彙總與版本比較/更新提示", () => {
  const ok = summarizeHealth({ db: { ok: true }, ai: { ok: true } });
  assert.equal(ok.status, "ok");
  const bad = summarizeHealth({ db: { ok: false }, ai: { ok: true } });
  assert.equal(bad.status, "degraded");
  assert.deepEqual(bad.failed, ["db"]);
  assert.equal(compareVersions("0.6.5", "0.6.10"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  const info = buildVersionInfo({ backendVersion: "5.7.6",
    latestAppVersion: "0.6.5", latestAppVersionCode: 12,
    minAppVersionCode: 10, appVersionCode: 9 });
  assert.equal(info.update_available, true);
  assert.equal(info.force_update, true);
  const current = buildVersionInfo({ backendVersion: "5.7.6",
    latestAppVersion: "0.6.5", latestAppVersionCode: 12,
    appVersionCode: 12 });
  assert.equal(current.update_available, false);
});

test("警示節流 5 分鐘", () => {
  assert.equal(shouldEmitAlert(null, NOW), true);
  assert.equal(shouldEmitAlert(NOW - 60000, NOW), false);
  assert.equal(shouldEmitAlert(
    NOW - MONITOR_THRESHOLDS.alert_throttle_ms, NOW), true);
});
