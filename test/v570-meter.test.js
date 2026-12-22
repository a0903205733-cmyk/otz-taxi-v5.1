import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  meterRatesForFleet, parseOrderSurcharge, computeMeterFare, accumulateTrackMeters
} from "../src/meter.js";

// v5.7.0：司機 App v0.5.0 跳錶計費——三車隊費率、低消、車型加價、
// 距離累計防漂移/跳點、後端結算重算寫 final_fare。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.7.5", () => assert.equal(pkg.version, "5.11.21"));

test("三車隊跳錶費率", () => {
  assert.deepEqual(meterRatesForFleet("otz"),
    { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 });
  assert.deepEqual(meterRatesForFleet("syd"),
    { base_fare: 90, per_km: 20, per_minute: 2, min_fare: 150 });
  assert.deepEqual(meterRatesForFleet("ntr"),
    { base_fare: 100, per_km: 20, per_minute: 2, min_fare: 120 });
  assert.deepEqual(meterRatesForFleet("unknown"), meterRatesForFleet("otz"));
});

test("跳錶公式：起跳+里程+時間，進位十元", () => {
  // OTZ 10km/20min：60+200+40=300
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 10, durationMin: 20 }).amount, 300);
  // SYD 10km/20min：90+200+40=330
  assert.equal(computeMeterFare({ fleet: "syd", distanceKm: 10, durationMin: 20 }).amount, 330);
  // NTR 10km/20min：100+200+40=340
  assert.equal(computeMeterFare({ fleet: "ntr", distanceKm: 10, durationMin: 20 }).amount, 340);
  // 進位：OTZ 1.3km/3min：60+26+6=92 → 90，但低消 100
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 1.3, durationMin: 3 }).amount, 100);
});

test("低消：短程套各車隊低消", () => {
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 0.5, durationMin: 2 }).amount, 100);
  assert.equal(computeMeterFare({ fleet: "syd", distanceKm: 0.5, durationMin: 2 }).amount, 150);
  assert.equal(computeMeterFare({ fleet: "ntr", distanceKm: 0.5, durationMin: 2 }).amount, 120);
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 0, durationMin: 0 }).amount, 100);
});

test("車型加價併入（低消後加）", () => {
  // OTZ 短程低消 100 + 七人座 350 = 450
  assert.equal(computeMeterFare(
    { fleet: "otz", distanceKm: 0.5, durationMin: 2, surcharge: 350 }).amount, 450);
  // SYD 10km/20min 330 + 休旅/五人 200 = 530
  assert.equal(computeMeterFare(
    { fleet: "syd", distanceKm: 10, durationMin: 20, surcharge: 200 }).amount, 530);
});

test("加價解析自 ride_details", () => {
  assert.equal(parseOrderSurcharge("車型需求：七人座、6人（加價 350 元）"), 350);
  assert.equal(parseOrderSurcharge("備註：測試\n車型需求：指定休旅車、5人（加價 200 元）"), 200);
  assert.equal(parseOrderSurcharge("車型需求：2人"), 0);
  assert.equal(parseOrderSurcharge(""), 0);
  assert.equal(parseOrderSurcharge(null), 0);
});

test("髒資料不產生 NaN，距離/時間有上限", () => {
  const r = computeMeterFare({ fleet: "otz", distanceKm: "x", durationMin: NaN, surcharge: -5 });
  assert.equal(r.amount, 100);
  const capped = computeMeterFare({ fleet: "otz", distanceKm: 99999, durationMin: 99999 });
  assert.equal(capped.distance_km, 500);
  assert.equal(capped.duration_min, 1440);
});

test("距離累計：正常軌跡", () => {
  // 東港附近往北每 3 秒約 33m（0.0003 緯度），10 段
  const points = Array.from({ length: 11 }, (_, i) => ({
    lat: 22.46 + i * 0.0003, lng: 120.45, at: i * 3000, accuracy: 5
  }));
  const meters = accumulateTrackMeters(points);
  assert.ok(meters > 300 && meters < 370, `meters=${meters}`);
});

test("距離累計防漂移：原地抖動不累計", () => {
  const points = Array.from({ length: 20 }, (_, i) => ({
    lat: 22.46 + (i % 2) * 0.00001, lng: 120.45 + (i % 3) * 0.00001,
    at: i * 3000, accuracy: 8
  }));
  assert.equal(accumulateTrackMeters(points), 0);
});

test("距離累計防跳點：瞬移與差精度點丟棄", () => {
  const base = { lat: 22.46, lng: 120.45, accuracy: 5 };
  const points = [
    { ...base, at: 0 },
    { lat: 23.46, lng: 120.45, at: 3000, accuracy: 5 }, // 111km/3s 跳點
    { lat: 22.4603, lng: 120.45, at: 6000, accuracy: 5 }, // 正常 33m
    { lat: 22.4703, lng: 120.45, at: 9000, accuracy: 200 }, // 精度差丟棄
    { lat: 22.4606, lng: 120.45, at: 12000, accuracy: 5 } // 再 33m
  ];
  const meters = accumulateTrackMeters(points);
  assert.ok(meters > 55 && meters < 80, `meters=${meters}`);
});

test("後端契約：summary 附跳錶費率、complete 重算 final_fare、boarded 標記", () => {
  assert.match(serverSource, /\.\.\.meterRatesForFleet\(fleet\)/);
  assert.match(serverSource, /action === "boarded"/);
  assert.match(serverSource, /客人上車：/);
  assert.match(serverSource, /computeMeterFare\(\{/);
  assert.match(serverSource, /const finalFare = baseFare \+ waiting\.waiting_fee/);
  assert.match(serverSource, /跳錶實際車資：/);
  // 不信任 App 金額：結算只讀 distance_km/duration_min
  assert.doesNotMatch(serverSource, /meterInput\.amount/);
});
