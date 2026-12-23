import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.6.9 刪除全部司機帳號：adminAuth 保護、確認文字、訂單保留、
// 刪除後列表空、audit log、後台二次確認按鈕。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.7.5", () => assert.equal(pkg.version, "5.11.33"));

test("API 路由存在且掛 adminAuth（未授權擋下）", () => {
  assert.match(serverSource,
    /app\.delete\("\/api\/admin\/drivers\/all", adminAuth,/u);
  // adminAuth 未授權回 401
  assert.match(serverSource, /res\.status\(401\)\.json\(\{ error: "未授權" \}\)/u);
});

test("確認文字不符回 400，不執行刪除", () => {
  const route = serverSource.slice(serverSource.indexOf('app.delete("/api/admin/drivers/all"'));
  const body = route.slice(0, route.indexOf("app.post(\"/api/admin/drivers/:id/vehicle\""));
  assert.match(body, /confirm \|\| ""\) !== "刪除全部司機帳號"/u);
  assert.match(body, /res\.status\(400\)/u);
  assert.ok(body.indexOf("status(400)") < body.indexOf("deleteAllDrivers()"),
    "確認檢查須在刪除之前");
  assert.match(body, /action: "driver\.delete_all"/u);
  assert.match(body, /res\.json\(\{ ok: true, \.\.\.result \}\)/u);
});

test("deleteAllDrivers：訂單保留只解除關聯，司機全刪，vehicles 不刪", async () => {
  const start = dbSource.indexOf("export async function deleteAllDrivers()");
  assert.ok(start >= 0);
  const fnSource = dbSource.slice(start, dbSource.indexOf("\n}\n", start) + 3)
    .replace("export async function", "async function");

  const tables = {
    orders: [
      { id: 1, assigned_driver_id: 11, pickup: "東港", status: "completed" },
      { id: 2, assigned_driver_id: 12, pickup: "潮州", status: "accepted" },
      { id: 3, assigned_driver_id: null, pickup: "林邊", status: "pending" }
    ],
    drivers: [{ id: 11, vehicle_id: 5 }, { id: 12, vehicle_id: 6 }],
    vehicles: [{ id: 5 }, { id: 6 }]
  };
  const fakeDb = {
    from(table) {
      const rows = tables[table];
      let op = null, values = null, filter = null;
      const chain = {
        update(v) { op = "update"; values = v; return chain; },
        delete() { op = "delete"; return chain; },
        not(col, _op, val) { filter = row => row[col] !== val; return chain; },
        async select() {
          const matched = rows.filter(filter || (() => true));
          if (op === "update") matched.forEach(row => Object.assign(row, values));
          if (op === "delete") {
            tables[table] = rows.filter(row => !matched.includes(row));
          }
          return { data: matched.map(row => ({ id: row.id })), error: null };
        }
      };
      return chain;
    }
  };
  const ctx = vm.createContext({ db: fakeDb });
  vm.runInContext(fnSource, ctx);
  const result = await ctx.deleteAllDrivers();

  assert.equal(result.deleted_drivers, 2);
  assert.equal(result.orders_unassigned, 2);
  assert.equal(tables.drivers.length, 0, "刪除後司機列表空");
  assert.equal(tables.orders.length, 3, "訂單紀錄保留");
  assert.ok(tables.orders.every(o => o.assigned_driver_id === null));
  assert.equal(tables.orders[0].pickup, "東港");
  assert.equal(tables.vehicles.length, 2, "車輛資產不刪");
});

test("後台按鈕＋輸入確認文字二次確認", () => {
  assert.match(adminHtml, /onclick="deleteAllDrivers\(\)">刪除全部司機帳號</u);
  assert.match(adminHtml, /prompt\("警告：將刪除全部司機帳號（訂單紀錄保留），此操作不可逆。/u);
  assert.match(adminHtml, /method:"DELETE"/u);
  assert.match(adminHtml, /\/api\/admin\/drivers\/all/u);
});

test("刪除未處理訂單 API：adminAuth＋確認文字＋audit", () => {
  assert.match(serverSource,
    /app\.delete\("\/api\/admin\/orders\/pending", adminAuth,/u);
  const route = serverSource.slice(serverSource.indexOf('app.delete("/api/admin/orders/pending"'));
  const body = route.slice(0, route.indexOf('app.delete("/api/admin/drivers/all"'));
  assert.match(body, /confirm \|\| ""\) !== "刪除全部未處理訂單"/u);
  assert.ok(body.indexOf("status(400)") < body.indexOf("deletePendingOrders()"));
  assert.match(body, /action: "order\.delete_pending_all"/u);
});

test("deletePendingOrders：刪 pending＋待確認，進行中/已完成/取消保留", async () => {
  const start = dbSource.indexOf("export async function deletePendingOrders()");
  assert.ok(start >= 0);
  const fnSource = dbSource.slice(start, dbSource.indexOf("\n}\n", start) + 3)
    .replace("export async function", "async function");
  const tables = { orders: [
    { id: 1, status: "pending" }, { id: 2, status: "pending" },
    { id: 3, status: "accepted" }, { id: 4, status: "completed" },
    { id: 5, status: "cancelled" }, { id: 6, status: "awaiting_customer" }
  ]};
  const fakeDb = { from(table) {
    let filter = null;
    const chain = {
      delete() { return chain; },
      eq(col, val) { filter = row => row[col] === val; return chain; },
      in(col, vals) { filter = row => vals.includes(row[col]); return chain; },
      async select() {
        const matched = tables[table].filter(filter);
        tables[table] = tables[table].filter(row => !matched.includes(row));
        return { data: matched.map(row => ({ id: row.id })), error: null };
      }
    };
    return chain;
  }};
  const ctx = vm.createContext({ db: fakeDb });
  vm.runInContext(fnSource, ctx);
  const result = await ctx.deletePendingOrders();
  assert.equal(result.deleted_orders, 3);
  assert.deepEqual(tables.orders.map(o => o.status),
    ["accepted", "completed", "cancelled"]);
});

test("後台未處理訂單刪除按鈕＋二次確認", () => {
  assert.match(adminHtml, /onclick="deletePendingOrders\(\)">刪除全部未處理訂單</u);
  assert.match(adminHtml, /請輸入「刪除全部未處理訂單」確認/u);
  assert.match(adminHtml, /\/api\/admin\/orders\/pending/u);
});
