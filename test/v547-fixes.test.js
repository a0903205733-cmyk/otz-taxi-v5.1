import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  calculateFare, calculateDonggangTownFare,
  isDonggangNightFareTime, isDonggangTownTrip
} from "../src/fare.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";

import { parseReservationText, formatTaipeiScheduleLabel } from "../src/parser.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

const event = text => ({
  type: "message", message: { type: "text", text },
  source: { type: "user", userId: "test-user" }, replyToken: "test-reply"
});

function baseContext(extra = {}) {
  const replies = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    getRoute: async () => { throw new Error("name revalidation should not run"); },
    getRouteBetweenLocations: async () => ({ distanceKm: 30, durationMin: 40 }),
    parseReservationText, formatTaipeiScheduleLabel,
    checkReservationTime: reservation => reservation?.scheduledAt
      ? { scheduledAt: reservation.scheduledAt, rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt), isReservation: true }
      : { error: "請問要預約什麼時間？" },
    rememberPendingRideTime() {}, getPendingRideTime: () => null, clearPendingRideTime() {},
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null }),
    replyPendingReservationTime: async () => {}, replyQuoteReservationTime: async () => {},
    listSettings: async () => ({}),
    reply: async (_token, text, options) => replies.push({ text, options }),
    ...extra
  });
  for (const name of [
    "formatCustomerRideSummary", "isPriceQuestion", "estimateRideFare",
    "replyPendingPriceQuestion"
  ]) loadFunction(context, name);
  return { context, replies };
}

const mapsLinkParsed = {
  pickup: "屏東縣內埔鄉興南村昌宏路196號福璟生命禮儀",
  destination: "東港",
  verifiedLocations: {
    pickup: { location: { latitude: 22.61, longitude: 120.56 }, formattedAddress: "屏東縣內埔鄉昌宏路196號" },
    destination: { location: { latitude: 22.46, longitude: 120.45 }, formattedAddress: "屏東縣東港鎮" }
  }
};

test("maps-link pickup estimates by verified coordinates, confirmation shows amount", async () => {
  const { context } = baseContext();
  const estimate = await context.estimateRideFare(mapsLinkParsed, {});
  assert.equal(estimate.estimatedFare, 740); // 60 + 30km*20 + 40min*2
  const summary = context.formatCustomerRideSummary({ ...mapsLinkParsed, ...estimate });
  assert.ok(summary.includes("預估車資：約 740 元"), summary);
  assert.ok(!summary.includes("確認後提供"), summary);
});

test("pending price question replies actual amount, not formula text", async () => {
  const { context, replies } = baseContext();
  const pending = { parsed: { ...mapsLinkParsed }, createdAt: Date.now() };
  await context.replyPendingPriceQuestion(event("多少錢"), pending);
  assert.ok(replies[0].text.includes("這趟預估車資約 740 元"), replies[0].text);
  assert.ok(!replies[0].text.includes("起步價加里程"), replies[0].text);
  assert.equal(pending.parsed.estimatedFare, 740);
});

test("estimate retries once before giving up", async () => {
  let calls = 0;
  const { context } = baseContext({
    getRouteBetweenLocations: async () => {
      calls += 1;
      if (calls === 1) throw new Error("Routes API 503");
      return { distanceKm: 30, durationMin: 40 };
    }
  });
  const estimate = await context.estimateRideFare(mapsLinkParsed, {});
  assert.equal(calls, 2);
  assert.equal(estimate.estimatedFare, 740);
});

test("estimate failure returns diagnostics; no-number wording only then", async () => {
  const { context, replies } = baseContext({
    getRouteBetweenLocations: async () => { throw new Error("Routes API 503"); }
  });
  const estimate = await context.estimateRideFare(mapsLinkParsed, {});
  assert.equal(estimate.estimatedFare, undefined);
  assert.equal(estimate.estimateDiagnostics.reason, "fare_estimate_failed");
  assert.equal(estimate.estimateDiagnostics.attempts, 2);
  assert.equal(estimate.estimateDiagnostics.used_coordinates, true);

  const pending = { parsed: { ...mapsLinkParsed }, createdAt: Date.now() };
  await context.replyPendingPriceQuestion(event("多少錢"), pending);
  assert.ok(replies[0].text.includes("系統試算中，確認叫車後司機出發前提供金額"), replies[0].text);
  assert.equal(replies[0].options.meta.diagnostics.reason, "fare_estimate_failed");
});

test("no leftover no-number fare wording in server source", () => {
  assert.ok(!source.includes("確認後提供"));
  assert.ok(!source.includes("會提供試算金額"));
  assert.ok(!source.includes("車資以起步價加里程計費"));
});
