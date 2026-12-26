import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { classifyNonLocationPhrase } from "../src/parser.js";
import { normalizeFleet } from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const [A-Z_]+ =/m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

test("version 5.8.4", () => assert.equal(pkg.version, "5.11.60"));

test("non-location phrases classified; real locations not", () => {
  assert.equal(classifyNonLocationPhrase("上車通知").kind, "notice");
  assert.equal(classifyNonLocationPhrase("有嗎").kind, "progress");
  assert.equal(classifyNonLocationPhrase("有車嗎").kind, "progress");
  assert.equal(classifyNonLocationPhrase("好的").kind, "ack");
  assert.equal(classifyNonLocationPhrase("稍等").kind, "dispatch");
  assert.equal(classifyNonLocationPhrase("派車了嗎").kind, "progress");
  for (const loc of ["東港", "左營高鐵站", "屏東縣竹田鄉西勢村龍門路26-1號", "東港到左營高鐵", "通知路", "有間餐廳"]) {
    assert.equal(classifyNonLocationPhrase(loc), null, loc);
  }
});

test("v5.8.3: consecutive phrases no longer auto-pause; legacy auto entry ignored, manual pause holds", async () => {
  const future = new Date(Date.now() + 2 * 3600e3).toISOString();
  // 舊版殘留的 auto-human-takeover 暫停不生效（客人立即恢復）
  let settings = { bot_paused_customers: [
    { key: "otz:Uwang", until: future, reason: "auto-human-takeover" }] };
  const context = vm.createContext({ console, normalizeFleet });
  vm.runInContext('const HUMAN_ONLY_CUSTOMERS_SETTING="human_only_customers";' +
    'const BOT_PAUSED_CUSTOMERS_SETTING="bot_paused_customers";', context);
  loadFunctions(context, ["normalizeHumanOnlyEntry", "humanOnlyCustomerKey",
    "botPausedUntil", "botPausedReason", "toggleBotPausedList"]);
  assert.equal(context.botPausedUntil(settings, "otz", "Uwang"), null);
  assert.equal(context.botPausedReason(settings, "otz", "Uwang"), null);
  // 自動暫停機制已移除：無 noteNonLocationPhrase / streak / audit
  assert.doesNotMatch(serverSource, /noteNonLocationPhrase|nonLocationPhraseStreaks|bot_pause_auto/u);
  // 後台手動暫停仍有效，且寫入時清掉舊 auto 殘留
  const next = context.toggleBotPausedList(settings.bot_paused_customers,
    "otz", "Uwang", future, Date.now(), "manual");
  settings = { bot_paused_customers: next };
  assert.equal(next.length, 1);
  assert.equal(context.botPausedUntil(settings, "otz", "Uwang"), future);
  assert.equal(context.botPausedReason(settings, "otz", "Uwang"), "manual");
  // handleText 仍攔截非地點短語單則靜默；進度詢問不回尋車中
  assert.match(serverSource, /classifyNonLocationPhrase\(incomingText\)/u);
  assert.doesNotMatch(serverSource, /還在幫您尋車中/u);
  assert.doesNotMatch(adminHtml, /自動偵測真人接手/u);
  assert.match(adminHtml, /暫停機器人2小時/u); // 後台手動暫停保留
});
