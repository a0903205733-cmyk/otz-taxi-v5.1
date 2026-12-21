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

test("version 5.8.2", () => assert.equal(pkg.version, "5.8.2"));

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

test("screenshot flow: consecutive phrases auto-pause 2h, then gate holds", async () => {
  let settings = {};
  let cleared = 0;
  const context = vm.createContext({
    console, normalizeFleet,
    getLineSourceKey: e => `otz:user:${e.source.userId}`,
    currentFleet: () => "otz",
    loadSettings: async () => settings,
    updateSetting: async (k, v) => { settings = { ...settings, [k]: v }; },
    createAuditLog: async () => {},
    clearPendingRideFormState: () => { cleared += 1; },
    nonLocationPhraseStreaks: new Map(),
    cachedSettings: {}
  });
  vm.runInContext('const HUMAN_ONLY_CUSTOMERS_SETTING="human_only_customers";' +
    'const BOT_PAUSED_CUSTOMERS_SETTING="bot_paused_customers";' +
    'let cachedSettings={};', context);
  loadFunctions(context, ["normalizeHumanOnlyEntry", "humanOnlyCustomerKey",
    "botPausedUntil", "botPausedReason", "toggleBotPausedList", "noteNonLocationPhrase"]);
  const event = { source: { type: "user", userId: "Uwang" } };
  // 截圖：上車通知（第1則，不暫停、不報錯）→ 好的（第2則，自動暫停）
  const first = await context.noteNonLocationPhrase(event, "notice");
  assert.equal(first.paused, false);
  const second = await context.noteNonLocationPhrase(event, "ack");
  assert.equal(second.paused, true);
  assert.equal(cleared, 1);
  // 之後「有嗎」由 bot_paused 閘門擋下（只紀錄不回復）
  assert.ok(context.botPausedUntil(settings, "otz", "Uwang"));
  assert.equal(context.botPausedReason(settings, "otz", "Uwang"), "auto-human-takeover");
  // 約 2 小時
  const remainMs = Date.parse(second.until) - Date.now();
  assert.ok(remainMs > 1.9 * 3600e3 && remainMs <= 2 * 3600e3);
  // handleText 攔截在地點解析前；進度詢問靜默不回尋車中（v5.8.2）
  assert.match(serverSource, /classifyNonLocationPhrase\(incomingText\)/u);
  assert.doesNotMatch(serverSource, /還在幫您尋車中/u);
  assert.match(adminHtml, /自動偵測真人接手/u);
});
