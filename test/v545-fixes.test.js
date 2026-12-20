import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateCoordinates, validateMapsLinkPlace }
  from "../src/locations.js";
import { placeResult } from "./fixtures/locations.js";

// v5.4.5 問題一：裸鄉鎮 locality 真實 Google types 變體。
// 診斷曾顯示「東港」area/name 都符合、type_match_count=0 被拒。

function townshipPlace(primaryType, types, overrides = {}) {
  return placeResult({
    id: "donggang-township",
    displayName: { text: "東港鎮" },
    formattedAddress: "屏東縣東港鎮",
    primaryType,
    types,
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: "東港鎮", types: ["administrative_area_level_3", "political"] }
    ],
    ...overrides
  });
}

test("bare township accepts real Google administrative type variants", async t => {
  const variants = [
    ["political", ["political", "locality"]],
    ["political", ["administrative_area_level_3", "political"]],
    ["administrative_area_level_3", ["administrative_area_level_3", "political"]],
    ["administrative_area_level_2", ["administrative_area_level_2", "political"]],
    ["locality", ["locality", "political"]],
    ["sublocality_level_1", ["sublocality_level_1", "sublocality", "political"]],
    ["political", ["political"]],
    [undefined, ["political"]]
  ];
  for (const [primaryType, types] of variants) {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ places: [townshipPlace(primaryType, types)] }));
    const verified = await validateLocation("東港", "test-key");
    assert.equal(verified.placeId, "donggang-township",
      `${primaryType} / ${types.join(",")}`);
  }
});

test("bare township still rejects concrete wrong types and wrong area", async t => {
  // 同名商家/車站不能冒充鄉鎮
  for (const [primaryType, types] of [
    ["restaurant", ["restaurant", "establishment"]],
    ["train_station", ["train_station", "transit_station"]]
  ]) {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ places: [townshipPlace(primaryType, types)] }));
    await assert.rejects(validateLocation("東港", "test-key"),
      { code: "LOCATION_UNVERIFIED" }, primaryType);
  }
  // 地區不符（其他縣市同名）仍拒絕
  t.mock.method(globalThis, "fetch", async () => Response.json({
    places: [townshipPlace("political", ["political", "locality"], {
      formattedAddress: "高雄市東港鎮",
      addressComponents: [
        { longText: "台灣", shortText: "TW", types: ["country"] },
        { longText: "高雄市", types: ["administrative_area_level_1"] },
        { longText: "東港鎮", types: ["administrative_area_level_3", "political"] }
      ]
    })]
  }));
  await assert.rejects(validateLocation("東港", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

// v5.4.5 問題二：Maps 連結座標/地址名稱不再被路名門牌二次驗證擋下。

test("validateCoordinates accepts reverse geocode road without house number", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "OK",
    results: [{
      place_id: "geo-road",
      formatted_address: "屏東縣東港鎮鎮海路",
      types: ["route"],
      address_components: [
        { long_name: "鎮海路", types: ["route"] },
        { long_name: "東港鎮", types: ["administrative_area_level_3", "political"] },
        { long_name: "屏東縣", types: ["administrative_area_level_1", "political"] }
        // 注意：無 country 組件、無門牌，座標可信就不該被擋
      ]
    }]
  }));
  const verified = await validateCoordinates(22.465, 120.45, "test-key");
  assert.equal(verified.formattedAddress, "屏東縣東港鎮鎮海路");
  assert.deepEqual(verified.location, { latitude: 22.465, longitude: 120.45 });
});

test("validateCoordinates still rejects offshore island reverse result", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "OK",
    results: [{
      place_id: "geo-liuqiu",
      formatted_address: "屏東縣琉球鄉中正路",
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "琉球鄉", types: ["administrative_area_level_3", "political"] }
      ]
    }]
  }));
  await assert.rejects(validateCoordinates(22.34, 120.37, "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

test("validateMapsLinkPlace accepts link address without exact house match", async t => {
  // 連結名稱是地址字串（含路名、門牌），嚴格地址驗證因門牌不一致失敗；
  // Maps 連結路徑改以 geocode 第一筆服務範圍內座標為準。
  let geocodeCalls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(String(url).includes("/geocode/"));
    geocodeCalls += 1;
    return Response.json({
      status: "OK",
      results: [{
        place_id: "geo-link",
        formatted_address: "928台灣屏東縣東港鎮鎮海路",
        types: ["route"],
        geometry: { location: { lat: 22.465, lng: 120.45 }, location_type: "APPROXIMATE" },
        address_components: [
          { long_name: "台灣", short_name: "TW", types: ["country"] },
          { long_name: "屏東縣", types: ["administrative_area_level_1", "political"] },
          { long_name: "東港鎮", types: ["administrative_area_level_3", "political"] },
          { long_name: "鎮海路", types: ["route"] }
        ]
      }]
    });
  });
  const verified = await validateMapsLinkPlace("屏東縣東港鎮鎮海路42號", "test-key");
  assert.equal(verified.placeId, "geo-link");
  assert.deepEqual(verified.location, { latitude: 22.465, longitude: 120.45 });
  assert.ok(geocodeCalls >= 1);
  // 一般地址輸入維持嚴格驗證（同一地址不走連結路徑仍被擋）
  await assert.rejects(validateLocation("屏東縣東港鎮鎮海路42號", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

test("validateMapsLinkPlace still rejects out-of-area link address", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "OK",
    results: [{
      place_id: "geo-foreign",
      formatted_address: "日本東京都千代田區",
      types: ["locality", "political"],
      geometry: { location: { lat: 35.68, lng: 139.69 }, location_type: "APPROXIMATE" },
      address_components: [
        { long_name: "日本", short_name: "JP", types: ["country"] },
        { long_name: "東京都", types: ["administrative_area_level_1", "political"] }
      ]
    }]
  }));
  await assert.rejects(validateMapsLinkPlace("東京都千代田區丸之內1號", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});
