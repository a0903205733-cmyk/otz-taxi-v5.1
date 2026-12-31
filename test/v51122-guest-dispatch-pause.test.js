import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { parseGuestConfig, normalizeGuestConfigInput } from "../src/guest.js";

const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.64 version", () => assert.equal(pkg.version, "5.11.75"));

test("guest dispatch to group reopened, defaults on", () => {
  assert.equal(parseGuestConfig({}, {}).dispatch_to_group, true);
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true } }, {}).dispatch_to_group, true);
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: true } }, {}).dispatch_to_group, true);
  // 強制暫停留下的舊 false（無 admin_set 標記）不算手動關閉，照樣重開
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: false } }, {}).dispatch_to_group, true);
  // 重開後後台手動關閉（帶標記）才真的關
  assert.equal(parseGuestConfig({ guest_web_v590: { enabled: true, dispatch_to_group: false, dispatch_to_group_admin_set: true } }, {}).dispatch_to_group, false);
});

test("normalize guest config keeps toggle, rejects non-boolean", () => {
  assert.equal(normalizeGuestConfigInput({ enabled: true }).value.dispatch_to_group, true);
  assert.equal(normalizeGuestConfigInput({ enabled: true, dispatch_to_group: true }).value.dispatch_to_group, true);
  const off = normalizeGuestConfigInput({ enabled: true, dispatch_to_group: false }).value;
  assert.equal(off.dispatch_to_group, false);
  assert.equal(off.dispatch_to_group_admin_set, true);
  assert.ok(normalizeGuestConfigInput({ enabled: true, dispatch_to_group: "yes" }).error);
});

test("guest order gates group dispatch on config, LINE chat dispatch untouched", () => {
  assert.ok(server.includes("const guestDispatchToGroup = config.dispatch_to_group === true ||")); // v5.11.69 測試單例外只派測試群組
  assert.ok(server.includes("group_dispatched: guestDispatchToGroup"));
  assert.ok(server.includes("dispatch_paused: !guestDispatchToGroup"));
  assert.ok(server.includes("Confirmed order dispatch group push failed"));
  assert.ok(server.includes("extras?.guest?.group_dispatched !== false"));
});

test("admin toggle present, enabled and saved", () => {
  assert.ok(admin.includes('id="sGuestDispatchGroup" type="checkbox">'));
  assert.ok(admin.includes("dispatch_to_group:sGuestDispatchGroup.checked"));
  assert.ok(admin.includes("sGuestDispatchGroup.checked=!(guest.dispatch_to_group_admin_set===true"));
});
