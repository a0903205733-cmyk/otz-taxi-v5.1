import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fleetBrand, fleetFareSettings, fleetDispatchSettings } from "../src/fleets.js";
import { formatIntakeDispatch } from "../src/group-intake.js";
import { normalizeGuestRideInput, buildGuestRideDetails } from "../src/guest.js";
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const GROUP = "C72bb1066c19a12f1655218370fb7f30a";
function load(context, name) {
  const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
}
function makeContext() {
  const context = vm.createContext({
    normalizeLineText: t => t, formatIntakeDispatch: () => null,
    formatTaipeiScheduleLabel: () => "12月22日（週二）04:30",
    orderNo: o => `${String(o.fleet || "otz").toUpperCase()}-${String(o.id).padStart(6, "0")}`,
    fleetBrand,
    currentFareSettings: (s, f) => fleetFareSettings(s || {}, f, {}),
    fleetDispatchSettings: (s, f) => fleetDispatchSettings(s || {}, f, {})
  });
  for (const n of ["sanitizeDispatchField","sanitizeRideDetailsForDispatch","formatRideRequestTemplate","dispatchFleetHeader","dispatchRateLine","dispatchSettings","compactDispatchDetails","formatDispatchOrderText","formatDispatchGroupOrderText","expandDispatchToGroups"]) load(context, n);
  return context;
}
const guestOrder = { id: 376, fleet: "otz", pickup: "東港鎮海宮", destination: "潮州火車站",
  ride_time: "即時叫車", passengers: 1,
  ride_details: ["來源：客人網頁","聯絡姓名：陳小明","聯絡電話：0912345678",
    "特殊需求：(測試單，電話0912-345-678，姓名：陳小明",
    "備註：(測試單，我叫陳小明 手機 +886912345678","車型需求：1人",
    "客人網頁冪等：abc123"].join("\n") };

test("v5.11.2 派單群組只留一般格式，刪除客人資訊、備註姓名電話遮罩（兩種群組）", () => {
  const context = makeContext();
  for (const text of [context.formatDispatchOrderText(guestOrder),
      context.formatDispatchGroupOrderText(guestOrder, GROUP, "")]) {
    assert.ok(text.startsWith("【OTZ車隊】"), text);
    assert.match(text, /OTZ-000376/);
    assert.match(text, /上車:東港鎮海宮/);
    assert.match(text, /下車:潮州火車站/);
    assert.match(text, /需求:/);
    assert.match(text, /、1人/);
    assert.ok(!text.includes("來源"), text);
    assert.ok(!text.includes("聯絡姓名"), text);
    assert.ok(!text.includes("陳小明"), text);
    assert.ok(!text.includes("0912345678") && !text.includes("0912-345-678")
      && !text.includes("912345678"), text);
    assert.ok(!text.includes("客人網頁冪等"), text);
  }
  // 專用群組保留回金
  assert.match(context.formatDispatchGroupOrderText(guestOrder, GROUP, ""), /\+20回/);
});

test("v5.11.2 不再發第二則擴大派單訊息", async () => {
  const context = makeContext();
  assert.equal(await context.expandDispatchToGroups(guestOrder, {}, "exhausted"), false);
  assert.equal(await context.expandDispatchToGroups(guestOrder, {}, "miss_streak"), false);
  assert.ok(!serverSource.includes("擴大派單（App 司機皆未接）"));
  assert.ok(!serverSource.includes("擴大派單（連續 5 位司機未接）"));
});

test("v5.11.2 接單群組百回格式同樣遮罩客人資訊", () => {
  const text = formatIntakeDispatch({ id: 9, pickup: "東港鎮海宮", destination: "潮州火車站",
    ride_details: "百回+30\n聯絡姓名：陳小明\n備註：電話0912345678" });
  assert.ok(!text.includes("陳小明") && !text.includes("0912345678"), text);
  assert.match(text, /百回\+30/);
});

test("v5.11.2 版號", () => {
  assert.match(serverSource, /version: "5\.11\.39"/);
});

test("v5.11.2 客人頁刪除聯絡姓名欄位，後端不要求不顯示", () => {
  const guestHtml = readFileSync(new URL("../public/guest/index.html", import.meta.url), "utf8");
  assert.ok(!guestHtml.includes("聯絡姓名") && !guestHtml.includes('id="name"'));
  const { value, error } = normalizeGuestRideInput({ pickup: "東港鎮海宮",
    destination: "潮州火車站", phone: "0912345678", name: "陳小明" });
  assert.equal(error, undefined);
  assert.ok(!("name" in value));
  assert.ok(!buildGuestRideDetails({ ...value, name: "陳小明" }, "abc").includes("陳小明"));
});
