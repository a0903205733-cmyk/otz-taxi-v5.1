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
test("mode active clears only manual-chat handoff mute (v5.11.46)", () => {
  // v5.11.2 原行為（active 無條件清靜音）會把 AI/規則轉真人靜音
  // 一併清掉造成插話，v5.11.46 改為只清 standby/手動聊天來源。
  assert.match(src, /event\.mode === "active"[\s\S]{0,700}line-standby-mode[\s\S]{0,200}stopHumanHandoff\(sourceKey\)/u);
});
