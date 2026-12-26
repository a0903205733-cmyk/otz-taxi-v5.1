import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { parseGuestConfig, normalizeGuestConfigInput } from "../src/guest.js";

const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.25 version", () => assert.equal(pkg.version, "5.11.50"));

test("guest dispatch to group defaults paused", () => {
  assert.equal(parseGuestConfig({}, {}).dispatch_to_group, false);
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true } }, {}).dispatch_to_group, false);
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: true } }, {}).dispatch_to_group, true);
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: false } }, {}).dispatch_to_group, false);
});

test("normalize guest config keeps toggle, rejects non-boolean", () => {
  assert.equal(normalizeGuestConfigInput({ enabled: true }).value.dispatch_to_group, false);
  assert.equal(normalizeGuestConfigInput({ enabled: true, dispatch_to_group: true }).value.dispatch_to_group, true);
  assert.ok(normalizeGuestConfigInput({ enabled: true, dispatch_to_group: "yes" }).error);
});

test("guest order gates group dispatch, LINE chat dispatch untouched", () => {
  assert.ok(server.includes("const guestDispatchToGroup = config.dispatch_to_group === true;"));
  assert.ok(server.includes("group_dispatched: guestDispatchToGroup"));
  assert.ok(server.includes("dispatch_paused: !guestDispatchToGroup"));
  // LINE 聊天確認訂單仍直接派群組（4876 附近 confirmed order）
  assert.ok(server.includes("Confirmed order dispatch group push failed"));
  // 取消未派群組訂單不通知群組
  assert.ok(server.includes("extras?.guest?.group_dispatched !== false"));
});

test("admin toggle present and saved", () => {
  assert.ok(admin.includes('id="sGuestDispatchGroup"'));
  assert.ok(admin.includes("dispatch_to_group:sGuestDispatchGroup.checked"));
  assert.ok(admin.includes("sGuestDispatchGroup.checked=guest.dispatch_to_group===true"));
});
