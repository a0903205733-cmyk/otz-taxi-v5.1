import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { parseGuestConfig, normalizeGuestConfigInput } from "../src/guest.js";

const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.64 version", () => assert.equal(pkg.version, "5.11.73"));

test("reopened: legacy stored values parse dispatch on", () => {
  for (const v of [true, false, "true", 1, undefined, null]) {
    assert.equal(
      parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: v } }, {})
        .dispatch_to_group, true, `stored=${String(v)}`);
  }
  assert.equal(parseGuestConfig(
    { guest_web_v590: JSON.stringify({ enabled: true, dispatch_to_group: false }) }, {})
    .dispatch_to_group, true);
  // 只有重開後後台手動關閉（admin_set 標記）才關
  assert.equal(parseGuestConfig(
    { guest_web_v590: { enabled: true, dispatch_to_group: false, dispatch_to_group_admin_set: true } }, {})
    .dispatch_to_group, false);
});

test("reopened: admin save keeps chosen toggle with marker", () => {
  const on = normalizeGuestConfigInput({ enabled: true, dispatch_to_group: true }).value;
  assert.equal(on.dispatch_to_group, true);
  assert.equal(on.dispatch_to_group_admin_set, true);
  const off = normalizeGuestConfigInput({ enabled: true, dispatch_to_group: false }).value;
  assert.equal(off.dispatch_to_group, false);
  assert.equal(off.dispatch_to_group_admin_set, true);
});

test("reopened: guest order path follows config, LINE chat untouched", () => {
  assert.ok(server.includes("const guestDispatchToGroup = config.dispatch_to_group === true ||"));
  assert.ok(!server.includes("const guestDispatchToGroup = false;"));
  assert.ok(server.includes("Confirmed order dispatch group push failed"));
  assert.ok(admin.includes('id="sGuestDispatchGroup" type="checkbox">'));
  assert.ok(!admin.includes('id="sGuestDispatchGroup" type="checkbox" disabled'));
});
