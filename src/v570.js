// v5.7.0 後端大改版純邏輯（無 DB / 無網路，方便單元測試）：
// 抵達通知防重複、等候催客與等候費、取消費記錄、軌跡保存限制、
// 司機後台聊天照片驗證、儲值回金計算與餘額門檻、後台事件組裝。
// 持久化方式（免 migration）：
// - 錢包餘額與訂單附加狀態（arrived/urge/未讀等）存 settings JSON
//   （driver_wallets_v570 / order_extras_v570，沿用 driver_miss_state 模式）
// - 聊天訊息（含照片 base64）與行程軌跡存 audit_logs.details
//   （action=order.chat / order.track），逐訂單查詢，不進 settings 熱路徑。
// v5.7.2：回金依訂單車隊（settings.fleet_rebate，預設 OTZ ×10+0、SYD ×10+40、NTR ×10+50）、
// 單人遞補派單只派同車隊司機（司機 fleet 由呼叫端以 settings
// driver_fleets_v572 對照表補上，未補/舊司機視為 otz）。

import { isFleetId, orderFleet } from "./fleets.js";

export const WAITING_FREE_MINUTES = 5; // 抵達後緩衝：5 分鐘內催客拒絕
export const WAITING_PER_MINUTE = 2; // 第一次催客後等候費每分鐘 2 元
export const WAITING_MAX_MINUTES = 15; // 總等候逾 15 分鐘司機可取消
export const URGE_MAX_COUNT = 2; // 催客最多兩次
export const URGE_MIN_INTERVAL_MS = 2 * 60 * 1000; // 兩次催客至少間隔 2 分鐘
export const WALLET_LOW_BALANCE = 100; // 餘額低於 100 標記 low_balance
export const CHAT_IMAGE_MAX_BYTES = 1024 * 1024; // 照片上限 1MB（解碼後）
export const CHAT_TEXT_MAX_LENGTH = 1000;
export const TRACK_MAX_POINTS = 2000; // 軌跡保存筆數上限（超量等距抽稀）
export const TRACK_MAX_INPUT_POINTS = 5000; // 上傳筆數硬上限
export const TRACK_RETENTION_MS = 3 * 24 * 60 * 60 * 1000; // 軌跡保存 3 天

// 取消費（只記錄不自動收費）：SYD/NTR 200，OTZ 免費。
export function cancellationFeeForFleet(fleet) {
  const id = String(fleet || "otz").trim().toLowerCase();
  return id === "syd" || id === "ntr" ? 200 : 0;
}

// 回金：應收金額百位數 × 乘數 + 固定加額（v5.7.2 使用者定案：
// OTZ ×10+0、SYD ×10+40、NTR ×10+50；應收 970 → 90/130/140）。
// 呼叫端先把應收套該車隊低消（OTZ100/SYD150/NTR120）再傳入；
// 應收 <=0/非數字回 0。不合法乘數/加額退回預設 10/0。
export function rebateForFare(fare, multiplier = 10, fixedAdd = 0) {
  const amount = Number(fare);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const rate = Number(multiplier);
  const safeRate = Number.isFinite(rate) && rate >= 0 ? rate : 10;
  const fixed = Number(fixedAdd);
  const safeFixed = Number.isFinite(fixed) && fixed >= 0 ? fixed : 0;
  return Math.round(Math.floor(amount / 100) * safeRate + safeFixed);
}

// 錢包摘要：餘額 <=0 不可接單；低於 100 標記 low_balance 供 App 通知。
export function walletSummary(balance) {
  const value = Number.isFinite(Number(balance)) ? Math.trunc(Number(balance)) : 0;
  return {
    balance: value,
    low_balance: value < WALLET_LOW_BALANCE,
    can_accept: value > 0
  };
}

// 接單餘額檢查：餘額須 >0 且足以扣該單預估回金。預估應收先套
// 該車隊低消（minFare）再依乘數+固定加額估算；未給低消且無預估
// 車資時回金估 0、只看餘額 >0。實際扣款以完成應收（套低消）為準，
// 可能扣到負數，之後不可再接單直到加值。
export function walletCanAcceptOrder(balance, estimatedFare,
    multiplier = 10, fixedAdd = 0, minFare = 0) {
  const summary = walletSummary(balance);
  const effectiveFare = Math.max(
    Number(estimatedFare) || 0, Number(minFare) || 0);
  const estimatedRebate = rebateForFare(effectiveFare, multiplier, fixedAdd);
  return {
    ...summary,
    estimated_rebate: estimatedRebate,
    ok: summary.balance > 0 && summary.balance >= estimatedRebate
  };
}

// 客人 LINE id 剝除車隊前綴（ntr:Uxxx / syd:Uxxx / otz:Uxxx → Uxxx），
// LINE push API 只認原始 id；推播須用該訂單車隊的官方帳號 token。
export function stripFleetPrefixFromLineId(lineId) {
  return String(lineId || "").trim().replace(/^(?:otz|ntr|syd)[:：]/iu, "");
}

export function buildArrivalMessage({ fleetBrand, orderNoText, plate, color } = {}) {
  const lines = [
    "🚖 車輛已抵達",
    orderNoText ? `訂單：${orderNoText}` : null,
    plate || color
      ? `車牌/顏色：${plate || "-"}/${color || "-"}`
      : null,
    "司機已在上車地點等候，請盡快上車，謝謝。"
  ].filter(Boolean);
  return lines.join("\n");
}

// 抵達推播防重複：已成功推播（或無客人 id 跳過）不再推；
// 明確失敗可重試，上限 3 次（避免 LINE 額度被重複消耗）。
export function shouldNotifyArrival(extras) {
  const status = extras?.arrived_notify_status || null;
  if (status === "sent" || status === "skipped_no_customer") {
    return { notify: false, reason: status };
  }
  const attempts = Number(extras?.arrived_notify_attempts) || 0;
  if (attempts >= 3) return { notify: false, reason: "max_attempts" };
  return { notify: true, reason: status === "failed" ? "retry" : "first" };
}

// 等候費：第一次催客後起算，每分鐘 2 元，不足一分鐘以一分鐘計；
// 上限 120 分鐘防髒資料。endedAt 為客人上車（或完成/取消）時間。
export function computeWaitingFee({ firstUrgeAt, endedAt } = {}) {
  const start = Date.parse(firstUrgeAt || "");
  const end = Date.parse(endedAt || "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { waiting_minutes: 0, waiting_fee: 0 };
  }
  const minutes = Math.min(Math.ceil((end - start) / 60000), 120);
  return { waiting_minutes: minutes, waiting_fee: minutes * WAITING_PER_MINUTE };
}

// 催客驗證（防作弊）：須先抵達、抵達後 5 分鐘緩衝內拒絕、
// 最多兩次、兩次間隔至少 2 分鐘、客人已上車不可催。
export function evaluateUrge(extras, nowMs = Date.now()) {
  if (!extras?.arrived_at) {
    return { ok: false, code: "NOT_ARRIVED", error: "尚未記錄抵達，請先按「我到了」" };
  }
  if (extras.boarded_at) {
    return { ok: false, code: "ALREADY_BOARDED", error: "客人已上車，不需催客" };
  }
  const urgeCount = Number(extras.urge_count) || 0;
  if (urgeCount >= URGE_MAX_COUNT) {
    return { ok: false, code: "URGE_LIMIT", error: "催客已達上限（最多兩次）" };
  }
  const arrivedMs = Date.parse(extras.arrived_at);
  const freeUntil = arrivedMs + WAITING_FREE_MINUTES * 60000;
  if (nowMs < freeUntil) {
    return {
      ok: false, code: "WAITING_BUFFER",
      error: `抵達後 ${WAITING_FREE_MINUTES} 分鐘內為免費等候緩衝，暫不可催客`,
      retry_after_seconds: Math.ceil((freeUntil - nowMs) / 1000)
    };
  }
  const lastUrgeMs = Date.parse(
    (Array.isArray(extras.urge_at) && extras.urge_at[extras.urge_at.length - 1]) || "");
  if (Number.isFinite(lastUrgeMs) && nowMs - lastUrgeMs < URGE_MIN_INTERVAL_MS) {
    return {
      ok: false, code: "URGE_TOO_SOON",
      error: "兩次催客至少間隔 2 分鐘",
      retry_after_seconds: Math.ceil((URGE_MIN_INTERVAL_MS - (nowMs - lastUrgeMs)) / 1000)
    };
  }
  return { ok: true, urge_count: urgeCount + 1 };
}

// 等候狀態摘要（供司機訂單 API / App 顯示）。
export function waitingStatus(extras, nowMs = Date.now()) {
  const arrivedAt = extras?.arrived_at || null;
  const urgeCount = Number(extras?.urge_count) || 0;
  const boardedAt = extras?.boarded_at || null;
  const firstUrgeAt = extras?.first_urge_at || null;
  const arrivedMs = Date.parse(arrivedAt || "");
  const waitedMs = Number.isFinite(arrivedMs)
    ? Math.max(0, (boardedAt ? Date.parse(boardedAt) : nowMs) - arrivedMs) : 0;
  const fee = boardedAt && Number.isFinite(Number(extras?.waiting_fee))
    ? { waiting_minutes: Number(extras.waiting_minutes) || 0,
        waiting_fee: Number(extras.waiting_fee) || 0 }
    : computeWaitingFee({
        firstUrgeAt,
        endedAt: boardedAt || new Date(nowMs).toISOString()
      });
  return {
    arrived_at: arrivedAt,
    boarded_at: boardedAt,
    urge_count: urgeCount,
    urge_max: URGE_MAX_COUNT,
    first_urge_at: firstUrgeAt,
    waited_seconds: Math.floor(waitedMs / 1000),
    waiting_minutes: fee.waiting_minutes,
    waiting_fee: fee.waiting_fee,
    waiting_per_minute: WAITING_PER_MINUTE,
    free_until: Number.isFinite(arrivedMs)
      ? new Date(arrivedMs + WAITING_FREE_MINUTES * 60000).toISOString() : null,
    can_urge: evaluateUrge(extras || {}, nowMs).ok,
    can_cancel_waiting: Boolean(arrivedAt && !boardedAt &&
      waitedMs > WAITING_MAX_MINUTES * 60000),
    cancel_available_at: Number.isFinite(arrivedMs)
      ? new Date(arrivedMs + WAITING_MAX_MINUTES * 60000).toISOString() : null
  };
}

// 軌跡清理：只留合法座標點（lat/lng 範圍、時間可解析），
// 超過保存上限等距抽稀（保留起訖點與路線形狀，不截尾）。
export function sanitizeTrack(points) {
  if (!Array.isArray(points)) return { points: [], input_count: 0, rejected: 0 };
  const cleaned = [];
  let rejected = 0;
  for (const point of points) {
    const lat = Number(point?.lat ?? point?.latitude);
    const lng = Number(point?.lng ?? point?.longitude);
    const atRaw = point?.at ?? point?.timestamp ?? point?.time;
    const at = typeof atRaw === "number" ? atRaw : Date.parse(atRaw || "");
    if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat) > 90 || Math.abs(lng) > 180 || !Number.isFinite(at)) {
      rejected += 1;
      continue;
    }
    const accuracy = Number(point?.accuracy);
    cleaned.push({
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      at: Math.trunc(at),
      ...(Number.isFinite(accuracy) && accuracy >= 0
        ? { accuracy: Math.round(accuracy) } : {})
    });
  }
  let stored = cleaned;
  if (cleaned.length > TRACK_MAX_POINTS) {
    stored = [];
    const step = (cleaned.length - 1) / (TRACK_MAX_POINTS - 1);
    for (let i = 0; i < TRACK_MAX_POINTS; i += 1) {
      stored.push(cleaned[Math.round(i * step)]);
    }
  }
  return { points: stored, input_count: points.length, rejected };
}

const CHAT_IMAGE_TYPES = {
  "image/jpeg": bytes => bytes.length > 3 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/png": bytes => bytes.length > 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
  "image/webp": bytes => bytes.length > 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
};

// 聊天輸入驗證：文字（<=1000 字）與/或照片（base64，解碼後 <=1MB，
// 只允許 jpeg/png/webp 且 magic bytes 須與宣告型別一致，防偽造副檔名）。
// 接受 { text, image_base64, image_mime } / { text, image: { mime, data_base64 } }
// / { text, image_data_url: "data:image/png;base64,..." }。
export function validateChatInput(body = {}) {
  const text = String(body.text || "").trim();
  if (text.length > CHAT_TEXT_MAX_LENGTH) {
    return { error: `訊息文字最多 ${CHAT_TEXT_MAX_LENGTH} 字` };
  }
  let mime = String(body.image_mime || body.image?.mime || "").trim().toLowerCase();
  let base64 = String(
    body.image_base64 || body.image?.data_base64 || body.image?.base64 || "").trim();
  const dataUrl = String(body.image_data_url || body.image?.data_url || "").trim();
  if (!base64 && dataUrl) {
    const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/su);
    if (!match) return { error: "照片格式不正確" };
    mime = match[1].trim().toLowerCase();
    base64 = match[2].trim();
  }
  if (!text && !base64) return { error: "請輸入訊息或附上照片" };
  if (!base64) return { text, image: null };
  if (!CHAT_IMAGE_TYPES[mime]) {
    return { error: "照片只允許 JPG / PNG / WebP" };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(base64.replace(/\s/gu, ""))) {
    return { error: "照片 base64 格式不正確" };
  }
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) return { error: "照片內容為空" };
  if (bytes.length > CHAT_IMAGE_MAX_BYTES) {
    return { error: "照片大小上限 1MB，請壓縮後再傳" };
  }
  if (!CHAT_IMAGE_TYPES[mime](bytes)) {
    return { error: "照片內容與型別不符" };
  }
  return {
    text,
    image: { mime, size: bytes.length, data_base64: bytes.toString("base64") }
  };
}

// 訂單附加狀態清理：完成/取消超過 3 天（與訂單清理同步）或
// 超過 7 天未更新的殘留項目移除，避免 settings 無限膨脹。
export function pruneOrderExtras(state, nowMs = Date.now()) {
  const source = state && typeof state === "object" && !Array.isArray(state)
    ? state : {};
  const kept = {};
  let pruned = 0;
  for (const [orderId, extras] of Object.entries(source)) {
    const finishedMs = Date.parse(extras?.finished_at || "");
    const updatedMs = Date.parse(extras?.updated_at || "");
    const expired = (Number.isFinite(finishedMs) &&
        nowMs - finishedMs > TRACK_RETENTION_MS) ||
      (Number.isFinite(updatedMs) && nowMs - updatedMs > 7 * 24 * 60 * 60 * 1000);
    if (expired) pruned += 1;
    else kept[orderId] = extras;
  }
  return { state: kept, pruned };
}

// 後台即時事件組裝（SSE admin_event / GET /api/admin/events 共用形狀）。
export function buildAdminEvent(type, fields = {}) {
  return {
    type,
    at: fields.at || new Date().toISOString(),
    order_id: fields.order_id ?? null,
    order_no: fields.order_no ?? null,
    driver_id: fields.driver_id ?? null,
    driver_name: fields.driver_name ?? null,
    title: fields.title || type,
    message: fields.message || "",
    ...(fields.extra && typeof fields.extra === "object" ? fields.extra : {})
  };
}

// ---- 單人遞補派單（硬規則）----
// 同一張訂單同一時間只派給一個司機（20 分鐘車程內最近的）；拒絕或
// 15 秒逾時後找另一個最近的再派；已拒絕/逾時者不再派同一張；
// 全部派完無人接才回尋車中並擴大通知 LINE 群組。餘額不足跳過不派。
export const DISPATCH_OFFER_WINDOW_MS = 15 * 1000;

export function haversineKmPure(lat1, lng1, lat2, lng2) {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// 候選排序：啟用＋線上待命＋有定位＋未試過（拒絕/逾時/ETA 超距）＋
// 同車隊（v5.7.2：訂單只派給該車隊司機，跨車隊即使最近也不派）＋
// 錢包餘額足以扣預估回金（依訂單車隊乘數）；bbox 預篩後依直線
// 距離由近到遠。ETA 20 分鐘車程由呼叫端依此順序逐一驗證。
export function rankDispatchCandidates(drivers, order, {
  tried = {}, walletBalances = {}, rebateMultiplier = 10,
  rebateFixedAdd = 0, minFare = 0
} = {}) {
  const targetFleet = orderFleet(order);
  const pickupLat = Number(order?.pickup_latitude);
  const pickupLng = Number(order?.pickup_longitude);
  if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) return [];
  const ranked = [];
  for (const driver of drivers || []) {
    if (!driver?.is_active || driver.status !== "available") continue;
    const driverFleetId = isFleetId(driver.fleet)
      ? String(driver.fleet).trim().toLowerCase() : "otz";
    if (driverFleetId !== targetFleet) continue;
    if (tried[String(driver.id)]) continue;
    if (driver.current_latitude == null || driver.current_longitude == null) {
      continue;
    }
    const lat = Number(driver.current_latitude);
    const lng = Number(driver.current_longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (Math.abs(pickupLat - lat) > 0.36 ||
        Math.abs(pickupLng - lng) > 0.40) continue;
    const distanceKm = haversineKmPure(lat, lng, pickupLat, pickupLng);
    if (distanceKm > 40) continue;
    const balance = walletBalances[String(driver.id)] ?? 0;
    if (!walletCanAcceptOrder(balance, order.estimated_fare,
        rebateMultiplier, rebateFixedAdd, minFare).ok) continue;
    ranked.push({ driver_id: Number(driver.id), distance_km: distanceKm });
  }
  return ranked.sort((a, b) =>
    a.distance_km - b.distance_km || a.driver_id - b.driver_id);
}

// 派單狀態轉移（純函數）：offer 形狀
// { current_driver_id, offered_at, deadline_at, attempt, tried:{id:reason},
//   status:"offering"|"exhausted", exhausted_notified_at, updated_at }
export function offerIsActive(offer, nowMs = Date.now()) {
  return Boolean(offer?.current_driver_id &&
    offer.status === "offering" &&
    Date.parse(offer.deadline_at || "") > nowMs);
}

export function makeDispatchOffer(prev, candidateDriverId, nowMs = Date.now()) {
  const tried = { ...(prev?.tried || {}) };
  if (prev?.current_driver_id && prev.status === "offering") {
    // 前一位未在期限內接單（逾時/拒絕由呼叫端先標記原因時不覆寫）
    tried[String(prev.current_driver_id)] ??= "timeout";
  }
  if (!candidateDriverId) {
    return {
      current_driver_id: null, offered_at: null, deadline_at: null,
      attempt: Number(prev?.attempt) || 0, tried,
      status: "exhausted",
      exhausted_notified_at: prev?.exhausted_notified_at || null,
      updated_at: new Date(nowMs).toISOString()
    };
  }
  return {
    current_driver_id: Number(candidateDriverId),
    offered_at: new Date(nowMs).toISOString(),
    deadline_at: new Date(nowMs + DISPATCH_OFFER_WINDOW_MS).toISOString(),
    attempt: (Number(prev?.attempt) || 0) + 1,
    tried,
    status: "offering",
    exhausted_notified_at: prev?.exhausted_notified_at || null,
    updated_at: new Date(nowMs).toISOString()
  };
}

export function markOfferTried(offer, driverId, reason, nowMs = Date.now()) {
  const next = {
    ...(offer || {}),
    tried: { ...(offer?.tried || {}), [String(driverId)]: reason },
    updated_at: new Date(nowMs).toISOString()
  };
  if (Number(next.current_driver_id) === Number(driverId)) {
    next.current_driver_id = null;
    next.offered_at = null;
    next.deadline_at = null;
    next.status = "offering";
  }
  return next;
}
