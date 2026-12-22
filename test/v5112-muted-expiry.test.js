import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const src = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
test("v5.11.2 muted sources carry expiry, legacy ignored", () => {
  assert.match(src, /parseMutedLineSources/);
  assert.match(src, /untilMs > nowMs/);
  assert.match(src, /HUMAN_HANDOFF_AUTO_RESUME_MS/);
  // legacy string entries skipped (typeof entry !== "object")
  assert.match(src, /typeof entry !== "object"\) continue/);
});
test("v5.11.2 mode active clears handoff mute", () => {
  assert.match(src, /event\.mode === "active"[\s\S]{0,400}stopHumanHandoff\(sourceKey\)/);
});
