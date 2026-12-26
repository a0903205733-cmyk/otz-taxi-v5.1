import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const page = fs.readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.11.60", () => assert.equal(pkg.version, "5.11.60"));

test("接單先鎖定派單再做 ETA 慢檢查", () => {
  const claimStart = server.indexOf("async function handleDriverClaimOrder");
  const holdAt = server.indexOf("holdDispatchOfferForClaim(order, driver.id)", claimStart);
  const etaAt = server.indexOf("filterNearbyPickupOrders(driver, [order])", claimStart);
  assert.ok(holdAt > claimStart && etaAt > holdAt);
});

test("接單鎖定延長期限並給網路延遲寬限", () => {
  assert.match(server, /async function holdDispatchOfferForClaim/);
  assert.match(server, /Date\.now\(\) \+ 30000/);
  assert.match(server, /deadlineMs > Date\.now\(\) - 10000/);
  assert.match(server, /current\.claiming_at = nowIso/);
});

test("接單 ETA 不再 bypassCache 重打 Google", () => {
  const claimStart = server.indexOf("async function handleDriverClaimOrder");
  const claimEnd = server.indexOf('app.post("/api/driver/orders/:id/action"', claimStart);
  assert.ok(!server.slice(claimStart, claimEnd).includes("{ bypassCache: true }"));
  assert.match(server, /code: "ETA_TOO_FAR"/);
});

test("網頁版接單按下有回饋、防連點、成功才關窗", () => {
  assert.match(page, /id="claimBtn"/);
  assert.match(page, /接單中…/);
  assert.match(page, /if\(claiming\)return false/);
  assert.match(page, /if\(await claim\(currentOffer\.id\)\)hideOffer\(\)/);
  assert.match(page, /接單失敗：/);
  assert.match(page, /left<=0&&!claiming/);
});
