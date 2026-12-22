import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");

test("v5.7.5 後台有明顯儲值／回金區塊（可收起、預設展開）", () => {
  assert.match(adminHtml, /<details class="panel" id="walletPanel" open>/);
  assert.match(adminHtml, /儲值／回金（司機錢包加值）/);
  assert.match(adminHtml, /id="walletDrivers"/);
  assert.match(adminHtml, /id="walletLowCount"/);
  // 區塊排在回金統計之前、重要數字之後，不藏在司機狀態深處
  assert.ok(adminHtml.indexOf('id="walletPanel"') < adminHtml.indexOf('id="fleetStatsPanel"'));
  assert.ok(adminHtml.indexOf('id="walletPanel"') < adminHtml.indexOf('id="driversPanel"'));
});

test("v5.7.5 儲值區塊列餘額、金額輸入、快速金額、明細", () => {
  assert.match(adminHtml, /function renderWalletPanel\(\)/);
  assert.match(adminHtml, /wallet-amount-/);
  assert.match(adminHtml, /topupWallet\(\$\{Number\(d\.id\)\|\|0\},'wallet-amount-/);
  assert.match(adminHtml, /showWallet\(\$\{Number\(d\.id\)\|\|0\},'wallet-detail'\)/);
  assert.match(adminHtml, /扣款／加值明細/);
  assert.match(adminHtml, /renderWalletPanel\(\);/);
});

test("v5.7.5 司機狀態卡有快速加值輸入", () => {
  assert.match(adminHtml, /topup-amount-/);
  assert.match(adminHtml, /請輸入大於 0 的加值金額/);
});

test("v5.7.5 版號", () => {
  assert.match(adminHtml, /OTZ 車隊管理後台 V5\.11\.23/);
});
