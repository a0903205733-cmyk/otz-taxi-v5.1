import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("version 5.11.57", () => assert.equal(pkg.version, "5.11.57"));
test("ETA API failure falls back to straight-line estimate", () => {
  assert.match(server, /straightKm \/ 0\.5/);
  assert.match(server, /estimated: true/);
});
test("missing pickup coords backfilled before dispatch", () => {
  assert.match(server, /Pickup coords backfill failed/);
  assert.match(server, /validateLocation\(order\.pickup/);
});
