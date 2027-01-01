import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  parseRideRequest, parseRideFormSubmission, parseReservationText,
  formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText
} from "../src/parser.js";
import { validateLocation, validateRideLocations, isKnownSinglePickupLocation } from "../src/locations.js";
import { geocodeResult, placeResult } from "./fixtures/locations.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";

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

test("single complete address is pickup, suffix stripped, 之 house number accepted", () => {
  assert.equal(extractSingleAddressPickup("928屏東縣東港鎮內關帝里興安二街36號"),
    "屏東縣東港鎮內關帝里興安二街36號");
  assert.equal(extractSingleAddressPickup("928屏東縣東港鎮內關帝里興安二街36號\n上車"),
    "屏東縣東港鎮內關帝里興安二街36號");
  assert.equal(extractSingleAddressPickup("上車 屏東縣東港鎮鎮海路37之4"),
    "屏東縣東港鎮鎮海路37-4號");
  assert.equal(extractSingleAddressPickup("屏東縣東港鎮興安二街36號\n下車 魚鮮生"), null);
});

test("address village difference does not reject exact road and house", async t => {
  const result = geocodeResult({
    formatted_address: "928台灣屏東縣東港鎮關帝里興安二街36號"
  });
  result.address_components[3].long_name = "興安二街";
  result.address_components[4].long_name = "36";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "OK", results: [result] }));
  const verified = await validateLocation("屏東縣東港鎮內關帝里興安二街36號", "test-key");
  assert.equal(verified.placeId, result.place_id);
});

test("small landmark destination falls back to pickup township search", async t => {
  const address = geocodeResult({
    formatted_address: "928台灣屏東縣東港鎮關帝里興安二街36號"
  });
  address.address_components[3].long_name = "興安二街";
  address.address_components[4].long_name = "36";
  const shop = placeResult({
    id: "fish", displayName: { text: "魚鮮生" },
    formattedAddress: "屏東縣東港鎮中正路1號",
    primaryType: "restaurant", types: ["restaurant", "establishment"]
  });
  const queries = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).includes("/geocode/")) {
      return Response.json({ status: "OK", results: [address] });
    }
    const body = JSON.parse(init.body);
    queries.push(body.textQuery);
    return Response.json({ places: body.textQuery.includes("東港鎮") ? [shop] : [] });
  });
  const verified = await validateRideLocations({
    pickup: "928屏東縣東港鎮內關帝里興安二街36號", destination: "魚鮮生"
  }, "test-key");
  assert.equal(verified.destination, "魚鮮生");
  assert.equal(verified.verifiedLocations.destination.placeId, "fish");
  assert.deepEqual(queries, ["魚鮮生", "屏東縣東港鎮魚鮮生"]);
});

test("validation failure diagnostics name the failing side", async t => {
  const address = geocodeResult();
  t.mock.method(globalThis, "fetch", async url => String(url).includes("/geocode/")
    ? Response.json({ status: "OK", results: [address] })
    : Response.json({ places: [] }));
  await assert.rejects(
    validateRideLocations({ pickup: "屏東縣東港鎮中山路12號", destination: "不存在小店" }, "test-key"),
    error => error.diagnostics?.side === "destination" && Boolean(error.diagnostics.reason));
});

function formContext() {
  const replies = [];
  const confirmations = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GOOGLE_MAPS_API_KEY: "test-key" } },
    parseRideRequest, parseRideFormSubmission, parseReservationText,
    formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup, extractSinglePickupCandidate, isRideRequestOnlyText, isKnownSinglePickupLocation,
    parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
    vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
    shouldEscalateByRule: () => false,
    extractMapsLink: () => null,
    isDispatchBotTagged: () => false,
    getPendingDispatchSearchPrompt: () => null,
    getPendingRideConfirmation: () => null,
    clearPendingRideConfirmation() {},
    getPendingQuoteOrder: () => null,
    rememberPendingVehicleRequirement() {},
    rememberFareQuoteIntent() {},
    vehicleGuidanceText: () => "車型引導",
    pendingMapsPickups: new Map(), getPendingRideFormReply: () => null, clearPendingRideFormReply() {},
    locationDiagnosticsByEvent: new WeakMap(),
    RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
    getRideConfirmationKey: () => "user:test-user",
    validateLocation: async address => ({
      query: address, formattedAddress: address,
      location: { latitude: 22.46, longitude: 120.45 }
    }),
    validateLocationWithAreaFallback: async candidate => ({
      query: candidate, formattedAddress: `屏東縣東港鎮${candidate}`,
      location: { latitude: 22.46, longitude: 120.45 }
    }),
    listSettings: async () => ({}),
    upsertCustomerByLineId: async () => ({}),
    hasFareQuoteIntentToday: () => false,
    rememberPendingRideTime() {},
    getPendingRideTime: () => null,
    checkReservationTime: reservation => ({ scheduledAt: reservation.scheduledAt, rideTime: reservation.rideTime }),
    attachRideTime: (_event, parsed) => ({ ...parsed, scheduledAt: null, rideTimeError: null }),
    attachVehicleRequirement: (_event, parsed, text) => {
      const requirement = mergeVehicleRequirement(null, parseVehicleRequirement(text));
      return { ...parsed, vehicleRequirement: requirement,
        passengers: requirement.passengers ?? parsed.passengers };
    },
    estimateRideFare: async () => ({ estimatedFare: 150, distanceKm: 3, durationMin: 8 }),
    rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
    reply: async (_token, text, options) => replies.push({ text, options })
  });
  for (const name of [
    "isPriceQuestion", "isGeneralQuestionText", "generalFaqReplyText",
    "isFareQuoteKeyword", "isFareQuoteInlineRequest", "isReservationOnlyText",
    "formatCustomerRideSummary", "getPendingMapsPickup", "clearPendingMapsPickup",
    "handleSingleAddressPickup", "handlePickupFormStep",
    "handleMapsPickupDestination", "classifyMutedText", "handleText", "continueVerifiedRoute"
  ]) loadFunction(context, name);
  return { context, replies, confirmations };
}

test("pickup address only builds stepwise form then quotes", async () => {
  const { context, replies, confirmations } = formContext();
  await context.handleText(event("上車 屏東縣東港鎮鎮海路37之4"));
  assert.ok(replies[0].text.includes("收到上車地點"), replies[0].text);
  assert.ok(replies[0].text.includes("下車地點"), replies[0].text);
  assert.ok(!replies[0].text.includes("無法確認下車地點"), replies[0].text);

  await context.handleText(event("魚鮮生"));
  assert.ok(replies[1].text.includes("立即出發"), replies[1].text);
  assert.ok(replies[1].text.includes("預約"), replies[1].text);

  await context.handleText(event("立即"));
  assert.ok(replies[2].text.includes("幾個人"), replies[2].text);
  assert.ok(replies[2].text.includes("七人座"), replies[2].text);

  await context.handleText(event("6人七人座"));
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].destination, "魚鮮生");
  assert.ok(replies[3].text.includes("預估車資：約 500 元"), replies[3].text);
  assert.ok(replies[3].text.includes("是否要叫車"), replies[3].text);
});

test("muted single address is ride intent; failure names pickup side with diagnostics", async () => {
  const { context, replies } = formContext();
  assert.equal(context.classifyMutedText(event("x"),
    "928屏東縣東港鎮內關帝里興安二街36號"), "ride");
  context.validateLocation = async () => {
    const error = new Error("Location not verified: first address does not match");
    error.code = "LOCATION_UNVERIFIED";
    error.diagnostics = { reason: "first address does not match road and house number", query_kind: "address" };
    throw error;
  };
  await context.handleText(event("屏東縣東港鎮興安二街36號"));
  assert.ok(replies[0].text.includes("無法確認上車地點"), replies[0].text);
  assert.equal(replies[0].options.meta.diagnostics.side, "pickup");
  assert.ok(replies[0].options.meta.diagnostics.reason);
});
