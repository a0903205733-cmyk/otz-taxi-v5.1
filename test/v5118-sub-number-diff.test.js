import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.10：完整地址路名＋鄉鎮市區＋門牌主號相同時，之號不同也接受
// （客人「106之13號」Google 回「106之16號」），用 Google 座標估價、
// 訂單保留客人原始地址。主號/路名/鄉鎮不同仍拒。
const ADDR = "屏東縣東港鎮測試里中山路106之13號";

function result(overrides = {}) {
  return {
    place_id: "fictional-5118",
    formatted_address: "928台灣屏東縣東港鎮測試里中山路106之16號",
    types: ["street_address"],
    geometry: { location: { lat: 22.46, lng: 120.45 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "東港鎮", types: ["administrative_area_level_2"] },
      { long_name: "測試里", types: ["administrative_area_level_3"] },
      { long_name: "中山路", types: ["route"] },
      { long_name: "106之16號", types: ["street_number"] }
    ],
    ...overrides
  };
}

function stub(t, results) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "OK", results }));
}

test("v5.11.10 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.16");
});

test("sub number differs accepted, original address kept, google coords used", async t => {
  stub(t, [result()]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.query, ADDR);
  assert.equal(verified.formattedAddress, ADDR);
  assert.deepEqual(verified.location, { latitude: 22.46, longitude: 120.45 });
});

test("road / district differ still rejected; main number differs accepted as first", async t => {
  const variants = {
    wrongMain: result({
      formatted_address: "928台灣屏東縣東港鎮測試里中山路108之16號" }),
    wrongRoad: result({
      formatted_address: "928台灣屏東縣東港鎮測試里中正路106之16號" }),
    wrongDistrict: result({
      formatted_address: "928台灣屏東縣萬丹鄉測試里中山路106之16號" })
  };
  variants.wrongMain.address_components = variants.wrongMain.address_components
    .map(c => c.types.includes("street_number") ? { ...c, long_name: "108之16號" } : c);
  variants.wrongRoad.address_components = variants.wrongRoad.address_components
    .map(c => c.types.includes("route") ? { ...c, long_name: "中正路" } : c);
  variants.wrongDistrict.address_components = variants.wrongDistrict.address_components
    .map(c => c.types.includes("administrative_area_level_2")
      ? { ...c, long_name: "萬丹鄉" } : c);
  stub(t, [variants.wrongMain]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.diagnostics.provider_selected_match, "first");
  assert.equal(verified.formattedAddress, ADDR);
  for (const name of ["wrongRoad", "wrongDistrict"]) {
    stub(t, [variants[name]]);
    await assert.rejects(validateLocation(ADDR, "test-key"),
      error => error.code === "LOCATION_UNVERIFIED", name);
  }
});
