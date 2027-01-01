import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseRideRequest, extractSinglePickupCandidate,
  classifyNonLocationPhrase, isShortAckText, extractDestinationOnlyText,
  hasExplicitRideSignal
} from "../src/parser.js";

// v5.11.74 真實案例（2026-12-31 03:39–03:44 OTZ 客人，使用者回報
// 「機器人一直插話」）：客人「預約叫車」後問「你好這是什麼意思」，
// 機器人把「這是什麼意思」當上車地點回錯誤訊息；客人分次補
// 「9:30＋完整地址」「早上9:30」「到南洲火車站」「好的 謝謝」，
// 機器人逐則回無法確認地點/重問上下車地點，直到「這樣就可以了嗎」
// 才由 AI 轉真人。轉真人那句（03:44）之後客人回「謝謝」機器人
// 未再回——靜音閘門本身有效，插話是轉真人前太晚轉、且把跟真人
// 講的話當地點。修：困惑/確認問句立即轉真人靜音、複合致謝靜默、
// 「到X」認下車地點接續、預約地點驗證失敗計數第二次轉真人。
// 反方向：真地點/路線不誤殺、到時候/到期不認下車、正常叫車不變。

const serverSource = readFileSync(
  new URL("../src/server.js", import.meta.url), "utf8");

test("v5.11.74 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.77");
});

test("confusion phrases escalate to human, not location errors", () => {
  for (const text of [
    "你好這是什麼意思", "這是什麼意思", "什麼意思", "看不懂",
    "這樣就可以了嗎", "這樣可以嗎", "可以了嗎", "這樣對嗎"
  ]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "confusion", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text),
      { formPending: true }), false, text);
  }
  // server：confusion 與 complaint 同路徑轉真人靜音
  assert.match(serverSource, /customer-confusion/u);
  assert.match(serverSource, /customer_confusion_escalated/u);
});

test("combined ack thanks is silent, not a pickup location", () => {
  for (const text of ["好的 謝謝", "好的謝謝", "好謝謝你", "收到，謝謝",
    "謝謝，好的", "感謝您，收到"]) {
    assert.equal(isShortAckText(text), true, text);
    assert.equal(classifyNonLocationPhrase(text)?.kind, "ack", text);
  }
});

test("destination-only 到X is extracted for context continuation", () => {
  assert.equal(extractDestinationOnlyText("到南洲火車站"), "南洲火車站");
  assert.equal(extractDestinationOnlyText("去左營高鐵站"), "左營高鐵站");
  assert.equal(extractDestinationOnlyText("前往東港碼頭"), "東港碼頭");
  // server：已有預約/表單/試算上下文才接續，無上下文不攔截
  assert.match(serverSource, /destinationPrefixOnly/u);
  assert.match(serverSource, /extractDestinationOnlyText\(incomingText\)/u);
});

test("reservation location validation failure counts toward escalation", () => {
  const start = serverSource.indexOf("async function handleReservationSingleLocation");
  const end = serverSource.indexOf("function reservationLocationReminder");
  const body = serverSource.slice(start, end);
  assert.match(body, /noteLocationValidationFailure\(event\)/u);
  assert.match(body, /location_validation_escalated/u);
  assert.match(body, /startHumanHandoff/u);
});

test("reverse: real places and routes not killed", () => {
  for (const text of ["東港碼頭", "左營高鐵站", "通知路", "東港到左營高鐵"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  const route = parseRideRequest("東港到左營高鐵");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
  // 路線句不以「到」開頭，不誤認下車-only
  assert.equal(extractDestinationOnlyText("東港到左營高鐵"), null);
  for (const text of ["到時候再說", "到期了", "到家了", "到了謝謝",
    "到東港多少錢嗎", "去叫車"]) {
    assert.equal(extractDestinationOnlyText(text), null, text);
  }
  // 含路線的確認問句不歸 confusion
  assert.equal(classifyNonLocationPhrase("這樣可以到東港嗎"), null);
  assert.equal(isShortAckText("好的，我要叫車"), false);
});
