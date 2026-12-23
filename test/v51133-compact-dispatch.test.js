import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fleetBrand, fleetFareSettings, fleetDispatchSettings } from "../src/fleets.js";
import { formatIntakeDispatch } from "../src/group-intake.js";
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
  for (const n of ["sanitizeDispatchField","sanitizeRideDetailsForDispatch","compactDispatchDetails","formatRideRequestTemplate","dispatchFleetHeader","dispatchRateLine","dispatchSettings","formatDispatchOrderText","formatDispatchGroupOrderText"]) load(context, n);
  return context;
}
test("v5.11.38 compact dispatch: header merged, needs one line, no redundant labels", () => {
  const context = makeContext();
  const order = { id: 381, fleet: "otz", pickup: "桃園市八德區介壽路二段1265號",
    destination: "屏東縣東港鎮共和街12-2號", ride_time: "即時叫車", passengers: 1,
    ride_details: ["來源：客人網頁", "服務類型：叫車", "乘車人數：大人 1、小孩 0",
      "勾選需求：無煙車、女司機、帶寵物、大件行李", "行李：1 件", "備註：測試單"].join("\n") };
  const text = context.formatDispatchOrderText(order);
  assert.equal(text, [
    "【OTZ車隊】 OTZ-000381 即時叫車 60/20/2",
    "上車:桃園市八德區介壽路二段1265號",
    "下車:屏東縣東港鎮共和街12-2號",
    "需求:1人、無煙車、女司機、帶寵物、大件行李、行李1件、測試單"
  ].join("\n"), text);
  for (const label of ["服務類型", "乘車人數", "勾選需求", "備註：", "上車地點", "下車地點", "訂單:"])
    assert.ok(!text.includes(label), `${label} in ${text}`);
});

test("compact dispatch: errand/airport/children kept, empty needs omitted, dedicated group", () => {
  const context = makeContext();
  const errand = { id: 382, fleet: "otz", pickup: "東港碼頭", destination: "尚未提供",
    ride_time: "即時叫車", passengers: 2,
    ride_details: "服務類型：跑腿\n跑腿費用：+100 元\n車資：待提供下車地點後試算\n乘車人數：大人 2、小孩 1" };
  const text = context.formatDispatchOrderText(errand);
  assert.ok(text.includes("需求:跑腿+100、車資待試算、2大1小"), text);
  assert.ok(!text.includes("需求:跑腿、"), text);

  const bare = { id: 383, fleet: "syd", pickup: "東港", destination: "左營高鐵",
    ride_time: "即時叫車", passengers: null, ride_details: "服務類型：叫車" };
  const bareText = context.formatDispatchOrderText(bare);
  assert.ok(!bareText.includes("需求:"), bareText);
  assert.equal(bareText.split("\n").length, 3, bareText);

  const dedicated = context.formatDispatchGroupOrderText(
    { ...errand, ride_details: "勾選需求：無煙車" }, GROUP, "");
  assert.ok(dedicated.startsWith("【OTZ車隊】 OTZ-000382 即時叫車 50/20/2 +20回\n"), dedicated);
  assert.ok(dedicated.includes("需求:無煙車、2人"), dedicated);
});

test("compact intake dispatch keeps 百回+30 last", () => {
  const text = formatIntakeDispatch({ id: 7, pickup: "屏東 花漾年華小吃部",
    destination: "", ride_details: "百回+30\n女司機" });
  assert.equal(text, "01-00007 60/20/2\n上車:屏東 花漾年華小吃部\n需求:女司機\n百回+30", text);
});
