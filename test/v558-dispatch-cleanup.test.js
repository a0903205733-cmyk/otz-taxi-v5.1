import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fleetBrand, fleetFareSettings, fleetDispatchSettings } from "../src/fleets.js";
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const GROUP = "C72bb1066c19a12f1655218370fb7f30a";
function load(context, name) {
  const start = serverSource.search(new RegExp(`^(?:async)?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async)?function |^app\./m);
  vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
}
function makeContext() {
  const context = vm.createContext({
    normalizeLineText: t => t, formatIntakeDispatch: () => null,
    formatTaipeiScheduleLabel: () => "12月21日（週一）04:30",
    orderNo: o => `${String(o.fleet || "otz").toUpperCase()}-${String(o.id).padStart(6, "0")}`,
    fleetBrand,
    currentFareSettings: (s, f) => fleetFareSettings(s || {}, f, {}),
    fleetDispatchSettings: (s, f) => fleetDispatchSettings(s || {}, f, {})
  });
  for (const n of ["sanitizeRideDetailsForDispatch","formatRideRequestTemplate","dispatchFleetHeader","dispatchRateLine","dispatchSettings","compactDispatchDetails","formatDispatchOrderText","formatDispatchGroupOrderText"]) load(context, n);
  return context;
}
test("dispatch has no waiting/cancel policy, source fleet, or redundant pickup note (all fleets, both groups)", () => {
  const context = makeContext();
  for (const fleet of ["otz","syd","ntr"]) {
    const order = { id: 374, fleet, pickup: "東港鎮海宮", destination: "左營高鐵", passengers: 2,
      ride_details: `時間：現在\n特殊要求：測試單\n備註：測試單\n備註：測試單\n備註：上車地點由客人提供\n來源車隊：${fleet.toUpperCase()}` };
    for (const text of [context.formatDispatchOrderText(order), context.formatDispatchGroupOrderText(order, GROUP, "")]) {
      assert.ok(!text.includes("等待/取消規則"), text);
      assert.ok(!text.includes("來源車隊"), text);
      assert.ok(!text.includes("上車地點由客人提供"), text);
      assert.equal(text.split("測試單").length - 1, 1, text);
      assert.ok(text.startsWith(`【${fleet.toUpperCase()}車隊】`), text);
    }
  }
  assert.ok(!serverSource.includes('"上車地點由客人提供"'));
});
