import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const html = fs.readFileSync("public/guest/index.html", "utf8");
test("叫車頁黑金質感：墨綠金/襯線標題/邊框光，純 CSS", () => {
  for (const m of ["v5.11.38 質感升級", "--gold:#d4af6a", "Noto Serif TC",
    "mask-composite:exclude", "letter-spacing:.14em", "#123528"]) {
    assert.ok(html.includes(m), m);
  }
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href="http/i);
});
