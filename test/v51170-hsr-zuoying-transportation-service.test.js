import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateRideLocations } from "../src/locations.js";
import { parseRideRequest } from "../src/parser.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.70：2026-12-30 測試派單「左營高鐵站到東港碼頭」回測試單
// 尚未建立。線上診斷 alias=true、candidate 9、area_match 8、
// name_match 5、type_match 3、qualified 0——別名有命中，但沒有
// 候選同時通過名稱/地區/類型/門牌。Google 台灣車站 primaryType
// 常回 transportation_service（新左營別名已收、高鐵別名漏收），
// 非別名路徑 PLACE_TYPES 也漏收（同日「高雄火車站」同樣失敗）。
function stationPlace(overrides = {}) {
  return {
    id: "hsr-zuoying",
    displayName: { text: "高鐵左營站" },
    formattedAddress: "813高雄市左營區高鐵路105號",
    location: { latitude: 22.6876, longitude: 120.307 },
    primaryType: "transportation_service",
    types: ["transportation_service", "point_of_interest", "establishment"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "高雄市", types: ["administrative_area_level_1"] },
      { longText: "左營區", types: ["administrative_area_level_3"] }
    ],
    ...overrides
  };
}

function stubPlaces(t, places) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));
}

test("左營高鐵站 verifies when Google primaryType is transportation_service", async t => {
  stubPlaces(t, [stationPlace()]);
  const result = await validateLocation("左營高鐵站", "test-key");
  assert.equal(result.placeId, "hsr-zuoying");
  assert.equal(result.query, "左營高鐵站");
});

test("測試派單 route 左營高鐵站到東港碼頭 parses and verifies both ends", async t => {
  const pier = stationPlace({
    id: "donggang-pier",
    displayName: { text: "東琉線船運服務中心" },
    formattedAddress: "屏東縣東港鎮朝隆路39號",
    location: { latitude: 22.465, longitude: 120.45 },
    primaryType: "ferry_terminal",
    types: ["ferry_terminal"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: "東港鎮", types: ["administrative_area_level_3"] }
    ]
  });
  let call = 0;
  t.mock.method(globalThis, "fetch", async () => {
    call += 1;
    return Response.json({ places: call === 1 ? [stationPlace()] : [pier] });
  });
  const parsed = parseRideRequest("左營高鐵站到東港碼頭");
  assert.equal(parsed.pickup, "左營高鐵站");
  assert.equal(parsed.destination, "東港碼頭");
  const verified = await validateRideLocations(parsed, "test-key");
  assert.equal(verified.pickup, "左營高鐵站");
  assert.equal(verified.destination, "東港碼頭");
});

test("HSR alias accepts 107號 station-complex address and 左營站 display name", async t => {
  stubPlaces(t, [stationPlace({
    displayName: { text: "左營站" },
    formattedAddress: "813高雄市左營區高鐵路107號"
  })]);
  assert.equal((await validateLocation("左營高鐵站", "test-key")).placeId, "hsr-zuoying");
});

test("高雄火車站 (non-alias) verifies with transportation_service primaryType", async t => {
  stubPlaces(t, [stationPlace({
    id: "kaohsiung-station",
    displayName: { text: "高雄車站" },
    formattedAddress: "807高雄市三民區建國二路318號",
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "高雄市", types: ["administrative_area_level_1"] },
      { longText: "三民區", types: ["administrative_area_level_3"] }
    ]
  })]);
  assert.equal((await validateLocation("高雄火車站", "test-key")).placeId, "kaohsiung-station");
});

test("reverse checks: Xin Zuoying address, rental shop and bus stop still rejected for 左營高鐵站", async t => {
  for (const patch of [
    { formattedAddress: "813高雄市左營區站前北路1號" },
    { displayName: { text: "高鐵左營站租車店" } },
    { primaryType: "bus_station", types: ["bus_station"] },
    { primaryType: "parking", types: ["parking"] },
    { formattedAddress: "台北市中正區高鐵路105號" }
  ]) {
    stubPlaces(t, [stationPlace(patch)]);
    await assert.rejects(validateLocation("左營高鐵站", "test-key"),
      { code: "LOCATION_UNVERIFIED" }, JSON.stringify(patch));
  }
});
