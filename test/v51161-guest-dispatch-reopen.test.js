import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { parseGuestConfig, normalizeGuestConfigInput } from "../src/guest.js";

const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.61 version", () => assert.equal(pkg.version, "5.11.61"));

test("reopen round-trip: admin off then on", () => {
  const off = normalizeGuestConfigInput({ enabled: true, dispatch_to_group: false }).value;
  assert.equal(parseGuestConfig({ guest_web_v590: off }, {}).dispatch_to_group, false);
  const on = normalizeGuestConfigInput({ enabled: true, dispatch_to_group: true }).value;
  assert.equal(parseGuestConfig({ guest_web_v590: on }, {}).dispatch_to_group, true);
});

test("reopen: order summary status follows dispatch flag", () => {
  assert.ok(server.includes("guestDispatchToGroup"));
  assert.ok(server.includes("pushOrderToDispatchGroup(order)"));
});
