// v5.11.80 假日加成：國定假日/補假/連假全程/颱風假 +50，三車隊適用。
// 資料來源：人事行政總處 115/116 年辦公日曆表（2027-01-01 查證）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { holidaySurchargeFor } from "../src/holidays.js";
import { calculateFare } from "../src/fare.js";
import { parseOrderSurcharge, computeMeterFare } from "../src/meter.js";
import { computeVehicleSurcharge, formatSurchargeLines, mergeRideDetailsWithVehicle } from "../src/vehicle-surcharge.js";

const at = d => new Date(`${d}T12:00:00+08:00`);
const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");

test("國定假日當天 +50（2027 元旦/端午/教師節/光復節）", () => {
  for (const d of ["2027-01-01", "2027-06-09", "2027-09-28", "2027-10-25",
                   "2026-12-25", "2026-06-19"]) {
    const r = holidaySurchargeFor(at(d));
    assert.equal(r.amount, 50, d);
    assert.equal(r.reason, "國定假日", d);
  }
});

test("補假日 +50（2027 春節補假/勞動節補假/跨年補假）", () => {
  for (const d of ["2027-02-09", "2027-02-10", "2027-04-30",
                   "2027-12-24", "2027-12-31", "2026-02-20"]) {
    const r = holidaySurchargeFor(at(d));
    assert.equal(r.amount, 50, d);
    assert.equal(r.reason, "補假", d);
  }
});

test("連假全程每天 +50，含其中週六日", () => {
  // 2027 元旦連假 1/1(五)-1/3(日)
  assert.equal(holidaySurchargeFor(at("2027-01-02")).amount, 50);
  assert.equal(holidaySurchargeFor(at("2027-01-03")).amount, 50);
  assert.equal(holidaySurchargeFor(at("2027-01-02")).reason, "連假");
  // 2027 春節 2/4-2/10 全程
  for (const d of ["2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07",
                   "2027-02-08", "2027-02-09", "2027-02-10"]) {
    assert.equal(holidaySurchargeFor(at(d)).amount, 50, d);
  }
  // 2027 兒童/清明 4/3(六)-4/6(二)
  assert.equal(holidaySurchargeFor(at("2027-04-03")).amount, 50);
  // 2026 春節 2/14(六)-2/22(日) 9 天
  assert.equal(holidaySurchargeFor(at("2026-02-14")).amount, 50);
  assert.equal(holidaySurchargeFor(at("2026-02-22")).amount, 50);
});

test("一般週末與平日不加", () => {
  for (const d of ["2027-01-09", "2027-01-10", "2027-01-04",
                   "2027-02-11", "2027-06-08", "2026-02-23"]) {
    assert.equal(holidaySurchargeFor(at(d)).amount, 0, d);
  }
});

test("單日假日不連假：前後平日不加（端午週三）", () => {
  assert.equal(holidaySurchargeFor(at("2027-06-09")).amount, 50);
  assert.equal(holidaySurchargeFor(at("2027-06-08")).amount, 0);
  assert.equal(holidaySurchargeFor(at("2027-06-10")).amount, 0);
});

test("颱風開關：開著平日 +50、關著不加、與假日同時只加一次", () => {
  assert.equal(holidaySurchargeFor(at("2027-01-04"),
    { typhoonEnabled: true }).amount, 50);
  assert.equal(holidaySurchargeFor(at("2027-01-04"),
    { typhoonEnabled: true }).reason, "颱風假");
  assert.equal(holidaySurchargeFor(at("2027-01-04"),
    { typhoonEnabled: false }).amount, 0);
  assert.equal(holidaySurchargeFor(at("2027-01-01"),
    { typhoonEnabled: true }).amount, 50);
  // 一般週末颱風開著也 +50
  assert.equal(holidaySurchargeFor(at("2027-01-09"),
    { typhoonEnabled: true }).amount, 50);
});

test("以搭車日期判定：台北時間跨日邊界", () => {
  // UTC 2026-12-31 16:30 = 台北 2027-01-01 00:30（元旦）→ +50
  assert.equal(holidaySurchargeFor(
    new Date("2026-12-31T16:30:00Z")).amount, 50);
  // UTC 2027-01-03 16:30 = 台北 1/4 00:30（平日）→ 0
  assert.equal(holidaySurchargeFor(
    new Date("2027-01-03T16:30:00Z")).amount, 0);
});

test("低消先套、再 +50：短程 OTZ 100→150、SYD 150→200、NTR 120→170", () => {
  const fleets = [
    { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 },
    { base_fare: 90, per_km: 20, per_minute: 2, min_fare: 150 },
    { base_fare: 100, per_km: 20, per_minute: 2, min_fare: 120 }
  ];
  const expected = [150, 200, 170];
  fleets.forEach((settings, i) => {
    const fare = calculateFare(0.5, 2, 0, settings);
    assert.equal(fare.estimatedFare + 50, expected[i]);
  });
});

test("明細一行「假日加成：+50 元」，派單標記假日+50 且跳錶併入不重複", () => {
  const surcharge = computeVehicleSurcharge({ vehicleType: "suv", passengers: 2 });
  surcharge.items.push({ key: "holiday", label: "假日加成", amount: 50 });
  surcharge.total += 50;
  const lines = formatSurchargeLines({ vehicleType: "suv" }, surcharge);
  assert.ok(lines.includes("假日加成：+50 元"), lines.join("/"));
  const details = mergeRideDetailsWithVehicle(null,
    { vehicleType: "suv", passengers: 2 }, surcharge);
  // 車型需求只寫車型加價 100，不含假日 50
  assert.match(details, /加價 100 元/);
  const orderDetails = `${details}\n假日+50`;
  assert.equal(parseOrderSurcharge(orderDetails), 150);
  assert.equal(parseOrderSurcharge("假日+50"), 50);
  assert.equal(parseOrderSurcharge("一般備註"), 0);
  const meter = computeMeterFare({ fleet: "otz", distanceKm: 0.5,
    durationMin: 2, surcharge: parseOrderSurcharge(orderDetails) });
  assert.equal(meter.amount, 100 + 150);
});

test("server 整合：三車隊共用 applyHolidaySurcharge、颱風開關、回金排除", () => {
  assert.match(server, /applyHolidaySurcharge\(surcharge,/);
  assert.match(server, /TYPHOON_SURCHARGE_SETTING = "typhoon_surcharge_enabled"/);
  assert.match(server, /颱風假開關須為布林值/);
  assert.match(server, /假日\+50 不計入回金/);
  assert.match(server, /holiday_surcharge:/);
  assert.match(admin, /sTyphoonSurcharge/);
  assert.match(admin, /颱風假 \+50/);
});
