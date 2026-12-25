import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.8.4", () => assert.equal(pkg.version, "5.11.45"));

test("auto 2h pause on consecutive signs removed", () => {
  assert.doesNotMatch(serverSource, /noteNonLocationPhrase|resetNonLocationPhraseStreak|nonLocationPhraseStreaks/u);
  assert.doesNotMatch(serverSource, /customer\.bot_pause_auto/u);
  // auto-human-takeover 只剩「舊殘留不生效」的過濾，不再寫入
  assert.doesNotMatch(serverSource, /toggleBotPausedList\([^)]*"auto-human-takeover"/su);
  assert.match(serverSource, /entry\?\.reason === "auto-human-takeover"\) continue/u);
});

test("standby/manual/handoff/accepted silence retained", () => {
  assert.match(serverSource, /event\.mode === "standby"/u);
  assert.match(serverSource, /syncManualChatFlag/u);
  assert.match(serverSource, /isCustomerFullySilenced/u);
  assert.match(serverSource, /hasAcceptedOrderForCustomer/u);
  assert.match(serverSource, /startHumanHandoff/u);
});

test("admin manual pause retained, auto label gone", () => {
  assert.match(adminHtml, /暫停機器人2小時/u);
  assert.match(adminHtml, /恢復機器人/u);
  assert.doesNotMatch(adminHtml, /自動偵測真人接手/u);
  assert.match(serverSource, /bot-pause/u); // 後台手動暫停 API 保留
});

test("non-location phrases still single-message silent in handleText", () => {
  const handleText = serverSource.slice(serverSource.indexOf("async function handleText"));
  assert.match(handleText, /classifyNonLocationPhrase\(incomingText\)/u);
  assert.match(handleText, /phrase\?\.kind === "ride-info" && !inFormState/u);
});
