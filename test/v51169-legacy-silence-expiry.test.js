import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.11.69：靜音超過 5 分鐘還是沒機器人根因——2026-12-30 07:00
// 舊版觸發轉真人寫入到期 08:00（60 分鐘），07:11 部署 v5.11.68
// 只改新靜音，舊到期不變，07:14/07:24/07:33 傳訊全被擋。
// 修復：parseMutedLineSources 把舊 60 分鐘到期換算為起始+5 分鐘；
// 手動聊天旗標有效期同步 5 分鐘、無時間戳視為過期。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = server.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = server.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(server.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

test("v5.11.69 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.70");
});

test("legacy 60min expiry converts to start+5min; user case recovers", () => {
  const context = vm.createContext({
    console, Date, HUMAN_HANDOFF_AUTO_RESUME_MS: 5 * 60 * 1000
  });
  loadFunction(context, "parseMutedLineSources");
  const parse = context.parseMutedLineSources;
  // 使用者實例：07:00 觸發、舊到期 08:00，07:33 檢查 -> 已恢復
  const t0700 = Date.parse("2026-12-30T07:00:06+08:00");
  const legacy = [{ key: "otz:user:u69", until: new Date(t0700 + 60 * 60 * 1000).toISOString() }];
  assert.equal(parse(legacy, t0700 + 33 * 60 * 1000).size, 0);
  // 觸發後 3 分鐘檢查：仍靜音，剩餘縮短為約 2 分鐘（不是 57 分鐘）
  const map = parse(legacy, t0700 + 3 * 60 * 1000);
  assert.equal(map.get("otz:user:u69"), t0700 + 5 * 60 * 1000);
  // 舊版滑動延長後閒置 10 分鐘（until=now+50min）-> 已恢復
  const now = Date.now();
  assert.equal(parse([{ key: "k", until: new Date(now + 50 * 60 * 1000).toISOString() }], now).size, 0);
});

test("new 5min expiry untouched; normal customer not muted", () => {
  const context = vm.createContext({
    console, Date, HUMAN_HANDOFF_AUTO_RESUME_MS: 5 * 60 * 1000
  });
  loadFunction(context, "parseMutedLineSources");
  const now = Date.now();
  const map = context.parseMutedLineSources([
    { key: "otz:user:fresh", until: new Date(now + 4 * 60 * 1000).toISOString() },
    { key: "otz:user:expired", until: new Date(now - 1000).toISOString() },
    "otz:user:legacy-no-expiry"
  ], now);
  assert.equal(map.size, 1);
  assert.equal(map.get("otz:user:fresh"), now + 4 * 60 * 1000);
});

test("manual flag: 5min window, no timestamp expires, false never silences", () => {
  assert.match(server, /const MANUAL_CHAT_ACTIVE_MS = 5 \* 60 \* 1000;/u);
  const context = vm.createContext({
    console, Date, MANUAL_CHAT_ACTIVE_MS: 5 * 60 * 1000
  });
  loadFunction(context, "isManualChatActive");
  const now = Date.parse("2026-12-30T07:33:00+08:00");
  assert.equal(context.isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-30T07:30:00+08:00" }, now), true);
  assert.equal(context.isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-30T07:00:00+08:00" }, now), false);
  assert.equal(context.isManualChatActive({ is_manual_chat: true }, now), false);
  assert.equal(context.isManualChatActive(
    { is_manual_chat: false, manual_chat_updated_at: "2026-12-30T07:32:00+08:00" }, now), false);
});
