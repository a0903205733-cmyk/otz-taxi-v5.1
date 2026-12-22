import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.9：地址查詢不再只拿 Google 第一筆。同一次 Geocoding 回應的
// 全部候選逐筆比對，門牌完全符合者優先（正確筆排第二也選它），
// 無完全符合才用主號相同放寬。虛構同型地址，不用客人真實門牌。
const ADDR = "屏東縣東港鎮測試里中山路106之13號";

function result(house, overrides = {}) {
  return {
    place_id: `fictional-${house}`,
    formatted_address: `928台灣屏東縣東港鎮測試里中山路${house}號`,
    types: ["street_address"],
    geometry: { location: { lat: 22.46, lng: 120.45 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "東港鎮", types: ["administrative_area_level_2"] },
      { long_name: "測試里", types: ["administrative_area_level_3"] },
      { long_name: "中山路", types: ["route"] },
      { long_name: `${house}號`, types: ["street_number"] }
    ],
    ...overrides
  };
}

function stub(t, results) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(String(url));
    return Response.json({ status: "OK", results });
  });
  return calls;
}

test("v5.11.9 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.9");
});

test("exact house second candidate wins over different sub first, one API call", async t => {
  const exact = result("106之13", {
    geometry: { location: { lat: 22.461, lng: 120.451 },
      location_type: "ROOFTOP" } });
  const calls = stub(t, [result("106之16"), exact]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-106之13");
  assert.deepEqual(verified.location, { latitude: 22.461, longitude: 120.451 });
  assert.equal(verified.diagnostics.provider_result_count, 2);
  assert.equal(verified.diagnostics.provider_selected_index, 1);
  assert.equal(verified.diagnostics.provider_selected_match, "exact");
  assert.equal(calls.length, 1);
});

test("partial-match candidates: exact second still wins in fallback", async t => {
  stub(t, [result("106之16", { partial_match: true }),
    result("106之13", { partial_match: true })]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-106之13");
  assert.match(verified.formattedAddress, /106之13號/u);
  assert.equal(verified.diagnostics.provider_selected_index, 1);
  assert.equal(verified.diagnostics.provider_exact_candidate_count, 1);
});

test("wrong main first, exact second accepted", async t => {
  stub(t, [result("108之13", { partial_match: true }),
    result("106之13", { partial_match: true })]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-106之13");
  assert.equal(verified.diagnostics.provider_selected_index, 1);
});

test("no exact candidate falls back to main-number relax, original kept", async t => {
  stub(t, [result("106之16", { partial_match: true }),
    result("106之20", { partial_match: true })]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-106之16");
  assert.equal(verified.formattedAddress, ADDR);
  assert.equal(verified.diagnostics.provider_selected_index, 0);
  assert.equal(verified.diagnostics.provider_selected_match, "main_number");
  assert.equal(verified.diagnostics.provider_candidate_count, 2);
});

test("two exact candidates with different place ids stay ambiguous", async t => {
  stub(t, [result("106之13", { partial_match: true }),
    result("106之13", { partial_match: true, place_id: "another" })]);
  await assert.rejects(validateLocation(ADDR, "test-key"), error => {
    assert.equal(error.code, "LOCATION_UNVERIFIED");
    assert.equal(error.diagnostics.provider_candidate_count, 2);
    assert.equal(error.diagnostics.provider_candidate_addresses.length, 2);
    assert.equal(error.diagnostics.provider_selected_index, null);
    return true;
  });
});

test("guest relaxed mode also prefers exact candidate over main-number", async t => {
  stub(t, [result("106之16", { partial_match: true }),
    result("106之13", { partial_match: true })]);
  const verified = await validateLocation(ADDR, "test-key", { relaxed: true });
  assert.equal(verified.placeId, "fictional-106之13");
  assert.equal(verified.diagnostics.provider_selected_index, 1);
});

test("failure diagnostics list candidate addresses and count", async t => {
  const wrong = result("106之13");
  wrong.formatted_address = "928台灣屏東縣萬丹鄉測試里中山路106之13號";
  wrong.address_components[2].long_name = "萬丹鄉";
  stub(t, [wrong, result("108之13")]);
  await assert.rejects(validateLocation(ADDR, "test-key"), error => {
    assert.equal(error.diagnostics.provider_result_count, 2);
    assert.equal(error.diagnostics.provider_candidate_count, 2);
    assert.match(error.diagnostics.provider_candidate_addresses[0], /萬丹鄉/u);
    assert.equal(error.diagnostics.provider_selected_index, null);
    return true;
  });
});
