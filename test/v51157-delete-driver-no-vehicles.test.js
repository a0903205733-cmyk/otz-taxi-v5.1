import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const db = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const admin = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.11.58", () => assert.equal(pkg.version, "5.11.58"));

test("刪除單一司機 API：adminAuth＋確認文字＋audit，/all 在前", () => {
  assert.ok(server.indexOf('app.delete("/api/admin/drivers/all"') <
    server.indexOf('app.delete("/api/admin/drivers/:id"'));
  const route = server.slice(server.indexOf('app.delete("/api/admin/drivers/:id"'));
  const body = route.slice(0, route.indexOf("// v5.7.2 後台改司機歸屬車隊"));
  assert.match(body, /adminAuth/);
  assert.match(body, /!== "刪除司機帳號"/);
  assert.ok(body.indexOf("status(400)") < body.indexOf("deleteDriver(driver.id)"));
  assert.match(body, /action: "driver\.delete"/);
  for (const k of ["DRIVER_MISS_STATE_SETTING", "DRIVER_WALLETS_SETTING",
    "DRIVER_FLEETS_SETTING", "MONTHLY_FEE_RECORDS_SETTING"])
    assert.ok(body.includes(k), k);
});

test("deleteDriver：訂單保留解除指派，只刪該司機", async () => {
  const start = db.indexOf("export async function deleteDriver(id)");
  assert.ok(start >= 0);
  const fn = db.slice(start, db.indexOf("\n}\n", start) + 3)
    .replace("export async function", "async function");
  const tables = {
    orders: [{ id: 1, assigned_driver_id: 11 }, { id: 2, assigned_driver_id: 12 }],
    drivers: [{ id: 11 }, { id: 12 }]
  };
  const fakeDb = { from(table) {
    const rows = tables[table]; let op, values, filter;
    const chain = {
      update(v) { op = "update"; values = v; return chain; },
      delete() { op = "delete"; return chain; },
      eq(col, val) { filter = r => r[col] === val; return chain; },
      async select() {
        const matched = rows.filter(filter || (() => true));
        if (op === "update") matched.forEach(r => Object.assign(r, values));
        if (op === "delete") tables[table] = rows.filter(r => !matched.includes(r));
        return { data: matched.map(r => ({ id: r.id })), error: null };
      }
    };
    return chain;
  } };
  const deleteDriver = new Function("db", `${fn}; return deleteDriver;`)(fakeDb);
  assert.deepEqual(await deleteDriver(11), { deleted_drivers: 1, orders_unassigned: 1 });
  assert.deepEqual(tables.drivers, [{ id: 12 }]);
  assert.equal(tables.orders[0].assigned_driver_id, null);
  assert.equal(tables.orders[1].assigned_driver_id, 12);
});

test("後台：司機卡有刪除帳號按鈕＋確認，車輛管理區塊已刪", () => {
  assert.match(admin, /onclick="deleteDriver\(\$\{Number\(d\.id\)\|\|0\}\)"/);
  assert.match(admin, /async function deleteDriver\(id\)/);
  assert.match(admin, /method:"DELETE"/);
  for (const s of ["vehiclesPanel", "車輛管理", "renderVehicles", "addVehicle",
    "toggleVehicle", "dVehicleId", "/api/admin/vehicles"])
    assert.ok(!admin.includes(s), `後台仍有 ${s}`);
});
