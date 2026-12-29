import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAdminCustomers } from "../src/customer-identity.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = readFileSync(
  new URL("../public/admin/index.html", import.meta.url), "utf8");

test("v5.11.69 test dispatch authorization via settings list", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.71");
  assert.match(server, /TEST_DISPATCH_USERS_SETTING = "test_dispatch_users"/u);
  assert.match(server, /isTestDispatchListed\(cachedSettings/u);
  assert.match(server, /customers\/:id\/test-dispatch/u);
  assert.match(server, /後台「客人」找到自己/u);
  // env 白名單保留，一般客人私訊仍不可觸發。
  assert.match(server, /TEST_DISPATCH_USER_IDS/u);
  assert.match(admin, /toggleTestDispatch/u);
  assert.match(admin, /授權測試派單/u);
});

test("admin customers expose test_dispatch_allowed without raw userId", async () => {
  const rows = await buildAdminCustomers({
    customers: [{ id: 1, line_user_id: "Uowner0000000000000000000000001" }],
    settings: {},
    latestMessages: {}, orders: [],
    isTestDispatchAllowed: (fleet, userId) =>
      fleet === "otz" && userId.startsWith("Uowner")
  });
  assert.equal(rows[0].test_dispatch_allowed, true);
  assert.equal("line_user_id" in rows[0], false);
});
