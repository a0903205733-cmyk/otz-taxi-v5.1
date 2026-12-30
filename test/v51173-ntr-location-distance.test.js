import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateRideLocations } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.73 NTR 真實案例（2026-12-30 12:34）：客人「屏東市自立南路121號
// 到屏東監理站多少」下車點無法確認（Google 顯示名是機關全稱）；改傳
// 「上車地點自立南路 下車監理站」後裸路名與裸設施名被配到外縣市，
// 報出 361 公里、預估車資 7,820 元。修：屏東監理站別名＋距離異常時
// 泛稱邊以另一邊縣市鄉鎮重查（同縣市優先），仍異常攔下問完整地點。
const PINGTUNG = { latitude: 22.673, longitude: 120.487 };
const TAIPEI = { latitude: 25.033, longitude: 121.565 };

function place(overrides = {}) {
  return {
    id: "place-1",
    displayName: { text: "屏東監理站" },
    formattedAddress: "900屏東縣屏東市忠孝路1號",
    location: PINGTUNG,
    primaryType: "local_government_office",
    types: ["local_government_office", "point_of_interest", "establishment"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: "屏東市", types: ["administrative_area_level_3"] }
    ],
    ...overrides
  };
}

const pingtungMvd = () => place({
  id: "pingtung-mvd",
  displayName: { text: "交通部公路局高雄區監理所屏東監理站" }
});
const farMvd = () => place({
  id: "far-mvd",
  displayName: { text: "監理站" },
  formattedAddress: "105台北市松山區八德路四段21號",
  location: TAIPEI,
  addressComponents: [
    { longText: "台灣", shortText: "TW", types: ["country"] },
    { longText: "台北市", types: ["administrative_area_level_1"] },
    { longText: "松山區", types: ["administrative_area_level_3"] }
  ]
});

function geocode(address) {
  const base = {
    place_id: "geo-1", types: ["street_address"],
    geometry: { location: { lat: PINGTUNG.latitude, lng: PINGTUNG.longitude },
      location_type: "ROOFTOP" }
  };
  if (address.includes("自立南路121號")) {
    return [{ ...base,
      formatted_address: "900台灣屏東縣屏東市自立南路121號",
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "屏東縣", types: ["administrative_area_level_1"] },
        { long_name: "屏東市", types: ["administrative_area_level_3"] },
        { long_name: "自立南路", types: ["route"] },
        { long_name: "121", types: ["street_number"] }
      ] }];
  }
  if (address === "屏東縣屏東市自立南路") {
    return [{ ...base, types: ["route"],
      formatted_address: "900台灣屏東縣屏東市自立南路",
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "屏東縣", types: ["administrative_area_level_1"] },
        { long_name: "屏東市", types: ["administrative_area_level_3"] },
        { long_name: "自立南路", types: ["route"] }
      ] }];
  }
  if (address === "自立南路") {
    // 裸路名被 Google 配到外縣市同名路（真實案例的失敗模式）。
    return [{ ...base, types: ["route"],
      formatted_address: "110台灣台北市信義區自立南路",
      geometry: { location: { lat: TAIPEI.latitude, lng: TAIPEI.longitude },
        location_type: "GEOMETRIC_CENTER" },
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "台北市", types: ["administrative_area_level_1"] },
        { long_name: "信義區", types: ["administrative_area_level_3"] },
        { long_name: "自立南路", types: ["route"] }
      ] }];
  }
  if (address === "中山路") {
    return [{ ...base, types: ["route"],
      formatted_address: "800台灣高雄市新興區中山路",
      geometry: { location: { lat: 22.627, lng: 120.303 },
        location_type: "GEOMETRIC_CENTER" },
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "高雄市", types: ["administrative_area_level_1"] },
        { long_name: "新興區", types: ["administrative_area_level_3"] },
        { long_name: "中山路", types: ["route"] }
      ] }];
  }
  return [];
}

function placesFor(textQuery) {
  if (textQuery === "監理站") return [farMvd()];
  if (textQuery === "屏東縣屏東市監理站") return [];
  if (textQuery.includes("屏東監理站")) return [pingtungMvd()];
  if (textQuery === "夜市") return [place({
    id: "far-night-market", displayName: { text: "夜市" },
    formattedAddress: "111台北市士林區基河路101號", location: TAIPEI,
    primaryType: "market", types: ["market", "point_of_interest"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "台北市", types: ["administrative_area_level_1"] },
      { longText: "士林區", types: ["administrative_area_level_3"] }
    ]
  })];
  if (textQuery.includes("東琉線船運服務中心")) return [place({
    id: "donggang-pier", displayName: { text: "東琉線船運服務中心" },
    formattedAddress: "928屏東縣東港鎮朝隆路39號",
    location: { latitude: 22.465, longitude: 120.45 },
    primaryType: "ferry_terminal", types: ["ferry_terminal"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: "東港鎮", types: ["administrative_area_level_3"] }
    ]
  })];
  if (textQuery.includes("台北火車站")) return [place({
    id: "taipei-station", displayName: { text: "台北車站" },
    formattedAddress: "100台北市中正區北平西路3號", location: TAIPEI,
    primaryType: "train_station", types: ["train_station"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "台北市", types: ["administrative_area_level_1"] },
      { longText: "中正區", types: ["administrative_area_level_3"] }
    ]
  })];
  return [];
}

function stubFetch(t) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).includes("/geocode/")) {
      const address = new URL(url).searchParams.get("address");
      const results = geocode(address);
      return Response.json({ status: results.length ? "OK" : "ZERO_RESULTS", results });
    }
    if (String(url).includes("places:searchText")) {
      const { textQuery } = JSON.parse(init.body);
      return Response.json({ places: placesFor(textQuery) });
    }
    throw new Error(`Unexpected endpoint ${url}`);
  });
}

test("屏東監理站 alias verifies agency full-name candidate", async t => {
  stubFetch(t);
  const result = await validateLocation("屏東監理站", "test-key");
  assert.equal(result.placeId, "pingtung-mvd");
});

test("NTR case: 屏東市自立南路121號到屏東監理站 verifies short trip", async t => {
  stubFetch(t);
  const verified = await validateRideLocations(
    { pickup: "屏東市自立南路121號", destination: "屏東監理站" }, "test-key");
  assert.equal(verified.verifiedLocations.destination.placeId, "pingtung-mvd");
});

test("bare 監理站 matched far: same-city retry corrects destination", async t => {
  stubFetch(t);
  const verified = await validateRideLocations(
    { pickup: "屏東市自立南路121號", destination: "監理站" }, "test-key");
  assert.equal(verified.verifiedLocations.destination.placeId, "pingtung-mvd");
  assert.equal(verified.destination, "監理站");
});

test("bare 自立南路 matched far: same-city retry corrects pickup", async t => {
  stubFetch(t);
  const verified = await validateRideLocations(
    { pickup: "自立南路", destination: "屏東監理站" }, "test-key");
  assert.ok(Math.abs(
    verified.verifiedLocations.pickup.location.latitude - PINGTUNG.latitude) < 0.01);
  assert.equal(verified.pickup, "自立南路");
});

test("both generic and far apart: blocked instead of absurd fare", async t => {
  stubFetch(t);
  await assert.rejects(
    validateRideLocations({ pickup: "中山路", destination: "監理站" }, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED" &&
      error.side === "destination" &&
      error.diagnostics.reason === "distance anomaly generic location" &&
      error.diagnostics.generic_side === "both" &&
      error.diagnostics.distance_km > 120);
});

test("generic retry finds nothing nearby: blocked, no fare quote", async t => {
  stubFetch(t);
  await assert.rejects(
    validateRideLocations(
      { pickup: "屏東市自立南路121號", destination: "夜市" }, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED" &&
      error.side === "destination" &&
      error.diagnostics.reason === "distance anomaly generic location");
});

test("explicit long trip 東港碼頭到台北火車站 is not blocked", async t => {
  stubFetch(t);
  const verified = await validateRideLocations(
    { pickup: "東港碼頭", destination: "台北火車站" }, "test-key");
  assert.equal(verified.verifiedLocations.destination.placeId, "taipei-station");
});
