import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGuestRideInput } from "../src/guest.js";
import { validateCoordinates } from "../src/locations.js";

const base = {
  fleet: "otz", service_type: "ride", destination: "左營高鐵",
  destination_county: "高雄市", destination_district: "左營區",
  phone: "0900000000", adults: 1, children: 0,
  pickup_location: { latitude: 22.464, longitude: 120.45 }
};

test("目前位置不拼縣市下拉殘值", () => {
  const r = normalizeGuestRideInput({ ...base, pickup: "目前位置",
    pickup_county: "屏東縣", pickup_district: "東港鎮" });
  assert.equal(r.value.pickup, "目前位置");
  const r2 = normalizeGuestRideInput({ ...base, pickup: "屏東縣目前位置",
    pickup_county: "屏東縣", pickup_district: "" });
  assert.equal(r2.value.pickup, "目前位置");
});

test("泛稱標籤不蓋反查地址（mock fetch）", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    status: "OK",
    results: [{ formatted_address: "928台灣屏东县東港鎮中山路1號", place_id: "x" }]
  }) });
  try {
    const v = await validateCoordinates(22.464, 120.45, "key", "屏東縣目前位置");
    assert.equal(v.query, "屏東縣東港鎮中山路1號");
    assert.ok(!v.query.includes("目前位置"));
    const v2 = await validateCoordinates(22.464, 120.45, "key", "東港碼頭");
    assert.equal(v2.query, "東港碼頭");
  } finally { globalThis.fetch = orig; }
});

test("派單需求不再重複目前位置、前端不送殘值", () => {
  const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.ok(!server.includes('push("目前位置")'));
  const guest = fs.readFileSync(new URL("../public/guest/index.html", import.meta.url), "utf8");
  assert.match(guest, /pickup_county: pickupLocation/);
});
