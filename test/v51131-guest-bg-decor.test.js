import test from "node:test";import assert from "node:assert";import fs from "node:fs";
test("guest background namecard decor",()=>{const h=fs.readFileSync("public/guest/index.html","utf8");assert.match(h,/class="bg-decor"/);assert.match(h,/bg-waves/);assert.match(h,/bg-route/);assert.match(h,/bg-map-dot/);assert.match(h,/\.bg-decor\{[^}]*pointer-events:none/);});
