import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import crypto from "crypto";
import {
  normalizeFleet, fleetBrand, getFleetChannelConfig, fleetChannelStatus,
  fleetFareSettings, fleetSurchargeAmounts, fleetCustomerLineId,
  fleetScopedKey, applyFleetBrand, fleetDispatchSettings
} from "../src/fleets.js";
import { calculateFare, calculateDonggangTownFare } from "../src/fare.js";
import { computeVehicleSurcharge } from "../src/vehicle-surcharge.js";
import { quoteFlex } from "../src/messages.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");

function loadFunction(source, context, name) {
  const start = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:export )?(?:async )?function |^app\./m);
  vm.runInContext(
    source.slice(start, next < 0 ? undefined : start + 1 + next).replace(/^export /, ""),
    context);
}

test("fleet channel config: OTZ legacy vars, NTR/SYD suffix vars, missing = not configured", () => {
  const env = {
    LINE_CHANNEL_SECRET: "otz-secret",
    LINE_CHANNEL_ACCESS_TOKEN: "otz-token",
    LINE_CHANNEL_SECRET_NTR: "ntr-secret",
    LINE_CHANNEL_ACCESS_TOKEN_NTR: "ntr-token"
  };
  assert.equal(getFleetChannelConfig("otz", env).configured, true);
  assert.equal(getFleetChannelConfig("ntr", env).secret, "ntr-secret");
  assert.equal(getFleetChannelConfig("syd", env).configured, false);
  const status = fleetChannelStatus(env);
  assert.equal(status.otz.configured, true);
  assert.equal(status.syd.has_secret, false);
  assert.equal(JSON.stringify(status).includes("ntr-secret"), false);
});

test("webhook signature verified per fleet secret only", () => {
  const env = {
    LINE_CHANNEL_SECRET: "otz-secret",
    LINE_CHANNEL_SECRET_NTR: "ntr-secret",
    LINE_CHANNEL_SECRET_SYD: "syd-secret"
  };
  const context = vm.createContext({
    process: { env }, crypto, Buffer,
    getFleetChannelConfig: fleet => getFleetChannelConfig(fleet, env)
  });
  loadFunction(serverSource, context, "getLineChannelSecrets");
  loadFunction(serverSource, context, "isValidLineSignature");
  const body = Buffer.from(JSON.stringify({ events: [] }));
  const sign = secret => crypto.createHmac("sha256", secret).update(body).digest("base64");
  const req = secret => ({ body, get: () => sign(secret) });
  assert.equal(context.isValidLineSignature(req("ntr-secret"), "ntr"), true);
  assert.equal(context.isValidLineSignature(req("ntr-secret"), "syd"), false);
  assert.equal(context.isValidLineSignature(req("otz-secret"), "otz"), true);
  assert.equal(context.isValidLineSignature(req("otz-secret"), "ntr"), false);
});

test("missing fleet keys return 503 without affecting other fleets", async () => {
  const env = {
    LINE_CHANNEL_SECRET: "otz-secret",
    LINE_CHANNEL_ACCESS_TOKEN: "otz-token"
  };
  const handled = [];
  const context = vm.createContext({
    process: { env }, crypto, Buffer, console,
    getFleetChannelConfig: fleet => getFleetChannelConfig(fleet, env),
    fleetCode: fleet => fleet.toUpperCase(),
    rememberLineWebhookEvent() {}, rememberLineWebhookEvents() {},
    handleLineEvent: async (event, fleet) => handled.push(fleet)
  });
  loadFunction(serverSource, context, "getLineChannelSecrets");
  loadFunction(serverSource, context, "isValidLineSignature");
  loadFunction(serverSource, context, "lineWebhookHandler");
  const body = Buffer.from(JSON.stringify({ events: [{ type: "message" }] }));
  const sign = secret => crypto.createHmac("sha256", secret).update(body).digest("base64");
  const mockRes = () => ({
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; }
  });
  const ntrRes = mockRes();
  await context.lineWebhookHandler("ntr")(
    { body, get: () => sign("whatever") }, ntrRes);
  assert.equal(ntrRes.statusCode, 503);
  const otzRes = mockRes();
  await context.lineWebhookHandler("otz")(
    { body, get: () => sign("otz-secret") }, otzRes);
  assert.equal(otzRes.statusCode, 200);
  assert.deepEqual(handled, ["otz"]);
});

test("brand replacement and quote flex brand per fleet", () => {
  assert.equal(applyFleetBrand("感謝使用 OTZ 車隊。", "ntr"), "感謝使用 NTR車隊。");
  assert.equal(applyFleetBrand("訂單 OTZ-000123 已建立", "syd"), "訂單 OTZ-000123 已建立");
  assert.equal(applyFleetBrand("感謝使用 OTZ 車隊。", "otz"), "感謝使用 OTZ 車隊。");
  const flex = quoteFlex({
    id: 7, fleet: "ntr", pickup: "東港", destination: "左營高鐵",
    estimated_fare: 970, distance_km: 40, duration_min: 50
  });
  assert.match(JSON.stringify(flex), /NTR車隊/);
  assert.equal(fleetBrand("syd"), "SYD車隊");
  assert.equal(normalizeFleet("unknown"), "otz");
});

test("fare settings isolation: per-fleet settings, env, OTZ default fallback", () => {
  const settings = {
    base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100,
    fleet_fares: {
      ntr: { base_fare: 70, per_km: 22, min_fare: 120, seven_seater_surcharge: 400 },
      syd: { donggang_night_fare_enabled: false }
    }
  };
  const otz = fleetFareSettings(settings, "otz", {});
  const ntr = fleetFareSettings(settings, "ntr", {});
  const syd = fleetFareSettings(settings, "syd", {});
  assert.equal(otz.base_fare, 60);
  assert.equal(ntr.base_fare, 70);
  assert.equal(ntr.per_minute, 2); // 未設定沿用 OTZ
  assert.equal(syd.donggang_night_fare_enabled, false);
  assert.equal(otz.donggang_night_fare_enabled, true);
  // 同距離不同車隊報價不同
  assert.notEqual(
    calculateFare(10, 20, 0, otz).estimatedFare,
    calculateFare(10, 20, 0, ntr).estimatedFare);
  // 加價隔離
  assert.equal(computeVehicleSurcharge({ vehicleType: "seven_seater" },
    fleetSurchargeAmounts(ntr)).total, 400);
  assert.equal(computeVehicleSurcharge({ vehicleType: "seven_seater" },
    fleetSurchargeAmounts(otz)).total, 350);
  // 東港深夜固定價可設定
  assert.equal(calculateDonggangTownFare({ donggang_night_fare: 180 }).estimatedFare, 180);
  assert.equal(calculateDonggangTownFare().estimatedFare, 150);
  // env 設定
  const envFare = fleetFareSettings({}, "syd", { FARE_SYD_BASE_FARE: "80" });
  assert.equal(envFare.base_fare, 80);
});

test("customer identity and state keys isolated per fleet, OTZ legacy unchanged", () => {
  assert.equal(fleetCustomerLineId("otz", "U123"), "U123");
  assert.equal(fleetCustomerLineId("ntr", "U123"), "ntr:U123");
  assert.equal(fleetScopedKey("otz", "user:U123"), "user:U123");
  assert.equal(fleetScopedKey("syd", "user:U123"), "syd:user:U123");
});

test("review message carries fleet and distinguishes same user across fleets", () => {
  const context = vm.createContext({ crypto });
  loadFunction(dbSource, context, "toReviewMessage");
  const base = {
    id: 1, created_at: "2026-12-20T12:00:00.000Z", source_type: "user",
    source_id: "U-same-user", direction: "in", sender_type: "customer",
    message_type: "text", content: "東港到左營高鐵", order_id: null
  };
  const otz = context.toReviewMessage({ ...base, meta: {} });
  const ntr = context.toReviewMessage({ ...base, meta: { fleet: "ntr" } });
  assert.equal(otz.fleet, "otz");
  assert.equal(ntr.fleet, "ntr");
  assert.notEqual(otz.conversation_key, ntr.conversation_key);
  assert.equal(JSON.stringify(ntr).includes("U-same-user"), false);
});

test("dispatch text marks source fleet and fleet fare params", () => {
  const context = vm.createContext({
    normalizeLineText: text => text,
    formatIntakeDispatch: () => null,
    formatTaipeiScheduleLabel: () => "12月21日 04:30",
    orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
    fleetBrand,
    currentFareSettings: (_settings, fleet) =>
      fleetFareSettings({ fleet_fares: { ntr: { base_fare: 70, per_km: 22, per_minute: 3 } } }, fleet, {}),
    fleetDispatchSettings: (settings, fleet) => fleetDispatchSettings(settings || {}, fleet, {})
  });
  loadFunction(serverSource, context, "formatRideRequestTemplate");
  loadFunction(serverSource, context, "dispatchFleetHeader");
  loadFunction(serverSource, context, "dispatchSettings");
  loadFunction(serverSource, context, "dispatchRateLine");
  loadFunction(serverSource, context, "compactDispatchDetails");
  loadFunction(serverSource, context, "formatDispatchOrderText");
  const text = context.formatDispatchOrderText({
    id: 42, fleet: "ntr", pickup: "東港碼頭", destination: "左營高鐵",
    passengers: 2, ride_details: "來源車隊：NTR"
  });
  assert.match(text, /^【NTR車隊】 NTR-000042 /u);
  assert.match(text, / 50\/20\/2\n/); // 派單司機端參數，非客人報價 70/22/3
  const otzText = context.formatDispatchOrderText({
    id: 43, fleet: "otz", pickup: "東港碼頭", destination: "左營高鐵", passengers: 2
  });
  assert.match(otzText, /^【OTZ車隊】 OTZ-000043 /u);
  assert.match(otzText, /60\/20\/2/);
});
