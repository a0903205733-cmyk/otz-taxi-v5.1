import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { sanitizeAiResult } from "../src/ai.js";
import { classifyNonLocationPhrase } from "../src/parser.js";

// v5.11.26 每日檢討（2026-12-23，情境去識別化）：
// 1. AI 未來式尋車宣稱（將由系統…並尋車）須攔截改寫。
// 2. AI 宣稱已轉真人時 escalate 必須為 true，否則不啟動靜音、
//    後續機器人續回形同插話。
// 3. 整句「不用了/不要了/先不用」是取消意圖，不當地點。
// 4. 選單關鍵字預設值與後台設定取聯集。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.26 version", () => assert.equal(pkg.version, "5.11.53"));

test("AI future dispatch claim is rewritten, no 尋車 promise leaks", () => {
  for (const reply of [
    "好的，已收到您的地點，將由系統為您試算車資並尋車。本車隊採自由接單，若有司機接單會再通知您車牌與顏色喔！",
    "好的，我幫您叫車，請稍等",
    "系統會為您派車喔"
  ]) {
    const result = sanitizeAiResult({ reply, intent: "booking", escalate: false }, "地址在上面");
    assert.doesNotMatch(result.reply, /尋車|派車|幫您叫車/u, reply);
  }
  // 合法條件式說明不誤殺：配到車會給車牌、系統試算。
  const ok = sanitizeAiResult(
    { reply: "提供上下車地點後由系統確認與試算車資，配到車會給您車牌和顏色喔", intent: "booking", escalate: false },
    "東港有車嗎");
  assert.match(ok.reply, /試算車資/u);
  assert.equal(ok.escalate, false);
});

test("AI transfer-to-human claim forces escalate so silence starts", () => {
  const claimed = sanitizeAiResult(
    { reply: "不好意思，系統目前無法辨識您提供的地址，已為您轉接真人客服協助確認喔！", intent: "other", escalate: false },
    "我已經提供完整的了");
  assert.equal(claimed.escalate, true);
  // 只是引導客人輸入聯絡客服，不算已轉接宣稱，不強制 escalate。
  const guide = sanitizeAiResult(
    { reply: "需要真人協助的話，請輸入「聯絡客服」喔", intent: "other", escalate: false },
    "你們營業到幾點");
  assert.equal(guide.escalate, false);
});

function loadCancelIntent() {
  const start = serverSource.search(/^function isCustomerCancelIntent\(/m);
  assert.ok(start >= 0);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async\s+)?function /m);
  const context = vm.createContext({});
  vm.runInContext(serverSource.slice(start, start + 1 + next), context);
  return context.isCustomerCancelIntent;
}

test("bare 不用了/不要了/先不用 are cancel intent, lookalikes are not", () => {
  const isCustomerCancelIntent = loadCancelIntent();
  for (const text of ["不用了", "不要了", "先不用", "不用了謝謝", "不用了，謝謝你", "先不用了"]) {
    assert.equal(isCustomerCancelIntent(text), true, text);
  }
  for (const text of ["不用找零", "不要取消", "不用取消", "不用七人座，一般車就好", "東港到左營高鐵"]) {
    assert.equal(isCustomerCancelIntent(text), false, text);
  }
});

test("menu keywords always ignored (defaults union settings)", () => {
  assert.match(serverSource, /"常見問題", "應徵司機",\s*\.\.\.\(Array\.isArray\(earlySettings\?\.ignored_keywords\)/u);
});

test("true locations are not silenced as non-location phrases", () => {
  for (const text of ["通知路", "有間餐廳", "東港鎮海宮", "潮州火車站"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  assert.equal(classifyNonLocationPhrase("我已經提供完整的了")?.kind, "complaint");
});
