import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGuestRideInput, buildGuestRideDetails,
  GUEST_SERVICE_TYPES, GUEST_ERRAND_FEE } from "../src/guest.js";

const base = { pickup: "東港鎮中山路1號", destination: "潮州鎮延平路2號",
  phone: "0912345678" };

test("跑腿服務 +100，拼車共乘移除", () => {
  assert.equal(GUEST_ERRAND_FEE, 100);
  assert.equal(GUEST_SERVICE_TYPES.errand, "跑腿");
  assert.equal(GUEST_SERVICE_TYPES.carpool, undefined);
  const ok = normalizeGuestRideInput({ ...base, service_type: "errand" });
  assert.equal(ok.value.service_fee, 100);
  assert.match(buildGuestRideDetails(ok.value, "x"), /跑腿費用：\+100 元/);
  const bad = normalizeGuestRideInput({ ...base, service_type: "carpool" });
  assert.match(bad.error, /服務類型不正確/);
  const ride = normalizeGuestRideInput({ ...base, service_type: "ride" });
  assert.equal(ride.value.service_fee, 0);
});

test("會員區塊只在會員中心、首頁叫車表單", () => {
  const html = fs.readFileSync("public/guest/index.html", "utf8");
  assert.match(html, /id="accountCard" hidden/);
  assert.match(html, /data-service="errand">跑腿/);
  assert.doesNotMatch(html, /拼車共乘|carpool/);
  assert.match(html, /showView\("member"\)/);
  const server = fs.readFileSync("src/server.js", "utf8");
  assert.match(server, /label: "跑腿費用", amount: 100/);
  assert.match(server, /5\.11\.38/);
});
