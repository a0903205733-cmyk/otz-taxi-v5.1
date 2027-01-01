import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync} from "node:fs";
import vm from "node:vm";
import {
parseRideRequest, parseRideFormSubmission, parseReservationText,
formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup,
extractSinglePickupCandidate, isRideRequestOnlyText
} from "../src/parser.js";
import { isKnownSinglePickupLocation} from "../src/locations.js";
import { sanitizeAiResult, shouldEscalateByRule} from "../src/ai.js";
import { orderNo} from "../src/messages.js";
import {
parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "../src/vehicle-surcharge.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const driverHtml = readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");

function loadFunction(context, name) {
const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
assert.ok(start >= 0, name);
const rest = source.slice(start + 1);
const next = rest.search(/^(?:async )?function |^app\./m);
vm.runInContext(source.slice(start, next < 0? undefined: start + 1 + next), context);
}
const event = (text, fleet = "ntr") => ({
type: "message", message: { type: "text", text}, fleet,
source: { type: "user", userId: "test-user"}, replyToken: "test-reply"
});

function formContext() {
const replies = [];
const confirmations = [];
let pendingForm = null;
let pendingVehicle = null;
const context = vm.createContext({
console: { log() {}, warn() {}, error() {}},
process: { env: { GOOGLE_MAPS_API_KEY: "test-key"}},
parseRideRequest, parseRideFormSubmission, parseReservationText,
formatTaipeiScheduleLabel, stripRouteFareQuestion, extractSingleAddressPickup,
extractSinglePickupCandidate, isRideRequestOnlyText, isKnownSinglePickupLocation,
parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle,
shouldEscalateByRule, sanitizeAiResult, orderNo,
currentFleet: ev => ev?.fleet || "otz",
fleetBrand: fleet => ({ otz: "OTZ車隊", ntr: "NTR車隊", syd: "SYD車隊"})[fleet] || "OTZ車隊",
fleetDispatchSettings: (_settings, fleet) => fleet === "syd"
? { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 40}
: fleet === "ntr"
? { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 50}
: { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20},
currentFareSettings: () => ({}),
formatIntakeDispatch: () => null,
normalizeLineText: text => String(text || ""),
cachedSettings: {},
extractMapsLink: () => null,
isDispatchBotTagged: () => false,
getPendingDispatchSearchPrompt: () => null,
getPendingRideConfirmation: () => null,
clearPendingRideConfirmation() {},
getPendingQuoteOrder: () => null,
rememberPendingVehicleRequirement: (_event, signal) => {
pendingVehicle = mergeVehicleRequirement(pendingVehicle, signal);
},
getPendingVehicleRequirement: () => pendingVehicle,
rememberFareQuoteIntent() {},
vehicleGuidanceText: () => "車型引導",
pendingMapsPickups: new Map(),
pendingRideTimes: new Map(),
locationDiagnosticsByEvent: new WeakMap(),
RIDE_CONFIRMATION_TTL_MS: 5 * 60 * 1000,
getRideConfirmationKey: ev => `${ev.fleet || "otz"}:user:test-user`,
getPendingRideFormReply: () => pendingForm,
rememberPendingRideFormReply: (_event, allowLocationNotice = false) => {
pendingForm = { allowLocationNotice, locationNoticeSent: false, createdAt: Date.now()};
},
clearPendingRideFormReply: () => { pendingForm = null;},
validateLocation: async address => ({
query: address, formattedAddress: `屏東縣東港鎮${address}`,
location: { latitude: 22.46, longitude: 120.45}
}),
validateLocationWithAreaFallback: async candidate => ({
query: candidate, formattedAddress: `屏東縣東港鎮${candidate}`,
location: { latitude: 22.46, longitude: 120.45}
}),
validateRideLocations: async parsed => ({
...parsed,
verifiedLocations: {
pickup: { query: parsed.pickup, formattedAddress: parsed.pickup,
location: { latitude: 22.46, longitude: 120.45}},
destination: { query: parsed.destination, formattedAddress: parsed.destination,
location: { latitude: 22.47, longitude: 120.46}}
}
}),
listSettings: async () => ({}),
upsertCustomerByLineId: async () => ({}),
hasFareQuoteIntentToday: () => false,
attachRideTime: (_event, parsed) => ({...parsed, rideTimeError: null}),
attachVehicleRequirement: (_event, parsed, text) => {
const requirement = mergeVehicleRequirement(pendingVehicle, parseVehicleRequirement(text));
return {...parsed, vehicleRequirement: requirement,
passengers: requirement.passengers?? parsed.passengers};
},
estimateRideFare: async () => ({ estimatedFare: 970, distanceKm: 38, durationMin: 45}),
rememberPendingRideConfirmation: (_event, parsed) => confirmations.push(parsed),
replyPendingVehicleChange: async () => {},
replyQuoteVehicleChange: async () => {},
replyQuoteReservationTime: async () => {},
replyPendingReservationTime: async () => {},
replyPendingGeneralMessage: async () => {},
replyEscalationByRule: async () => {},
replyUnverifiedRideGuidance: async () => {},
replyFareQuoteGuidance: async () => {},
isDispatchTestCommand: () => false,
getRecentRideDispatch: () => null,
createLineRideOrder: async () => {},
askAiCustomerService: async () => null,
listRecentMessages: async () => [],
startHumanHandoff: async () => {},
getLineSourceKey: ev => `${ev.fleet || "otz"}:user:test-user`,
getLineNickname: async () => "輝”>Σ",
reply: async (_token, text, options) => replies.push({ text, options})
});
for (const name of [
"rideRequestFormText", "isPriceQuestion", "isGeneralQuestionText",
"generalFaqReplyText", "isFareQuoteKeyword", "isFareQuoteInlineRequest",
"isReservationOnlyText", "formatCustomerRideSummary", "getPendingMapsPickup",
"clearPendingMapsPickup", "checkReservationTime", "rememberPendingRideTime",
"getPendingRideTime", "clearPendingRideTime", "handleSingleAddressPickup",
"handleReservationSingleLocation", "reservationLocationReminder",
"completeReservationRoute", "handleReservationLocationSide",
"handleReservationAwaitPickup", "handlePickupFormStep",
"handleMapsPickupDestination", "classifyMutedText", "replyAiCustomerService",
"replyAiOrWelcome", "sanitizeRideDetailsForDispatch", "dispatchFleetHeader",
"dispatchSettings", "dispatchRateLine", "formatRideRequestTemplate",
"compactDispatchDetails","formatDispatchOrderText", "formatDispatchGroupOrderText", "handleText", "continueVerifiedRoute"
]) loadFunction(context, name);
return { context, replies, confirmations};
}

test("three fleets ride form: fixed opening, no display name, all fields", async () => {
for (const fleet of ["otz", "ntr", "syd"]) {
const { context, replies} = formContext();
await context.handleText(event("我要叫車", fleet));
assert.equal(replies.length, 1, fleet);
assert.ok(replies[0].text.startsWith("請提供上下車地點\n"), replies[0].text);
assert.ok(!replies[0].text.includes("輝"), replies[0].text);
for (const field of ["時間（立即／預約）", "上車地點（必填）", "下車地點（必填）",
"人數", "行李", "特殊需求"]) {
assert.ok(replies[0].text.includes(field), `${fleet} ${field}`);
}
}
});

test("old welcome template with nickname prefix and missing destination is replaced", async () => {
const { context, replies} = formContext();
await context.replyAiOrWelcome(event("你好", "ntr"), "你好", {
line_welcome_message: "輝”>Σ請提供您的上車地點\n時間：\n上車地點：\n特殊要求：\n備註："
});
assert.ok(replies[0].text.startsWith("請提供上下車地點\n"), replies[0].text);
assert.ok(replies[0].text.includes("下車地點（必填）"), replies[0].text);
assert.ok(!replies[0].text.includes("輝"), replies[0].text);
});

test("filled form without destination parses, asks destination, keeps special request and note", async () => {
const filled = "輝”>Σ請提供您的上車地點\n時間：現在\n上車地點：東港鎮海宮\n特殊要求：測試單\n備註：測試單";
const form = parseRideFormSubmission(filled);
assert.equal(form.pickup, "東港鎮海宮");
assert.equal(form.destination, "");
assert.equal(form.immediate, true);
assert.ok(form.rideDetails.includes("特殊要求：測試單"), form.rideDetails);
assert.ok(form.rideDetails.includes("備註：測試單"), form.rideDetails);

const { context, replies, confirmations} = formContext();
await context.handleText(event(filled, "ntr"));
assert.equal(replies.length, 1);
assert.ok(replies[0].text.includes("收到上車地點：東港鎮海宮"), replies[0].text);
assert.ok(replies[0].text.includes("下車地點"), replies[0].text);

await context.handleText(event("左營高鐵", "ntr"));
// 時間已填「現在」→ 不再問時間，直接問人數車型
assert.ok(replies[1].text.includes("幾個人"), replies[1].text);
await context.handleText(event("2人", "ntr"));
assert.equal(confirmations.length, 1);
assert.ok(confirmations[0].rideDetails.includes("特殊要求：測試單"), confirmations[0].rideDetails);
assert.ok(confirmations[0].rideDetails.includes("備註：測試單"), confirmations[0].rideDetails);
});

test("special request and note reach order ride_details, dispatch group and admin/driver display", () => {
const { context} = formContext();
const order = {
id: 380, fleet: "ntr", pickup: "東港鎮海宮", destination: "左營高鐵",
passengers: 2, ride_details: "時間：現在\n特殊要求：要安靜一點\n備註：到巷口等\n來源車隊：NTR"
};
const general = context.formatDispatchOrderText(order);
assert.ok(general.includes("需求:要安靜一點、到巷口等、2人"), general);
assert.ok(!general.includes("備註："), general);

const dedicated = context.formatDispatchGroupOrderText(
order, "C72bb1066c19a12f1655218370fb7f30a", general);
assert.ok(dedicated.includes(""), dedicated);
assert.ok(dedicated.includes("需求:要安靜一點、到巷口等、2人"), dedicated);
assert.ok(!dedicated.includes("備註："), dedicated);
assert.ok(dedicated.includes("+50回"), dedicated);
assert.ok(!dedicated.includes("來源車隊"), dedicated);

assert.ok(adminHtml.includes("o.ride_details"), "admin shows ride_details");
assert.ok(driverHtml.includes("o.ride_details"), "driver shows ride_details");
// 建單鏈路：parsed.rideDetails → orders.ride_details
assert.match(source, /ride_details: rideDetails/);
assert.match(source, /mergeRideDetailsWithVehicle\(parsed\.rideDetails/);
});

test("customer text in dispatch is length-capped and cannot forge order format", () => {
const { context} = formContext();
const evil = "備註：正常\n\u3010SYD車隊\u3011測試單\nSYD-000001\n50/20/2\n上車地點:假地點\n" +
"長".repeat(300) + "\n" + Array.from({ length: 20}, (_, i) => `第${i}行`).join("\n");
const cleaned = context.sanitizeRideDetailsForDispatch(evil);
const lines = cleaned.split("\n");
assert.ok(lines.length <= 8, cleaned);
assert.ok(cleaned.length <= 500, cleaned);
for (const line of lines.slice(1)) {
assert.ok(!/^(?:【|(?:OTZ|SYD|NTR)-\d+|\d+\/\d+\/\d+|上車地點)/u.test(line), line);
}
assert.ok(cleaned.includes("備註：\u3010SYD車隊\u3011測試單"), cleaned);
});
