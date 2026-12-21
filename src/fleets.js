// 三車隊多租戶設定（v5.5.0）：OTZ / NTR / SYD 共用同一程式與司機池，
// 各自 LINE channel、品牌與報價參數。報價設定來源（優先序）：
// 1. settings 表 fleet_fares（JSON：{ "ntr": { "base_fare": 70, ... } }）
//    或 fare_ntr / fare_syd / fare_otz（JSON 物件）
// 2. 環境變數 FARE_<車隊>_<參數>（例 FARE_NTR_BASE_FARE）
// 3. settings 表既有全域費率（base_fare/per_km/...，即 OTZ 現行規則）
// 4. 程式預設（起跳60/每公里20/每分鐘2/低消100/七人座350/休旅100/五人100）
// SYD 規則（使用者 2026-12-20 提供）：起跳90/每公里20/每分鐘2/低消150；
// 司機抵達免費等待5分鐘，逾時每分鐘2元；逾15分鐘司機離開收取消費200元；
// 預約取消需出發前20分鐘告知，逾時或未告知收取消費200元。
// NTR 規則（使用者 2026-12-20 提供）：起跳100/每公里20/每分鐘2/低消120；
// 等待與取消規則同 SYD（免費5分鐘、逾時每分鐘2元、逾15分鐘離開收200元；
// 預約取消需出發前20分鐘告知，逾時或未告知收200元）。
// NTR/SYD 內建預設優先於全域 settings（OTZ 費率），但 settings fleet_fares /
// 環境變數 FARE_NTR_* / FARE_SYD_* 仍可覆寫。

export const FLEET_IDS = ["otz", "ntr", "syd"];

export const FLEETS = {
  otz: { id: "otz", code: "OTZ", brand: "OTZ車隊", webhookPath: "/webhook/otz" },
  ntr: { id: "ntr", code: "NTR", brand: "NTR車隊", webhookPath: "/webhook/ntr" },
  syd: { id: "syd", code: "SYD", brand: "SYD車隊", webhookPath: "/webhook/syd" }
};

export function normalizeFleet(value) {
  const fleet = String(value || "").trim().toLowerCase();
  return FLEET_IDS.includes(fleet) ? fleet : "otz";
}

export function fleetBrand(fleet) {
  return FLEETS[normalizeFleet(fleet)].brand;
}

export function fleetCode(fleet) {
  return FLEETS[normalizeFleet(fleet)].code;
}

// 訂單實際來源車隊：fleet 欄位為主；fleet migration 未跑時欄位不存在，
// 改讀 ride_details 的「來源車隊：NTR/SYD」標記（createLineRideOrder 寫入）；
// 兩者皆無視為 OTZ 舊單。歸屬/編號/品牌/派單參數/通知一律以此判定，
// 避免 NTR/SYD 單被當 OTZ 單跨車隊確認/取消或用錯品牌與參數。
export function orderFleet(order) {
  const raw = String(order?.fleet || "").trim().toLowerCase();
  if (FLEET_IDS.includes(raw)) return raw;
  const marker = String(order?.ride_details || "")
    .match(/來源車隊[：:]\s*(OTZ|NTR|SYD)/iu);
  return marker ? marker[1].toLowerCase() : "otz";
}

// 每車隊 LINE channel 金鑰。OTZ 相容既有變數名
// （LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN），
// 新命名 LINE_CHANNEL_SECRET_OTZ / LINE_CHANNEL_ACCESS_TOKEN_OTZ 亦可，
// NTR/SYD 用 _NTR / _SYD 後綴。v5.5.1 另支援常見別名
// （LINE_ACCESS_TOKEN_<車隊> 等）與去除貼上時誤帶的引號，
// 避免 Railway 變數已填卻被誤判未設定而 webhook 回 503。
// 只回傳值給程式使用，不可寫入 log。
function cleanEnvValue(value) {
  let text = String(value || "").trim();
  if (text.length >= 2 &&
      ((text.startsWith('"') && text.endsWith('"')) ||
       (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

function firstEnvValue(env, names) {
  for (const name of names) {
    const value = cleanEnvValue(env[name]);
    if (value) return value;
  }
  return "";
}

export function getFleetChannelConfig(fleet, env = process.env) {
  const id = normalizeFleet(fleet);
  const suffix = id.toUpperCase();
  const secret = firstEnvValue(env, [
    `LINE_CHANNEL_SECRET_${suffix}`,
    `LINE_SECRET_${suffix}`,
    `CHANNEL_SECRET_${suffix}`,
    ...(id === "otz" ? ["LINE_CHANNEL_SECRET", "LINE_SECRET", "CHANNEL_SECRET"] : [])
  ]);
  const accessToken = firstEnvValue(env, [
    `LINE_CHANNEL_ACCESS_TOKEN_${suffix}`,
    `LINE_ACCESS_TOKEN_${suffix}`,
    `LINE_CHANNEL_TOKEN_${suffix}`,
    `CHANNEL_ACCESS_TOKEN_${suffix}`,
    ...(id === "otz"
      ? ["LINE_CHANNEL_ACCESS_TOKEN", "LINE_ACCESS_TOKEN", "LINE_CHANNEL_TOKEN", "CHANNEL_ACCESS_TOKEN"]
      : [])
  ]);
  return { fleet: id, secret, accessToken, configured: Boolean(secret && accessToken) };
}

export function fleetChannelStatus(env = process.env) {
  return Object.fromEntries(FLEET_IDS.map(id => {
    const config = getFleetChannelConfig(id, env);
    return [id, {
      brand: FLEETS[id].brand,
      webhook_path: FLEETS[id].webhookPath,
      configured: config.configured,
      has_secret: Boolean(config.secret),
      has_access_token: Boolean(config.accessToken)
    }];
  }));
}

const FARE_KEYS = [
  "base_fare", "per_km", "per_minute", "min_fare", "night_surcharge",
  "default_toll", "seven_seater_surcharge", "suv_surcharge",
  "extra_passengers_surcharge", "donggang_night_fare",
  "donggang_night_fare_enabled",
  // 等待/取消政策（告知用；實際扣款無自動機制，見 fleetPolicyText）
  "waiting_free_minutes", "waiting_per_minute", "waiting_max_minutes",
  "cancellation_fee", "reservation_cancel_notice_minutes"
];

const FARE_DEFAULTS = {
  base_fare: 60,
  per_km: 20,
  per_minute: 2,
  min_fare: 100,
  night_surcharge: 0,
  default_toll: 0,
  seven_seater_surcharge: 350,
  suv_surcharge: 100,
  extra_passengers_surcharge: 100,
  donggang_night_fare: 150,
  donggang_night_fare_enabled: true,
  waiting_free_minutes: 0,
  waiting_per_minute: 0,
  waiting_max_minutes: 0,
  cancellation_fee: 0,
  reservation_cancel_notice_minutes: 0
};

// 車隊專屬內建預設（使用者已確認規則）：優先於全域 settings，
// 避免 OTZ 全域費率蓋掉 NTR/SYD 起跳/低消；fleet_fares 與 FARE_<車隊>_* 仍可覆寫。
const FLEET_FARE_DEFAULTS = {
  ntr: {
    base_fare: 100,
    per_km: 20,
    per_minute: 2,
    min_fare: 120,
    waiting_free_minutes: 5,
    waiting_per_minute: 2,
    waiting_max_minutes: 15,
    cancellation_fee: 200,
    reservation_cancel_notice_minutes: 20
  },
  syd: {
    base_fare: 90,
    per_km: 20,
    per_minute: 2,
    min_fare: 150,
    waiting_free_minutes: 5,
    waiting_per_minute: 2,
    waiting_max_minutes: 15,
    cancellation_fee: 200,
    reservation_cancel_notice_minutes: 20
  }
};

function parseMaybeJson(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function toFareValue(key, value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (key === "donggang_night_fare_enabled") {
    if (typeof value === "boolean") return value;
    return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

// 回傳該車隊完整報價參數（settings 形狀與既有 fare.js 相容，另含加價欄位）。
export function fleetFareSettings(settings = {}, fleet = "otz", env = process.env) {
  const id = normalizeFleet(fleet);
  const source = settings || {};
  const fleetFares = parseMaybeJson(source.fleet_fares) || {};
  const perFleet = parseMaybeJson(fleetFares[id]) ||
    parseMaybeJson(source[`fare_${id}`]) || {};
  const result = { ...source };
  for (const key of FARE_KEYS) {
    const envValue = toFareValue(key, env[`FARE_${id.toUpperCase()}_${key.toUpperCase()}`]);
    const value = toFareValue(key, perFleet[key]) ??
      envValue ??
      toFareValue(key, FLEET_FARE_DEFAULTS[id]?.[key]) ??
      toFareValue(key, source[key]) ??
      (id === "otz" ? undefined : toFareValue(key, env[key.toUpperCase()])) ??
      FARE_DEFAULTS[key];
    result[key] = value;
  }
  result.fleet = id;
  return result;
}

export function fleetSurchargeAmounts(fareSettings = {}) {
  return {
    seven_seater: Number(fareSettings.seven_seater_surcharge ?? 350),
    suv: Number(fareSettings.suv_surcharge ?? 100),
    extra_passengers: Number(fareSettings.extra_passengers_surcharge ?? 100)
  };
}

// 客人識別以（車隊 + line_user_id）區分：OTZ 沿用原始 ID（相容既有
// customers 資料），NTR/SYD 加前綴存 customers.line_user_id，
// 同一個人加三個車隊互不干擾（黑名單/人工接手各自獨立）。
export function fleetCustomerLineId(fleet, lineUserId) {
  const id = normalizeFleet(fleet);
  // 先剝除既有車隊前綴（可重複），避免 syd:syd:Uxxx 或跨車隊前綴殘留。
  let userId = String(lineUserId || "").trim();
  while (/^(?:otz|ntr|syd)[:：]/iu.test(userId)) {
    userId = userId.replace(/^(?:otz|ntr|syd)[:：]/iu, "").trim();
  }
  if (!userId) return null;
  return id === "otz" ? userId : `${id}:${userId}`;
}

// 狀態 key 隔離：OTZ 沿用舊格式，NTR/SYD 加車隊前綴。
export function fleetScopedKey(fleet, key) {
  const id = normalizeFleet(fleet);
  return id === "otz" ? key : `${id}:${key}`;
}

// 品牌替換：知識庫/FAQ/範本以 OTZ 撰寫，回覆 NTR/SYD 客人時換成該車隊品牌。
// 訂單編號依車隊前綴（SYD-/NTR-/OTZ-），品牌替換不動編號。
export function applyFleetBrand(text, fleet) {
  const id = normalizeFleet(fleet);
  if (id === "otz" || typeof text !== "string") return text;
  const brand = FLEETS[id].brand;
  const code = FLEETS[id].code;
  return text
    .replace(/OTZ\s*優質多元車隊/gu, brand)
    .replace(/OTZ\s*車隊/gu, brand)
    .replace(/OTZ(?![-\w])/gu, code);
}

// 等待/取消政策告知文字（依車隊參數動態產生）。cancellation_fee 為 0
// （OTZ 現行）回免費文案；大於 0（NTR/SYD）回等待與取消規則。
// 注意：系統無自動扣款機制，等待費/取消費僅告知客人並供訂單備註，
// 實際收取由真人客服/司機處理，不可宣稱已自動扣款。
export function fleetCancellationPolicyText(fareSettings = {}) {
  const fee = Number(fareSettings.cancellation_fee || 0);
  if (!(fee > 0)) return "取消叫車不收取消費喔，直接跟我們說一聲就可以。";
  const notice = Number(fareSettings.reservation_cancel_notice_minutes || 0);
  const maxWait = Number(fareSettings.waiting_max_minutes || 0);
  return [
    notice > 0
      ? `預約取消請在出發前 ${notice} 分鐘告知喔，${notice} 分鐘內取消或未告知取消，會酌收取消費 ${fee} 元。`
      : `取消會酌收取消費 ${fee} 元喔。`,
    maxWait > 0 ? `司機抵達後等待超過 ${maxWait} 分鐘會先離開，並收取取消費 ${fee} 元。` : ""
  ].filter(Boolean).join("");
}

export function fleetWaitingPolicyText(fareSettings = {}) {
  const fee = Number(fareSettings.cancellation_fee || 0);
  const free = Number(fareSettings.waiting_free_minutes || 0);
  const perMinute = Number(fareSettings.waiting_per_minute || 0);
  const maxWait = Number(fareSettings.waiting_max_minutes || 0);
  if (!(free > 0 || perMinute > 0 || maxWait > 0)) return null;
  return [
    free > 0 ? `司機抵達後有免費 ${free} 分鐘等待時間喔` : "司機抵達後會等您一下喔",
    perMinute > 0 ? `，超過每分鐘 ${perMinute} 元跳表計算` : "",
    maxWait > 0
      ? `；超過 ${maxWait} 分鐘司機將會先離開${fee > 0 ? `，並收取取消費 ${fee} 元` : ""}。`
      : "。"
  ].join("");
}

// 預約確認訊息附帶的取消規則提醒；無取消費車隊回空字串。
export function fleetReservationCancelReminder(fareSettings = {}) {
  const fee = Number(fareSettings.cancellation_fee || 0);
  if (!(fee > 0)) return "";
  const notice = Number(fareSettings.reservation_cancel_notice_minutes || 0);
  return notice > 0
    ? `取消提醒：預約如需取消請在出發前 ${notice} 分鐘告知，${notice} 分鐘內取消或未告知會酌收取消費 ${fee} 元。`
    : `取消提醒：取消會酌收取消費 ${fee} 元。`;
}

// 派單群組司機端參數（與客人報價參數不同）：參數行 + 回程加給。
// 使用者 2026-12-20 提供 SYD：50/20/2、+40回；OTZ 現行：一般群組 60/20/2、
// 專用群組 C72bb… 50/20/2、+20回（維持不變）；NTR 待提供，先沿用 OTZ。
// 可覆寫：settings fleet_dispatch JSON（{ "syd": { "rate": "50/20/2",
// "group_rate": "50/20/2", "return_bonus": 40 } }）或環境變數
// DISPATCH_<車隊>_RATE / _GROUP_RATE / _RETURN_BONUS。
const FLEET_DISPATCH_DEFAULTS = {
  otz: { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 },
  syd: { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 40 },
  ntr: { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 50 }
};

export function fleetDispatchSettings(settings = {}, fleet = "otz", env = process.env) {
  const id = normalizeFleet(fleet);
  const source = settings || {};
  const all = parseMaybeJson(source.fleet_dispatch) || {};
  const perFleet = parseMaybeJson(all[id]) || {};
  const defaults = FLEET_DISPATCH_DEFAULTS[id];
  const pick = (key, envName) => {
    const value = perFleet[key] ?? cleanEnvValue(env[envName]) ?? defaults[key];
    return value === "" || value === undefined || value === null ? defaults[key] : value;
  };
  const bonus = Number(pick("return_bonus", `DISPATCH_${id.toUpperCase()}_RETURN_BONUS`));
  return {
    fleet: id,
    rate: String(pick("rate", `DISPATCH_${id.toUpperCase()}_RATE`)),
    group_rate: String(pick("group_rate", `DISPATCH_${id.toUpperCase()}_GROUP_RATE`)),
    return_bonus: Number.isFinite(bonus) ? bonus : defaults.return_bonus
  };
}

// ---- v5.7.2 司機歸屬車隊 / 每車隊回金 / 車隊篩選統計（純邏輯）----
// 司機歸屬儲存（免 DB migration）：settings.driver_fleets_v572
// （JSON：{ "<driverId>": "otz"|"syd"|"ntr" }）為權威來源；
// drivers.fleet 欄位若已用 database/upgrade_v5_7_2.sql 建立，
// 建立/改車隊時同步鏡像寫入（db.js 在欄位不存在時自動退回），
// 讀取優先序：settings 對照表 > drivers.fleet 欄位 > 預設 otz。
// 既有司機（無對照、無欄位）一律視為 otz，不需回填即可上線。

export function isFleetId(value) {
  return FLEET_IDS.includes(String(value || "").trim().toLowerCase());
}

// 使用者輸入的車隊選擇：未給（undefined/null/空字串）預設 otz；
// 有給但不是 otz/syd/ntr 回 null（呼叫端回 400，不默默改成 otz）。
export function parseFleetSelection(value) {
  if (value === undefined || value === null ||
      String(value).trim() === "") return "otz";
  const fleet = String(value).trim().toLowerCase();
  return FLEET_IDS.includes(fleet) ? fleet : null;
}

// 後台/查詢篩選：未給或 "all" 回 "all"；合法車隊回該車隊；
// 其他值回 null（呼叫端回 400）。
export function parseFleetFilter(value) {
  if (value === undefined || value === null ||
      String(value).trim() === "") return "all";
  const fleet = String(value).trim().toLowerCase();
  if (fleet === "all") return "all";
  return FLEET_IDS.includes(fleet) ? fleet : null;
}

export function parseDriverFleetMap(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const map = {};
  for (const [driverId, fleet] of Object.entries(value)) {
    const id = String(driverId).trim();
    const normalized = String(fleet || "").trim().toLowerCase();
    if (/^\d+$/u.test(id) && FLEET_IDS.includes(normalized)) {
      map[id] = normalized;
    }
  }
  return map;
}

// 司機歸屬車隊：settings 對照表優先，其次 drivers.fleet 欄位
// （選用 migration 後），皆無/不合法視為 otz（既有司機預設）。
export function driverFleet(driver, fleetMap = {}) {
  const mapped = fleetMap?.[String(driver?.id)];
  if (isFleetId(mapped)) return String(mapped).trim().toLowerCase();
  if (isFleetId(driver?.fleet)) {
    return String(driver.fleet).trim().toLowerCase();
  }
  return "otz";
}

export function withDriverFleet(driver, fleetMap = {}) {
  if (!driver || typeof driver !== "object") return driver;
  const fleet = driverFleet(driver, fleetMap);
  return { ...driver, fleet, fleet_brand: fleetBrand(fleet) };
}

// 同車隊判定（顯示/統計用）。v5.7.3 起司機池三車隊共用，
// 此判定不再作為派單/接單/預約的擋單條件。
export function driverMatchesOrderFleet(driver, order, fleetMap = {}) {
  return driverFleet(driver, fleetMap) === orderFleet(order);
}

// v5.7.3 共用司機池：任何歸屬車隊的司機都可接任何車隊訂單；
// 司機歸屬僅保留顯示/統計，費率/低消/回金依訂單所屬車隊計算。
export const SHARED_DRIVER_POOL_FLEETS = [...FLEET_IDS];
export function driverCanTakeOrderFleet(_driver, _order, _fleetMap = {}) {
  return true;
}

// 每車隊回金（使用者定案）：回金 = 應收金額百位數 × multiplier
// + fixed_add，應收先套該車隊低消（OTZ 100 / SYD 150 / NTR 120）
// 再計算。預設：OTZ ×10+0、SYD ×10+40、NTR ×10+50
// （例：應收 970 → OTZ 扣 90、SYD 扣 130、NTR 扣 140）。
// settings.fleet_rebate JSON：
// { "otz": {"multiplier":10,"fixed_add":0},
//   "syd": {"multiplier":10,"fixed_add":40},
//   "ntr": {"multiplier":10,"fixed_add":50} }
// 讀取相容舊寫法數字（視為 multiplier，fixed_add 用該車隊預設）
// 與 JSON 字串；不合法值退回該車隊預設，不讓髒設定亂扣款。
// 司機派單費率（fleetDispatchSettings 既有）：SYD/NTR 50/20/2、
// OTZ 維持既有（一般 60/20/2、專用群組 50/20/2）。
export const FLEET_REBATE_DEFAULTS = {
  otz: { multiplier: 10, fixed_add: 0 },
  syd: { multiplier: 10, fixed_add: 40 },
  ntr: { multiplier: 10, fixed_add: 50 }
};
export const FLEET_REBATE_MAX_MULTIPLIER = 1000;
export const FLEET_REBATE_MAX_FIXED_ADD = 100000;

function validRebateValue(value, max) {
  if (value === undefined || value === null || value === "" ||
      typeof value === "boolean") return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= max
    ? number : undefined;
}

function parseFleetRebateRule(raw, fleet) {
  const defaults = FLEET_REBATE_DEFAULTS[fleet];
  if (raw === undefined || raw === null) return { ...defaults };
  if (typeof raw !== "object") {
    return {
      multiplier: validRebateValue(raw, FLEET_REBATE_MAX_MULTIPLIER) ??
        defaults.multiplier,
      fixed_add: defaults.fixed_add
    };
  }
  return {
    multiplier: validRebateValue(
      raw.multiplier ?? raw.per_hundred ?? raw.value,
      FLEET_REBATE_MAX_MULTIPLIER) ?? defaults.multiplier,
    fixed_add: validRebateValue(
      raw.fixed_add ?? raw.fixed ?? raw.add,
      FLEET_REBATE_MAX_FIXED_ADD) ?? defaults.fixed_add
  };
}

export function parseFleetRebateSettings(settings = {}) {
  const raw = parseMaybeJson(settings?.fleet_rebate) ||
    (settings?.fleet_rebate && typeof settings.fleet_rebate === "object"
      ? settings.fleet_rebate : {});
  return Object.fromEntries(FLEET_IDS.map(id => [
    id, parseFleetRebateRule(raw[id], id)
  ]));
}

export function fleetRebateRule(settings = {}, fleet = "otz") {
  return parseFleetRebateSettings(settings)[normalizeFleet(fleet)];
}

export function fleetRebateMultiplier(settings = {}, fleet = "otz") {
  return fleetRebateRule(settings, fleet).multiplier;
}

// 後台更新 fleet_rebate 驗證：只接受 otz/syd/ntr 鍵；每車隊可給
// 數字（乘數）或 { multiplier, fixed_add } 部分更新，與現值合併。
// multiplier 整數 0–1000、fixed_add 整數 0–100000（皆 0 = 不扣）。
// 回 { value: 合併後完整設定 } 或 { error }。
export function normalizeFleetRebateInput(input, currentSettings = {}) {
  const parsed = parseMaybeJson(input) ||
    (input && typeof input === "object" && !Array.isArray(input)
      ? input : null);
  if (!parsed || !Object.keys(parsed).length) {
    return { error: "fleet_rebate 須為 { otz, syd, ntr } 回金設定物件" };
  }
  const value = parseFleetRebateSettings(currentSettings);
  for (const [key, raw] of Object.entries(parsed)) {
    const fleet = String(key).trim().toLowerCase();
    if (!FLEET_IDS.includes(fleet)) {
      return { error: `fleet_rebate 不支援車隊 ${key}（僅 otz/syd/ntr）` };
    }
    if (raw === null || raw === undefined ||
        (typeof raw === "object" && !Object.keys(raw).length)) {
      return { error: `fleet_rebate.${fleet} 不可為空` };
    }
    const rule = typeof raw === "object" ? raw : { multiplier: raw };
    if ("multiplier" in rule || "per_hundred" in rule || "value" in rule) {
      const multiplier = validRebateValue(
        rule.multiplier ?? rule.per_hundred ?? rule.value,
        FLEET_REBATE_MAX_MULTIPLIER);
      if (multiplier === undefined) {
        return { error: `fleet_rebate.${fleet}.multiplier 須為 0–${FLEET_REBATE_MAX_MULTIPLIER} 整數` };
      }
      value[fleet].multiplier = multiplier;
    }
    if ("fixed_add" in rule || "fixed" in rule || "add" in rule) {
      const fixedAdd = validRebateValue(
        rule.fixed_add ?? rule.fixed ?? rule.add,
        FLEET_REBATE_MAX_FIXED_ADD);
      if (fixedAdd === undefined) {
        return { error: `fleet_rebate.${fleet}.fixed_add 須為 0–${FLEET_REBATE_MAX_FIXED_ADD} 整數` };
      }
      value[fleet].fixed_add = fixedAdd;
    }
    if (!("multiplier" in rule || "per_hundred" in rule ||
          "value" in rule || "fixed_add" in rule || "fixed" in rule ||
          "add" in rule)) {
      return { error: `fleet_rebate.${fleet} 須含 multiplier 或 fixed_add` };
    }
  }
  return { value };
}

// 依車隊篩選清單：filter "all" 全回；fleetOf(row) 回該列車隊。
export function filterByFleet(rows, filter, fleetOf) {
  if (!filter || filter === "all") return [...(rows || [])];
  return (rows || []).filter(row => fleetOf(row) === filter);
}

// 各車隊統計（後台篩選/回金總額）：訂單依 orderFleet、司機依
// driverFleet、回金依訂單附加狀態 extras.rebate.amount 實際扣款
// （extrasByOrderId 為 order_extras_v570；訂單本身帶 rebate 欄位時
// 亦可）。回金總額只計有扣款紀錄者；extras 完成逾 3 天清理後
// 不再計入（呼叫端須揭露此範圍，不假裝全歷史）。
export function summarizeFleetStats({
  orders = [], drivers = [], extrasByOrderId = {},
  driverFleetMap = {}, settings = {}
} = {}) {
  const rebateRules = parseFleetRebateSettings(settings);
  const blank = fleet => ({
    fleet, code: fleetCode(fleet), brand: fleetBrand(fleet),
    rebate_multiplier: rebateRules[fleet].multiplier,
    rebate_fixed_add: rebateRules[fleet].fixed_add,
    drivers: { total: 0, active: 0, available: 0 },
    orders: { total: 0, pending: 0, accepted: 0, completed: 0,
      cancelled: 0, awaiting_customer: 0 },
    rebate_total: 0, rebate_count: 0, completed_fare_total: 0
  });
  const fleets = Object.fromEntries(FLEET_IDS.map(id => [id, blank(id)]));
  for (const driver of drivers || []) {
    const bucket = fleets[driverFleet(driver, driverFleetMap)].drivers;
    bucket.total += 1;
    if (driver.is_active) bucket.active += 1;
    if (driver.is_active && driver.status === "available") {
      bucket.available += 1;
    }
  }
  for (const order of orders || []) {
    const fleet = orderFleet(order);
    const bucket = fleets[fleet];
    bucket.orders.total += 1;
    if (order.status in bucket.orders) bucket.orders[order.status] += 1;
    if (order.status === "completed") {
      bucket.completed_fare_total +=
        Number(order.final_fare || order.estimated_fare) || 0;
    }
    const rebate = extrasByOrderId?.[String(order.id)]?.rebate ||
      order.rebate || null;
    const amount = Number(rebate?.amount);
    if (rebate && Number.isFinite(amount) && amount > 0) {
      bucket.rebate_total += amount;
      bucket.rebate_count += 1;
    }
  }
  const totals = blank("otz");
  totals.fleet = "all";
  totals.code = "ALL";
  totals.brand = "全部車隊";
  totals.rebate_multiplier = null;
  totals.rebate_fixed_add = null;
  for (const fleet of FLEET_IDS) {
    const bucket = fleets[fleet];
    for (const key of Object.keys(totals.drivers)) {
      totals.drivers[key] += bucket.drivers[key];
    }
    for (const key of Object.keys(totals.orders)) {
      totals.orders[key] += bucket.orders[key];
    }
    totals.rebate_total += bucket.rebate_total;
    totals.rebate_count += bucket.rebate_count;
    totals.completed_fare_total += bucket.completed_fare_total;
  }
  return { fleets, totals };
}
