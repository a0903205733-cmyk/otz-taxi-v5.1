import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateRideLocations } from "../src/locations.js";
import { parseRideRequest } from "../src/parser.js";
import { placeResult, transportPlaces } from "./fixtures/locations.js";

// v5.4.3：引導文字範例「東港鎮海宮到左營高鐵站」必須真的能過驗證。
// 根源是別名比對缺「鄉鎮去尾字＋地標名」寫法（東港＋鎮海宮），
// 落入一般名稱比對後相似度不足被擋。

const temple = placeResult({
  displayName: { text: "鎮海宮" },
  primaryType: "association_or_organization",
  types: ["association_or_organization", "place_of_worship"]
});
const hsr = transportPlaces[0].place;

function stubByQuery(t, placesByKeyword) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { textQuery } = JSON.parse(init.body);
    calls.push(textQuery);
    const places = Object.entries(placesByKeyword)
      .find(([keyword]) => textQuery.includes(keyword))?.[1] || [];
    return Response.json({ places });
  });
  return calls;
}

test("guide example 東港鎮海宮到左營高鐵站 passes ride validation", async t => {
  stubByQuery(t, { "左營": [hsr], "鎮海宮": [temple] });
  const parsed = parseRideRequest("東港鎮海宮到左營高鐵站");
  assert.equal(parsed.pickup, "東港鎮海宮");
  assert.equal(parsed.destination, "左營高鐵站");
  const result = await validateRideLocations(parsed, "test-key");
  assert.equal(result.verifiedLocations.pickup.placeId, temple.id);
  assert.equal(result.verifiedLocations.destination.placeId, hsr.id);
});

test("district-short landmark writings verify via alias, not name similarity", async t => {
  const calls = stubByQuery(t, { "鎮海宮": [temple] });
  for (const query of ["東港鎮海宮", "屏東縣東港鎮海宮", "鎮海宮", "東港鎮鎮海宮"]) {
    assert.equal((await validateLocation(query, "test-key")).placeId, temple.id, query);
  }
  // 別名命中時查詢字串是正規化地標名，不是客人原文
  assert.ok(calls.every(query => query === "屏東縣東港鎮鎮海宮"));
});

test("common writings for every landmark alias verify", async t => {
  const donglong = placeResult({ id: "donglong", displayName: { text: "東港東隆宮" },
    formattedAddress: "屏東縣東港鎮東隆街21-1號", primaryType: "place_of_worship",
    types: ["place_of_worship", "buddhist_temple"] });
  const tzuhui = transportPlaces.find(item => item.query === "慈惠").place;
  const xinzuoying = transportPlaces.find(item => item.query === "新左營火車站").place;
  const pier = transportPlaces.find(item => item.query === "東港碼頭").place;
  const airport = transportPlaces.find(item => item.query === "小港機場").place;
  const chaozhouStation = transportPlaces.find(item => item.query === "潮州火車站").place;
  stubByQuery(t, {
    "東隆宮": [donglong], "慈惠": [tzuhui], "新左營": [xinzuoying],
    "東琉線": [pier], "機場": [airport], "潮州": [chaozhouStation], "左營": [hsr]
  });
  const cases = [
    ["東港東隆宮", donglong], ["屏東縣東港東隆宮", donglong], ["東隆宮", donglong],
    ["慈惠醫專", tzuhui], ["南州慈惠醫專", tzuhui], ["屏東縣南州慈惠", tzuhui],
    ["新左營", xinzuoying], ["新左營站", xinzuoying], ["高雄市新左營", xinzuoying],
    ["左營高鐵站", hsr], ["高鐵左營車站", hsr], ["左營高鐵車站", hsr],
    ["小港機場", airport], ["高雄小港機場", airport],
    ["東港碼頭", pier], ["東港渡輪碼頭", pier],
    ["潮州火車站", chaozhouStation], ["屏東縣潮州車站", chaozhouStation]
  ];
  for (const [query, place] of cases) {
    assert.equal((await validateLocation(query, "test-key")).placeId, place.id, query);
  }
});

test("bare township still resolves to locality and bare 左營 is not forced to HSR", async t => {
  const donggang = placeResult({ id: "donggang-town", displayName: { text: "東港鎮" },
    formattedAddress: "屏東縣東港鎮", primaryType: "locality",
    types: ["locality", "administrative_area_level_3"] });
  stubByQuery(t, { "東港": [donggang], "左營": [hsr] });
  assert.equal((await validateLocation("東港", "test-key")).placeId, "donggang-town");
  // 裸左營不是別名：以一般名稱比對時與高鐵站名相似度不足，應拒絕而非強制對應
  await assert.rejects(validateLocation("左營", "test-key"), { code: "LOCATION_UNVERIFIED" });
});

test("alias writings still reject wrong area, wrong type and duplicates", async t => {
  let places = [{ ...temple, formattedAddress: "高雄市旗津區鎮海路1號" }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"), { code: "LOCATION_UNVERIFIED" });
  places = [{ ...temple, primaryType: "restaurant", types: ["restaurant"] }];
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"), { code: "LOCATION_UNVERIFIED" });
  places = [temple, { ...temple, id: "second" }];
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"), { code: "LOCATION_UNVERIFIED" });
});
