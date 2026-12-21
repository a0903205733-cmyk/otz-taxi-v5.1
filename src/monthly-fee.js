// 司機月費開通狀態（免 migration，存 settings JSON）。
//
// 規則（使用者定案）：
// - 後台依帳號控制開通狀態，無金額：開通 = 自開通時間起算一個月
//   到期；未到期續繳 = 自原到期時間順延一個月；已到期/未開通者
//   續繳 = 自當下時間起算一個月。
// - 未開通（後台設為未開通）或到期未續繳 → 自動鎖定：禁止登入，
//   已登入者下次 API 驗證回 403 MONTHLY_FEE_UNPAID 被踢出。
// - 尚未設定過的司機（unset）不鎖定：上線後由後台逐一開通，
//   避免功能一上線全員被鎖；後台清單會列出未設定者提醒處理。
// - 金額不設；週期預設 1 個月（config period_months 可改，
//   後台 UI 不開放改週期時維持 1）。寬限天數預設 0、
//   到期提醒預設提前 7 天，皆可由後台設定；enabled 為總開關
//   （緊急時關閉即全員解除鎖定，紀錄保留）。

export const MONTHLY_FEE_RECORDS_SETTING = "driver_monthly_fees";
export const MONTHLY_FEE_CONFIG_SETTING = "monthly_fee_config";
export const MONTHLY_FEE_LOCKED_CODE = "MONTHLY_FEE_UNPAID";
export const MONTHLY_FEE_LOCKED_MESSAGE =
  "月費未開通，請聯絡車隊開通後再登入";

export const DEFAULT_MONTHLY_FEE_CONFIG = Object.freeze({
  enabled: true,
  period_months: 1,
  grace_days: 0,
  remind_days_before: 7
});

const DAY_MS = 24 * 60 * 60 * 1000;

function parseJsonObject(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? value : {};
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function parseMonthlyFeeConfig(raw) {
  const input = parseJsonObject(raw);
  return {
    enabled: input.enabled !== false,
    period_months: clampInt(input.period_months,
      DEFAULT_MONTHLY_FEE_CONFIG.period_months, 1, 12),
    grace_days: clampInt(input.grace_days,
      DEFAULT_MONTHLY_FEE_CONFIG.grace_days, 0, 90),
    remind_days_before: clampInt(input.remind_days_before,
      DEFAULT_MONTHLY_FEE_CONFIG.remind_days_before, 0, 60)
  };
}

// 後台設定輸入驗證：只接受已知欄位、型別/範圍不合回 error，
// 不部分更新（呼叫端全部通過才寫入）。
export function normalizeMonthlyFeeConfigInput(input, current) {
  const base = parseMonthlyFeeConfig(current);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "月費設定格式不正確" };
  }
  const next = { ...base };
  if ("enabled" in input) {
    if (typeof input.enabled !== "boolean") {
      return { error: "enabled 須為 true/false" };
    }
    next.enabled = input.enabled;
  }
  const numeric = [
    ["period_months", 1, 12, "週期月數須為 1–12 的整數"],
    ["grace_days", 0, 90, "寬限天數須為 0–90 的整數"],
    ["remind_days_before", 0, 60, "提醒天數須為 0–60 的整數"]
  ];
  for (const [key, min, max, message] of numeric) {
    if (!(key in input)) continue;
    const value = input[key];
    if (typeof value !== "number" || !Number.isInteger(value) ||
        value < min || value > max) {
      return { error: message };
    }
    next[key] = value;
  }
  return { value: next };
}

function sanitizeRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const status = raw.status === "active" || raw.status === "inactive"
    ? raw.status : null;
  if (!status) return null;
  const isoOrNull = value => {
    const time = Date.parse(value || "");
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  };
  return {
    status,
    activated_at: isoOrNull(raw.activated_at),
    last_renewed_at: isoOrNull(raw.last_renewed_at),
    deactivated_at: isoOrNull(raw.deactivated_at),
    paid_until: isoOrNull(raw.paid_until),
    updated_at: isoOrNull(raw.updated_at),
    note: raw.note ? String(raw.note).slice(0, 200) : null
  };
}

export function parseMonthlyFeeRecords(raw) {
  const input = parseJsonObject(raw);
  const records = {};
  for (const [driverId, record] of Object.entries(input)) {
    if (!/^\d+$/.test(driverId)) continue;
    const sanitized = sanitizeRecord(record);
    if (sanitized) records[driverId] = sanitized;
  }
  return records;
}

// 台北時間加月數：以 Asia/Taipei 牆鐘時間計算（台灣無夏令時間，
// UTC+8 固定），月底溢出夾到該月最後一天
// （例：1/31 開通 → 2/28 到期；閏年 2/29）。
export function addMonthsTaipei(value, months) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hour12: false
  }).formatToParts(date).map(part => [part.type, part.value]));
  const year = Number(parts.year);
  const monthIndex = Number(parts.month) - 1 + Math.trunc(months);
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0))
    .getUTCDate();
  const day = Math.min(Number(parts.day), lastDay);
  const hour = Number(parts.hour) % 24;
  const result = new Date(Date.UTC(
    targetYear, targetMonth, day,
    hour - 8, Number(parts.minute), Number(parts.second),
    date.getUTCMilliseconds()));
  return result.toISOString();
}

// 開通/續繳：未到期（active 且 paid_until 在未來）自原到期時間
// 順延一個週期；其餘（未設定/未開通/已到期）自當下起算。
export function activateMonthlyFeeRecord(previous, config, now = new Date()) {
  const cfg = parseMonthlyFeeConfig(config);
  const prev = sanitizeRecord(previous);
  const nowMs = now.getTime();
  const prevUntilMs = prev?.paid_until ? Date.parse(prev.paid_until) : NaN;
  const extended = prev?.status === "active" &&
    Number.isFinite(prevUntilMs) && prevUntilMs > nowMs;
  const base = extended ? prev.paid_until : now.toISOString();
  const record = {
    status: "active",
    activated_at: extended && prev.activated_at
      ? prev.activated_at : now.toISOString(),
    last_renewed_at: now.toISOString(),
    deactivated_at: null,
    paid_until: addMonthsTaipei(base, cfg.period_months),
    updated_at: now.toISOString(),
    note: prev?.note || null
  };
  return { record, extended, base };
}

// 設為未開通：立即鎖定；保留原到期時間供後台對照，
// 之後重新開通一律自當下起算（不沿用舊到期時間）。
export function deactivateMonthlyFeeRecord(previous, now = new Date()) {
  const prev = sanitizeRecord(previous);
  return {
    status: "inactive",
    activated_at: prev?.activated_at || null,
    last_renewed_at: prev?.last_renewed_at || null,
    deactivated_at: now.toISOString(),
    paid_until: prev?.paid_until || null,
    updated_at: now.toISOString(),
    note: prev?.note || null
  };
}

// 後台手動設定到期日（YYYY-MM-DD，台北日期）：到期時間為該日
// 23:59:59（台北），狀態視為已開通；日期已過則立即逾期鎖定。
export function setMonthlyFeeDueRecord(previous, dateKey, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return { error: "到期日須為 YYYY-MM-DD" };
  const [, y, m, d] = match.map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 ||
      check.getUTCDate() !== d) {
    return { error: "到期日不是有效日期" };
  }
  if (Math.abs(check.getTime() - now.getTime()) > 5 * 365 * DAY_MS) {
    return { error: "到期日超出可設定範圍（±5 年）" };
  }
  const prev = sanitizeRecord(previous);
  return {
    record: {
      status: "active",
      activated_at: prev?.activated_at || now.toISOString(),
      last_renewed_at: now.toISOString(),
      deactivated_at: null,
      paid_until: new Date(
        Date.UTC(y, m - 1, d, 23 - 8, 59, 59)).toISOString(),
      updated_at: now.toISOString(),
      note: prev?.note || null
    }
  };
}

// 有效狀態判定。status：
// disabled（總開關關閉，不鎖）/ unset（未設定，不鎖）/
// active（已開通）/ expiring_soon（即將到期）/ grace（寬限期內）/
// expired（到期未續繳，鎖定）/ inactive（未開通，鎖定）
export function evaluateMonthlyFee(record, config, now = new Date()) {
  const cfg = parseMonthlyFeeConfig(config);
  const rec = sanitizeRecord(record);
  const base = {
    enabled: cfg.enabled,
    period_months: cfg.period_months,
    grace_days: cfg.grace_days,
    remind_days_before: cfg.remind_days_before,
    record_status: rec?.status || null,
    activated_at: rec?.activated_at || null,
    last_renewed_at: rec?.last_renewed_at || null,
    deactivated_at: rec?.deactivated_at || null,
    paid_until: rec?.paid_until || null,
    note: rec?.note || null
  };
  if (!cfg.enabled) {
    return { ...base, status: "disabled", locked: false, days_left: null };
  }
  if (!rec) {
    return { ...base, status: "unset", locked: false, days_left: null };
  }
  if (rec.status === "inactive") {
    return { ...base, status: "inactive", locked: true, days_left: null };
  }
  const untilMs = rec.paid_until ? Date.parse(rec.paid_until) : NaN;
  if (!Number.isFinite(untilMs)) {
    // active 但無到期時間屬資料異常：不鎖定、標記 unset 待後台修正，
    // 避免壞資料把司機鎖死。
    return { ...base, status: "unset", locked: false, days_left: null };
  }
  const diffMs = untilMs - now.getTime();
  const daysLeft = Math.ceil(diffMs / DAY_MS);
  if (diffMs > 0) {
    const expiring = diffMs <= cfg.remind_days_before * DAY_MS;
    return {
      ...base,
      status: expiring ? "expiring_soon" : "active",
      locked: false,
      days_left: daysLeft
    };
  }
  if (cfg.grace_days > 0 && -diffMs <= cfg.grace_days * DAY_MS) {
    return { ...base, status: "grace", locked: false, days_left: daysLeft };
  }
  return { ...base, status: "expired", locked: true, days_left: daysLeft };
}

export const MONTHLY_FEE_STATUS_LABEL = Object.freeze({
  disabled: "月費功能停用",
  unset: "未設定",
  active: "已開通",
  expiring_soon: "即將到期",
  grace: "已到期（寬限期）",
  expired: "已逾期未續繳（鎖定）",
  inactive: "未開通（鎖定）"
});

// 後台清單組裝：rows 依處置優先序排序（鎖定 → 寬限/即將到期 →
// 已開通依到期日 → 未設定），並附分類清單與統計。
export function buildMonthlyFeeOverview(drivers, records, config,
    now = new Date()) {
  const cfg = parseMonthlyFeeConfig(config);
  const parsed = parseMonthlyFeeRecords(records);
  const rank = { expired: 0, inactive: 0, grace: 1, expiring_soon: 2,
    active: 3, unset: 4, disabled: 5 };
  const rows = (drivers || []).map(driver => {
    const fee = evaluateMonthlyFee(parsed[String(driver.id)], cfg, now);
    return {
      driver_id: Number(driver.id),
      username: driver.username || null,
      driver_name: driver.name || null,
      fleet: driver.fleet || null,
      plate: driver.plate || null,
      is_active: Boolean(driver.is_active),
      driver_status: driver.status || null,
      monthly_fee: fee,
      status: fee.status,
      status_label: MONTHLY_FEE_STATUS_LABEL[fee.status] || fee.status,
      locked: fee.locked,
      paid_until: fee.paid_until,
      days_left: fee.days_left
    };
  }).sort((a, b) =>
    (rank[a.status] - rank[b.status]) ||
    String(a.paid_until || "9999").localeCompare(String(b.paid_until || "9999")) ||
    a.driver_id - b.driver_id);
  const summary = {
    total: rows.length,
    locked: rows.filter(row => row.locked).length,
    expired: rows.filter(row => row.status === "expired").length,
    inactive: rows.filter(row => row.status === "inactive").length,
    expiring_soon: rows.filter(row =>
      row.status === "expiring_soon" || row.status === "grace").length,
    active: rows.filter(row => row.status === "active").length,
    unset: rows.filter(row => row.status === "unset").length
  };
  return {
    config: cfg,
    summary,
    drivers: rows,
    locked_drivers: rows.filter(row => row.locked),
    expiring_drivers: rows.filter(row =>
      row.status === "expiring_soon" || row.status === "grace"),
    unset_drivers: rows.filter(row => row.status === "unset")
  };
}
