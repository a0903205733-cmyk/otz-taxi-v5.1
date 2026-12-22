import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";
import { LOCATION_FAILURE_TTL_MS } from "../src/api-cache.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.5：完整地址門牌格式差異放寬（虛構同型地址）。
// Google 常只回主號（客人「2之11號」回「2號」），路名＋鄉鎮佐證、
// 主號相同即接受；主號不同或之號衝突仍拒絕。失敗快取縮短為 5 分鐘。
const DEST = "屏東縣新園鄉測試村新生路2之11號";

function destResult(overrides = {}) {
  return {
    place_id: "fictional-dest-5114",
    formatted_address: "932台灣屏東縣新園鄉測試村新生路2號",
    partial_match: true,
    types: ["street_address"],
    geometry: { location: { lat: 22.5, lng: 120.45 },
      location_type: "RANGE_INTERPOLATED" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "新園鄉", types: ["administrative_area_level_2"] },
      { long_name: "測試村", types: ["administrative_area_level_3"] },
      { long_name: "新生路", types: ["route"] },
      { long_name: "2", types: ["street_number"] }
    ],
    ...overrides
  };
}

function stubGeocode(t, results) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(results?.length
      ? { status: "OK", results } : { status: "ZERO_RESULTS", results: [] }));
}

test("v5.11.9 version and failure cache ttl", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.9");
  assert.equal(LOCATION_FAILURE_TTL_MS, 5 * 60 * 1000);
});

test("base-only house number from Google is accepted", async t => {
  const variants = {
    baseOnly: destResult(),
    baseOnlyNoVillage: destResult({
      formatted_address: "932台灣屏東縣新園鄉新生路2號" }),
    exactZhi: (() => {
      const result = destResult({
        formatted_address: "932台灣屏東縣新園鄉測試村新生路2之11號" });
      result.address_components[5].long_name = "2之11";
      return result;
    })(),
    splitSubpremise: (() => {
      const result = destResult();
      result.address_components.push({ long_name: "11", types: ["subpremise"] });
      return result;
    })()
  };
  for (const [name, result] of Object.entries(variants)) {
    stubGeocode(t, [result]);
    const verified = await validateLocation(DEST, "test-key");
    assert.equal(verified.query, DEST, name);
    assert.equal(verified.placeId, "fictional-dest-5114", name);
  }
});

test("different base still rejected; conflicting sub accepted since v5.11.9", async t => {
  const differentBase = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新生路12號" });
  differentBase.address_components[5].long_name = "12";
  const conflictingSub = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新生路2-12號" });
  conflictingSub.address_components[5].long_name = "2-12";
  const differentRoad = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新民路2號" });
  differentRoad.address_components[4].long_name = "新民路";
  const differentDistrict = destResult({
    formatted_address: "932台灣屏東縣萬丹鄉測試村新生路2號" });
  differentDistrict.address_components[2].long_name = "萬丹鄉";

  for (const [name, results] of Object.entries({
    differentBase: [differentBase],
    differentRoad: [differentRoad],
    differentDistrict: [differentDistrict]
  })) {
    stubGeocode(t, results);
    await assert.rejects(validateLocation(DEST, "test-key"),
      { code: "LOCATION_UNVERIFIED" }, name);
  }
  stubGeocode(t, [conflictingSub]);
  const verified = await validateLocation(DEST, "test-key");
  assert.equal(verified.formattedAddress, DEST);
});
