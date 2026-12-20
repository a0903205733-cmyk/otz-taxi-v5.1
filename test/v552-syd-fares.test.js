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

test("SYD fare defaults override global OTZ settings; OTZ unaffected, NTR own defaults", () => {
  const global = { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 };
  const syd = fleetFareSettings(global, "syd", {});
  assert.equal(syd.base_fare, 90);
  assert.equal(syd.per_km, 20);
  assert.equal(syd.per_minute, 2);
  assert.equal(syd.min_fare, 150);
  assert.equal(syd.cancellation_fee, 200);
  assert.equal(syd.waiting_free_minutes, 5);
  assert.equal(syd.waiting_per_minute, 2);
  assert.equal(syd.waiting_max_minutes, 15);
  assert.equal(syd.reservation_cancel_notice_minutes, 20);
  const otz = fleetFareSettings(global, "otz", {});
  assert.equal(otz.base_fare, 60);
  assert.equal(otz.min_fare, 100);
  assert.equal(otz.cancellation_fee, 0);
  const ntr = fleetFareSettings(global, "ntr", {});
  assert.equal(ntr.base_fare, 100);
  assert.equal(ntr.min_fare, 120);
  assert.equal(ntr.cancellation_fee, 200);
  // fleet_fares / env 仍可覆寫 SYD 內建預設
  assert.equal(fleetFareSettings(
    { fleet_fares: { syd: { base_fare: 80 } } }, "syd", {}).base_fare, 80);
  assert.equal(fleetFareSettings({}, "syd", { FARE_SYD_MIN_FARE: "180" }).min_fare, 180);
});

test("SYD fare calculation and minimum fare 150", () => {
  const syd = fleetFareSettings({}, "syd", {});
  // 短程：90+20+4=114 -> 低消 150
  assert.equal(calculateFare(1, 2, 0, syd).estimatedFare, 150);
  // 長程：90+800+100=990
  assert.equal(calculateFare(40, 50, 0, syd).estimatedFare, 990);
  const otz = fleetFareSettings({}, "otz", {});
  assert.equal(calculateFare(1, 2, 0, otz).estimatedFare, 100);
});

test("FAQ fleet isolation: SYD cancellation/waiting vs OTZ free", () => {
  const sydFaq = faqContext("syd").generalFaqReplyText;
  assert.match(sydFaq("取消要收費嗎"), /20 分鐘/);
  assert.match(sydFaq("取消要收費嗎"), /200 元/);
  assert.match(sydFaq("司機到了可以等多久"), /免費 5 分鐘/);
  assert.match(sydFaq("司機到了可以等多久"), /每分鐘 2 元/);
  assert.match(sydFaq("司機到了可以等多久"), /15 分鐘/);
  assert.match(sydFaq("怎麼收費"), /起跳 90 元/);
  assert.match(sydFaq("怎麼收費"), /低消 150 元/);
  const otzFaq = faqContext("otz").generalFaqReplyText;
  assert.match(otzFaq("取消要收費嗎"), /不收取消費/);
  assert.match(otzFaq("怎麼收費"), /起跳 60 元/);
  assert.match(otzFaq("怎麼收費"), /低消 100 元/);
});

test("policy texts and reservation reminder", () => {
  const syd = fleetFareSettings({}, "syd", {});
  assert.match(fleetCancellationPolicyText(syd), /取消費 200 元/);
  assert.match(fleetWaitingPolicyText(syd), /免費 5 分鐘/);
  assert.match(fleetReservationCancelReminder(syd), /出發前 20 分鐘/);
  const otz = fleetFareSettings({}, "otz", {});
  assert.match(fleetCancellationPolicyText(otz), /不收取消費/);
  assert.equal(fleetWaitingPolicyText(otz), null);
  assert.equal(fleetReservationCancelReminder(otz), "");
});

test("quote flex shows SYD base/min fare and reservation cancel note", () => {
  const flex = quoteFlex({
    id: 9, fleet: "syd", pickup: "東港", destination: "左營高鐵",
    estimated_fare: 990, base_fare: 90, mileage_fare: 800, time_fare: 100,
    distance_km: 40, duration_min: 50, is_reservation: true
  });
  const text = JSON.stringify(flex);
  assert.match(text, /SYD車隊/);
  assert.match(text, /低消/);
  assert.match(text, /150 元/);
  assert.match(text, /取消費 200 元/);
  const otzFlex = JSON.stringify(quoteFlex({
    id: 10, fleet: "otz", pickup: "東港", destination: "左營高鐵",
    estimated_fare: 970, base_fare: 60, mileage_fare: 800, time_fare: 100,
    distance_km: 40, duration_min: 50, is_reservation: true
  }));
  assert.match(otzFlex, /100 元/);
  assert.doesNotMatch(otzFlex, /取消費 200/);
});

test("AI guard: SYD amounts allowed, free-cancellation claim rewritten", () => {
  const syd = fleetFareSettings({}, "syd", {});
  const ok = sanitizeAiResult(
    { reply: "起跳 90 元、低消 150 元，取消費 200 元喔", intent: "other", escalate: false },
    "怎麼收費", { fleet: "syd", fareSettings: syd, allowedAmounts: [90, 150, 200] });
  assert.match(ok.reply, /90 元/);
  const bad = sanitizeAiResult(
    { reply: "取消不收取消費喔", intent: "other", escalate: false },
    "取消要收費嗎", { fleet: "syd", fareSettings: syd });
  assert.match(bad.reply, /200 元/);
  assert.doesNotMatch(bad.reply, /不收取消費/);
  const otz = fleetFareSettings({}, "otz", {});
  const otzOk = sanitizeAiResult(
    { reply: "取消不收取消費喔", intent: "other", escalate: false },
    "取消要收費嗎", { fleet: "otz", fareSettings: otz });
  assert.match(otzOk.reply, /不收取消費/);
});
