import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { validateLocation, validateCoordinates, validateMapsLinkPlace, validateLocationWithAreaFallback } from "../src/locations.js";
import { extractMapsLink, parseMapsUrl, resolveMapsLink } from "../src/maps-link.js";
import { placeResult, transportPlaces } from "./fixtures/locations.js";
import { parseReservationText, formatTaipeiScheduleLabel } from "../src/parser.js";

// v5.4.4 問題一：真實 Google Places 回多間同名鎮海宮（不同縣市），
// 只有東港鎮那間符合地區時必須正確選中，不能因同名平手整體拒絕。

function templeIn(city, district, overrides = {}) {
  return placeResult({
    id: `temple-${city}-${district}`,
    displayName: { text: "鎮海宮" },
    formattedAddress: `${city}${district}鎮海路1號`,
    primaryType: "place_of_worship",
    types: ["place_of_worship", "establishment"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: city, types: ["administrative_area_level_1"] },
      { longText: district, types: ["administrative_area_level_3"] }
    ],
    ...overrides
  });
}

test("multi-city same-name temples: unique Donggang candidate wins", async t => {
  const donggang = templeIn("屏東縣", "東港鎮", { id: "donggang-temple" });
  const places = [
    templeIn("高雄市", "旗津區"),
    templeIn("台南市", "安平區"),
    donggang,
    templeIn("澎湖縣", "馬公市")
  ];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body).textQuery);
    return Response.json({ places });
  });
  for (const query of ["東港鎮海宮", "鎮海宮"]) {
    assert.equal((await validateLocation(query, "test-key")).placeId, "donggang-temple", query);
  }
  // 別名查詢帶縣市＋鄉鎮消歧義，不是裸地標名
  assert.ok(calls.every(query => query === "屏東縣東港鎮鎮海宮"));
});

test("displayName 東港鎮海宮 and generic primaryType also verify", async t => {
  const donggang = templeIn("屏東縣", "東港鎮", {
    id: "donggang-temple",
    displayName: { text: "東港鎮海宮" },
    primaryType: "point_of_interest",
    types: ["point_of_interest", "place_of_worship", "establishment"]
  });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ places: [templeIn("高雄市", "旗津區"), donggang] }));
  assert.equal((await validateLocation("東港鎮海宮", "test-key")).placeId, "donggang-temple");
});

test("formattedAddress omitting county still verifies via components", async t => {
  const donggang = templeIn("屏東縣", "東港鎮", {
    id: "donggang-temple",
    formattedAddress: "東港鎮鎮海路42號之5"
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ places: [donggang] }));
  assert.equal((await validateLocation("鎮海宮", "test-key")).placeId, "donggang-temple");
});

test("two qualified candidates in same district still reject with diagnostics", async t => {
  const places = [
    templeIn("屏東縣", "東港鎮", { id: "one" }),
    templeIn("屏東縣", "東港鎮", { id: "two", formattedAddress: "屏東縣東港鎮中山路9號" })
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"), error => {
    assert.equal(error.code, "LOCATION_UNVERIFIED");
    assert.equal(error.diagnostics.reason, "ambiguous place name");
    assert.equal(error.diagnostics.candidate_count, 2);
    assert.equal(error.diagnostics.area_match_count, 2);
    assert.equal(error.diagnostics.qualified_count, 2);
    return true;
  });
});

test("no qualified candidate reports diagnostics without leaking address or key", async t => {
  const places = [templeIn("高雄市", "旗津區"), templeIn("台南市", "安平區")];
  t.mock.method(globalThis, "fetch", async () => Response.json({ places }));
  await assert.rejects(validateLocation("東港鎮海宮", "secret-key"), error => {
    assert.equal(error.diagnostics.candidate_count, 2);
    assert.equal(error.diagnostics.area_match_count, 0);
    assert.equal(error.diagnostics.qualified_count, 0);
    assert.ok(!JSON.stringify(error.diagnostics).includes("secret-key"));
    assert.ok(!JSON.stringify(error.diagnostics).includes("鎮海路"));
    return true;
  });
});

test("pagination is followed to see all candidates before judging uniqueness", async t => {
  const donggang = templeIn("屏東縣", "東港鎮", { id: "donggang-temple" });
  let page = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    page += 1;
    const body = JSON.parse(init.body);
    if (page === 1) {
      assert.equal(body.pageToken, undefined);
      return Response.json({ places: [templeIn("高雄市", "旗津區")], nextPageToken: "p2" });
    }
    assert.equal(body.pageToken, "p2");
    return Response.json({ places: [donggang] });
  });
  assert.equal((await validateLocation("東港鎮海宮", "test-key")).placeId, "donggang-temple");
  assert.equal(page, 2);
});

// v5.4.4 問題二：Google Maps 連結（短連結/IG 包裝）解析與上車地點流程。

test("extractMapsLink unwraps instagram wrapper and classifies line chat", () => {
  const wrapped = "https://l.instagram.com/?u=https%3A%2F%2Fmaps.app.goo.gl%2Fsypq1DqMHNddoYUo7%3Fg_st%3Dil&e=ABC\n這裡上車";
  assert.deepEqual(extractMapsLink(wrapped),
    { kind: "maps", url: "https://maps.app.goo.gl/sypq1DqMHNddoYUo7?g_st=il" });
  assert.equal(extractMapsLink("https://chat.line.biz/U123/chat/abc\n這裡上車").kind, "line-chat");
  assert.equal(extractMapsLink("https://example.com/maps/place/x"), null);
  assert.equal(extractMapsLink("東港到左營高鐵"), null);
});

test("parseMapsUrl extracts coordinates and place names", () => {
  assert.deepEqual(
    parseMapsUrl("https://www.google.com/maps/place/%E6%9D%B1%E6%B8%AF%E9%8E%AE%E6%B5%B7%E5%AE%AE/@22.465,120.45,17z/data=!3d22.4651!4d120.4501"),
    { location: { latitude: 22.4651, longitude: 120.4501 }, placeName: "東港鎮海宮" });
  assert.deepEqual(parseMapsUrl("https://maps.google.com/?q=22.465,120.45"),
    { location: { latitude: 22.465, longitude: 120.45 }, placeName: null });
  assert.deepEqual(parseMapsUrl("https://www.google.com/maps/search/?api=1&query=%E5%B7%A6%E7%87%9F%E9%AB%98%E9%90%B5"),
    { location: null, placeName: "左營高鐵" });
  assert.equal(parseMapsUrl("https://www.google.com/maps"), null);
});

test("resolveMapsLink follows whitelisted redirects only", async () => {
  const fetchOk = async url => {
    if (url.includes("maps.app.goo.gl")) {
      return new Response(null, { status: 302, headers: {
        location: "https://www.google.com/maps/place/%E6%9D%B1%E6%B8%AF%E9%8E%AE%E6%B5%B7%E5%AE%AE/@22.465,120.45,17z" } });
    }
    throw new Error("should not fetch final page");
  };
  assert.deepEqual(await resolveMapsLink("https://maps.app.goo.gl/abc", fetchOk),
    { location: { latitude: 22.465, longitude: 120.45 }, placeName: "東港鎮海宮" });

  const fetchEvil = async () => new Response(null, { status: 302,
    headers: { location: "https://169.254.169.254/latest/meta-data" } });
  assert.equal(await resolveMapsLink("https://maps.app.goo.gl/abc", fetchEvil), null);
  assert.equal(await resolveMapsLink("https://example.com/maps", fetchOk), null);
  assert.equal(await resolveMapsLink("https://maps.app.goo.gl/abc",
    async () => { throw new Error("timeout"); }), null);
});

test("validateCoordinates reverse-geocodes and rejects outside Taiwan", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "OK",
    results: [{
      place_id: "geo-1", formatted_address: "928台灣屏東縣東港鎮鎮海路42號",
      address_components: [
        { long_name: "台灣", short_name: "TW", types: ["country"] },
        { long_name: "屏東縣", types: ["administrative_area_level_1"] },
        { long_name: "東港鎮", types: ["administrative_area_level_3"] }
      ]
    }]
  }));
  const verified = await validateCoordinates(22.465, 120.45, "test-key", "東港鎮海宮");
  assert.equal(verified.query, "東港鎮海宮");
  assert.equal(verified.formattedAddress, "屏東縣東港鎮鎮海路42號"); // v5.11.46 顯示去郵遞區號/台灣前綴
  assert.deepEqual(verified.location, { latitude: 22.465, longitude: 120.45 });
  await assert.rejects(validateCoordinates(35.68, 139.69, "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

// server 流程：傳連結確認上車地點 -> 補下車地點 -> 叫車確認；失敗不沉默。
const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

function mapsHarness(t, { resolved } = {}) {
  const replies = [];
  const confirmations = [];
  const hsr = transportPlaces[0].place;
  t.mock.method(globalThis, "fetch", async url => {
    const href = String(url);
    if (href.includes("/geocode/")) {
      return Response.json({ status: "OK", results: [{
        place_id: "geo-1", formatted_address: "928台灣屏東縣東港鎮鎮海路42號",
        address_components: [
          { long_name: "台灣", short_name: "TW", types: ["country"] },
          { long_name: "屏東縣", types: ["administrative_area_level_1"] },
          { long_name: "東港鎮", types: ["administrative_area_level_3"] }
        ] }] });
    }
    if (href.includes("places:searchText")) return Response.json({ places: [hsr] });
    if (href.includes("computeRoutes")) {
      return Response.json({ routes: [{ distanceMeters: 45000, duration: "2700s" }] });
    }
    throw new Error(`Unexpected endpoint ${href}`);
  });
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    extractMapsLink,
    parseReservationText, formatTaipeiScheduleLabel,
    checkReservationTime: reservation => reservation?.scheduledAt
      ? { scheduledAt: reservation.scheduledAt, rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt), isReservation: true }
      : { error: "請問要預約什麼時間？" },
    rememberPendingRideTime() {}, getPendingRideTime: () => null, clearPendingRideTime() {},
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null }),
    replyPendingReservationTime: async () => {}, replyQuoteReservationTime: async () => {},
    resolveMapsLink: async () => resolved,
    validateLocation, validateCoordinates, validateMapsLinkPlace, validateLocationWithAreaFallback,
    parseRideRequest: text => ({ pickup: text, destination: "", passengers: null, rideTime: "" }),
    stripRouteFareQuestion: text => text.replace(/多少錢$/u, ""),
    isFareQuoteInlineRequest: () => false,
    isPriceQuestion: () => false,
    hasFareQuoteIntentToday: () => false,
    rememberFareQuoteIntent() {},
    listSettings: async () => ({}),
    upsertCustomerByLineId: async () => ({}),
    estimateRideFare: async () => ({ estimatedFare: 980, distanceKm: 45, durationMin: 45 }),
    attachVehicleRequirement: (_event, parsed) => parsed,
    parseVehicleRequirement: () => null,
    rememberPendingVehicleRequirement() {},
    formatCustomerRideSummary: values =>
      `上車地點：${values.pickup}\n下車地點：${values.destination}\n預估車資：約 ${values.estimatedFare} 元`,
    rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
    createLineRideOrder: async () => replies.push("quote"),
    getRideConfirmationKey: () => "test-key",
    pendingMapsPickups: new Map(),
    locationDiagnosticsByEvent: new WeakMap(),
    RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
    reply: async (_token, text, options) => replies.push({ text, options })
  });
  for (const name of ["getPendingMapsPickup", "clearPendingMapsPickup",
    "handleMapsLinkText", "handleMapsPickupDestination"]) loadFunction(context, name);
  const event = text => ({ type: "message", message: { type: "text", text },
    source: { type: "user", userId: "test-user" }, replyToken: "test-reply" });
  return { context, replies, confirmations, event };
}

test("maps link pickup then destination reaches ride confirmation", async t => {
  const { context, replies, confirmations, event } = mapsHarness(t, {
    resolved: { location: { latitude: 22.465, longitude: 120.45 }, placeName: "東港鎮海宮" }
  });
  const linkText = "https://maps.app.goo.gl/abc\n這裡上車";
  await context.handleMapsLinkText(event(linkText), linkText, extractMapsLink(linkText));
  assert.ok(replies[0].text.includes("收到上車地點：東港鎮海宮"));
  assert.ok(replies[0].text.includes("請問要叫車嗎"));

  await context.handleMapsPickupDestination(event("左營高鐵站"), "左營高鐵站");
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].pickup, "東港鎮海宮");
  assert.equal(confirmations[0].destination, "左營高鐵站");
  assert.deepEqual(confirmations[0].verifiedLocations.pickup.location,
    { latitude: 22.465, longitude: 120.45 });
  assert.ok(replies[1].text.includes("是否要叫車"));
});

test("maps link failures guide instead of staying silent", async t => {
  const unresolved = mapsHarness(t, { resolved: null });
  const linkText = "https://maps.app.goo.gl/abc\n這裡上車";
  await unresolved.context.handleMapsLinkText(
    unresolved.event(linkText), linkText, extractMapsLink(linkText));
  assert.ok(unresolved.replies[0].text.includes("打不開"));
  assert.equal(unresolved.replies[0].options.meta.diagnostics.reason, "maps_link_unresolved");

  const lineChat = mapsHarness(t, { resolved: null });
  const chatText = "https://chat.line.biz/U123/chat/abc\n這裡上車";
  await lineChat.context.handleMapsLinkText(
    lineChat.event(chatText), chatText, extractMapsLink(chatText));
  assert.ok(lineChat.replies[0].text.includes("LINE 聊天連結"));
});
