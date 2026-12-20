import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync} from "node:fs";
import vm from "node:vm";
import { fleetBrand, fleetFareSettings, fleetDispatchSettings} from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const GROUP = "C72bb1066c19a12f1655218370fb7f30a";

function load(context, name) {
const start = serverSource.search(new RegExp(`^(?:async)?function ${name}\\(`, "m"));
assert.ok(start >= 0, name);
const rest = serverSource.slice(start + 1);
const next = rest.search(/^(?:async)?function |^app\./m);
vm.runInContext(serverSource.slice(start, next < 0? undefined: start + 1 + next), context);
}

function makeContext() {
const context = vm.createContext({
normalizeLineText: text => text,
formatIntakeDispatch: () => null,
formatTaipeiScheduleLabel: () => "12月21日（週一）04:30",
orderNo: (o, f) => `${String(f || (o && typeof o === "object" ? o.fleet : "") || "otz").toUpperCase()}-${String(o && typeof o === "object" ? o.id : o).padStart(6, "0")}`,
fleetBrand,
currentFareSettings: (settings, fleet) => fleetFareSettings(settings || {}, fleet, {}),
    fleetDispatchSettings: (settings, fleet) => fleetDispatchSettings(settings || {}, fleet, {})
});
for (const name of ["formatRideRequestTemplate", "dispatchFleetHeader", "dispatchRateLine",
"dispatchSettings", "formatDispatchOrderText", "formatDispatchGroupOrderText"]) load(context, name);
return context;
}

const RATES = { otz: "60/20/2", syd: "50/20/2", ntr: "50/20/2" };
const BONUS = { otz: "+20回", syd: "+40回", ntr: "+50回" };

test("formal dispatch: first line fleet brand, rate line per fleet (all groups)", () => {
const context = makeContext();
for (const fleet of ["otz", "syd", "ntr"]) {
const order = { id: 372, fleet, pickup: "東港鎮海宮", destination: "潮州火車站", passengers: 1};
const text = context.formatDispatchOrderText(order);
assert.ok(text.startsWith(`【${fleet.toUpperCase()}車隊】\n訂單:${fleet.toUpperCase()}-000372\n`), text);
assert.ok(text.includes(`\n${RATES[fleet]}\n`), text);
const groupText = context.formatDispatchGroupOrderText(order, GROUP, text);
assert.ok(groupText.startsWith(`【${fleet.toUpperCase()}車隊】\n${fleet.toUpperCase()}-000372\n50/20/2\n`), groupText);
    assert.ok(groupText.endsWith(BONUS[fleet]), groupText);
assert.ok(!groupText.includes("測試單"), groupText);
}
});

test("test dispatch: fleet brand + 測試單 label and fleet rate in dedicated group", () => {
const context = makeContext();
for (const fleet of ["otz", "syd", "ntr"]) {
const order = { id: 372, fleet, pickup: "東港鎮海宮", destination: "潮州火車站"};
const groupText = context.formatDispatchGroupOrderText(order, GROUP, "unused", { isTest: true});
assert.ok(groupText.startsWith(`【${fleet.toUpperCase()}車隊】測試單\n${fleet.toUpperCase()}-000372\n50/20/2\n`), groupText);
    assert.ok(groupText.endsWith(BONUS[fleet]), groupText);
const text = context.formatDispatchOrderText(order, { isTest: true});
assert.ok(text.startsWith(`【${fleet.toUpperCase()}車隊】測試單\n`), text);
}
});

test("reservation dispatch keeps fleet header, reservation time and fleet rate", () => {
const context = makeContext();
const text = context.formatDispatchOrderText({
id: 373, fleet: "syd", pickup: "東港碼頭", destination: "左營高鐵",
is_reservation: true, scheduled_at: "2026-12-21T04:30:00+08:00"
});
  assert.ok(text.startsWith("【SYD車隊】\n訂單:SYD-000373\n預約時間:"), text);
assert.ok(text.includes("50/20/2\n上車地點:東港碼頭"), text);
});
