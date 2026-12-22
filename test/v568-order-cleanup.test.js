import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.6.9：未處理刪除含 awaiting_customer、完成/取消超過三天自動清理、
// 後台標籤中文化與標題版號。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.7.5", () => assert.equal(pkg.version, "5.11.10"));

function fakeDb(tables) {
  return { from(table) {
    const filters = [];
    const chain = {
      delete() { return chain; },
      eq(col, val) { filters.push(row => row[col] === val); return chain; },
      in(col, vals) { filters.push(row => vals.includes(row[col])); return chain; },
      or(expr) {
        // 支援 cleanupExpiredOrders 的 or 格式：
        // stamp.lt.cutoff,and(stamp.is.null,created_at.lt.cutoff)
        const m = expr.match(/^(\w+)\.lt\.([^,]+),and\(\1\.is\.null,created_at\.lt\.([^)]+)\)$/u);
        assert.ok(m, `or 格式應可解析：${expr}`);
        const [, stamp, cutoff] = m;
        filters.push(row => (row[stamp] && row[stamp] < cutoff) ||
          (!row[stamp] && row.created_at && row.created_at < cutoff));
        return chain;
      },
      async select() {
        const matched = tables[table].filter(row => filters.every(f => f(row)));
        tables[table] = tables[table].filter(row => !matched.includes(row));
        return { data: matched.map(row => ({ id: row.id })), error: null };
      }
    };
    return chain;
  }};
}

function loadDbFn(name, tables) {
  const start = dbSource.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} 應存在`);
  const fnSource = dbSource.slice(start, dbSource.indexOf("\n}\n", start) + 3)
    .replace("export async function", "async function");
  const ctx = vm.createContext({ db: fakeDb(tables) });
  vm.runInContext(fnSource, ctx);
  return ctx[name];
}

test("deletePendingOrders：pending＋awaiting_customer 都刪，accepted 保留", async () => {
  const tables = { orders: [
    { id: 1, status: "pending" }, { id: 2, status: "awaiting_customer" },
    { id: 3, status: "awaiting_customer" }, { id: 4, status: "accepted" },
    { id: 5, status: "completed" }, { id: 6, status: "cancelled" }
  ]};
  const result = await loadDbFn("deletePendingOrders", tables)();
  assert.equal(result.deleted_orders, 3);
  assert.deepEqual(tables.orders.map(o => o.status),
    ["accepted", "completed", "cancelled"]);
});

test("cleanupExpiredOrders：只刪超過三天的 completed/cancelled，剛好三天保留", async () => {
  const now = new Date("2026-12-21T00:00:00.000Z");
  const tables = { orders: [
    { id: 1, status: "completed", completed_at: "2026-12-17T23:59:59.000Z" }, // >3天 刪
    { id: 2, status: "completed", completed_at: "2026-12-18T00:00:00.000Z" }, // 剛好三天 留
    { id: 3, status: "completed", completed_at: "2026-12-20T12:00:00.000Z" }, // 三天內 留
    { id: 4, status: "cancelled", cancelled_at: "2026-12-10T00:00:00.000Z" }, // >3天 刪
    { id: 5, status: "cancelled", cancelled_at: "2026-12-19T00:00:00.000Z" }, // 三天內 留
    { id: 6, status: "completed", completed_at: null, created_at: "2026-12-01T00:00:00.000Z" }, // 無完成時間退回建立時間 刪
    { id: 7, status: "accepted", created_at: "2026-12-01T00:00:00.000Z" }, // 進行中不刪
    { id: 8, status: "pending", created_at: "2026-12-01T00:00:00.000Z" } // 未處理不自動刪
  ]};
  const result = await loadDbFn("cleanupExpiredOrders", tables)(now);
  assert.equal(result.deleted_orders, 3);
  assert.deepEqual(tables.orders.map(o => o.id), [2, 3, 5, 7, 8]);
});

test("伺服器啟動＋每日定時清理，寫 audit log", () => {
  assert.match(serverSource, /runOrderCleanup\(\);/u);
  assert.match(serverSource, /setInterval\(runOrderCleanup, 24 \* 60 \* 60 \* 1000\)/u);
  assert.match(serverSource, /action: "order\.auto_cleanup"/u);
});

test("後台標籤中文化＋標題版號", () => {
  assert.match(adminHtml, /awaiting_customer:"待客人確認"/u);
  assert.match(adminHtml, /unpaid:"未付款"/u);
  assert.match(adminHtml, /OTZ 車隊管理後台 V5\.11\.10/u);
  assert.doesNotMatch(adminHtml, /V5\.3\.6/u);
});
