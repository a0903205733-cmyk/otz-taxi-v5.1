import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGuestRideInput } from "../src/guest.js";

const base = { fleet: "otz", service_type: "ride", phone: "0900000000",
  adults: 1, children: 0, destination: "",
  pickup_location: { latitude: 22.464, longitude: 120.45 } };

test("有座標、上車文字空白也接受", () => {
  const r = normalizeGuestRideInput({ ...base, pickup: "",
    pickup_county: "屏東縣", pickup_district: "東港鎮" });
  assert.equal(r.error, undefined);
  assert.equal(r.value.pickup, "目前位置");
  assert.deepEqual(r.value.pickup_location, { latitude: 22.464, longitude: 120.45 });
});

test("有座標＋縣市殘值不拼假地址", () => {
  const r = normalizeGuestRideInput({ ...base, pickup: "目前位置",
    pickup_county: "屏東縣", pickup_district: "" });
  assert.equal(r.value.pickup, "目前位置");
});

test("無座標仍要求上車地點、座標超範圍拒絕", () => {
  assert.ok(normalizeGuestRideInput({ ...base, pickup: "",
    pickup_location: null }).error);
  assert.ok(normalizeGuestRideInput({ ...base, pickup: "目前位置",
    pickup_location: { latitude: 35, longitude: 139 } }).error);
});

test("前端兩段式定位＋強制回填＋座標為準", () => {
  const guest = fs.readFileSync(
    new URL("../public/guest/index.html", import.meta.url), "utf8");
  assert.match(guest, /enableHighAccuracy: false, timeout: 15000, maximumAge: 300000/);
  assert.match(guest, /\$\("pickup"\)\.value = "目前位置";/);
  assert.match(guest, /pickup: pickupLocation \? "目前位置"/);
  assert.match(guest, /定位權限被拒絕/);
  assert.ok(!guest.includes('if (!$("pickup").value.trim()) $("pickup").value'));
});
