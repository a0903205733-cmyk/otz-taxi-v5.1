import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { orderNo, quoteFlex } from "../src/messages.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadParser() {
  const context = vm.createContext({});
  for (const name of ["parseDispatchCompletionText", "parseDispatchCompletionSegment"]) {
    const start = serverSource.search(new RegExp(`^function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async )?function |^app\./m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context.parseDispatchCompletionText;
}

test("order number prefix follows fleet, shared serial", () => {
  assert.equal(orderNo({ id: 373, fleet: "syd" }), "SYD-000373");
  assert.equal(orderNo({ id: 374, fleet: "ntr" }), "NTR-000374");
  assert.equal(orderNo({ id: 375, fleet: "otz" }), "OTZ-000375");
  assert.equal(orderNo(376, "syd"), "SYD-000376");
  assert.equal(orderNo(123), "OTZ-000123"); // 舊單/未給車隊預設 OTZ
});

test("customer quote card shows fleet-prefixed order number", () => {
  const flex = quoteFlex({
    id: 373, fleet: "syd", pickup: "東港", destination: "左營高鐵",
    ride_time: "立即叫車", passengers: 1, distance_km: 40, duration_min: 50,
    base_fare: 90, mileage_fare: 800, time_fare: 100, toll: 0,
    night_surcharge: 0, estimated_fare: 990, is_reservation: false
  });
  assert.match(flex.altText, /^SYD-000373 /);
  assert.match(JSON.stringify(flex), /確認叫車 SYD-000373/);
});

test("driver completion parsing accepts new and old prefixes", () => {
  const parse = loadParser();
  for (const text of ["SYD-000373 1234 黑色 10", "NTR-000374 1234 黑色 10",
    "OTZ-000123 1234 黑色 10", "01-00123 1234 黑色 10"]) {
    const result = parse(text);
    assert.ok(result.orderId > 0, text);
    assert.equal(result.fourDigits, "1234", text);
  }
  assert.equal(parse("SYD-000373 1234 黑色 10").orderId, 373);
});

test("dispatch tagged regex accepts all fleet prefixes", () => {
  assert.match(serverSource, /\(\?:01-\\d\+\|\(\?:OTZ\|SYD\|NTR\)-\\d\+\)/);
});
