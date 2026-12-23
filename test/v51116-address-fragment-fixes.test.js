import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { extractLocationCandidate, validateLocation } from "../src/locations.js";
import { normalizeAddressInput } from "../src/parser.js";
import { geocodeResult, placeResult } from "./fixtures/locations.js";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.21 version", () => assert.equal(pkg.version, "5.11.38"));

test("leading sentence words are stripped only at the start", () => {
  assert.deepEqual(extractLocationCandidate("到東港夜市"), { query: "東港夜市", kind: "place" });
  assert.deepEqual(extractLocationCandidate("在東港夜市"), { query: "東港夜市", kind: "place" });
  assert.equal(extractLocationCandidate("去潮州火車站").query, "潮州火車站");
  assert.equal(extractLocationCandidate("前往東港碼頭").query, "東港碼頭");
  assert.equal(extractLocationCandidate("到屏東縣東港鎮中山路12號").query, "屏東縣東港鎮中山路12號");
  assert.equal(extractLocationCandidate("到屏東縣東港鎮中山路12號").kind, "address");
  // 非地點詞剝完仍擋下，不把閒聊送去查地點。
  for (const text of ["到家", "到站", "去那裡", "在這裡", "在附近"]) {
    assert.equal(extractLocationCandidate(text), null, text);
  }
  // 句中路線與兩個地點連接不拆不猜，維持原文交 parser／追問。
  assert.equal(extractLocationCandidate("東港到左營高鐵").query, "東港到左營高鐵");
  assert.equal(extractLocationCandidate("東光國小和東港高中").query, "東光國小和東港高中");
});

test("missing county/district suffixes expand only with road and house number", () => {
  const cases = [
    ["高雄岡山南街10巷5號", "高雄市岡山區南街10巷5號"],
    ["屏東內埔新展路5號", "屏東縣內埔鄉新展路5號"],
    ["屏東東港鎮中山路5號", "屏東縣東港鎮中山路5號"],
    ["高雄市岡山南街5號", "高雄市岡山區南街5號"],
    ["台南永康中山路5號", "台南市永康區中山路5號"],
    ["台南東山中山路5號", "台南市東山區中山路5號"],
    ["內埔新展路5號", "內埔鄉新展路5號"],
    ["岡山南街5號", "岡山區南街5號"]
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeAddressInput(input), expected, input);
    assert.equal(normalizeAddressInput(expected), expected, "idempotent");
    assert.equal(extractLocationCandidate(input).query, expected, input);
  }
});

test("ambiguous or area-less addresses are not invented", () => {
  for (const input of [
    "中山路5號",        // 只有路名門牌，同名路多鄉鎮，維持追問
    "高雄中山路5號",    // 只有縣市簡稱、無鄉鎮市區
    "屏東中山路5號",
    "岡山路5號",        // 路名本身以鄉鎮名開頭，不是岡山區
    "內埔路5號",
    "東山中山路5號",    // 東山簡稱不唯一（台南區／宜蘭鄉）
    "東港夜市", "東港碼頭", "岡山夜市" // 地名不補後綴
  ]) {
    assert.equal(normalizeAddressInput(input), input, input);
  }
});

test("missing-suffix address validates against the expanded query", async t => {
  const result = geocodeResult({
    formatted_address: "820台灣高雄市岡山區南街5號",
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "高雄市", types: ["administrative_area_level_1"] },
      { long_name: "岡山區", types: ["administrative_area_level_2"] },
      { long_name: "南街", types: ["route"] },
      { long_name: "5", types: ["street_number"] }
    ]
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(String(url));
    return Response.json({ status: "OK", results: [result] });
  });
  const verified = await validateLocation("高雄岡山南街5號", "test-key");
  assert.equal(verified.query, "高雄市岡山區南街5號");
  assert.equal(new URL(calls[0]).searchParams.get("address"), "高雄市岡山區南街5號");
});

function placeIn({ name, city, district, primaryType }) {
  return placeResult({
    id: `p-${name}-${district}`,
    displayName: { text: name },
    formattedAddress: `${city}${district}測試路1號`,
    primaryType,
    types: [primaryType],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: city, types: ["administrative_area_level_1"] },
      { longText: district, types: ["administrative_area_level_3"] }
    ]
  });
}

test("admin short prefix and generic suffix equivalents match the core name", async t => {
  let places = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));

  // 鄉鎮簡稱＋國小 vs 顯示名帶縣立＋國民小學
  places = [placeIn({ name: "屏東縣立東光國民小學", city: "屏東縣", district: "東港鎮", primaryType: "primary_school" })];
  assert.equal((await validateLocation("東港東光國小", "test-key")).query, "東港東光國小");
  assert.equal((await validateLocation("到東港東光國小", "test-key")).query, "東港東光國小");

  // 鄉鎮簡稱＋地標 vs 顯示名只有核心名
  places = [placeIn({ name: "測試宮", city: "屏東縣", district: "內埔鄉", primaryType: "place_of_worship" })];
  assert.ok(await validateLocation("內埔測試宮", "test-key"));

  // 縣市簡稱＋鄉鎮簡稱＋醫院
  places = [placeIn({ name: "測試醫院", city: "高雄市", district: "岡山區", primaryType: "hospital" })];
  assert.ok(await validateLocation("高雄岡山測試醫院", "test-key"));

  // 火車站＝車站不依賴 primaryType 恰為 train_station
  places = [placeIn({ name: "潮州車站", city: "屏東縣", district: "潮州鎮", primaryType: "transit_station" })];
  assert.ok(await validateLocation("潮州火車站", "test-key"));

  // 市場／國際機場 primaryType 不再因類型清單被擋
  places = [placeIn({ name: "測試夜市", city: "屏東縣", district: "潮州鎮", primaryType: "market" })];
  assert.ok(await validateLocation("潮州測試夜市", "test-key"));
});

test("core match in the wrong district or with a specified li prefix is rejected", async t => {
  let places = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));

  // 客人寫內埔，候選在萬丹：簡稱不被剝、supplied 鄉鎮衝突，拒絕。
  places = [placeIn({ name: "測試宮", city: "屏東縣", district: "萬丹鄉", primaryType: "place_of_worship" })];
  await assert.rejects(validateLocation("內埔測試宮", "test-key"), { code: "LOCATION_UNVERIFIED" });

  // 客人寫高雄岡山，候選顯示名含岡山但實際在鳳山區，拒絕。
  places = [placeIn({ name: "岡山測試醫院", city: "高雄市", district: "鳳山區", primaryType: "hospital" })];
  await assert.rejects(validateLocation("高雄岡山測試醫院", "test-key"), { code: "LOCATION_UNVERIFIED" });

  // 客人明寫私立，國立同名校不接受。
  places = [placeIn({ name: "國立東光高級中學", city: "屏東縣", district: "東港鎮", primaryType: "secondary_school" })];
  await assert.rejects(validateLocation("私立東光高中", "test-key"), { code: "LOCATION_UNVERIFIED" });

  // 兩個地點用和連接：不挑其中一個，拒絕交追問。
  places = [placeIn({ name: "東光國民小學", city: "屏東縣", district: "東港鎮", primaryType: "primary_school" })];
  await assert.rejects(validateLocation("東光國小和東港高中", "test-key"), { code: "LOCATION_UNVERIFIED" });
});
