import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGuestRideInput, buildGuestRideDetails }
  from "../src/guest.js";

const base = { pickup: "東港鎮中山路1號", phone: "0912345678" };
const server = fs.readFileSync("src/server.js", "utf8");
const html = fs.readFileSync("public/guest/index.html", "utf8");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));

test("v5.11.27 version", () => assert.equal(pkg.version, "5.11.49"));

test("下車點非必填：空白可下單，縣市下拉殘值不拼假下車點", () => {
  const ok = normalizeGuestRideInput({ ...base });
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.destination, "");
  assert.equal(ok.value.has_destination, false);
  const countyOnly = normalizeGuestRideInput({ ...base, destination: "",
    destination_county: "高雄市", destination_district: "左營區" });
  assert.equal(countyOnly.value.destination, "");
  assert.equal(countyOnly.value.has_destination, false);
  assert.match(buildGuestRideDetails(
    { ...ok.value, destination: "尚未提供" }, "x"),
    /車資：待提供下車地點後試算/);
});

test("有填下車點照常驗證：同點與不完整仍擋", () => {
  const ok = normalizeGuestRideInput(
    { ...base, destination: "潮州鎮延平路2號" });
  assert.equal(ok.value.has_destination, true);
  assert.match(normalizeGuestRideInput(
    { ...base, destination: base.pickup }).error, /不可相同/);
  assert.match(normalizeGuestRideInput(
    { ...base, destination: "東" }).error, /不完整/);
  assert.match(normalizeGuestRideInput(
    { destination: "潮州鎮延平路2號", phone: base.phone }).error,
    /請輸入上車地點/);
});

test("沒下車點不跑路線估價，訂單下車尚未提供照常派單", () => {
  assert.match(server, /if \(!input\.destination\) \{/);
  assert.match(server, /destination: "尚未提供",\s*\n\s*has_destination: false/);
  assert.match(server, /estimated_fare: null,\s*\n\s*is_reservation:/);
  assert.match(server, /車資待提供下車地點後試算/);
  // 建單金額欄位 DB 安全 0，客人狀態 API 回 null 不顯示假估價
  assert.ok(server.includes("estimated_fare: computed.estimatedFare ?? 0,"));
  assert.match(server, /order\.destination === "尚未提供"\s*\n\s*\? null : order\.estimated_fare/);
  // LINE 摘要不報假金額；派單流程不變
  assert.ok(server.includes('"車資：待提供下車地點後試算"'));
  assert.ok(server.includes("pushOrderToDispatchGroup(order)"));
  assert.ok(server.includes("ensureDispatchOffer(order)"));
});

test("叫車頁下車可不填，彈窗顯示車資待試算", () => {
  assert.match(html, /下車地點（可不填）/);
  assert.doesNotMatch(html, /請填上車與下車地點/);
  assert.match(html, /if \(!input\.pickup\) return showError\("請填上車地點"\)/);
  assert.match(html, /車資待提供下車地點後試算/);
  assert.match(html, /q\.has_destination === false/);
  assert.match(html, /確認下單/);
  // 歷史訂單再叫一次不把「尚未提供」填回下車欄
  assert.match(html, /order\.destination === "尚未提供" \? "" : order\.destination/);
});
