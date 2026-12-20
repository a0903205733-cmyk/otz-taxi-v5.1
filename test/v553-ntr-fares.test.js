import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  fleetFareSettings, fleetCancellationPolicyText, fleetWaitingPolicyText,
  fleetReservationCancelReminder
} from "../src/fleets.js";
import { calculateFare } from "../src/fare.js";
import { quoteFlex } from "../src/messages.js";
import { sanitizeAiResult } from "../src/ai.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(source, context, name) {
  const start = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:export )?(?:async )?function |^app\./m);
  vm.runInContext(
    source.slice(start, next < 0 ? undefined : start + 1 + next).replace(/^export /, ""),
    context);
}

function faqContext(fleet) {
  const context = vm.createContext({
    currentFareSettings: () => fleetFareSettings(
      { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 }, fleet, {}),
    fleetCancellationPolicyText, fleetWaitingPolicyText
  });
  loadFunction(serverSource, context, "generalFaqReplyText");
  return context;
}

test("NTR fare defaults override global OTZ settings and remain overridable", () => {
  const global = { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 };
  const ntr = fleetFareSettings(global, "ntr", {});
  assert.equal(ntr.base_fare, 100);
  assert.equal(ntr.per_km, 20);
  assert.equal(ntr.per_minute, 2);
  assert.equal(ntr.min_fare, 120);
  assert.equal(ntr.cancellation_fee, 200);
  assert.equal(ntr.waiting_free_minutes, 5);
  assert.equal(ntr.waiting_per_minute, 2);
  assert.equal(ntr.waiting_max_minutes, 15);
  assert.equal(ntr.reservation_cancel_notice_minutes, 20);
  assert.equal(fleetFareSettings(
    { fleet_fares: { ntr: { base_fare: 110 } } }, "ntr", {}).base_fare, 110);
  assert.equal(fleetFareSettings({}, "ntr", { FARE_NTR_MIN_FARE: "130" }).min_fare, 130);
});

test("three fleets keep separate fare parameters", () => {
  const global = { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 };
  const otz = fleetFareSettings(global, "otz", {});
  const ntr = fleetFareSettings(global, "ntr", {});
  const syd = fleetFareSettings(global, "syd", {});
  assert.deepEqual(
    [otz.base_fare, otz.min_fare, otz.cancellation_fee], [60, 100, 0]);
  assert.deepEqual(
    [ntr.base_fare, ntr.min_fare, ntr.cancellation_fee], [100, 120, 200]);
  assert.deepEqual(
    [syd.base_fare, syd.min_fare, syd.cancellation_fee], [90, 150, 200]);
});

test("NTR fare calculation and minimum fare 120", () => {
  const ntr = fleetFareSettings({}, "ntr", {});
  // 短程：100+0+0=100 -> 低消 120
  assert.equal(calculateFare(0, 0, 0, ntr).estimatedFare, 120);
  // 長程：100+800+100=1000
  assert.equal(calculateFare(40, 50, 0, ntr).estimatedFare, 1000);
});

test("FAQ fleet isolation: NTR policy vs OTZ free and SYD amounts", () => {
  const ntrFaq = faqContext("ntr").generalFaqReplyText;
  assert.match(ntrFaq("取消要收費嗎"), /20 分鐘/);
  assert.match(ntrFaq("取消要收費嗎"), /200 元/);
  assert.match(ntrFaq("司機到了可以等多久"), /免費 5 分鐘/);
  assert.match(ntrFaq("司機到了可以等多久"), /每分鐘 2 元/);
  assert.match(ntrFaq("司機到了可以等多久"), /15 分鐘/);
  assert.match(ntrFaq("怎麼收費"), /起跳 100 元/);
  assert.match(ntrFaq("怎麼收費"), /低消 120 元/);
  const otzFaq = faqContext("otz").generalFaqReplyText;
  assert.match(otzFaq("取消要收費嗎"), /不收取消費/);
  assert.match(otzFaq("怎麼收費"), /起跳 60 元/);
  assert.match(otzFaq("怎麼收費"), /低消 100 元/);
  const sydFaq = faqContext("syd").generalFaqReplyText;
  assert.match(sydFaq("怎麼收費"), /起跳 90 元/);
  assert.match(sydFaq("怎麼收費"), /低消 150 元/);
});

test("NTR policy texts, reservation reminder and quote flex", () => {
  const ntr = fleetFareSettings({}, "ntr", {});
  assert.match(fleetCancellationPolicyText(ntr), /取消費 200 元/);
  assert.match(fleetWaitingPolicyText(ntr), /免費 5 分鐘/);
  assert.match(fleetReservationCancelReminder(ntr), /出發前 20 分鐘/);
  const text = JSON.stringify(quoteFlex({
    id: 11, fleet: "ntr", pickup: "東港", destination: "左營高鐵",
    estimated_fare: 1000, base_fare: 100, mileage_fare: 800, time_fare: 100,
    distance_km: 40, duration_min: 50, is_reservation: true
  }));
  assert.match(text, /NTR車隊/);
  assert.match(text, /100 元/);
  assert.match(text, /低消/);
  assert.match(text, /120 元/);
  assert.match(text, /取消費 200 元/);
});

test("AI guard: NTR amounts allowed, free-cancellation claim rewritten", () => {
  const ntr = fleetFareSettings({}, "ntr", {});
  const ok = sanitizeAiResult(
    { reply: "起跳 100 元、低消 120 元，取消費 200 元喔", intent: "other", escalate: false },
    "怎麼收費", { fleet: "ntr", fareSettings: ntr });
  assert.match(ok.reply, /100 元/);
  assert.match(ok.reply, /120 元/);
  const bad = sanitizeAiResult(
    { reply: "取消不收取消費喔", intent: "other", escalate: false },
    "取消要收費嗎", { fleet: "ntr", fareSettings: ntr });
  assert.match(bad.reply, /200 元/);
  assert.doesNotMatch(bad.reply, /不收取消費/);
});
