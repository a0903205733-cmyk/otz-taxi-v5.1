const test=require("node:test");const assert=require("node:assert");const fs=require("node:fs");
test("namecard header",()=>{const h=fs.readFileSync("public/guest/index.html","utf8");assert.match(h,/logo-otz/);assert.match(h,/專業多元計程車服務/);assert.match(h,/logo-car/);assert.doesNotMatch(h,/0937/);});
