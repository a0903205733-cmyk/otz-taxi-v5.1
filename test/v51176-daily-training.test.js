import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyNonLocationPhrase, extractSinglePickupCandidate,
  hasExplicitRideSignal, isShortAckText, parseRideRequest
} from "../src/parser.js";

// v5.11.76 每日訓練（2026-12-31 16:10 排程，模擬客人訊息 72 則）：
// (1)「今晚8點要車」時間抽走後剩「要車」被當上車地點候選；
// (2) 困惑/確認問句變體（我不懂/有收到嗎/有看到嗎/訂好了嗎）漏網，
//     「有看到嗎」被拆成路線進地點驗證；
// (3)「辛苦了/麻煩你了」致謝漏網被當上車地點候選；
// (4)「等很久了/司機在哪/我到了」進度短語漏網，「我到了」拆成路線；
// (5)「服務範圍到哪/營業到幾點」被拆成路線，FAQ 攔截被跳過回地點錯誤。
// 反方向：真地點/真路線不誤殺、正常叫車與問價不受影響。

test("v5.11.76 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.79");
});

test("ride verb alone after time is not a pickup place", () => {
  for (const text of ["今晚8點要車", "明天早上9點要車", "要車", "訂車"]) {
    assert.equal(extractSinglePickupCandidate(text, {}), null, text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
});

test("confusion and confirmation variants escalate, not places", () => {
  for (const text of ["我不懂", "所以呢", "有收到嗎", "有看到嗎",
    "這樣有成功嗎", "成功了嗎", "訂好了嗎", "有訂到嗎"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "confusion", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text), {}),
      false, text);
  }
});

test("thanks variants are ack, not places", () => {
  for (const text of ["辛苦了", "辛苦你了", "麻煩你了", "麻煩了", "拜託了"]) {
    assert.equal(isShortAckText(text), true, text);
    assert.equal(classifyNonLocationPhrase(text)?.kind, "ack", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  // 真地點回歸：不誤殺
  assert.equal(isShortAckText("辛苦路"), false);
});

test("waiting and arrived phrases stay silent progress", () => {
  for (const text of ["等很久了", "等超久了", "司機在哪", "司機在哪裡",
    "我到了", "我們到了", "我在門口了"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
});

test("general question split as route is not a ride signal", () => {
  for (const text of ["服務範圍到哪", "營業到幾點", "服務範圍到哪裡"]) {
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text), {}),
      false, text);
  }
  // 真路線/問價回歸：照常是叫車訊號
  for (const text of ["東港到左營高鐵", "東港到潮州多少錢",
    "屏東市到高雄機場多少錢"]) {
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text), {}),
      true, text);
  }
  for (const text of ["通知路", "有間餐廳", "鎮海宮", "東海到佳冬"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});

test("muted classification keeps progress phrases with human", () => {
  const serverSource = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(serverSource,
    /\["ack", "progress", "notice", "dispatch"\]\.includes/u);
});
