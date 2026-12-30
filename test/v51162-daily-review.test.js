import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";
import { isHumanServiceRequest, shouldEscalateByRule } from "../src/ai.js";

// v5.11.64 每日檢討（2026-12-27，依 12-26 12:32–12-27 07:53 去識別化紀錄）：
// (1) 客人「有點久」被當上車地點驗證、計第二次失敗誤報無法確認地點；
//     「有車子嗎」漏網走 AI。整句錨定歸 progress 靜默。
// (2) 「有人嗎」「請問有客服在嗎」是找真人，舊版走 AI 泛用回覆再轉；
//     改明確真人請求直接轉真人。
// (3) 敘事式來回（要去接人再回來原地）沒寫「來回」，舊版當一般路線
//     驗證失敗；依既定來回轉真人規則攔截。
// (4) push 紀錄歸屬依觸發事件 context，派單群組訊息被記到客人私訊；
//     改依實際收件者 to 歸屬（實際 push 收件者本來就是群組）。
// 反方向：真地點/路線不誤殺；一般單程句不誤轉真人。

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

test("v5.11.64 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.73");
});

test("waiting phrases are progress, not locations", () => {
  for (const text of ["有點久", "等有點久", "有車子嗎", "有車子嗎？",
    "有點久有點久"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
});

test("human presence queries are human service requests", () => {
  for (const text of ["有人嗎", "有人在嗎", "請問有客服在嗎", "有客服嗎",
    "請問有人在嗎？"]) {
    assert.equal(isHumanServiceRequest(text), true, text);
    assert.equal(shouldEscalateByRule(text), true, text);
  }
});

test("narrative round-trip escalates to human", () => {
  for (const text of [
    "從甲地出發，要去乙地接小孩，再回來甲地這樣多少車費",
    "中途停一下買東西再到機場",
    "回程順路停超商"
  ]) {
    assert.equal(shouldEscalateByRule(text), true, text);
  }
});

test("real places, routes and one-way trips not killed", () => {
  for (const text of ["通知路", "有間餐廳", "東港到左營高鐵", "東海到佳冬",
    "久堂路", "車子路"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  for (const text of ["東港到左營高鐵", "我要回家", "回東港", "有人要坐車嗎"]) {
    assert.equal(isHumanServiceRequest(text), false, text);
  }
  assert.equal(shouldEscalateByRule("東港到左營高鐵多少錢"), false);
  assert.equal(shouldEscalateByRule("我要回家"), false);
});

test("outgoing log attribution follows actual recipient", () => {
  const fn = server.slice(server.indexOf("async function logOutgoingMessages"),
    server.indexOf("function brandMessages"));
  assert.match(fn, /const info = to\s*\n?\s*\?/);
  assert.match(fn, /source_type: String\(to\)\.startsWith\("C"\) \? "group"/);
  assert.doesNotMatch(fn, /if \(to && !contextEvent\)/);
});
