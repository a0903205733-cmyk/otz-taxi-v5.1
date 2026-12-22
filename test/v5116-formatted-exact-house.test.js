import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.8：Google formatted 同時帶兩個門牌（客人「2之11號」回
// 「新生路2之2號2之11號」、street_number=「2之2號」、ROOFTOP），
// 之號衝突擋下。formatted 明確含完整門牌且路名/鄉鎮對時接受。
const DEST = "屏東縣新園鄉測試村新生路2之11號";

function destResult(overrides = {}) {
  return {
    place_id: "fictional-dest-5116",
    formatted_address: "932台灣屏東縣新園鄉測試村新生路2之2號2之11號",
    types: ["street_address"],
    geometry: { location: { lat: 22.5, lng: 120.45 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "新園鄉", types: ["administrative_area_level_2"] },
      { long_name: "測試村", types: ["administrative_area_level_3"] },
      { long_name: "新生路", types: ["route"] },
      { long_name: "2之2號", types: ["street_number"] }
    ],
    ...overrides
  };
}

function stubGeocode(t, results) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(results?.length
      ? { status: "OK", results } : { status: "ZERO_RESULTS", results: [] }));
}

test("v5.11.8 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.8");
});

test("formatted exact house accepted despite street_number sub conflict", async t => {
  stubGeocode(t, [destResult()]);
  const verified = await validateLocation(DEST, "test-key");
  assert.equal(verified.query, DEST);
});

test("only other sub accepted since v5.11.8, original kept", async t => {
  stubGeocode(t, [destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新生路2之2號" })]);
  const verified = await validateLocation(DEST, "test-key");
  assert.equal(verified.formattedAddress, DEST);
});

test("different addresses still rejected", async t => {
  const variants = {
    // formatted 含完整門牌但也含不同主號門牌，不適用放寬
    differentBasePresent: destResult({
      formatted_address: "932台灣屏東縣新園鄉測試村新生路12號2之11號" }),
    // 完整門牌只是較大門牌的子字串（12之11號）
    substringHouse: destResult({
      formatted_address: "932台灣屏東縣新園鄉測試村新生路12之11號" }),
    // 路名不同
    wrongRoad: destResult({
      formatted_address: "932台灣屏東縣新園鄉測試村中正路2之2號2之11號" }),
    // 鄉鎮不同
    wrongDistrict: destResult({
      formatted_address: "932台灣屏東縣萬丹鄉測試村新生路2之2號2之11號" })
  };
  variants.wrongRoad.address_components = variants.wrongRoad.address_components
    .map(c => c.types.includes("route") ? { ...c, long_name: "中正路" } : c);
  variants.wrongDistrict.address_components = variants.wrongDistrict.address_components
    .map(c => c.types.includes("administrative_area_level_2")
      ? { ...c, long_name: "萬丹鄉" } : c);
  for (const [name, result] of Object.entries(variants)) {
    stubGeocode(t, [result]);
    await assert.rejects(validateLocation(DEST, "test-key"),
      error => error.code === "LOCATION_UNVERIFIED", name);
  }
});
