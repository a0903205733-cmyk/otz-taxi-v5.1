import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const at = (needle) => {
  const i = adminHtml.indexOf(needle);
  assert.ok(i >= 0, `後台缺少：${needle}`);
  return i;
};

test("v5.6.6 後台版面順序：摘要→訂單→客人/真人→司機→低頻收合區", () => {
  const order = [
    'id="adminToken"',        // 登入
    'class="summary"',        // 重要數字摘要
    'id="ordersPanel"',       // 訂單最上
    'id="completedPanel"',    // 已完成訂單（收合）
    'id="customersPanel"',    // 客人訊息／真人待處理
    'id="driversPanel"',      // 司機狀態
    'id="vehiclesPanel"',     // 車輛管理（收合）
    'id="addDriverPanel"',    // 新增司機（收合）
    'id="settingsPanel"',     // 系統設定（收合）
    'id="auditPanel"',        // 操作紀錄／稽核（收合）
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "區塊順序不符");
  // 訂單必須在設定／稽核之前
  assert.ok(at('id="ordersPanel"') < at('id="settingsPanel"'));
  assert.ok(at('id="ordersPanel"') < at('id="auditPanel"'));
});

test("v5.7.1 全部區塊可收合（details），重要區塊預設展開、次要預設收起", () => {
  for (const id of ["completedPanel", "vehiclesPanel", "addDriverPanel", "settingsPanel", "auditPanel", "loginPanel"]) {
    assert.match(adminHtml, new RegExp(`<details class="panel[^"]*" id="${id}">`), `${id} 應為預設收起區塊`);
  }
  for (const id of ["summaryPanel", "eventsPanel", "ordersPanel", "customersPanel", "driversPanel"]) {
    assert.match(adminHtml, new RegExp(`<details class="panel[^"]*" id="${id}" open>`), `${id} 應預設展開且可收起`);
  }
});

test("v5.6.6 頂部重要數字摘要存在且可跳轉", () => {
  for (const id of ["statPending", "statActive", "statHuman", "statDrivers"]) at(`id="${id}"`);
  assert.match(adminHtml, /待處理／尋車中/);
  assert.match(adminHtml, /真人待處理/);
  assert.match(adminHtml, /function renderSummary\(\)/);
  assert.match(adminHtml, /renderSummary\(\);/);
});

test("v5.6.6 關鍵功能元素保留：登入、客戶管理、真人專屬/暫停、搜尋", () => {
  assert.match(adminHtml, /id="adminToken"[^>]*type="password"/);
  assert.match(adminHtml, /onclick="login\(\)">登入／更新/);
  assert.match(adminHtml, /客戶管理/);
  assert.match(adminHtml, /id="customerSearch"[^>]*oninput="renderCustomers\(\)"/);
  assert.match(adminHtml, /搜尋顯示名稱／最近訊息關鍵字/);
  assert.match(adminHtml, /設為真人專屬/);
  assert.match(adminHtml, /取消真人專屬/);
  assert.match(adminHtml, /暫停機器人2小時/);
  assert.match(adminHtml, /恢復機器人/);
  assert.match(adminHtml, /function toggleHumanOnly\(/);
  assert.match(adminHtml, /function toggleBotPause\(/);
  assert.match(adminHtml, /function editCustomer\(/);
});

test("v5.6.6 既有功能與 API 相容：訂單/司機/車輛/設定/付款/SSE 全保留", () => {
  for (const id of [
    "activeOrders", "completedOrders", "customers", "customerCount", "drivers",
    "showInactiveDrivers", "vehicles", "auditLogs", "msg",
    "vPlate", "vBrand", "vModel", "vColor", "vSeats",
    "dName", "dUsername", "dPassword", "dPhone", "dRole", "dVehicleId",
    "sFleetName", "sBaseFare", "sPerKm", "sPerMinute", "sNight", "sToll", "sWelcome", "sIgnored",
  ]) at(`id="${id}"`);
  for (const fn of [
    "login", "refresh", "addDriver", "addVehicle", "toggleVehicle", "renderVehicles",
    "toggleDriver", "renderDrivers", "renderOrders", "rebook", "recordPayment",
    "editFare", "renderSettings", "saveSettings", "customerMatchesSearch",
    "renderCustomers", "renderAudit", "connectRealtime", "notifyNewOrders",
    "assign", "orderAction", "esc",
  ]) assert.match(adminHtml, new RegExp(`function ${fn}\\(`), `遺失函式 ${fn}`);
  for (const api of [
    "/api/admin/drivers", "/api/admin/orders", "/api/admin/vehicles",
    "/api/admin/customers", "/api/admin/audit-logs", "/api/admin/settings",
    "/api/admin/events-ticket", "/api/events?ticket=",
  ]) assert.ok(adminHtml.includes(api), `遺失 API ${api}`);
  assert.match(adminHtml, /new EventSource\(/);
  assert.match(adminHtml, /收款/);
  assert.doesNotMatch(adminHtml, /adminToken=/);
});

test("v5.6.6 訂單依狀態優先排序：待處理/尋車中置頂，其次進行中", () => {
  const src = adminHtml.match(/const ORDER_PRIORITY=[\s\S]*?function sortOrdersByPriority\(list\)\{[\s\S]*?\n\}/);
  assert.ok(src, "找不到訂單排序邏輯");
  const sortOrdersByPriority = new Function(`${src[0]}; return sortOrdersByPriority;`)();
  const sorted = sortOrdersByPriority([
    { id: 3, status: "accepted" },
    { id: 2, status: "pending" },
    { id: 1, status: "pending" },
    { id: 4, status: "accepted" },
  ]);
  assert.deepEqual(sorted.map((o) => o.id), [1, 2, 3, 4]);
  assert.match(adminHtml, /sortOrdersByPriority\(orderData\.filter/);
  assert.match(adminHtml, /pending:"待處理／尋車中"/);
});

test("v5.6.6 客人排序：真人專屬/暫停機器人排最前", () => {
  assert.match(adminHtml, /humanRank=c=>c\.human_only\?0:c\.bot_paused_until\?1:2/);
});
