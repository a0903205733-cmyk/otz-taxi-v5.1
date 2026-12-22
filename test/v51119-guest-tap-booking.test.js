import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGuestRideInput, buildGuestRideDetails } from "../src/guest.js";

const page = fs.readFileSync(new URL("../public/guest/index.html", import.meta.url), "utf8");
const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const base = { fleet: "otz", pickup: "鎮海路1號", pickup_county: "屏東縣",
  pickup_district: "東港鎮", destination: "左營高鐵站",
  destination_county: "高雄市", destination_district: "左營區",
  phone: "0912345678" };

test("tap booking fields compose into order input", () => {
  const ok = normalizeGuestRideInput({ ...base, service_type: "airport",
    adults: 2, children: 1,
    options: ["no_smoke", "child_seat", "pet", "unknown_x"],
    note: "寵物有裝籠" });
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.pickup, "屏東縣東港鎮鎮海路1號");
  assert.equal(ok.value.destination, "高雄市左營區左營高鐵站");
  assert.equal(ok.value.passengers, 3);
  assert.equal(ok.value.service_label, "機場接送");
  assert.deepEqual(ok.value.option_labels, ["無煙車", "兒童安全座椅", "帶寵物"]);
  const details = buildGuestRideDetails(ok.value, "a".repeat(32));
  assert.match(details, /服務類型：機場接送/);
  assert.match(details, /乘車人數：大人 2、小孩 1/);
  assert.match(details, /勾選需求：無煙車、兒童安全座椅、帶寵物/);
  assert.match(details, /備註：寵物有裝籠/);
});

test("charter goes to human, no direct quote/order", () => {
  const r = normalizeGuestRideInput({ ...base, service_type: "charter" });
  assert.equal(r.code, "GUEST_HUMAN_REQUIRED");
  assert.match(r.error, /真人/);
});

test("reservation chip forces reservation mode", () => {
  const now = new Date("2026-12-23T00:00:00.000Z");
  const r = normalizeGuestRideInput({ ...base, service_type: "reservation",
    mode: "now", scheduled_at: "2026-12-24T00:00:00.000Z" }, now);
  assert.equal(r.value.mode, "reservation");
});

test("current location coords validated", () => {
  const ok = normalizeGuestRideInput({ ...base, pickup: "目前位置",
    pickup_county: "", pickup_district: "",
    pickup_location: { latitude: 22.46, longitude: 120.45 } });
  assert.equal(ok.error, undefined);
  assert.equal(normalizeGuestRideInput({ ...base,
    pickup_location: { latitude: 35, longitude: 139 } }).error,
    "目前位置不在服務範圍，請改填上車地址");
  assert.match(server, /validateCoordinates\(input\.pickup_location\.latitude/);
});

test("guest page tap-first dark UI", () => {
  for (const text of ["要叫什麼？", "預約叫車", "機場接送", "包車", "拼車共乘",
    "使用目前位置叫車", "乘車人數", "大人", "小孩", "無煙車", "不聊天",
    "不要放音樂", "女司機", "寶寶專車", "兒童安全座椅", "長輩搭乘", "孕婦",
    "輪椅", "行動不便需協助", "帶寵物", "大件行李", "其他說明",
    "手機號碼", "預估金額", "確定叫車", "首頁", "行程", "會員中心",
    "pickupCounty", "destinationDistrict", "line_booking_token",
    "歷史訂單", "常用地址"]) assert.ok(page.includes(text), text);
});
