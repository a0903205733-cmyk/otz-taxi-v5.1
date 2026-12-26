import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { parseGuestConfig, normalizeGuestConfigInput } from "../src/guest.js";

const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.56 version", () => assert.equal(pkg.version, "5.11.56"));

test("force off: any stored dispatch_to_group value parses false", () => {
  for (const v of [true, false, "true", 1, undefined, null]) {
    assert.equal(
      parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: v } }, {})
        .dispatch_to_group, false, `stored=${String(v)}`);
  }
  // settings 存成 JSON 字串（舊 true）也一樣
  assert.equal(parseGuestConfig(
    { guest_web_v590: JSON.stringify({ enabled: true, dispatch_to_group: true }) }, {})
    .dispatch_to_group, false);
});

test("force off: admin save normalizes to false", () => {
  assert.equal(normalizeGuestConfigInput(
    { enabled: true, dispatch_to_group: true }).value.dispatch_to_group, false);
});

test("force off: guest order path hard-coded false, LINE chat untouched", () => {
  assert.ok(server.includes("const guestDispatchToGroup = false;"));
  assert.ok(!server.includes("config.dispatch_to_group === true"));
  assert.ok(server.includes("Confirmed order dispatch group push failed"));
  assert.ok(admin.includes('id="sGuestDispatchGroup" type="checkbox" disabled'));
});
