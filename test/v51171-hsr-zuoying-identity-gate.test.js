import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateRideLocations } from "../src/locations.js";
import { parseRideRequest } from "../src/parser.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.73：v5.11.70 部署後 07:45 測試派單「左營高鐵站到東港碼頭」
// 仍回測試單尚未建立；線上 batch validate 新查「左營高鐵」「高鐵左營站」
// 皆 place name mismatch、「高雄火車站」metadata/type rejected，證明
// 真實候選 primaryType 不是 transportation_service。別名有明確門牌時
// 名稱＋地區＋門牌三閘門即身分證明，未知類型豁免、明確錯誤類型仍拒。
function stationPlace(overrides = {}) {
  return {
    id: "hsr-zuoying",
    displayName: { text: "高鐵左營站" },
    formattedAddress: "813高雄市左營區高鐵路105號",
    location: { latitude: 22.6876, longitude: 120.307 },
    primaryType: "transit_depot",
    types: ["transit_depot", "point_of_interest", "establishment"],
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

test("左營高鐵站 verifies with transit_depot / subway_station primaryType", async t => {
  for (const primaryType of ["transit_depot", "subway_station", "transit_stop",
    "light_rail_station", "some_future_station_type"]) {
    stubPlaces(t, [stationPlace({ primaryType, types: [primaryType] })]);
    const result = await validateLocation("左營高鐵站", "test-key");
    assert.equal(result.placeId, "hsr-zuoying", primaryType);
  }
});

test("identity gate: exact name+area+street waives unknown type, MRT 107號 左營站 accepted", async t => {
  stubPlaces(t, [stationPlace({
    displayName: { text: "左營站" },
    formattedAddress: "813高雄市左營區高鐵路107號",
    primaryType: "subway_station", types: ["subway_station"]
  })]);
  assert.equal((await validateLocation("左營高鐵站", "test-key")).placeId, "hsr-zuoying");
  stubPlaces(t, [stationPlace({
    displayName: { text: "高鐵左營站（四樓）" },
    primaryType: "unknown_type", types: ["unknown_type"]
  })]);
  assert.equal((await validateLocation("左營高鐵站", "test-key")).placeId, "hsr-zuoying");
});

test("street absent in formattedAddress does not block name+area+type match", async t => {
  stubPlaces(t, [stationPlace({ formattedAddress: "813高雄市左營區" })]);
  assert.equal((await validateLocation("左營高鐵站", "test-key")).placeId, "hsr-zuoying");
});

test("測試派單 route 左營高鐵站到東港碼頭 verifies both ends with unknown station type", async t => {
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
    return Response.json({ places: call === 1
      ? [stationPlace({ primaryType: "unknown_type", types: ["unknown_type"] })]
      : [pier] });
  });
  const verified = await validateRideLocations(
    parseRideRequest("左營高鐵站到東港碼頭"), "test-key");
  assert.equal(verified.pickup, "左營高鐵站");
  assert.equal(verified.destination, "東港碼頭");
});

test("高雄火車站 non-alias: transit_depot and generic primary with train_station types accepted", async t => {
  const base = {
    id: "kaohsiung-station",
    displayName: { text: "高雄車站" },
    formattedAddress: "807高雄市三民區建國二路318號",
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "高雄市", types: ["administrative_area_level_1"] },
      { longText: "三民區", types: ["administrative_area_level_3"] }
    ]
  };
  stubPlaces(t, [stationPlace({ ...base, primaryType: "transit_depot", types: ["transit_depot"] })]);
  assert.equal((await validateLocation("高雄火車站", "test-key")).placeId, "kaohsiung-station");
  stubPlaces(t, [stationPlace({ ...base,
    primaryType: "point_of_interest",
    types: ["point_of_interest", "train_station", "establishment"] })]);
  assert.equal((await validateLocation("高雄火車站", "test-key")).placeId, "kaohsiung-station");
});

test("reverse checks: wrong street, shop name, excluded types, wrong city still rejected", async t => {
  for (const patch of [
    { formattedAddress: "813高雄市左營區站前北路1號" },
    { displayName: { text: "高鐵左營站租車店" } },
    { primaryType: "bus_station", types: ["bus_station"] },
    { primaryType: "parking", types: ["parking"] },
    { primaryType: "restaurant", types: ["restaurant"] },
    { primaryType: "car_rental", types: ["car_rental"] },
    { formattedAddress: "台北市中正區高鐵路105號" }
  ]) {
    stubPlaces(t, [stationPlace(patch)]);
    await assert.rejects(validateLocation("左營高鐵站", "test-key"),
      { code: "LOCATION_UNVERIFIED" }, JSON.stringify(patch));
  }
});
