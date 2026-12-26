import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const driverHtml = readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");

test("v5.7.5 註冊暱稱/車牌/車型必填（後端驗證）", () => {
  assert.match(server, /!name \|\| !username \|\| !phone \|\| !plate \|\| !vehicle/);
  assert.match(server, /暱稱、手機、帳號、車牌、車型、車輛顏色必填/);
});

test("v5.7.5 網頁註冊表單暱稱/車牌/車型必填", () => {
  assert.match(driverHtml, /暱稱（必填）/);
  assert.match(driverHtml, /車牌（必填）/);
  assert.match(driverHtml, /車型（必填）/);
  assert.match(driverHtml, /暱稱、車牌、車型、車輛顏色必填/);
});

test("v5.7.5 版號", () => {
  assert.match(server, /version: "5\.11\.61"/);
});

test("v5.7.5 認帳號儲值 lookup＋確認加值", () => {
  assert.match(server, /\/api\/admin\/wallet\/lookup/);
  assert.match(server, /\/api\/admin\/wallet\/topup-by-account/);
  assert.match(server, /confirm_username/);
  assert.match(server, /expected_driver_id/);
  assert.match(server, /查無此帳號/);
  const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
  assert.match(adminHtml, /認帳號儲值/);
  assert.match(adminHtml, /lookupTopupAccount/);
  assert.match(adminHtml, /confirmTopupByAccount/);
  assert.match(adminHtml, /確認加值給此帳號/);
});
