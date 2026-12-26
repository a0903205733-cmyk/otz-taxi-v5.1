import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.10 使用者規則：完全符合優先，沒有完全符合選第一個候選。
// 虛構同型地址，不用客人真實門牌。
const ADDR = "高雄市苓雅區測試里三多四路106之13號";

function result(house, overrides = {}) {
  return {
    place_id: `fictional-${house}`,
    formatted_address: `802台灣高雄市苓雅區測試里三多四路${house}號`,
    types: ["street_address"],
    geometry: { location: { lat: 22.62, lng: 120.33 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "高雄市", types: ["administrative_area_level_1"] },
      { long_name: "苓雅區", types: ["administrative_area_level_2"] },
      { long_name: "測試里", types: ["administrative_area_level_3"] },
      { long_name: "三多四路", types: ["route"] },
      { long_name: `${house}號`, types: ["street_number"] }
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
  assert.equal(pkg.version, "5.11.48");
});

test("exact candidate wins even when second", async t => {
  stub(t, [result("106之16"), result("106之13")]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-106之13");
  assert.equal(verified.diagnostics.provider_selected_match, "exact");
  assert.equal(verified.diagnostics.provider_selected_index, 1);
});

test("no exact candidate selects first, original address kept", async t => {
  stub(t, [result("108之16"), result("110之20")]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-108之16");
  assert.equal(verified.formattedAddress, ADDR);
  assert.equal(verified.diagnostics.provider_selected_match, "first");
  assert.equal(verified.diagnostics.provider_selected_index, 0);
  assert.equal(verified.diagnostics.provider_exact_candidate_count, 0);
});

test("first candidate with unrelated road or district still rejected", async t => {
  const wrongRoad = result("106之16", {
    formatted_address: "802台灣高雄市苓雅區測試里中山路106之16號" });
  wrongRoad.address_components = wrongRoad.address_components
    .map(c => c.types.includes("route") ? { ...c, long_name: "中山路" } : c);
  stub(t, [wrongRoad]);
  await assert.rejects(validateLocation(ADDR, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED" &&
      error.diagnostics.provider_selected_index === null);

  const wrongDistrict = result("106之16", {
    formatted_address: "802台灣高雄市前鎮區測試里三多四路106之16號" });
  wrongDistrict.address_components = wrongDistrict.address_components
    .map(c => c.types.includes("administrative_area_level_2")
      ? { ...c, long_name: "前鎮區" } : c);
  stub(t, [wrongDistrict]);
  await assert.rejects(validateLocation(ADDR, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED");
});
