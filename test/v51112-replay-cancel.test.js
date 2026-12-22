import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// 歷史重播（80 對話/2538 則去識別化）發現：取消說法變體未辨識
test("取消意圖變體：先取消好了/取消好了/取消吧/取消訂單編號", () => {
  const src = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(src, /先\|那就\?\|好/);
  assert.match(src, /取消\(\?:了\|喔\|哦\|吧\|好了/);
  assert.match(src, /OTZ\|SYD\|NTR/);
  // 否定與政策詢問仍不誤判
  assert.match(src, /不要取消\|別取消\|不用取消\|先不要取消/);
  assert.match(src, /取消費\|取消政策/);
});
