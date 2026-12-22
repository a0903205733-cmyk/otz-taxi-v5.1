import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateLocation, validateRideLocations } from "../src/locations.js";
import { normalizeGuestRideInput } from "../src/guest.js";
import { geocodeResult, placeResult } from "./fixtures/locations.js";

const guestPage = fs.readFileSync(
  new URL("../public/guest/index.html", import.meta.url), "utf8");
const server = fs.readFileSync(
  new URL("../src/server.js", import.meta.url), "utf8");

test("guest page has no fleet selector, defaults OTZ, fleet param brands page", () => {
  assert.doesNotMatch(guestPage, /id="fleet"|選車隊/);
  assert.match(guestPage, /get\("fleet"\)/);
  assert.match(guestPage, /\?fleet=syd \/ \?fleet=ntr/);
  assert.match(guestPage, /FLEET_BRANDS\[fleet\]/);
  assert.match(guestPage, /brandTitle/);
});

test("guest API defaults fleet OTZ and still validates fleet", () => {
  const base = { pickup: "東港碼頭", destination: "左營高鐵站", phone: "0912345678" };
  assert.equal(normalizeGuestRideInput(base).value.fleet, "otz");
  assert.equal(normalizeGuestRideInput({ ...base, fleet: "SYD" }).value.fleet, "syd");
  assert.equal(normalizeGuestRideInput({ ...base, fleet: "xxx" }).error,
    "叫車連結不正確，請聯絡客服取得正確連結");
});

test("guest quote uses relaxed locations and Chinese side-specific errors", () => {
  assert.match(server, /\{ relaxed: true \}/);
  assert.match(server, /客人頁錯誤訊息全中文/);
  assert.match(server, /下車地點/);
  assert.match(server, /上車地點/);
  assert.doesNotMatch(server, /error: error\.message \|\| "地點無法確認/);
});

test("relaxed place match accepts name variants strict rejects", async t => {
  // 客人寫「東港鎮海鮮餐廳」，Google 名稱「鎮海海鮮餐廳」且泛型類型：
  // 嚴格相似度不足，客人頁放寬後接受。
  const place = placeResult({
    id: "seafood", displayName: { text: "鎮海海鮮餐廳" },
    primaryType: "point_of_interest", types: ["point_of_interest", "establishment"]
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ places: [place] }));
  await assert.rejects(validateLocation("東港鎮海鮮餐廳", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
  const result = await validateLocation("東港鎮海鮮餐廳", "test-key", { relaxed: true });
  assert.equal(result.placeId, "seafood");
});

test("relaxed address accepts partial geocode with road and house number", async t => {
  const result = geocodeResult({ partial_match: true });
  result.geometry = { ...result.geometry, location_type: "RANGE_INTERPOLATED" };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "OK", results: [result] }));
  // v5.11.3：完整地址 partial＋插值但全佐證，嚴格路徑也接受。
  const strict = await validateLocation("屏東縣東港鎮中山路12號", "test-key");
  assert.equal(strict.placeId, "address-12");
  const relaxed = await validateLocation(
    "屏東縣東港鎮中山路12號", "test-key", { relaxed: true });
  assert.equal(relaxed.placeId, "address-12");
});

test("relaxed ride locations tag which side failed", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).includes("/geocode/")) {
      return Response.json({ status: "OK", results: [geocodeResult()] });
    }
    return Response.json({ places: [] });
  });
  await assert.rejects(
    validateRideLocations(
      { pickup: "屏東縣東港鎮中山路12號", destination: "不存在的測試地標" },
      "test-key", { relaxed: true }),
    error => error.code === "LOCATION_UNVERIFIED" && error.side === "destination");
});
