import crypto from "crypto";

// 客人端 v1 手機網頁（v5.9.1）：免 migration。
// 入口開關/客服連結存 settings.guest_web_v590；查單 token 與
// 冪等紀錄存 settings.guest_orders_v590（internal，不回後台設定頁）。
// token 本身為 256-bit 隨機值，查單只認 token，不認訂單流水號。

export const GUEST_CONFIG_SETTING = "guest_web_v590";
export const GUEST_ORDERS_SETTING = "guest_orders_v590";
export const GUEST_SOURCE_LABEL = "客人網頁";
export const GUEST_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const FLEETS = new Set(["otz", "ntr", "syd"]);
const VEHICLE_TYPES = new Set(["standard", "suv", "seven_seater"]);
// v5.11.21 點選式叫車頁：服務類型與備註勾選白名單（自有實作）。
export const GUEST_SERVICE_TYPES = {
  ride: "叫車", reservation: "預約叫車", airport: "機場接送",
  charter: "包車", errand: "跑腿"
};
// 跑腿服務費（使用者 2026-12-23 確認）：車資外加 100 元。
export const GUEST_ERRAND_FEE = 100;
export const GUEST_RIDE_OPTIONS = {
  no_smoke: "無煙車", quiet: "不聊天", no_music: "不要放音樂",
  female_driver: "女司機", baby_car: "寶寶專車",
  child_seat: "兒童安全座椅", senior: "長輩搭乘", pregnant: "孕婦",
  wheelchair: "輪椅", mobility_help: "行動不便需協助",
  pet: "帶寵物", large_luggage: "大件行李"
};
function composeGuestLocation(body, side) {
  const detail = cleanText(body[side], 160);
  // v5.11.47：目前位置是座標標籤不是地址，縣市/行政區下拉殘值
  // 不可拼成「屏東縣目前位置」，否則會蓋掉座標反查地址顯示。
  if (/^(?:我的位置|目前位置|所在位置|位置|定位|地點)$/u.test(detail) ||
      /(?:縣|市)(?:[^縣市]{0,4}(?:鄉|鎮|市|區))?目前位置$/u.test(detail)) {
    return "目前位置";
  }
  const county = cleanText(body[`${side}_county`], 20);
  const district = cleanText(body[`${side}_district`], 20);
  const parts = [county, district, detail].filter(Boolean);
  // 客人已在 detail 寫完整地址時不重複疊加縣市/行政區。
  if (detail && county && detail.includes(county)) return detail;
  return parts.join("");
}

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, " ")
    .replace(/[{}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxLength);
}

function parseMaybeObject(value) {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed : {};
  } catch {
    return {};
  }
}

function cleanHttpsUrl(value) {
  const text = String(value || "").trim().slice(0, 500);
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

// 入口預設關閉：部署後由後台系統設定開啟，避免未公告先被公開流量
// 打進派單。env GUEST_WEB_ENABLED=1 可強制開啟（維運開關）。
export function parseGuestConfig(settings = {}, env = process.env) {
  const raw = parseMaybeObject(settings?.[GUEST_CONFIG_SETTING]);
  const envEnabled = ["1", "true", "on", "yes"].includes(
    String(env.GUEST_WEB_ENABLED || "").trim().toLowerCase());
  const contactUrlsRaw = parseMaybeObject(raw.contact_urls);
  const contactUrls = {};
  for (const fleet of FLEETS) {
    const url = cleanHttpsUrl(contactUrlsRaw[fleet]);
    if (url) contactUrls[fleet] = url;
  }
  // OTZ 官方 LINE 為既有公開客服入口；NTR/SYD 未提供連結前不臆測，
  // 後台可填 contact_url（共用）或 contact_urls（分車隊）。
  if (!contactUrls.otz) {
    contactUrls.otz = "https://line.me/R/ti/p/@167aulmd";
  }
  return {
    enabled: envEnabled || raw.enabled === true,
    // v5.11.61：使用者定案重開叫車頁派群組，移除強制暫停。
    // 強制暫停期間後台儲存一律寫 false，該舊 false 不代表後台
    // 手動關閉，故只有帶 admin_set 標記（重開後後台存的）才
    // 尊重 false；其餘（含舊 false/未設定）預設派進群組。
    dispatch_to_group: raw.dispatch_to_group_admin_set === true
      ? raw.dispatch_to_group === true
      : true,
    contact_url: cleanHttpsUrl(raw.contact_url),
    contact_urls: contactUrls
  };
}

export function normalizeGuestConfigInput(value) {
  const raw = parseMaybeObject(value);
  if (typeof raw.enabled !== "boolean") {
    return { error: "客人網頁入口開關須為 true/false" };
  }
  if (raw.dispatch_to_group != null &&
      typeof raw.dispatch_to_group !== "boolean") {
    return { error: "叫車頁派群組開關須為 true/false" };
  }
  const contactUrl = cleanHttpsUrl(raw.contact_url);
  if (raw.contact_url && !contactUrl) {
    return { error: "客服連結須為 https 網址" };
  }
  const contactUrlsRaw = parseMaybeObject(raw.contact_urls);
  const contactUrls = {};
  for (const [fleet, url] of Object.entries(contactUrlsRaw)) {
    if (!FLEETS.has(fleet)) return { error: "客服連結車隊不正確" };
    const cleaned = cleanHttpsUrl(url);
    if (url && !cleaned) return { error: "客服連結須為 https 網址" };
    if (cleaned) contactUrls[fleet] = cleaned;
  }
  return {
    value: {
      enabled: raw.enabled,
      // v5.11.61 重開：後台開關恢復，儲存值即生效；未帶值預設
      // 開。admin_set 標記區分手動關閉與強制暫停留下的舊 false。
      dispatch_to_group: raw.dispatch_to_group !== false,
      dispatch_to_group_admin_set: true,
      contact_url: contactUrl,
      contact_urls: contactUrls
    }
  };
}

export function guestContactUrl(config, fleet) {
  return config?.contact_urls?.[fleet] || config?.contact_url || "";
}

export function normalizeGuestRideInput(body = {}, now = new Date()) {
  // 客人頁不選車隊：未帶 fleet 預設 OTZ；專屬連結 ?fleet=syd/ntr 由頁面
  // 帶入，後端仍驗證，亂填的車隊代碼直接拒絕。
  const fleet = String(body.fleet || "otz").trim().toLowerCase();
  if (!FLEETS.has(fleet)) return { error: "叫車連結不正確，請聯絡客服取得正確連結" };

  // v5.11.61：先解析座標——有目前位置座標時上車文字可空，
  // 座標本身就是上車點，不因前端沒回填文字被擋。
  let earlyPickupLocation = null;
  if (body.pickup_location && typeof body.pickup_location === "object") {
    const lat = Number(body.pickup_location.latitude);
    const lng = Number(body.pickup_location.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) &&
        lat >= 21.75 && lat <= 25.35 && lng >= 120 && lng <= 122) {
      earlyPickupLocation = { latitude: lat, longitude: lng };
    }
  }
  // v5.11.69：叫車頁上車/備註/需求開頭「測試單」只派測試單群組。
  const testPrefix = /^測試單(?=$|[，,、:：\s])/u;
  const stripTest = value => String(value || "")
    .replace(/^測試單[，,、:：\s]*/u, "").trim();
  const rawPickupDetail = cleanText(body.pickup, 160);
  const pickupDetail = stripTest(rawPickupDetail);
  const pickup = earlyPickupLocation &&
      (!pickupDetail || /^(?:我的位置|目前位置|所在位置|位置|定位|地點)$/u.test(pickupDetail))
    ? "目前位置"
    : composeGuestLocation({ ...body, pickup: pickupDetail }, "pickup") ||
      (earlyPickupLocation ? "目前位置" : "");
  // v5.11.27：下車點非必填（使用者定案）。明細空白即視為未提供，
  // 縣市/行政區下拉殘值不拼成假下車點；有填才驗完整度與同點。
  const destination = cleanText(body.destination, 160)
    ? composeGuestLocation(body, "destination") : "";
  if (pickup.length < 2) return { error: "請輸入上車地點" };
  if (destination && destination.length < 2) {
    return { error: "下車地點不完整，請補完整或清空不填" };
  }
  if (destination && pickup === destination) {
    return { error: "上車與下車地點不可相同" };
  }

  const serviceType = String(body.service_type || "ride").trim();
  if (!Object.hasOwn(GUEST_SERVICE_TYPES, serviceType)) {
    return { error: "服務類型不正確" };
  }
  if (serviceType === "charter") {
    return {
      error: "包車／來回行程請聯絡客服由真人確認時間與報價，不在此直接下單",
      code: "GUEST_HUMAN_REQUIRED"
    };
  }
  const adults = body.adults == null ? null : Number(body.adults);
  const children = body.children == null ? 0 : Number(body.children);
  if ((adults != null && (!Number.isInteger(adults) || adults < 1 || adults > 20)) ||
      !Number.isInteger(children) || children < 0 || children > 20) {
    return { error: "乘車人數不正確" };
  }
  const passengers = adults == null
    ? Number(body.passengers ?? 1) : adults + children;
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 20) {
    return { error: "人數不正確" };
  }
  if (passengers >= 8) {
    return {
      error: "8 人以上請聯絡客服由真人確認車輛",
      code: "GUEST_HUMAN_REQUIRED"
    };
  }

  const vehicleType = String(body.vehicle_type || "standard").trim();
  if (!VEHICLE_TYPES.has(vehicleType)) return { error: "車型不正確" };

  const luggage = Number(body.luggage ?? 0);
  if (!Number.isInteger(luggage) || luggage < 0 || luggage > 20) {
    return { error: "行李件數不正確" };
  }

  // v5.10.0：客人頁不收姓名，後端不要求、不儲存、不顯示。
  const phone = String(body.phone || "").replace(/[\s()-]/gu, "").trim();
  if (!/^09\d{8}$/u.test(phone) && !/^0\d{8,9}$/u.test(phone)) {
    return { error: "請輸入正確聯絡電話（司機聯絡用）" };
  }

  const optionKeys = Array.isArray(body.options)
    ? [...new Set(body.options.map(v => String(v || "").trim())
        .filter(v => Object.hasOwn(GUEST_RIDE_OPTIONS, v)))]
    : [];
  const optionLabels = optionKeys.map(v => GUEST_RIDE_OPTIONS[v]);
  const rawNeedsText = cleanText(body.needs, 300);
  const needsText = stripTest(rawNeedsText);
  const needs = [...optionLabels, needsText].filter(Boolean).join("、").slice(0, 300);
  const rawNote = cleanText(body.note, 300);
  const note = stripTest(rawNote);
  const isTestOrder = testPrefix.test(rawPickupDetail) ||
    testPrefix.test(rawNote) || testPrefix.test(rawNeedsText);
  let pickupLocation = null;
  if (body.pickup_location && typeof body.pickup_location === "object") {
    const lat = Number(body.pickup_location.latitude);
    const lng = Number(body.pickup_location.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
        lat < 21.75 || lat > 25.35 || lng < 120 || lng > 122) {
      return { error: "目前位置不在服務範圍，請改填上車地址" };
    }
    pickupLocation = { latitude: lat, longitude: lng };
  }

  const mode = serviceType === "reservation"
    ? "reservation" : String(body.mode || "now").trim();
  if (!["now", "reservation"].includes(mode)) return { error: "時間類型不正確" };
  let scheduledAt = null;
  if (mode === "reservation") {
    const ms = Date.parse(String(body.scheduled_at || ""));
    if (!Number.isFinite(ms)) return { error: "請選擇預約日期與時間" };
    if (ms < now.getTime() - 5 * 60 * 1000) {
      return { error: "預約時間已過去，請重新選擇" };
    }
    if (ms > now.getTime() + 30 * 24 * 60 * 60 * 1000) {
      return { error: "預約時間最多 30 天內" };
    }
    scheduledAt = new Date(ms).toISOString();
  }

  return {
    value: {
      fleet,
      service_type: serviceType,
      service_label: GUEST_SERVICE_TYPES[serviceType],
      service_fee: serviceType === "errand" ? GUEST_ERRAND_FEE : 0,
      pickup,
      destination,
      has_destination: Boolean(destination),
      pickup_location: pickupLocation,
      adults: adults ?? passengers,
      children,
      passengers,
      options: optionKeys,
      option_labels: optionLabels,
      vehicle_type: vehicleType,
      luggage,
      phone,
      needs,
      note,
      is_test_order: isTestOrder,
      mode,
      scheduled_at: scheduledAt
    }
  };
}

export function normalizeIdempotencyKey(value) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9_-]{16,128}$/u.test(key) ? key : "";
}

export function guestRequestHash(input) {
  return crypto.createHash("sha256")
    .update(JSON.stringify(input)).digest("hex");
}

export function guestTokenHash(token) {
  return crypto.createHash("sha256")
    .update(String(token || "")).digest("hex");
}

export function isGuestAccessToken(value) {
  return /^[A-Za-z0-9_-]{32,128}$/u.test(String(value || "").trim());
}

// 滑動窗限流（記憶體、單 instance）：公開端點防刷報價/下單/查單。
export function createGuestRateLimiter() {
  const windows = new Map();
  return {
    check(key, limit, windowMs, now = Date.now()) {
      const hits = (windows.get(key) || []).filter(t => now - t < windowMs);
      if (hits.length >= limit) {
        windows.set(key, hits);
        return {
          ok: false,
          retry_after_seconds: Math.max(1,
            Math.ceil((hits[0] + windowMs - now) / 1000))
        };
      }
      hits.push(now);
      windows.set(key, hits);
      if (windows.size > 5000) {
        for (const [k, v] of windows) {
          if (!v.length || now - v[v.length - 1] > windowMs) windows.delete(k);
        }
      }
      return { ok: true, retry_after_seconds: 0 };
    }
  };
}

export function parseGuestOrdersState(settings = {}) {
  const raw = parseMaybeObject(settings?.[GUEST_ORDERS_SETTING]);
  return {
    by_token_hash: parseMaybeObject(raw.by_token_hash),
    by_idempotency: parseMaybeObject(raw.by_idempotency)
  };
}

// 清理逾 30 天紀錄並封頂，避免 settings blob 無限膨脹。
export function pruneGuestOrdersState(state, now = Date.now()) {
  const cutoff = now - GUEST_TOKEN_TTL_MS;
  for (const map of [state.by_token_hash, state.by_idempotency]) {
    for (const [key, record] of Object.entries(map)) {
      const created = Date.parse(record?.created_at || "");
      if (!Number.isFinite(created) || created < cutoff) delete map[key];
    }
    const entries = Object.entries(map)
      .sort((a, b) => String(b[1]?.created_at || "")
        .localeCompare(String(a[1]?.created_at || "")));
    for (const [key] of entries.slice(5000)) delete map[key];
  }
  return state;
}

export function isGuestOrder(order, extras = {}) {
  if (extras?.guest?.source === "guest_web") return true;
  return /(?:^|\n)來源[：:]客人網頁(?:\n|$)/u
    .test(String(order?.ride_details || ""));
}

export function orderSourceLabel(order, extras = {}) {
  if (isGuestOrder(order, extras)) return GUEST_SOURCE_LABEL;
  const details = String(order?.ride_details || "");
  if (/^百回\+30(?:\r?\n|$)/u.test(details)) return "接單群組";
  if (order?.customer_line_id) return "LINE 客服";
  return "後台／系統";
}

// 客人看的狀態：LINE 群組接單在既有系統會把訂單標 completed
// （結案=已派車），客人端以 guest_claim 還原為已接單/已抵達，
// 不誤報行程完成；司機 App/後台完成（finished_at/boarded）才顯示完成應收。
export function guestOrderPhase(order, extras = {}) {
  if (!order) return "unknown";
  if (order.status === "cancelled" || order.cancelled_at) return "cancelled";
  const lineGroupClaim = extras?.guest_claim?.source === "line_group";
  if (order.status === "completed" || order.completed_at) {
    if (lineGroupClaim && !extras?.finished_at && !extras?.boarded_at) {
      return extras?.arrived_at ? "arrived" : "accepted";
    }
    return "completed";
  }
  if (extras?.boarded_at) return "boarded";
  if (extras?.arrived_at) return "arrived";
  if (order.status === "accepted" || extras?.guest_claim) return "accepted";
  if (order.status === "pending") return "searching";
  return "searching";
}

export const GUEST_PHASE_LABELS = {
  searching: "尋車中",
  accepted: "司機已接單",
  arrived: "司機已抵達",
  boarded: "行程進行中",
  completed: "行程完成",
  cancelled: "已取消",
  unknown: "狀態確認中"
};

export function guestCanCancel(order, extras = {}) {
  const phase = guestOrderPhase(order, extras);
  return ["searching", "accepted"].includes(phase) &&
    !extras?.arrived_at && !extras?.boarded_at;
}

// 取消費只記錄不線上扣款：SYD/NTR 預約出發前 20 分鐘內取消 200，
// OTZ 免費；費率參數由 fleetFareSettings 帶入。
export function guestCancellationFee(order, fareSettings = {}, now = Date.now()) {
  const fee = Math.max(0, Number(fareSettings.cancellation_fee) || 0);
  if (!fee || !order?.is_reservation) return 0;
  const scheduledMs = Date.parse(order.scheduled_at || "");
  if (!Number.isFinite(scheduledMs)) return 0;
  const noticeMinutes =
    Number(fareSettings.reservation_cancel_notice_minutes) || 20;
  return scheduledMs - now < noticeMinutes * 60 * 1000 ? fee : 0;
}

export function buildGuestRideDetails(input, idempotencyHash) {
  const lines = [
    input.is_test_order ? "測試單" : null,
    `來源：${GUEST_SOURCE_LABEL}`,
    input.service_label ? `服務類型：${input.service_label}` : null,
    input.service_type === "errand" ? "跑腿費用：+100 元" : null,
    input.has_destination === false
      ? "車資：待提供下車地點後試算" : null,
    input.adults != null
      ? `乘車人數：大人 ${input.adults}、小孩 ${input.children || 0}` : null,
    input.option_labels?.length
      ? `勾選需求：${input.option_labels.join("、")}` : null,
    input.pickup_location ? "上車方式：使用目前位置" : null,
    input.luggage > 0 ? `行李：${input.luggage} 件` : null,
    (() => { const opts = new Set(input.option_labels || []);
      const extra = String(input.needs || "").split("、").map(x => x.trim())
        .filter(x => x && !opts.has(x));
      return extra.length ? `特殊需求：${[...new Set(extra)].join("、")}` : null; })(),
    input.note ? `備註：${input.note}` : null,
    // 冪等標記只存 hash，settings 紀錄遺失時可由訂單反查防重複建單；
    // 派單訊息會過濾此行（sanitizeRideDetailsForDispatch）。
    `客人網頁冪等：${String(idempotencyHash || "").slice(0, 32)}`
  ];
  return lines.filter(Boolean).join("\n");
}

// ── 客人註冊/登入（v5.10.0）────────────────────────────────────────
// 帳號存 settings.guest_accounts_v5100（internal，不回後台設定頁），
// 無 DB migration。密碼只存 scrypt 雜湊（隨機 salt），不存明文；
// session 只存 token 的 SHA-256，30 天到期。免註冊下單保留。
export const GUEST_ACCOUNTS_SETTING = "guest_accounts_v5100";
export const GUEST_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const GUEST_LOGIN_MAX_FAILURES = 5;
export const GUEST_LOGIN_LOCK_MS = 15 * 60 * 1000;
export const GUEST_FAVORITES_MAX = 10;
export const GUEST_HISTORY_MAX = 100;

export function normalizeGuestPhone(value) {
  const phone = String(value || "").replace(/[\s()-]/gu, "").trim()
    .replace(/^\+886/u, "0");
  return /^09\d{8}$/u.test(phone) ? phone : "";
}

export function validateGuestPassword(value) {
  const password = String(value || "");
  if (password.length < 8) return "密碼至少 8 個字元";
  if (password.length > 64) return "密碼最多 64 個字元";
  return "";
}

export function hashGuestPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64,
    { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$16384$${salt}$${hash}`;
}

export function verifyGuestPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  if (!Number.isInteger(n) || n < 1024 || n > 65536) return false;
  try {
    const hash = crypto.scryptSync(String(password || ""), parts[2], 64,
      { N: n, r: 8, p: 1 });
    const expected = Buffer.from(parts[3], "hex");
    return expected.length === hash.length &&
      crypto.timingSafeEqual(hash, expected);
  } catch {
    return false;
  }
}

export function parseGuestAccountsState(settings = {}) {
  const raw = parseMaybeObject(settings?.[GUEST_ACCOUNTS_SETTING]);
  return {
    accounts: parseMaybeObject(raw.accounts),
    sessions: parseMaybeObject(raw.sessions),
    login_failures: parseMaybeObject(raw.login_failures),
    // v5.11.0 LINE Login：userId -> account key 索引；oauth_states 只存
    // state 的 SHA-256（key）與 nonce/到期，state 原文不落 DB。
    line_index: parseMaybeObject(raw.line_index),
    oauth_states: parseMaybeObject(raw.oauth_states)
  };
}

export function pruneGuestAccountsState(state, now = Date.now()) {
  for (const [key, session] of Object.entries(state.sessions)) {
    const expires = Date.parse(session?.expires_at || "");
    if (!Number.isFinite(expires) || expires < now) delete state.sessions[key];
  }
  for (const [key, oauth] of Object.entries(state.oauth_states || {})) {
    const expires = Date.parse(oauth?.expires_at || "");
    if (!Number.isFinite(expires) || expires < now) delete state.oauth_states[key];
  }
  for (const [key, failure] of Object.entries(state.login_failures)) {
    const lockedUntil = Date.parse(failure?.locked_until || "");
    const last = Date.parse(failure?.last_at || "");
    if ((!Number.isFinite(lockedUntil) || lockedUntil < now) &&
        (!Number.isFinite(last) || now - last > GUEST_LOGIN_LOCK_MS)) {
      delete state.login_failures[key];
    }
  }
  return state;
}

export function normalizeGuestFavorite(body = {}) {
  const address = cleanText(body.address, 160);
  const label = cleanText(body.label, 40) || address.slice(0, 20);
  if (address.length < 2) return { error: "請輸入常用地址" };
  return { value: { label, address } };
}

export function publicGuestAccount(account) {
  if (!account) return null;
  return {
    phone: account.phone || null,
    display_name: account.display_name || null,
    line_linked: Boolean(account.line_user_id),
    favorites: Array.isArray(account.favorites) ? account.favorites : [],
    created_at: account.created_at || null
  };
}

// ── LINE Login（v5.11.0）────────────────────────────────────────────
// env LINE_LOGIN_CHANNEL_ID / LINE_LOGIN_CHANNEL_SECRET 未設定時停用，
// 客人頁隱藏按鈕、維持手機+密碼。callback URL 可用
// LINE_LOGIN_CALLBACK_URL 明確指定，否則由請求 host 推導。
export const GUEST_LINE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export function lineLoginConfig(env = process.env) {
  const channelId = String(env.LINE_LOGIN_CHANNEL_ID || "").trim();
  const channelSecret = String(env.LINE_LOGIN_CHANNEL_SECRET || "").trim();
  const callbackUrl = cleanHttpsUrl(env.LINE_LOGIN_CALLBACK_URL) ||
    (String(env.LINE_LOGIN_CALLBACK_URL || "").trim().startsWith("http://localhost")
      ? String(env.LINE_LOGIN_CALLBACK_URL).trim() : "");
  return {
    enabled: Boolean(channelId && channelSecret),
    channel_id: channelId,
    channel_secret: channelSecret,
    callback_url: callbackUrl
  };
}

export function buildLineAuthorizeUrl({ channelId, redirectUri, state, nonce }) {
  const url = new URL("https://access.line.me/oauth2/v2.1/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", channelId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("scope", "profile openid");
  url.searchParams.set("nonce", nonce);
  return url.toString();
}

// LINE verify endpoint 回傳的 claims 再做一次本地檢查：iss/aud/exp/nonce/sub。
export function validateLineIdTokenClaims(claims, channelId, nonce,
  nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!claims || typeof claims !== "object") return "";
  if (claims.iss !== "https://access.line.me") return "";
  if (String(claims.aud || "") !== String(channelId || "")) return "";
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) <= nowSeconds) return "";
  if (nonce && claims.nonce !== nonce) return "";
  const sub = String(claims.sub || "").trim();
  return /^[A-Za-z0-9_-]{8,128}$/u.test(sub) ? sub : "";
}

// LINE 登入建/登入/綁定帳號：歷史訂單與常用地址都在同一 account 物件，
// 手機帳號登入中綁 LINE 後共用同一份；未登入則建 line:<userId> 帳號。
export function resolveLineGuestAccount(state, { lineUserId, displayName = "",
  linkAccountId = "", nowIso = new Date().toISOString() } = {}) {
  state.line_index = state.line_index || {};
  let existingKey = state.line_index[lineUserId] || "";
  if (!existingKey || !state.accounts[existingKey]) {
    existingKey = Object.keys(state.accounts)
      .find(key => state.accounts[key]?.line_user_id === lineUserId) || "";
  }
  const cleanName = cleanText(displayName, 60);
  if (linkAccountId && state.accounts[linkAccountId]) {
    const account = state.accounts[linkAccountId];
    if ((existingKey && existingKey !== linkAccountId) ||
        (account.line_user_id && account.line_user_id !== lineUserId)) {
      return { conflict: true };
    }
    account.id = linkAccountId;
    account.line_user_id = lineUserId;
    if (cleanName) account.display_name = cleanName;
    account.favorites = Array.isArray(account.favorites) ? account.favorites : [];
    account.order_ids = Array.isArray(account.order_ids) ? account.order_ids : [];
    state.line_index[lineUserId] = linkAccountId;
    return { dirty: true, linked: true, account_key: linkAccountId, account };
  }
  if (existingKey) {
    const account = state.accounts[existingKey];
    account.id = existingKey;
    account.line_user_id = lineUserId;
    if (cleanName) account.display_name = cleanName;
    account.favorites = Array.isArray(account.favorites) ? account.favorites : [];
    account.order_ids = Array.isArray(account.order_ids) ? account.order_ids : [];
    state.line_index[lineUserId] = existingKey;
    return { dirty: true, account_key: existingKey, account };
  }
  const accountKey = `line:${lineUserId}`;
  state.accounts[accountKey] = {
    id: accountKey, phone: null, line_user_id: lineUserId,
    display_name: cleanName || null,
    favorites: [], order_ids: [], created_at: nowIso
  };
  state.line_index[lineUserId] = accountKey;
  return { dirty: true, created: true, account_key: accountKey,
    account: state.accounts[accountKey] };
}
