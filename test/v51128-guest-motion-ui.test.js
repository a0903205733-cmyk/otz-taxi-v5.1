import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync("public/guest/index.html", "utf8");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));

test("v5.11.38 version", () => assert.equal(pkg.version, "5.11.41"));

test("叫車頁動效：光暈背景/流光/微動畫/彈窗進場，純 CSS/JS 無 React", () => {
  for (const marker of ["@keyframes aurora", "@keyframes flow",
    "@keyframes pop", "@keyframes modalIn", "@keyframes shine",
    "backdrop-filter", "prefers-reduced-motion", "className = \"ripple\"",
    "MutationObserver"]) {
    assert.ok(html.includes(marker), marker);
  }
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href="http/i);
});

test("功能不變：關鍵按鈕與流程字串保留", () => {
  for (const marker of ["🚕 我想叫車", "確認下單", "下車地點（可不填）",
    "車資待提供下車地點後試算", "quoteModal", "會員中心"]) {
    assert.ok(html.includes(marker), marker);
  }
});
