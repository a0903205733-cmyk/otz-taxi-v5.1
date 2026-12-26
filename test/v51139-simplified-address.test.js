import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.40：Google 回簡體元件/formatted（屏东县/新园乡/盐埔村/圣心路），
// 客人繁體輸入比對須通過；錯鄉鎮/錯路名仍拒絕。虛構門牌同型地址。
const ADDR = "屏東縣新園鄉鹽埔村聖心路106巷2號";

function simplifiedResult(overrides = {}) {
  return {
    place_id: "fictional-simplified",
    formatted_address: "932台灣屏东县新园乡盐埔村圣心路106巷2号",
    partial_match: true,
    types: ["premise"],
    geometry: { location: { lat: 22.55, lng: 120.45 },
      location_type: "APPROXIMATE" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏东县", types: ["administrative_area_level_1"] },
      { long_name: "新园乡", types: ["administrative_area_level_2"] },
      { long_name: "盐埔村", types: ["administrative_area_level_3"] },
      { long_name: "圣心路106巷", types: ["route"] },
      { long_name: "2号", types: ["street_number"] }
    ],
    ...overrides
  };
}

function stub(t, results) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "OK", results }));
}

test("v5.11.40 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.61");
});

test("simplified Google result matches traditional input (strict)", async t => {
  stub(t, [simplifiedResult()]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-simplified");
});

test("simplified Google result matches traditional input (guest relaxed)", async t => {
  stub(t, [simplifiedResult()]);
  const verified = await validateLocation(ADDR, "test-key", { relaxed: true });
  assert.equal(verified.placeId, "fictional-simplified");
});

test("simplified result in wrong district still rejected", async t => {
  const wrong = simplifiedResult({
    formatted_address: "932台灣屏东县东港镇盐埔村圣心路106巷2号" });
  wrong.address_components = wrong.address_components.map(c =>
    c.types.includes("administrative_area_level_2")
      ? { ...c, long_name: "东港镇" } : c);
  stub(t, [wrong]);
  await assert.rejects(validateLocation(ADDR, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED");
});

test("simplified result with wrong road still rejected", async t => {
  const wrong = simplifiedResult({
    formatted_address: "932台灣屏东县新园乡盐埔村中山路106巷2号" });
  wrong.address_components = wrong.address_components.map(c =>
    c.types.includes("route") ? { ...c, long_name: "中山路106巷" } : c);
  stub(t, [wrong]);
  await assert.rejects(validateLocation(ADDR, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED");
});
