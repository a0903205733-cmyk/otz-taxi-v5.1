// v5.11.81 萬則隨機測試抓到的回錯回歸測試。
import test from "node:test";
import assert from "node:assert/strict";
import { parseRideRequest, isRideRequestOnlyText, isPaymentNoticeText }
  from "../src/parser.js";

test("路線尾綴客套/標點仍拆上下車", () => {
  for (const text of ["潮州火車站往義大世界！", "東港鎮海宮去左營高鐵站 麻煩了",
                      "東港碼頭到潮州火車站，謝謝"]) {
    const p = parseRideRequest(text);
    assert.ok(p.pickup && p.destination, `${text}: ${JSON.stringify(p)}`);
  }
});

test("叫車意圖尾綴客套", () => {
  for (const text of ["叫計程車，謝謝", "來載我 麻煩了", "幫我叫一台車，謝謝",
                      "I need a taxi喔"]) {
    assert.equal(isRideRequestOnlyText(text), true, text);
  }
});

test("付款通知變體", () => {
  assert.equal(isPaymentNoticeText("現金給司機了"), true);
  assert.equal(isPaymentNoticeText("我轉過去了"), true);
});
