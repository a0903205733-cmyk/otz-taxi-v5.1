import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyNonLocationPhrase, extractSinglePickupCandidate,
  hasExplicitRideSignal, parseRideRequest
} from "../src/parser.js";
import { sanitizeAiResult } from "../src/ai.js";
import { validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.75 每日檢討（2026-12-31，範圍 12-30 10:41 至 12-31 09:39）：
// (1) 客人「上車了喔」加尾詞漏網走 AI 回「已轉真人客服」插話；
// (2) 客人單傳「等等」漏網走 AI 泛用回覆＋轉真人；
// (3) 客人「麻煩幫我跟司機說等一下喔」請真人轉達，AI 宣稱
//     「我已轉達給真人客服」（實際沒轉達）；
// (4) 完整地址（鄉鎮＋同字首路名＋之號門牌）與 Google 回傳
//     完全一致卻被拒：里名含「鎮」被排除、鄉鎮貪婪比對把路名
//     首字吃進鄉鎮。地址測試用虛構門牌，不用客人真實門牌。
// 反方向：真地點/路線不誤殺、錯誤鄉鎮仍拒、叫車備註不轉真人。

const serverSource = readFileSync(
  new URL("../src/server.js", import.meta.url), "utf8");

test("v5.11.75 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.81");
});

test("onboard report with tail particle and wait phrase stay silent", () => {
  for (const text of ["上車了喔", "下車了啦", "已上車喔", "到家了囉",
    "等等", "等等喔", "等一下下"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  // 真地點/路線回歸：不誤殺
  for (const text of ["通知路", "有間餐廳", "東港到左營高鐵",
    "東海到佳冬", "鎮海宮"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});

test("driver relay request escalates to human, not AI", () => {
  for (const text of ["麻煩幫我跟司機說等一下喔", "幫我跟司機說快到了",
    "請轉告司機在門口等", "跟司機講一下我下樓了"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "relay", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text),
      { formPending: true }), false, text);
  }
  // server：relay 直接轉真人靜音、不宣稱已轉達
  assert.match(serverSource, /driver_relay_escalated/u);
  assert.match(serverSource, /"driver-relay"/u);
  // 一般叫車備註不歸 relay，避免打斷訂單流程
  assert.equal(classifyNonLocationPhrase("請司機到門口等"), null);
  assert.equal(classifyNonLocationPhrase("司機說等一下"), null);
});

test("AI claimed relay is rewritten to human handoff", () => {
  const result = sanitizeAiResult(
    { reply: "好的，我已轉達給真人客服協助處理喔。",
      intent: "other", escalate: false },
    "麻煩幫我跟司機說等一下喔");
  assert.equal(result.escalate, true);
  assert.doesNotMatch(result.reply, /已轉達/u);
});

// 鄉鎮（東港鎮）＋同字首路名（鎮海路）＋里名含鎮（鎮海里）＋之號。
const ADDR = "屏東縣東港鎮鎮海路12之3號";

function donggangResult(overrides = {}) {
  return {
    place_id: "fictional-donggang",
    formatted_address: "928台灣屏東縣東港鎮鎮海里鎮海路12之3號",
    types: ["premise", "street_address"],
    geometry: { location: { lat: 22.46, lng: 120.45 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "12之3號", types: ["street_number"] },
      { long_name: "鎮海路", types: ["route"] },
      { long_name: "鎮海里", types: ["administrative_area_level_3"] },
      { long_name: "東港鎮", types: ["administrative_area_level_2"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "928", types: ["postal_code"] }
    ],
    ...overrides
  };
}

function stub(t, results) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "OK", results }));
}

test("complete address with same-char district/road/village verifies", async t => {
  stub(t, [donggangResult()]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-donggang");
  assert.equal(verified.diagnostics.provider_selected_match, "exact");
});

test("partial-match complete address still verifies via fallback", async t => {
  stub(t, [donggangResult({ partial_match: true })]);
  const verified = await validateLocation(ADDR, "test-key");
  assert.equal(verified.placeId, "fictional-donggang");
  assert.equal(verified.diagnostics.provider_selected_match, "exact");
});

test("wrong district candidate still rejected", async t => {
  const wrong = donggangResult({
    formatted_address: "920台灣屏東縣潮州鎮鎮海里鎮海路12之3號" });
  wrong.address_components = wrong.address_components.map(c =>
    c.types.includes("administrative_area_level_2")
      ? { ...c, long_name: "潮州鎮" } : c);
  stub(t, [wrong]);
  await assert.rejects(validateLocation(ADDR, "test-key"),
    error => error.code === "LOCATION_UNVERIFIED");
});

test("county-city district address still verifies", async t => {
  stub(t, [{
    place_id: "fictional-pingtung-city",
    formatted_address: "900台灣屏東市民生路12號",
    types: ["street_address"],
    geometry: { location: { lat: 22.67, lng: 120.49 },
      location_type: "ROOFTOP" },
    address_components: [
      { long_name: "12號", types: ["street_number"] },
      { long_name: "民生路", types: ["route"] },
      { long_name: "屏東市", types: ["administrative_area_level_2"] },
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "900", types: ["postal_code"] }
    ]
  }]);
  const verified = await validateLocation("屏東市民生路12號", "test-key");
  assert.equal(verified.placeId, "fictional-pingtung-city");
});
