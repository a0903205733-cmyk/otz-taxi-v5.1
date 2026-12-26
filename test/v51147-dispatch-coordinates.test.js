import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fleetBrand, fleetFareSettings, fleetDispatchSettings } from "../src/fleets.js";
import { validateCoordinates } from "../src/locations.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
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
    formatTaipeiScheduleLabel: () => "12月26日（週六）04:30",
    orderNo: o => `${String(o.fleet || "otz").toUpperCase()}-${String(o.id).padStart(6, "0")}`,
    fleetBrand,
    currentFareSettings: (s, f) => fleetFareSettings(s || {}, f, {}),
    fleetDispatchSettings: (s, f) => fleetDispatchSettings(s || {}, f, {})
  });
  for (const n of ["sanitizeDispatchField", "sanitizeRideDetailsForDispatch",
    "compactDispatchDetails", "dispatchFleetHeader", "dispatchRateLine",
    "dispatchSettings", "dispatchPickupText", "formatDispatchOrderText",
    "formatDispatchGroupOrderText"]) load(context, n);
  return context;
}

test("v5.11.47 version + LINE 定位來源標記", () => {
  assert.equal(pkg.version, "5.11.61");
  assert.equal(serverSource.split("上車地點由 LINE 定位提供").length - 1 >= 3, true);
});

test("目前位置/LINE定位派單上車行附經緯度（一般+專用群）", () => {
  const context = makeContext();
  const guest = { id: 384, fleet: "otz", pickup: "屏東縣東港鎮中山路1號",
    destination: "左營高鐵", ride_time: "即時叫車", passengers: 1,
    pickup_latitude: 22.464, pickup_longitude: 120.45,
    ride_details: "來源：客人網頁\n上車方式：使用目前位置\n乘車人數：大人 1、小孩 0" };
  const text = context.formatDispatchOrderText(guest);
  assert.ok(text.includes("上車:屏東縣東港鎮中山路1號（22.464000, 120.450000）"), text);
  assert.ok(!text.includes("使用目前位置"), text);
  const dedicated = context.formatDispatchGroupOrderText(guest, GROUP, "");
  assert.ok(dedicated.includes("上車:屏東縣東港鎮中山路1號（22.464000, 120.450000）"), dedicated);

  const line = { ...guest, id: 385, ride_details: "上車地點由 LINE 定位提供" };
  const lineText = context.formatDispatchOrderText(line);
  assert.ok(lineText.includes("上車:屏東縣東港鎮中山路1號（22.464000, 120.450000）"), lineText);
  assert.ok(!lineText.includes("LINE 定位提供"), lineText);
});

test("一般地址單不加座標；無座標不亂加", () => {
  const context = makeContext();
  const normal = { id: 386, fleet: "otz", pickup: "東港碼頭",
    destination: "左營高鐵", ride_time: "即時叫車", passengers: 1,
    pickup_latitude: 22.464, pickup_longitude: 120.45, ride_details: "" };
  assert.ok(context.formatDispatchOrderText(normal).includes("上車:東港碼頭\n"));
  const noCoords = { ...normal, pickup_latitude: null, pickup_longitude: null,
    ride_details: "上車方式：使用目前位置" };
  assert.ok(context.formatDispatchOrderText(noCoords).includes("上車:東港碼頭\n"));
});

test("反查不到地址：座標當上車點不擋單，派單只顯示一次", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true,
    json: async () => ({ status: "ZERO_RESULTS", results: [] }) });
  try {
    const v = await validateCoordinates(22.471, 120.451, "key", "目前位置");
    assert.equal(v.query, "22.471000, 120.451000");
    assert.deepEqual(v.location, { latitude: 22.471, longitude: 120.451 });
  } finally { globalThis.fetch = orig; }

  globalThis.fetch = async () => { throw new Error("network down"); };
  try {
    const v = await validateCoordinates(22.472, 120.452, "key", "");
    assert.equal(v.query, "22.472000, 120.452000");
  } finally { globalThis.fetch = orig; }

  const noKey = await validateCoordinates(22.473, 120.453, "", "我的位置");
  assert.equal(noKey.query, "22.473000, 120.453000");

  const context = makeContext();
  const order = { id: 387, fleet: "otz", pickup: "22.471000,120.451000",
    destination: "尚未提供", ride_time: "即時叫車", passengers: 1,
    pickup_latitude: 22.471, pickup_longitude: 120.451,
    ride_details: "上車方式：使用目前位置" };
  const text = context.formatDispatchOrderText(order);
  assert.ok(text.includes("上車:22.471000, 120.451000\n"), text);
  assert.ok(!text.includes("（22.471000"), text);
});
