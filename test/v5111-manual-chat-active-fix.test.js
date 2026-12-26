import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("version 5.11.2", () => assert.equal(pkg.version, "5.11.57"));

// 2026-12-22 緊急根因：v5.8.2 起每則 mode:"active" 正常訊息都
// syncManualChatFlag(false) 寫入 manual_chat_updated_at=now；舊
// isManualChatActive 對 is_manual_chat=false 仍以「60 分鐘內更新」
// 判定手動聊天中，且每則訊息刷新時間戳 → 三車隊私訊永久靜音
// （NTR/SYD/OTZ 下午 in 有、out 0，截圖只剩 OA 關鍵字自動回應）。
function loadIsManualChatActive() {
  const start = serverSource.indexOf("function isManualChatActive");
  const end = serverSource.indexOf("\n}\n", start) + 3;
  const context = vm.createContext({ MANUAL_CHAT_ACTIVE_MS: 2 * 60 * 60 * 1000 });
  vm.runInContext(serverSource.slice(start, end), context);
  return context.isManualChatActive;
}
test("active-mode sync (false + fresh timestamp) is NOT manual chat", () => {
  const isManualChatActive = loadIsManualChatActive();
  const now = Date.parse("2026-12-22T09:16:38Z");
  // 剛被 mode:"active" 同步清除的正常客人：不可靜音
  assert.equal(isManualChatActive(
    { is_manual_chat: false, manual_chat_updated_at: "2026-12-22T09:16:38Z" }, now), false);
  assert.equal(isManualChatActive(
    { is_manual_chat: false, manual_chat_updated_at: "2026-12-22T08:30:00Z" }, now), false);
  assert.equal(isManualChatActive({ is_manual_chat: false }, now), false);
  // 真手動聊天（standby 同步 true）仍靜音，過期釋放
  assert.equal(isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-22T09:16:38Z" }, now), true);
  assert.equal(isManualChatActive(
    { is_manual_chat: true, manual_chat_updated_at: "2026-12-22T05:00:00Z" }, now), false);
  assert.equal(isManualChatActive(null, now), false);
});
test("mode active sync is awaited before silence gate", () => {
  assert.match(serverSource,
    /event\.mode === "active"[\s\S]{0,1200}await syncManualChatFlag\(event, false\)/u);
  const syncAt = serverSource.indexOf("await syncManualChatFlag(event, false)");
  assert.ok(syncAt > 0 && syncAt < serverSource.indexOf("await isCustomerFullySilenced(event)"));
});
