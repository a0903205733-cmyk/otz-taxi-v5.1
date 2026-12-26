import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";

// v5.11.47 每日檢討（2026-12-25，依 12-24 去識別化紀錄）：
// (1) AI 轉真人後客人傳地點，機器人插話回「5 分鐘內已建立派單」
//     ——mode:"active" 把轉真人靜音清掉，且取消的舊單防重複未解除。
// (2)「潮麵到烏龍」連續驗證失敗第二次沒轉真人（locationLike 漏計）。
// (3)「屏東菸廠」別名缺漏；「車上了」非地點短語漏網走 AI。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const locations = readFileSync(new URL("../src/locations.js", import.meta.url), "utf8");

test("v5.11.47 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.60");
});

test("mode active only clears manual-chat handoff, not escalation", () => {
  assert.match(server, /humanHandoffReasons\.set\(sourceKey/);
  assert.match(server,
    /event\.mode === "active"[\s\S]{0,700}line-standby-mode\|manual-chat-message\|chat-control:[\s\S]{0,200}stopHumanHandoff\(sourceKey\)/u);
  // active 分支不可無條件清除靜音
  const activeBlock = server.slice(server.indexOf('event.mode === "active"'),
    server.indexOf('event.mode === "active"') + 900);
  assert.match(activeBlock, /if \(\/\^\(\?:line-standby-mode/u);
});

test("cancel clears recent dispatch dedupe on all customer paths", () => {
  assert.match(server, /function clearRecentRideDispatch\(event, orderId\)/);
  assert.match(server, /clearRecentRideDispatch\(event, updated\.id\)/);
  assert.match(server, /clearRecentRideDispatch\(event, order\.id\)/);
  assert.match(server, /clearRecentRideDispatch\(event, id\)/);
  // 只解除同一筆單，不誤清其他派單防護
  assert.match(server, /Number\(recent\.orderId\) === Number\(orderId\)/);
});

test("validation failure with diagnostics always counts toward escalation", () => {
  assert.match(server, /const locationLike = Boolean\(diagnostics\) \|\|/);
});

test("boarded phrases are non-location, real places not killed", () => {
  for (const text of ["車上了", "上車了", "已上車", "我上車了", "下車了"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
  for (const text of ["上車地點東港鎮海宮", "車站", "東港到左營高鐵",
    "通知路", "有間餐廳", "屏東菸廠", "潮麵到烏龍"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});

test("pingdong tobacco factory alias present", () => {
  assert.match(locations, /屏菸1936文化基地/);
  assert.match(locations, /"屏東菸廠"/);
});
