import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  classifyNonLocationPhrase, extractSinglePickupCandidate,
  hasExplicitRideSignal, parseRideFormSubmission, parseRideRequest
} from "../src/parser.js";
import { extractLocationCandidate, validateLocation } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.3 回歸：完整地址（含村里＋之號門牌）被嚴格地圖驗證反覆擋下、
// 表單路徑無失敗計數無限迴圈、抱怨短語被當上車地點。
// 全部使用虛構同型地址，不使用客人真實門牌。
const DEST = "屏東縣新園鄉測試村新生路8之3號";
const PICKUP = "屏東縣東港鎮測試路10號";

function destResult(overrides = {}) {
  return {
    place_id: "fictional-dest",
    formatted_address: "932台灣屏東縣新園鄉測試村新生路8-3號",
    types: ["street_address"],
    geometry: { location: { lat: 22.5, lng: 120.45 }, location_type: "ROOFTOP" },
    address_components: [
      { long_name: "台灣", short_name: "TW", types: ["country"] },
      { long_name: "屏東縣", types: ["administrative_area_level_1"] },
      { long_name: "新園鄉", types: ["administrative_area_level_2"] },
      { long_name: "測試村", types: ["administrative_area_level_3"] },
      { long_name: "新生路", types: ["route"] },
      { long_name: "8-3", types: ["street_number"] }
    ],
    ...overrides
  };
}

function stubGeocode(t, resultsOrFn) {
  const addresses = [];
  t.mock.method(globalThis, "fetch", async url => {
    const address = new URL(url).searchParams.get("address");
    addresses.push(address);
    const results = typeof resultsOrFn === "function"
      ? resultsOrFn(address) : resultsOrFn;
    return Response.json(results?.length
      ? { status: "OK", results } : { status: "ZERO_RESULTS", results: [] });
  });
  return addresses;
}

test("v5.11.3 version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.6");
});

test("form with village and zhi-number destination parses intact", () => {
  const form = parseRideFormSubmission(
    `時間：立即\n上車地點：${PICKUP}\n下車地點：${DEST}\n人數：1人`);
  assert.equal(form.pickup, PICKUP);
  assert.equal(form.destination, DEST);
  assert.deepEqual(extractLocationCandidate(DEST), { query: DEST, kind: "address" });
});

test("complete village zhi-number address passes despite form differences", async t => {
  const variants = {
    exact: destResult(),
    partial: destResult({ partial_match: true }),
    interpolated: destResult({ geometry: {
      location: { lat: 22.5, lng: 120.45 }, location_type: "RANGE_INTERPOLATED" } }),
    geometricCenter: destResult({ partial_match: true, geometry: {
      location: { lat: 22.5, lng: 120.45 }, location_type: "GEOMETRIC_CENTER" } }),
    establishmentType: destResult({ types: ["establishment", "point_of_interest"] }),
    noVillageFormatted: destResult({
      formatted_address: "932台灣屏東縣新園鄉新生路8之3號" }),
    splitSubpremise: (() => {
      const result = destResult({
        formatted_address: "932台灣屏東縣新園鄉測試村新生路8號之3" });
      result.address_components = result.address_components.map(component =>
        component.types.includes("street_number")
          ? { long_name: "8", types: ["street_number"] } : component);
      result.address_components.push({ long_name: "3", types: ["subpremise"] });
      return result;
    })()
  };
  for (const [name, result] of Object.entries(variants)) {
    stubGeocode(t, [result]);
    const verified = await validateLocation(DEST, "test-key");
    assert.equal(verified.query, DEST, name);
    assert.equal(verified.placeId, "fictional-dest", name);
    assert.deepEqual(verified.location, { latitude: 22.5, longitude: 120.45 }, name);
  }
});

test("complete-address fallback still rejects uncorroborated results", async t => {
  const differentHouse = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新生路9號" });
  differentHouse.address_components[5].long_name = "9";
  const differentRoad = destResult({
    formatted_address: "932台灣屏東縣新園鄉測試村新民路8-3號" });
  differentRoad.address_components[4].long_name = "新民路";
  const differentDistrict = destResult({
    formatted_address: "932台灣屏東縣萬丹鄉測試村新生路8-3號" });
  differentDistrict.address_components[2].long_name = "萬丹鄉";
  const approximateNoHouse = destResult({
    types: ["route"],
    formatted_address: "932台灣屏東縣新園鄉新生路",
    geometry: { location: { lat: 22.5, lng: 120.45 }, location_type: "APPROXIMATE" } });
  approximateNoHouse.address_components =
    approximateNoHouse.address_components.filter(c => !c.types.includes("street_number"));
  const inferredStreet = destResult({ partial_match: true });
  inferredStreet.address_components[5] = { ...inferredStreet.address_components[5], inferred: true };

  for (const [name, results] of Object.entries({
    differentHouse: [differentHouse],
    differentRoad: [differentRoad],
    differentDistrict: [differentDistrict],
    approximateNoHouse: [approximateNoHouse],
    inferredStreet: [inferredStreet],
    zeroResults: [],
    ambiguous: [destResult({ partial_match: true }),
      destResult({ partial_match: true, place_id: "another" })],
    firstMismatchingSecondExact: [differentHouse, destResult({ place_id: "second" })]
  })) {
    stubGeocode(t, results);
    await assert.rejects(validateLocation(DEST, "test-key"),
      { code: "LOCATION_UNVERIFIED" }, name);
  }

  // 不完整地址（無鄉鎮）partial 仍嚴格拒絕，不適用完整地址 fallback。
  stubGeocode(t, [destResult({ partial_match: true })]);
  await assert.rejects(validateLocation("新生路8之3號", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

test("village retry preserves the customer original address as query", async t => {
  const addresses = stubGeocode(t, address =>
    address === DEST ? [] : [destResult({
      formatted_address: "932台灣屏東縣新園鄉新生路8-3號" })]);
  const verified = await validateLocation(DEST, "test-key");
  assert.deepEqual(addresses, [DEST, "屏東縣新園鄉新生路8之3號"]);
  assert.equal(verified.query, DEST);
});

test("complaint phrases are never locations", () => {
  for (const text of ["我已經提供完整的了", "我已經給了", "上面有寫",
    "不是寫了嗎", "完整的了", "還要提供什麼", "我已經提供完整地址了"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "complaint", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }), null, text);
    assert.equal(extractLocationCandidate(text), null, text);
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text),
      { formPending: true }), false, text);
  }
  for (const text of [DEST, PICKUP, "東港鎮海宮", "左營高鐵站", "東港到左營高鐵"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});

// --- server 計數轉真人（vm 抽函式，模式同 ride-validation harness） ---
const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
function loadFunctions(context, names) {
  for (const name of names) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = source.slice(start + 1);
    const next = rest.search(/^(?:async )?function |^app\./m);
    vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next),
      context, { filename: `server.js:${name}` });
  }
}

function serverContext(extra = {}) {
  const calls = { replies: [], handoffs: [], cleared: 0, aiCalls: 0 };
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: {} },
    classifyNonLocationPhrase,
    fareQuoteFailureCounts: new Map(),
    locationValidationFailureCounts: new Map(),
    dailyFareQuoteIntents: new Map(),
    locationDiagnosticsByEvent: new WeakMap(),
    getLineSourceKey: () => "otz:user:test-user",
    startHumanHandoff: async (sourceKey, reason) => calls.handoffs.push({ sourceKey, reason }),
    clearPendingRideFormReply: () => { calls.cleared += 1; },
    clearPendingRideFormState: () => { calls.cleared += 1; },
    clearPendingMapsPickup: () => { calls.cleared += 1; },
    rememberFareQuoteIntent() {},
    replyAiCustomerService: async () => { calls.aiCalls += 1; return false; },
    reply: async (_token, text) => calls.replies.push(text),
    ...extra
  });
  loadFunctions(context, ["getDailyFareQuoteIntentKey", "getTaipeiDateKey",
    "noteFareQuoteFailure", "resetFareQuoteFailures",
    "noteLocationValidationFailure", "resetLocationValidationFailures",
    "replyUnverifiedRideGuidance", "replyFareQuoteGuidance", "handleText"]);
  const event = text => ({ type: "message", message: { type: "text", text },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply" });
  return { context, calls, event };
}

test("form validation failure escalates to human on the second failure", async () => {
  const { context, calls, event } = serverContext();
  const parsed = { pickup: PICKUP, destination: DEST };
  await context.replyUnverifiedRideGuidance(event("form"), null, parsed);
  assert.equal(calls.handoffs.length, 0);
  assert.match(calls.replies[0], /目前無法確認上下車地點/u);
  await context.replyUnverifiedRideGuidance(event("form"), null, parsed);
  assert.deepEqual(calls.handoffs,
    [{ sourceKey: "otz:user:test-user", reason: "location-validation-unresolved" }]);
  assert.match(calls.replies[1], /已轉真人客服/u);
  assert.match(calls.replies[1], /不用再重傳/u);
  // 轉真人後計數重置：下一次失敗重新從引導開始，不連續誤轉。
  await context.replyUnverifiedRideGuidance(event("form"), null, parsed);
  assert.equal(calls.handoffs.length, 1);
  assert.match(calls.replies[2], /目前無法確認上下車地點/u);
});

test("fare-quote validation failure escalates on second failure without AI loop", async () => {
  const { context, calls, event } = serverContext();
  await context.replyFareQuoteGuidance(event("route"), `${PICKUP}到${DEST}多少錢`, true);
  assert.equal(calls.handoffs.length, 0);
  assert.match(calls.replies[0], /目前無法確認/u);
  await context.replyFareQuoteGuidance(event("route"), `${PICKUP}到${DEST}多少錢`, true);
  assert.equal(calls.handoffs.length, 1);
  assert.equal(calls.handoffs[0].reason, "fare-quote-unresolved");
  assert.match(calls.replies[1], /已轉真人客服/u);
  assert.equal(calls.aiCalls, 0);
});

test("complaint in handleText escalates to human instead of parsing as pickup", async () => {
  const { context, calls, event } = serverContext();
  await context.handleText(event("我已經提供完整的了"));
  assert.deepEqual(calls.handoffs,
    [{ sourceKey: "otz:user:test-user", reason: "location-complaint" }]);
  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0], /已轉真人客服/u);
  assert.doesNotMatch(calls.replies[0], /無法確認上車地點/u);
});
