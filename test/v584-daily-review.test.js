import test from "node:test";
import assert from "node:assert/strict";
import {
  parseRideRequest,
  parseRideFormSubmission,
  classifyNonLocationPhrase
} from "../src/parser.js";

const pkg = JSON.parse(
  await import("node:fs").then(fs =>
    fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")));

test("version 5.8.4", () => assert.equal(pkg.version, "5.11.20"));

// 2026-12-21 每日檢討案例：無標籤多行預約表單，舊版把上下車黏成
// 單一地點「12/22 小港機場國際線出境 東港碼頭」驗證失敗。
test("unlabeled multiline reservation form splits pickup/destination", () => {
  const text = "12/23\n小港機場國際線出境\n\n東港碼頭\n\n2大2小\n\n4件行李箱\n\n8點半";
  const parsed = parseRideRequest(text);
  assert.equal(parsed.pickup, "小港機場國際線出境");
  assert.equal(parsed.destination, "東港碼頭");
  assert.equal(parsed.passengers, 4);
  const form = parseRideFormSubmission(text);
  assert.equal(form.pickup, "小港機場國際線出境");
  assert.equal(form.destination, "東港碼頭");
});

test("unlabeled multiline form variants", () => {
  const a = parseRideRequest("明天\n東港碼頭\n左營高鐵站\n6人\n七人座\n早上8點");
  assert.equal(a.pickup, "東港碼頭");
  assert.equal(a.destination, "左營高鐵站");
  const b = parseRideRequest("小港機場\n東港碼頭\n費用");
  assert.equal(b.pickup, "小港機場");
  assert.equal(b.destination, "東港碼頭");
});

test("narrative multiline is not forced into a route", () => {
  const parsed = parseRideRequest("我昨天去東港碼頭玩\n今天想去左營高鐵站附近吃飯\n謝謝");
  assert.notEqual(parsed.destination, "左營高鐵站附近吃飯");
  const three = parseRideRequest("東港碼頭\n潮州車站\n左營高鐵站");
  assert.equal(three.destination, "");
});

// 2026-12-21 檢討案例：「幾分到？」被當地點重複報錯；
// 「已經到了嗎？」同屬進度詢問，單則靜默交真人。
test("progress phrases added in v5.8.4", () => {
  for (const text of ["幾分到？", "幾分到", "還要幾分鐘", "已經到了嗎？",
    "到了嗎", "司機到了沒", "快到了嗎"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
});

test("real locations are not silenced", () => {
  for (const loc of ["通知路", "有間餐廳", "東港到左營高鐵", "左營高鐵站",
    "到東港碼頭", "東港碼頭到了嗎那邊"]) {
    assert.equal(classifyNonLocationPhrase(loc), null, loc);
  }
});
