import test from "node:test";
import assert from "node:assert/strict";
import {
  createBookingLinkToken, verifyBookingLinkToken, bookingPageUrl
} from "../src/line-booking-link.js";

const env = { BOOKING_LINK_SECRET: "test-secret" };

test("booking token roundtrip binds fleet and user", () => {
  const token = createBookingLinkToken({
    fleet: "syd", lineUserId: "U123", now: 1000, env });
  const verified = verifyBookingLinkToken(token, { now: 2000, env });
  assert.equal(verified.fleet, "syd");
  assert.equal(verified.lineUserId, "U123");
});

test("tampered or expired token rejected", () => {
  const token = createBookingLinkToken({
    fleet: "otz", lineUserId: "U123", now: 1000, ttlMs: 100, env });
  assert.equal(verifyBookingLinkToken(token, { now: 2000, env }), null);
  const fresh = createBookingLinkToken({
    fleet: "otz", lineUserId: "U123", now: 1000, env });
  const [payload] = fresh.split(".");
  const forged = Buffer.from(JSON.stringify(
    { f: "otz", u: "U999", exp: 9999999999 })).toString("base64url");
  assert.equal(verifyBookingLinkToken(
    `${forged}.${fresh.split(".")[1]}`, { now: 2000, env }), null);
  assert.ok(payload);
});

test("booking page url carries fleet and token", () => {
  const url = bookingPageUrl({ fleet: "ntr", token: "abc.def", env: {} });
  assert.match(url, /\/guest\/\?fleet=ntr&lt=abc\.def$/u);
  const otz = bookingPageUrl({ fleet: "otz", token: "abc.def", env: {} });
  assert.match(otz, /\/guest\/\?lt=abc\.def$/u);
});
