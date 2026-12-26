import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.5：v5.11.4 門牌放寬上線後同型地址仍失敗，diagnostics 只有
// reason 看不到 Google 回傳。放寬 fallback 形式門檻（APPROXIMATE、
// 無 street_number、formatted 省略縣市、types 形式、樓層尾綴），
// 路名/鄉鎮/門牌主號佐證不變；失敗 diagnostics 附 provider 摘要。
const DEST = "屏東縣新園鄉測試村新生路2之11號";

function destResult(overrides = {}) {
  return {
    place_id: "fictional-dest-5115",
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

test("v5.11.10 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.51");
});

test("provider form variants of same address accepted", async t => {
  const noStreet = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新生路2之11號" });
  noStreet.address_components = noStreet.address_components
    .filter(c => !c.types.includes("street_number"));
  const variants = {
    approximate: destResult({ geometry: {
      location: { lat: 22.5, lng: 120.45 }, location_type: "APPROXIMATE" } }),
    noStreetNumber: noStreet,
    formattedOmitsCity: destResult({
      formatted_address: "932新園鄉測試村新生路2號" }),
    emptyTypes: destResult({ types: [] }),
    floorSuffix: destResult({
      formatted_address: "932台灣屏東縣新園鄉測試村新生路2號1樓" })
  };
  for (const [name, result] of Object.entries(variants)) {
    stubGeocode(t, [result]);
    const verified = await validateLocation(DEST, "test-key");
    assert.equal(verified.query, DEST, name);
  }
});

test("failure diagnostics carry provider summary", async t => {
  const wrong = destResult({
    formatted_address: "932台灣屏東縣萬丹鄉測試村新生路2號" });
  wrong.address_components[2].long_name = "萬丹鄉";
  stubGeocode(t, [wrong]);
  await assert.rejects(validateLocation(DEST, "test-key"), error => {
    assert.equal(error.code, "LOCATION_UNVERIFIED");
    assert.equal(error.diagnostics.provider_result_count, 1);
    assert.match(error.diagnostics.provider_formatted_address, /萬丹鄉/u);
    assert.ok(error.diagnostics.provider_components
      .some(c => c.startsWith("route:")));
    assert.ok(error.diagnostics.provider_components
      .some(c => c.startsWith("street_number:")));
    return true;
  });
});
