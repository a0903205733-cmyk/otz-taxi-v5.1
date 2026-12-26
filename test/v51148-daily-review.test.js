import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";

// v5.11.50 每日檢討（2026-12-26，依 12-25 12:32–12-26 10:26 去識別化紀錄）：
// (1) 客人問「有跑腿服務嗎」，被服務範圍 FAQ 的 /跑.*嗎/ 攔走，
//     回「我們以東港…接送為主」答非所問。跑腿 +100 為使用者
//     2026-12-23 確認規則，FAQ 先於服務範圍回答。
// (2) 客人「有嗎有嗎🥹」進度短語重複＋emoji 漏網，走 AI＋轉真人；
//     與單則「有嗎」靜默設計不一致。整句重複兩次＋句尾 emoji 歸 progress。
// 反方向：真地點/路線不可誤殺（通知路、有間餐廳、東港到左營高鐵、
// 東海到佳冬仍走地點解析）；服務範圍問法（有跑到高雄嗎）仍回服務範圍。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

test("v5.11.50 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.57");
});

test("errand FAQ answers before service-area FAQ", () => {
  const errandIdx = server.indexOf("有跑腿服務喔");
  const areaIdx = server.indexOf("我們以東港、潮州、林邊、佳冬、枋寮及南高屏接送為主");
  assert.ok(errandIdx > 0 && areaIdx > 0);
  assert.ok(errandIdx < areaIdx, "跑腿 FAQ 必須先於服務範圍 FAQ");
  assert.match(server, /跑腿費用 100 元/);
  // 裸「跑腿」也要進一般問題路由，不被當地點解析
  assert.match(server, /服務範圍\|跑腿\|有車/);
});

test("duplicated progress phrase with emoji is non-location", () => {
  for (const text of ["有嗎有嗎🥹", "有嗎🥹", "好了嗎好了嗎", "到了嗎到了嗎？",
    "有車嗎有車嗎", "有嗎", "幾分到？"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
});

test("real places and routes not killed by progress duplication", () => {
  for (const text of ["通知路", "有間餐廳", "東港到左營高鐵", "東海到佳冬",
    "有跑到高雄嗎", "跑腿", "東港東港", "佳冬佳冬"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});
