import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  parseGuestConfig,
  normalizeGuestConfigInput,
  normalizeGuestRideInput,
  normalizeIdempotencyKey,
  guestRequestHash,
  guestTokenHash,
  isGuestAccessToken,
  createGuestRateLimiter,
  parseGuestOrdersState,
  pruneGuestOrdersState,
  isGuestOrder,
  orderSourceLabel,
  guestOrderPhase,
  guestCanCancel,
  guestCancellationFee,
  buildGuestRideDetails
} from "../src/guest.js";

const pkg = JSON.parse(fs.readFileSync(
  new URL("../package.json", import.meta.url), "utf8"));
const server = fs.readFileSync(
  new URL("../src/server.js", import.meta.url), "utf8");
const guestPage = fs.readFileSync(
  new URL("../public/guest/index.html", import.meta.url), "utf8");
const adminPage = fs.readFileSync(
  new URL("../public/admin/index.html", import.meta.url), "utf8");

test("version 5.9.1", () => assert.equal(pkg.version, "5.11.61"));

test("guest entry defaults closed, admin switch opens", () => {
  assert.equal(parseGuestConfig({}, {}).enabled, false);
  assert.equal(parseGuestConfig(
    { guest_web_v590: { enabled: true } }, {}).enabled, true);
  assert.equal(parseGuestConfig({}, { GUEST_WEB_ENABLED: "1" }).enabled, true);
  assert.equal(normalizeGuestConfigInput(
    { enabled: true, contact_url: "javascript:alert(1)" }).error,
    "客服連結須為 https 網址");
  assert.deepEqual(normalizeGuestConfigInput(
    { enabled: false, contact_url: "https://example.com/help" }).value,
    { enabled: false, dispatch_to_group: true, dispatch_to_group_admin_set: true, contact_url: "https://example.com/help", contact_urls: {} });
});

test("guest ride input validation", () => {
  const now = new Date("2026-12-22T04:00:00.000Z");
  const ok = normalizeGuestRideInput({
    fleet: "syd", pickup: "東港碼頭", destination: "左營高鐵站",
    passengers: 6, luggage: 4, vehicle_type: "seven_seater",
    phone: "0912-345-678", mode: "reservation",
    scheduled_at: "2026-12-23T00:00:00.000Z"
  }, now);
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.fleet, "syd");
  assert.equal(ok.value.phone, "0912345678");
  assert.equal(normalizeGuestRideInput({
    fleet: "xxx", pickup: "東港", destination: "潮州", phone: "0912345678"
  }, now).error, "叫車連結不正確，請聯絡客服取得正確連結");
  assert.equal(normalizeGuestRideInput({
    fleet: "otz", pickup: "東港", destination: "東港", phone: "0912345678"
  }, now).error, "上車與下車地點不可相同");
  assert.equal(normalizeGuestRideInput({
    fleet: "otz", pickup: "東港", destination: "潮州",
    passengers: 8, phone: "0912345678"
  }, now).code, "GUEST_HUMAN_REQUIRED");
  assert.equal(normalizeGuestRideInput({
    fleet: "otz", pickup: "東港", destination: "潮州", phone: "123"
  }, now).error, "請輸入正確聯絡電話（司機聯絡用）");
  assert.equal(normalizeGuestRideInput({
    fleet: "otz", pickup: "東港", destination: "潮州",
    phone: "0912345678", mode: "reservation",
    scheduled_at: "2026-12-21T00:00:00.000Z"
  }, now).error, "預約時間已過去，請重新選擇");
});

test("idempotency and token helpers", () => {
  assert.equal(normalizeIdempotencyKey("abc123"), "");
  assert.equal(normalizeIdempotencyKey("a".repeat(32)), "a".repeat(32));
  assert.equal(isGuestAccessToken("a".repeat(43)), true);
  assert.equal(isGuestAccessToken("123"), false);
  assert.notEqual(guestTokenHash("token-a"), guestTokenHash("token-b"));
  assert.equal(
    guestRequestHash({ fleet: "otz", pickup: "東港" }),
    guestRequestHash({ fleet: "otz", pickup: "東港" }));
});

test("guest rate limiter", () => {
  const limiter = createGuestRateLimiter();
  assert.equal(limiter.check("ip", 2, 60000, 1000).ok, true);
  assert.equal(limiter.check("ip", 2, 60000, 2000).ok, true);
  const blocked = limiter.check("ip", 2, 60000, 3000);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retry_after_seconds > 0);
  assert.equal(limiter.check("ip", 2, 60000, 62000).ok, true);
});

test("guest orders state prune", () => {
  const now = Date.parse("2026-12-22T00:00:00.000Z");
  const state = pruneGuestOrdersState(parseGuestOrdersState({
    guest_orders_v590: {
      by_token_hash: {
        fresh: { order_id: 1, created_at: "2026-12-21T00:00:00.000Z" },
        stale: { order_id: 2, created_at: "2026-10-01T00:00:00.000Z" }
      },
      by_idempotency: {}
    }
  }), now);
  assert.deepEqual(Object.keys(state.by_token_hash), ["fresh"]);
});

test("guest source and phase mapping", () => {
  const guest = { status: "pending", ride_details: "來源：客人網頁" };
  assert.equal(isGuestOrder(guest), true);
  assert.equal(orderSourceLabel(guest), "客人網頁");
  assert.equal(orderSourceLabel({ customer_line_id: "U123" }), "LINE 客服");
  assert.equal(guestOrderPhase(guest, {}), "searching");
  assert.equal(guestOrderPhase(
    { status: "accepted" }, {}), "accepted");
  // LINE 群組接單標 completed，客人端還原已接單/已抵達，不誤報完成。
  assert.equal(guestOrderPhase(
    { status: "completed", completed_at: "2026-12-22T00:00:00Z" },
    { guest_claim: { source: "line_group" } }), "accepted");
  assert.equal(guestOrderPhase(
    { status: "completed", completed_at: "2026-12-22T00:00:00Z" },
    { guest_claim: { source: "line_group" },
      arrived_at: "2026-12-22T00:10:00Z" }), "arrived");
  assert.equal(guestOrderPhase(
    { status: "completed", completed_at: "2026-12-22T01:00:00Z" },
    { guest_claim: { source: "driver_app" },
      boarded_at: "2026-12-22T00:20:00Z",
      finished_at: "2026-12-22T01:00:00Z" }), "completed");
  assert.equal(guestCanCancel({ status: "pending" }, {}), true);
  assert.equal(guestCanCancel(
    { status: "accepted" }, { arrived_at: "2026-12-22T00:10:00Z" }), false);
});

test("guest cancellation fee recorded only", () => {
  const now = Date.parse("2026-12-22T04:00:00.000Z");
  const order = {
    is_reservation: true,
    scheduled_at: "2026-12-22T04:10:00.000Z"
  };
  assert.equal(guestCancellationFee(order,
    { cancellation_fee: 200, reservation_cancel_notice_minutes: 20 }, now), 200);
  assert.equal(guestCancellationFee(order,
    { cancellation_fee: 0, reservation_cancel_notice_minutes: 0 }, now), 0);
  assert.equal(guestCancellationFee(
    { is_reservation: false }, { cancellation_fee: 200 }, now), 0);
});

test("guest ride details carry source, not phone", () => {
  const details = buildGuestRideDetails({
    name: "陳先生", luggage: 2, needs: "輪椅", note: "門口等",
    phone: "0912345678"
  }, "abcdef0123456789abcdef0123456789");
  assert.match(details, /來源：客人網頁/);
  assert.match(details, /特殊需求：輪椅/);
  assert.doesNotMatch(details, /0912345678/);
});

test("guest API routes, dispatch and admin switch wired", () => {
  for (const route of [
    'app.use("/guest"',
    'app.get("/api/guest/config"',
    'app.post("/api/guest/quote"',
    'app.post("/api/guest/orders"',
    'app.get("/api/guest/orders/status"',
    'app.post("/api/guest/orders/cancel"'
  ]) assert.ok(server.includes(route), route);
  assert.match(server, /pushOrderToDispatchGroup\(order\)/);
  assert.match(server, /ensureDispatchOffer\(order\)/);
  assert.match(server, /recordGuestClaim\(updated, \{\s+source: "driver_app"/);
  assert.match(server, /source: "line_group"/);
  assert.match(server, /GUEST_ORDERS_SETTING/);
  assert.match(server, /source_label: orderSourceLabel/);
  assert.match(adminPage, /sGuestEnabled/);
  assert.match(adminPage, /source_label/);
});

test("guest page covers quote confirm status cancel contact", () => {
  for (const text of [
    "我想叫車", "確認下單", "尋車中", "取消訂單", "聯絡客服",
    "實際應收以司機跳錶與後端結算為準", "不提供即時車輛追蹤",
    "/api/guest/quote", "/api/guest/orders", "/api/guest/orders/status",
    "/api/guest/orders/cancel", "idempotency_key"
  ]) assert.ok(guestPage.includes(text), text);
  assert.doesNotMatch(guestPage, /線上扣款成功|即時追蹤地圖/);
});
