import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";
import { shouldEscalateByRule } from "../src/ai.js";

// v5.11.64 每日檢討（2026-12-28，依 12-27 11:19–12-28 10:22 去識別化紀錄）：
// (1) 客人問價被擋後回「謝謝！我再思考一下」，舊版重複回無法確認
//     上車地點；整句考慮結尾語歸 ack 靜默。
// (2) 補下車地點傳「到甲地 再到乙地」，舊版只取最後下車點、
//     第一停點被吃掉；多停點依既定規則轉真人。
// (3) 「請問有嗎」加請問漏網走 AI＋轉真人，與「有嗎」靜默不一致；
//     進度短語允許請問前綴。
// 反方向：真地點/單程路線不誤殺，「到時候再到」時間語境不誤轉。

test("v5.11.64 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.70");
});

test("thinking-it-over closing phrases are ack, not locations", () => {
  for (const text of ["謝謝！我再思考一下", "謝謝，我再想想",
    "我再考慮一下", "先想想", "我先考慮看看", "謝謝我再思考一下"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "ack", text);
  }
});

test("progress phrases allow 請問 prefix", () => {
  for (const text of ["請問有嗎", "請問有車嗎？", "請問好了嗎",
    "請問還要多久"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
});

test("multi-stop destination escalates to human", () => {
  for (const text of ["到潮州清福號 再到火車站",
    "先到東港鎮海宮再到左營高鐵",
    "去接小孩再到機場",
    "我要多停點"]) {
    assert.equal(shouldEscalateByRule(text), true, text);
  }
});

test("real places, one-way trips and time phrases not killed", () => {
  for (const text of ["通知路", "有間餐廳", "東港到左營高鐵",
    "東海到佳冬", "思考路", "考慮街"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  for (const text of ["東港到左營高鐵多少錢", "到東港",
    "到時候再到東港找你", "我再到東港"]) {
    assert.equal(shouldEscalateByRule(text), false, text);
  }
});
