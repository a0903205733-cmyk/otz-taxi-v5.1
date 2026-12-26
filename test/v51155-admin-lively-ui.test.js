import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("v5.11.55 版號", () => assert.equal(pkg.version, "5.11.55"));

test("v5.11.55 後台生動版：統計卡/分區/司機狀態卡樣式存在", () => {
  for (const s of [
    "車隊後台生動版", "driver-summary", "driver-card", "driver-avatar",
    "status-dot", "empty-state", "fleet-otz", "fleet-syd", "fleet-ntr",
    "prefers-reduced-motion",
  ]) assert.ok(adminHtml.includes(s), `缺少樣式 ${s}`);
});

test("v5.11.55 司機卡：中文狀態、上線優先排序、統計條", () => {
  assert.match(adminHtml, /available:"上線接單中"/);
  assert.match(adminHtml, /busy:"載客中"/);
  assert.match(adminHtml, /offline:"離線"/);
  assert.match(adminHtml, /rank=\{available:0,busy:1,offline:2,inactive:3\}/);
  assert.match(adminHtml, /id="driverSummary"/);
  assert.match(adminHtml, /🟢 上線接單/);
  assert.match(adminHtml, /💸 餘額不足/);
});

test("v5.11.55 功能不變：司機卡按鈕/輸入/API 全保留", () => {
  for (const s of [
    "toggleDriver(${Number(d.id)||0})",
    "topup-amount-${Number(d.id)||0}",
    "changeDriverFleet(${Number(d.id)||0},this.value)",
    "showWallet(${Number(d.id)||0})",
    "monthlyFeePill(d.monthly_fee)",
    "尚無定位",
    "wallet-amount-",
    "quickMonthlyFee(${id},'activate')",
    "/api/admin/drivers", "/api/admin/orders",
  ]) assert.ok(adminHtml.includes(s), `遺失功能 ${s}`);
});
