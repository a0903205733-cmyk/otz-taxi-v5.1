import test from "node:test";
import assert from "node:assert/strict";
import { validateLocation, validateCoordinates, __locationCacheForTests } from "../src/locations.js";
import { getRouteBetweenLocations, __routeCacheForTests } from "../src/maps.js";
import { LruTtlCache, normalizeCacheKey } from "../src/api-cache.js";
import { placeResult } from "./fixtures/locations.js";

// npm test 預設 OTZ_API_CACHE=off（舊測試同查詢換 mock）；本檔專測快取，開啟。
test.beforeEach(() => {
  process.env.OTZ_API_CACHE = "on";
  __locationCacheForTests.clear();
  __routeCacheForTests.clear();
});
test.afterEach(() => { process.env.OTZ_API_CACHE = "off"; });

test("second validation of same place does not call Places API", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return Response.json({ places: [placeResult()] });
  });
  const first = await validateLocation("東港鎮海宮", "test-key");
  const second = await validateLocation("東港 鎮海宮", "test-key"); // 空白正規化命中
  assert.equal(calls, 1);
  assert.equal(first.cached, undefined);
  assert.equal(second.cached, true);
  assert.equal(second.placeId, first.placeId);
  assert.deepEqual(second.location, first.location);
});

test("failed validation is cached 1h, then retried after expiry", async t => {
  let calls = 0;
  let places = [];
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return Response.json({ places });
  });
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"),
    error => error.code === "LOCATION_UNVERIFIED" && !error.diagnostics.cached);
  const callsAfterFirst = calls;
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"),
    error => error.diagnostics.cached === true);
  assert.equal(calls, callsAfterFirst); // 失敗快取命中，不打 API

  // 過期後重試：把該筆 expiresAt 撥到過去，mock 改回正確結果
  for (const entry of __locationCacheForTests.entries.values()) entry.expiresAt = 0;
  places = [placeResult()];
  const result = await validateLocation("東港鎮海宮", "test-key");
  assert.equal(result.placeId, "temple");
  assert.ok(calls > callsAfterFirst);
});

test("provider HTTP failure is not cached", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return new Response("quota", { status: 429 });
  });
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"));
  await assert.rejects(validateLocation("東港鎮海宮", "test-key"));
  assert.equal(calls, 2); // 暫時性錯誤不快取，立即重試
});

test("second route lookup does not call Routes API and uses static duration", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return Response.json({ routes: [{ distanceMeters: 22800, duration: "1800s", staticDuration: "1500s" }] });
  });
  const origin = { latitude: 22.4651, longitude: 120.4501 };
  const destination = { latitude: 22.6871, longitude: 120.3071 };
  const first = await getRouteBetweenLocations(origin, destination, "test-key");
  // 座標 100m 內偏移仍命中同一筆
  const second = await getRouteBetweenLocations(
    { latitude: 22.4654, longitude: 120.4496 }, destination, "test-key");
  assert.equal(calls, 1);
  assert.equal(first.durationMin, 30); // 首次用即時路況
  assert.equal(second.cached, true);
  assert.equal(second.distanceKm, 22.8);
  assert.equal(second.durationMin, 25); // 快取用一般 duration
});

test("reverse geocode label for same coordinates is cached", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return Response.json({ status: "OK", results: [{
      place_id: "p1", formatted_address: "屏東縣東港鎮鎮海路42號",
      address_components: []
    }] });
  });
  const first = await validateCoordinates(22.46501, 120.45001, "test-key");
  const second = await validateCoordinates(22.46502, 120.45002, "test-key");
  assert.equal(calls, 1);
  assert.equal(second.cached, true);
  assert.equal(second.formattedAddress, first.formattedAddress);
  assert.equal(second.location.latitude, 22.46502); // 座標用原始值
});

test("LRU cache evicts oldest beyond cap and expires by TTL", () => {
  let now = 1000;
  const cache = new LruTtlCache({ max: 3, now: () => now });
  cache.set("a", 1, 10000);
  cache.set("b", 2, 10000);
  cache.set("c", 3, 10000);
  assert.equal(cache.get("a"), 1); // a 變最近使用
  cache.set("d", 4, 10000); // 淘汰最舊的 b
  assert.equal(cache.size, 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  now += 10001;
  assert.equal(cache.get("a"), undefined); // TTL 過期
});

test("cache key normalization unifies width, spaces and 臺", () => {
  assert.equal(normalizeCacheKey("臺北 車站"), normalizeCacheKey("台北車站"));
  assert.equal(normalizeCacheKey("ＡＢＣ １２３"), "abc123");
});
