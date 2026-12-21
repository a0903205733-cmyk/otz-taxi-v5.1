import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MONTHLY_FEE_LOCKED_CODE, DEFAULT_MONTHLY_FEE_CONFIG,
  parseMonthlyFeeConfig, normalizeMonthlyFeeConfigInput,
  parseMonthlyFeeRecords, addMonthsTaipei,
  activateMonthlyFeeRecord, deactivateMonthlyFeeRecord,
  setMonthlyFeeDueRecord, evaluateMonthlyFee,
  buildMonthlyFeeOverview
} from "../src/monthly-fee.js";

const server = readFileSync(
  new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(
  new URL("../public/admin/index.html", import.meta.url), "utf8");

// 台北時間 2026-12-21 10:55 開通。
const NOW = new Date("2026-12-21T02:55:00.000Z");

test("月費預設：啟用、一次一個月、寬限0天、提前7天提醒、無金額", () => {
  assert.deepEqual({ ...DEFAULT_MONTHLY_FEE_CONFIG }, {
    enabled: true, period_months: 1, grace_days: 0,
    remind_days_before: 7
  });
  assert.equal("amount" in DEFAULT_MONTHLY_FEE_CONFIG, false);
  assert.deepEqual(parseMonthlyFeeConfig(null),
    { ...DEFAULT_MONTHLY_FEE_CONFIG });
  assert.deepEqual(parseMonthlyFeeConfig("壞資料"),
    { ...DEFAULT_MONTHLY_FEE_CONFIG });
  assert.equal(MONTHLY_FEE_LOCKED_CODE, "MONTHLY_FEE_UNPAID");
});

test("開通：自開通時間起算一個月到期（台北牆鐘時間）", () => {
  const { record, extended } = activateMonthlyFeeRecord(null, {}, NOW);
  assert.equal(extended, false);
  assert.equal(record.status, "active");
  assert.equal(record.activated_at, NOW.toISOString());
  // 12/21 10:55 台北 → 隔年 1/21 10:55 台北到期。
  assert.equal(record.paid_until, "2027-01-21T02:55:00.000Z");
  const fee = evaluateMonthlyFee(record, {}, NOW);
  assert.equal(fee.status, "active");
  assert.equal(fee.locked, false);
});

test("續繳未到期：自原到期時間順延一個月（不吃掉剩餘天數）", () => {
  const first = activateMonthlyFeeRecord(null, {}, NOW).record;
  const renewAt = new Date("2026-12-25T02:55:00.000Z");
  const { record, extended } =
    activateMonthlyFeeRecord(first, {}, renewAt);
  assert.equal(extended, true);
  assert.equal(record.paid_until, "2027-02-21T02:55:00.000Z");
  assert.equal(record.activated_at, NOW.toISOString());
  assert.equal(record.last_renewed_at, renewAt.toISOString());
});

test("續繳已到期/未開通：自當下時間起算一個月", () => {
  const first = activateMonthlyFeeRecord(null, {}, NOW).record;
  const afterExpiry = new Date("2027-02-01T00:00:00.000Z");
  const renewed = activateMonthlyFeeRecord(first, {}, afterExpiry);
  assert.equal(renewed.extended, false);
  assert.equal(renewed.record.paid_until, "2027-03-01T00:00:00.000Z");

  const inactive = deactivateMonthlyFeeRecord(first, NOW);
  const reopened = activateMonthlyFeeRecord(
    inactive, {}, new Date("2026-12-28T02:55:00.000Z"));
  assert.equal(reopened.extended, false);
  assert.equal(reopened.record.paid_until, "2027-01-28T02:55:00.000Z");
  assert.equal(reopened.record.deactivated_at, null);
});

test("月底開通夾日：1/31→2/28、閏年1/31→2/29、12月跨年", () => {
  assert.equal(addMonthsTaipei("2027-01-31T10:00:00+08:00", 1),
    "2027-02-28T02:00:00.000Z");
  assert.equal(addMonthsTaipei("2028-01-31T10:00:00+08:00", 1),
    "2028-02-29T02:00:00.000Z");
  assert.equal(addMonthsTaipei("2026-12-31T23:59:00+08:00", 1),
    "2027-01-31T15:59:00.000Z");
  assert.equal(addMonthsTaipei("不是日期", 1), null);
});

test("未開通立即鎖定；未設定不鎖定（上線逐一開通）", () => {
  const inactive = deactivateMonthlyFeeRecord(null, NOW);
  const fee = evaluateMonthlyFee(inactive, {}, NOW);
  assert.equal(fee.status, "inactive");
  assert.equal(fee.locked, true);

  const unset = evaluateMonthlyFee(null, {}, NOW);
  assert.equal(unset.status, "unset");
  assert.equal(unset.locked, false);
});

test("到期未續繳鎖定；到期前7天內即將到期；寬限期內不鎖", () => {
  const { record } = activateMonthlyFeeRecord(null, {}, NOW);
  const soon = evaluateMonthlyFee(
    record, {}, new Date("2027-01-15T02:55:00.000Z"));
  assert.equal(soon.status, "expiring_soon");
  assert.equal(soon.locked, false);
  assert.equal(soon.days_left, 6);

  const justExpired = evaluateMonthlyFee(
    record, {}, new Date("2027-01-21T02:55:01.000Z"));
  assert.equal(justExpired.status, "expired");
  assert.equal(justExpired.locked, true);

  const grace = evaluateMonthlyFee(record, { grace_days: 3 },
    new Date("2027-01-23T02:55:00.000Z"));
  assert.equal(grace.status, "grace");
  assert.equal(grace.locked, false);
  const afterGrace = evaluateMonthlyFee(record, { grace_days: 3 },
    new Date("2027-01-25T02:55:00.000Z"));
  assert.equal(afterGrace.status, "expired");
  assert.equal(afterGrace.locked, true);
});

test("總開關關閉全員解除鎖定；壞資料不鎖死司機", () => {
  const inactive = deactivateMonthlyFeeRecord(null, NOW);
  const disabled = evaluateMonthlyFee(inactive, { enabled: false }, NOW);
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.locked, false);

  const broken = evaluateMonthlyFee(
    { status: "active", paid_until: "壞日期" }, {}, NOW);
  assert.equal(broken.status, "unset");
  assert.equal(broken.locked, false);
  assert.deepEqual(parseMonthlyFeeRecords(
    { "1": { status: "亂寫" }, "x": { status: "active" },
      "2": { status: "inactive" } }),
    { "2": { status: "inactive", activated_at: null,
      last_renewed_at: null, deactivated_at: null, paid_until: null,
      updated_at: null, note: null } });
});

test("手動設定到期日：該日23:59台北到期，過去日期立即逾期", () => {
  const { record } = setMonthlyFeeDueRecord(null, "2027-01-31", NOW);
  assert.equal(record.status, "active");
  assert.equal(record.paid_until, "2027-01-31T15:59:59.000Z");
  assert.equal(evaluateMonthlyFee(record, {}, NOW).locked, false);

  const past = setMonthlyFeeDueRecord(null, "2026-12-01", NOW).record;
  assert.equal(evaluateMonthlyFee(past, {}, NOW).status, "expired");
  assert.match(setMonthlyFeeDueRecord(null, "2027-02-30", NOW).error,
    /有效日期/);
  assert.match(setMonthlyFeeDueRecord(null, "31/01/2027", NOW).error,
    /YYYY-MM-DD/);
});

test("設定輸入驗證：型別/範圍不合拒絕，不部分更新", () => {
  assert.deepEqual(
    normalizeMonthlyFeeConfigInput({ remind_days_before: 3 }, {}).value,
    { enabled: true, period_months: 1, grace_days: 0,
      remind_days_before: 3 });
  assert.match(normalizeMonthlyFeeConfigInput(
    { enabled: "yes" }, {}).error, /true\/false/);
  assert.match(normalizeMonthlyFeeConfigInput(
    { grace_days: -1 }, {}).error, /寬限天數/);
  assert.match(normalizeMonthlyFeeConfigInput(
    { period_months: 0 }, {}).error, /週期月數/);
  assert.match(normalizeMonthlyFeeConfigInput(null, {}).error, /格式/);
});

test("後台總覽：鎖定/即將到期/未設定清單與統計、處置優先排序", () => {
  const drivers = [
    { id: 1, username: "0911111111", name: "甲", fleet: "otz",
      is_active: true, status: "available" },
    { id: 2, username: "0922222222", name: "乙", fleet: "syd",
      is_active: true, status: "available" },
    { id: 3, username: "0933333333", name: "丙", fleet: "ntr",
      is_active: true, status: "offline" },
    { id: 4, username: "0944444444", name: "丁", fleet: "otz",
      is_active: true, status: "available" }
  ];
  const records = {
    "1": deactivateMonthlyFeeRecord(null, NOW),
    "2": activateMonthlyFeeRecord(null, {},
      new Date("2026-11-25T02:55:00.000Z")).record,
    "3": activateMonthlyFeeRecord(null, {}, NOW).record
    // 4 未設定
  };
  const overview = buildMonthlyFeeOverview(drivers, records, {}, NOW);
  assert.equal(overview.summary.locked, 1);
  assert.equal(overview.summary.inactive, 1);
  assert.equal(overview.summary.expiring_soon, 1);
  assert.equal(overview.summary.active, 1);
  assert.equal(overview.summary.unset, 1);
  assert.deepEqual(overview.locked_drivers.map(r => r.driver_id), [1]);
  assert.deepEqual(overview.expiring_drivers.map(r => r.driver_id), [2]);
  assert.deepEqual(overview.unset_drivers.map(r => r.driver_id), [4]);
  assert.deepEqual(overview.drivers.map(r => r.driver_id), [1, 2, 3, 4]);
  assert.equal(overview.drivers[0].status_label, "未開通（鎖定）");
});

test("後端接線：登入/JWT鎖定403錯誤碼、派單排除、後台API需adminAuth", () => {
  // 登入：密碼正確後檢查、鎖定不發 token
  assert.match(server, /const monthlyFee = await monthlyFeeForDriver\(driver\.id\);\s+if \(monthlyFee\.locked\) \{\s+return monthlyFeeLockedResponse\(res, monthlyFee\);/);
  assert.match(server, /res\.status\(403\)\.json\(\{\s+error: MONTHLY_FEE_LOCKED_MESSAGE,\s+code: MONTHLY_FEE_LOCKED_CODE/);
  // 已登入下次驗證踢出
  assert.match(server, /async function driverJwtAuth[\s\S]*?monthlyFeeForDriver\(driver\.id\)[\s\S]*?monthlyFeeLockedResponse/);
  // 派單候選排除＋推播排除＋後台人工派單擋
  assert.match(server, /feeLockedTried/);
  assert.match(server, /\(await monthlyFeeForDriver\(driverId\)\)\.locked\) return null/);
  assert.match(server, /司機月費未開通\/已逾期鎖定，無法派單/);
  // 後台端點
  for (const route of [
    'app.get("/api/admin/monthly-fee", adminAuth',
    'app.get("/api/admin/monthly-fee/lookup", adminAuth',
    'app.post("/api/admin/monthly-fee/set-by-account", adminAuth',
    'app.post("/api/admin/drivers/:id/monthly-fee", adminAuth',
    'app.put("/api/admin/monthly-fee/config", adminAuth'
  ]) {
    assert.ok(server.includes(route), `缺少端點 ${route}`);
  }
  // 認帳號防改錯人＋鎖定強制下線＋監控提醒
  assert.match(server, /confirmUsername !== username/);
  assert.match(server, /lockDriverForMonthlyFee/);
  assert.match(server, /checkMonthlyFeeReminders\(drivers\)/);
  assert.match(server, /monthly_fee_expired/);
  assert.match(server, /monthly_fee_expiring/);
  // settings JSON 免 migration、紀錄不進一般設定回應
  assert.match(server, /MONTHLY_FEE_RECORDS_SETTING,\s*\n?\s*\]\);|MONTHLY_FEE_RECORDS_SETTING\n\]\);/);
});

test("後台UI：月費管理區塊、認帳號控制、清單、無金額欄位", () => {
  assert.match(adminHtml, /id="monthlyFeePanel" open/);
  assert.match(adminHtml, /月費管理（開通／未開通鎖定）/);
  assert.match(adminHtml, /開通自當下起算一個月到期/);
  assert.match(adminHtml, /未到期續繳自原到期時間順延一個月/);
  assert.match(adminHtml, /id="monthlyFeeAccount"/);
  assert.match(adminHtml, /lookupMonthlyFeeAccount\(\)/);
  assert.match(adminHtml, /confirmMonthlyFeeByAccount\('activate'\)/);
  assert.match(adminHtml, /confirmMonthlyFeeByAccount\('deactivate'\)/);
  assert.match(adminHtml, /id="monthlyFeeLocked"/);
  assert.match(adminHtml, /id="monthlyFeeExpiring"/);
  assert.match(adminHtml, /id="monthlyFeeUnset"/);
  assert.match(adminHtml, /function renderMonthlyFeePanel\(\)/);
  assert.match(adminHtml, /monthly_fee_expired:"月費已逾期鎖定"/);
  // 定案無金額：月費區塊不得出現金額設定
  const panel = adminHtml.slice(
    adminHtml.indexOf('id="monthlyFeePanel"'),
    adminHtml.indexOf('id="fleetStatsPanel"'));
  assert.match(panel, /無金額/);
  assert.doesNotMatch(panel, /月費金額|金額設定|feeAmount|monthlyFeeAmount/);
});
