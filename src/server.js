import express from "express";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { messagingApi } from "@line/bot-sdk";
import {
  parseRideRequest, parseRideFormSubmission, classifyRideSchedule, stripRouteFareQuestion,
  parseReservationText, formatTaipeiScheduleLabel, extractSingleAddressPickup,
  extractSinglePickupCandidate, isRideRequestOnlyText,
  isPaymentNoticeText, hasExplicitRideSignal, isShortAckText, isBareReservationTimeText,
  classifyNonLocationPhrase, extractDestinationOnlyText,
  resolvePendingPickupRoute, normalizeSimplifiedText
} from "./parser.js";
import { getRoute, getRouteBetweenLocations, getPickupEtaMinutes } from "./maps.js";
import { extractMapsLink, resolveMapsLink } from "./maps-link.js";
import { validateRideLocations, validateLocation, validateCoordinates, validateMapsLinkPlace, validateLocationWithAreaFallback, isKnownSinglePickupLocation, toTraditionalLabel, searchLocationCandidates } from "./locations.js";
import { isIntakeGroup, getIntakeGroupIds, getMainBotId, parseIntakeMention, formatIntakeDispatch, extractIntakeText, assessIntakeConfidence, isIntakeFollowUpText, isPlaceLikePickup, getTestDispatchGroupId, stripTestOrderPrefix, isTestDispatchOrder, getDispatchGroupIdsForOrder } from "./group-intake.js";
import { askAiIntakeParse } from "./intake-ai.js";
import { calculateDonggangTownFare, calculateFare, isDonggangNightFareTime, isDonggangTownTrip } from "./fare.js";
import { meterRatesForFleet, parseOrderSurcharge, computeMeterFare, accumulateTrackMeters } from "./meter.js";
import { holidaySurchargeFor } from "./holidays.js";
import {
  MONTHLY_FEE_RECORDS_SETTING, MONTHLY_FEE_CONFIG_SETTING,
  MONTHLY_FEE_LOCKED_CODE, MONTHLY_FEE_LOCKED_MESSAGE,
  parseMonthlyFeeConfig, normalizeMonthlyFeeConfigInput,
  parseMonthlyFeeRecords, activateMonthlyFeeRecord,
  deactivateMonthlyFeeRecord, setMonthlyFeeDueRecord,
  evaluateMonthlyFee, buildMonthlyFeeOverview
} from "./monthly-fee.js";
import {
  MONITOR_THRESHOLDS, evaluateMonitor, summarizeHealth,
  buildVersionInfo, shouldEmitAlert
} from "./monitor.js";
import {
  cancellationFeeForFleet, rebateForFare, walletSummary, walletCanAcceptOrder,
  stripFleetPrefixFromLineId, buildArrivalMessage, shouldNotifyArrival,
  computeWaitingFee, evaluateUrge, waitingStatus, sanitizeTrack,
  validateChatInput, pruneOrderExtras, buildAdminEvent,
  rankDispatchCandidates, offerIsActive, makeDispatchOffer, markOfferTried,
  dispatchMissCount, shouldAlertDispatchMissStreak,
  TRACK_MAX_INPUT_POINTS, TRACK_RETENTION_MS
} from "./v570.js";
import { askAiCustomerService, shouldEscalateByRule, sanitizeAiResult, isHumanServiceRequest, isOversizeVehicleOrBargainRequest, askAiPickLocationCandidate } from "./ai.js";
import { quoteFlex, orderNo, dispatchFlex } from "./messages.js";
import {
  normalizeFleet, fleetBrand, fleetCode, getFleetChannelConfig,
  fleetChannelStatus, fleetFareSettings, fleetSurchargeAmounts,
  fleetCustomerLineId, fleetScopedKey, applyFleetBrand,
  fleetCancellationPolicyText, fleetWaitingPolicyText, fleetReservationCancelReminder,
  fleetDispatchSettings, orderFleet,
  parseFleetSelection, parseFleetFilter, parseDriverFleetMap, driverFleet,
  withDriverFleet, parseFleetRebateSettings,
  normalizeFleetRebateInput, filterByFleet, summarizeFleetStats
} from "./fleets.js";
import {
  buildAdminCustomers, createLineProfileResolver, maskLineUserId,
  mergeDisplayNameCache, CUSTOMER_DISPLAY_NAMES_SETTING
} from "./customer-identity.js";
import {
  parseVehicleRequirement, mergeVehicleRequirement, computeVehicleSurcharge,
  vehicleRequirementLabel, formatSurchargeLines, mergeRideDetailsWithVehicle
} from "./vehicle-surcharge.js";
import {
  createOrder, listOrders, listPendingOrders, listAcceptedOrdersForCustomer, getOrder, updateOrder, updateOrderIfStatus, updateOrderIfUnpaid, updateOrderFareIfUnpaid, claimOrder,
  listDrivers, createDriver, updateDriver, deleteAllDrivers, deleteDriver, deletePendingOrders, cleanupExpiredOrders,
  getDriverByUsername, getDriverById,
  listVehicles, getVehicleById, createVehicle, updateVehicle,
  subscribeToFleetChanges, listSettings, updateSetting, getSettingsByKeys,
  listCustomers, updateCustomer, upsertCustomerByLineId, getCustomerByLineId,
  createPayment, createReceipt, getReceiptByOrderId,
  listAuditLogs, createAuditLog, saveIntakeSource, getIntakeSource,
  claimDispatchArrival, finishDispatchArrival, findIntakeCancellation, findDispatchQuotedOrder, cancelIntakeBeforeArrival, completeDispatchOrder,
  logMessage, listRecentMessages, listMessagesSince, listLatestCustomerMessages,
  createAuditRecord, listAuditByEntity, deleteExpiredAuditRecords
} from "./db.js";
import {
  GUEST_CONFIG_SETTING, GUEST_ORDERS_SETTING, GUEST_PHASE_LABELS,
  parseGuestConfig, normalizeGuestConfigInput, guestContactUrl,
  normalizeGuestRideInput, normalizeIdempotencyKey, guestRequestHash,
  guestTokenHash, isGuestAccessToken, createGuestRateLimiter,
  parseGuestOrdersState, pruneGuestOrdersState, isGuestOrder,
  orderSourceLabel, guestOrderPhase, guestCanCancel,
  guestCancellationFee, buildGuestRideDetails,
  GUEST_ACCOUNTS_SETTING, GUEST_SESSION_TTL_MS,
  GUEST_LOGIN_MAX_FAILURES, GUEST_LOGIN_LOCK_MS,
  GUEST_FAVORITES_MAX, GUEST_HISTORY_MAX,
  normalizeGuestPhone, validateGuestPassword,
  hashGuestPassword, verifyGuestPassword,
  parseGuestAccountsState, pruneGuestAccountsState,
  normalizeGuestFavorite, publicGuestAccount,
  GUEST_LINE_OAUTH_STATE_TTL_MS, lineLoginConfig, buildLineAuthorizeUrl,
  validateLineIdTokenClaims, resolveLineGuestAccount
} from "./guest.js";
import {
  createBookingLinkToken, verifyBookingLinkToken, bookingPageUrl, bookingButtonFlex
} from "./line-booking-link.js";

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 8080);
// Railway 反向代理後取真實 client IP（rate limit 用）；只信任一層代理。
app.set("trust proxy", 1);
app.disable("x-powered-by");
// 安全標頭：防點擊劫持/MIME sniffing，Referrer 不外洩 URL，
// API 回應不進快取（訂單/司機資料敏感）。
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "frame-ancestors 'none'"
  });
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
});

// 三車隊多租戶（v5.5.0）：每車隊各自 LINE channel client，
// 派單群組共用、由 OTZ 主帳號推送（司機池共用）。
const fleetLineClients = new Map();
function getFleetLineClient(fleet) {
  const id = typeof normalizeFleet === "function" ? normalizeFleet(fleet) : "otz";
  const config = typeof getFleetChannelConfig === "function"
    ? getFleetChannelConfig(id)
    : { accessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN };
  if (!config.accessToken) return null;
  const cached = fleetLineClients.get(id);
  if (cached?.token === config.accessToken) return cached.client;
  const client = new messagingApi.MessagingApiClient({
    channelAccessToken: config.accessToken
  });
  fleetLineClients.set(id, { token: config.accessToken, client });
  return client;
}
const line = getFleetLineClient("otz") || new messagingApi.MessagingApiClient({
  channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN
});
let cachedSettings = {};
async function loadSettings() {
  cachedSettings = await listSettings();
  return cachedSettings;
}
// 只讀指定 key 並併入快取（v5.7.7 壓測修正）：派單/錢包/未接狀態的
// 讀-改-寫若每次全表讀取，10000 司機規模下每操作下載+解析約 38MB
// settings blob 且在全域鎖內序列化，吞吐崩潰。單 instance 前提不變，
// 仍讀 DB 最新值（非只信快取），只是不讀無關 blob。
async function loadSettingsKeys(keys) {
  if (typeof getSettingsByKeys !== "function") return loadSettings();
  const values = await getSettingsByKeys(keys);
  cachedSettings = { ...cachedSettings, ...values };
  return values;
}
function currentFleet(event) {
  return typeof normalizeFleet === "function"
    ? normalizeFleet(event?.fleet || lineEventContext.getStore()?.fleet)
    : "otz";
}
function currentFareSettings(settings, fleet) {
  return typeof fleetFareSettings === "function"
    ? fleetFareSettings(settings || cachedSettings || {}, fleet || (typeof currentFleet === "function" ? currentFleet : () => "otz")())
    : (settings || {});
}
function fleetSurcharge(requirement, fareSettings) {
  return typeof fleetSurchargeAmounts === "function"
    ? computeVehicleSurcharge(requirement, fleetSurchargeAmounts(fareSettings || currentFareSettings()))
    : computeVehicleSurcharge(requirement);
}

// 假日加成（使用者 2027-01-01 定案）：國定假日/補假/連假全程/颱風假
// （後台開關）試算 +50，三車隊適用，只加一次；先算公式含低消與車型
// 加價，再加這 50。以搭車日期判定（預約看預約日、立即看今天）。
// OTZ_DISABLE_HOLIDAY_SURCHARGE=1 僅供自動測試固定金額，正式環境不設定。
const TYPHOON_SURCHARGE_SETTING = "typhoon_surcharge_enabled";
function applyHolidaySurcharge(surcharge, rideDate, settings) {
  if (!surcharge || !Array.isArray(surcharge.items)) return surcharge;
  if (surcharge.items.some(item => item.key === "holiday")) return surcharge;
  if (process.env.OTZ_DISABLE_HOLIDAY_SURCHARGE === "1") return surcharge;
  const cfg = settings || (typeof cachedSettings !== "undefined" ? cachedSettings : {}) || {};
  const result = typeof holidaySurchargeFor === "function"
    ? holidaySurchargeFor(rideDate || new Date(), {
        typhoonEnabled: cfg[TYPHOON_SURCHARGE_SETTING] === true })
    : { amount: 0 };
  if (result.amount > 0) {
    surcharge.items.push({ key: "holiday", label: "假日加成",
      amount: result.amount, reason: result.reason,
      holiday_name: result.holidayName || null });
    surcharge.total += result.amount;
    surcharge.label = surcharge.items.map(item => item.label).join("、");
  }
  return surcharge;
}
function rideDateForParsed(parsed) {
  if (parsed?.scheduledAt) return new Date(parsed.scheduledAt);
  if (parsed?.rideTime && typeof parseReservationText === "function") {
    const r = parseReservationText(parsed.rideTime);
    if (r?.scheduledAt) return new Date(r.scheduledAt);
  }
  return new Date();
}
function hasHolidaySurcharge(surcharge) {
  return Boolean(surcharge?.items?.some(item => item.key === "holiday"));
}

// ---- v5.7.2 司機歸屬車隊 / 每車隊回金（v5.7.5 共用司機池）----
// 歸屬儲存（免 migration）：settings.driver_fleets_v572 對照表為
// 權威來源，drivers.fleet 欄位（選用 migration）僅鏡像；既有司機
// 無對照一律 otz。每車隊回金乘數存 settings.fleet_rebate
// （預設 OTZ ×10+0、SYD ×10+40、NTR ×10+50），完成訂單依
// 「訂單車隊」規則扣款，應收先套該車隊低消再算回金。
// v5.7.5：司機池三車隊共用，任何車隊訂單可派給任何上線司機
// （單人遞補/20 分鐘/15 秒/餘額規則不變）；司機歸屬僅顯示/統計，
// 不限制派單、預約專區、App 接單、SSE 推播與後台人工派單。
const DRIVER_FLEETS_SETTING = "driver_fleets_v572";
const FLEET_REBATE_SETTING = "fleet_rebate";
let fleetSettingsCacheLoaded = false;

async function ensureFleetSettings() {
  if (fleetSettingsCacheLoaded) return cachedSettings || {};
  try {
    const settings = await loadSettings();
    fleetSettingsCacheLoaded = true;
    return settings;
  } catch (error) {
    // settings 讀取失敗不擋派單/扣款：退回快取（無快取時車隊預設
    // otz、回金用定案預設），下次再重試載入。
    console.error("Fleet settings load failed; using cache/defaults:",
      error?.message || error);
    return cachedSettings || {};
  }
}

async function readDriverFleetMap() {
  const settings = await ensureFleetSettings();
  return parseDriverFleetMap(settings[DRIVER_FLEETS_SETTING]);
}

async function readFleetRebate() {
  const settings = await ensureFleetSettings();
  return parseFleetRebateSettings(settings);
}

// 訂單車隊回金規則：乘數+固定加額+低消（fleetFareSettings 預設
// OTZ100/SYD150/NTR120，settings fleet_fares 可覆寫低消）。
async function rebateRuleForFleet(fleet) {
  const id = normalizeFleet(fleet);
  const settings = await ensureFleetSettings();
  const rule = parseFleetRebateSettings(settings)[id];
  const minFare = Number(fleetFareSettings(settings, id).min_fare) || 0;
  return { fleet: id, multiplier: rule.multiplier,
    fixed_add: rule.fixed_add, min_fare: minFare };
}

// 依訂單車隊回金規則檢查餘額（派單/預約/接單/後台派單共用）：
// 預估應收先套低消，再算百位數×乘數+固定加額。
async function walletCheckForOrder(balance, order) {
  const rule = await rebateRuleForFleet(orderFleet(order));
  return {
    ...walletCanAcceptOrder(balance, order?.estimated_fare,
      rule.multiplier, rule.fixed_add, rule.min_fare),
    fleet: rule.fleet, rebate_multiplier: rule.multiplier,
    rebate_fixed_add: rule.fixed_add, min_fare: rule.min_fare
  };
}

async function resolveDriverFleet(driver) {
  return driverFleet(driver, await readDriverFleetMap());
}

async function enrichDriverFleet(driver) {
  return withDriverFleet(driver, await readDriverFleetMap());
}

// 寫入歸屬對照表（settings 鎖序列化讀-改-寫）。
async function persistDriverFleet(driverId, fleet) {
  return withSettingsWriteLock(async () => {
    const settings = await loadSettings();
    const map = parseDriverFleetMap(settings[DRIVER_FLEETS_SETTING]);
    map[String(driverId)] = fleet;
    await updateSetting(DRIVER_FLEETS_SETTING, map);
    cachedSettings = { ...cachedSettings, [DRIVER_FLEETS_SETTING]: map };
    fleetSettingsCacheLoaded = true;
    return map;
  });
}

function invalidFleetResponse(res) {
  return res.status(400).json({
    error: "車隊須為 otz、syd 或 ntr（篩選另可 all）",
    code: "INVALID_FLEET"
  });
}

// App 切換查看車隊（?fleet=，v5.7.5 共用司機池）：僅顯示篩選，
// 未給/all 回全部三車隊，指定車隊只看該車隊訂單（不影響接單資格，
// 跨車隊訂單照樣可接）；不合法值回 400。
function parseDriverViewFleet(req, res) {
  const parsed = parseFleetFilter(req.query?.fleet);
  if (!parsed) {
    invalidFleetResponse(res);
    return null;
  }
  return parsed;
}

// 三車隊回金規則一次讀齊（列表逐單依訂單車隊檢查餘額用）。
async function rebateRulesByFleet() {
  const [otz, syd, ntr] = await Promise.all([
    rebateRuleForFleet("otz"), rebateRuleForFleet("syd"),
    rebateRuleForFleet("ntr")]);
  return { otz, syd, ntr };
}
let dispatchTokenCursor = 0;

const realtimeClients = new Map(); // res -> { isAdmin }
const driverClients = new Map(); // driverId -> Set<res>（sendDriverEvent 索引，v5.7.7）
const sseTickets = new Map(); // ticket -> { isAdmin, driverId, expiresAt }
const seenLineWebhookEvents = new Map(); // fleet:eventId -> seenAt
const lineEventQueues = new Map(); // fleet:source -> Promise（同源事件序列化）
// 第9輪：settings 讀-改-寫（靜音名單等）序列化，避免兩位客人同時
// 轉真人時互相覆寫、其中一位的靜音遺失（單 instance 內有效）。
let settingsWriteQueue = Promise.resolve();
function withSettingsWriteLock(task) {
  const run = settingsWriteQueue.catch(() => {}).then(task);
  settingsWriteQueue = run.catch(() => {});
  return run;
}
// 第9輪：LINE SDK 推播/回覆加 10 秒 timeout，LINE 端掛住時不無限
// 卡死同源佇列；逾時視為推播失敗走既有降級（告知未確認送達）。
function withLineTimeout(promise, ms = 10000) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("LINE API timeout");
        error.code = "LINE_TIMEOUT";
        reject(error);
      }, ms);
    })
  ]).finally(() => clearTimeout(timer));
}
const authFailureWindows = new Map(); // key -> [timestamps]
const pickupEtaCache = new Map();
const humanHandoffTimers = new Map();
// v5.11.45：記錄靜音來源。mode:"active" 只代表手動聊天結束，
// 只能解除 standby/手動聊天造成的靜音；AI/規則轉真人、關鍵字、
// 付款通知等靜音不可被下一則 active 事件清掉（否則轉真人後
// 客人一傳地點機器人就插話，2026-12-25 檢討實例）。
const humanHandoffReasons = new Map();
// v5.11.45：靜音起始時間（滑動延長的上限錨點）。客人靜音期間
// 繼續傳訊代表對話還在進行，可延長靜音，但總長不超過
// HUMAN_HANDOFF_MAX_SILENCE_MS，避免客人一直傳訊就整天靜音。
const humanHandoffStartedAt = new Map();
// v5.11.81：最近一次轉真人時間（靜音到期不清除）。真人訊息不經
// webhook、系統感知不到真人還在聊；轉真人後 30 分鐘內客人短回覆
// （3號/國內/好的等）多半在回答真人，重新靜音 5 分鐘（滑動、
// 不改 5 分鐘定案），避免靜音剛到期機器人就插話。明確叫車仍可解除。
const recentHumanHandoffAt = new Map();
const RECENT_HANDOFF_SHORT_REPLY_MS = 30 * 60 * 1000;
// 目前靜音到期時間（滑動延長節流：延長不足 5 分鐘不寫 settings）。
const humanHandoffExpiryAt = new Map();
// 主題式靜音（v5.4.12）：真人接手期間叫車/FAQ 照常處理，只有需真人主題
// 與閒聊靜音；連續未回應計數與「已通知真人」提醒（同一靜音期只回一次）。
const humanHandoffUnanswered = new Map();
const handoffNoteEvents = new WeakSet();
const dailyFareQuoteIntents = new Map();
const fareQuoteFailureCounts = new Map();
// v5.11.3：地點驗證失敗獨立計數（與問價引導計數分開，避免還沒給
// 地點的引導累積造成第一次驗證失敗就誤轉真人）。
const locationValidationFailureCounts = new Map();
const pendingRideConfirmations = new Map();
const pendingRideConfirmationExpiries = new Map();
const pendingQuoteOrders = new Map();
const pendingVehicleRequirements = new Map();
const pendingRideTimes = new Map();
const pendingMapsPickups = new Map();
// v5.11.80 AI 候選判斷：地點驗證失敗時 AI 從 Google 候選挑一筆
// 傳客人確認（或列 2-3 筆讓客人選），確認前不建單。狀態只在記憶體，
// 與待確認叫車同 TTL；客人改傳新地點/取消/找真人時清除走原流程。
const pendingLocationCandidates = new Map();
const locationDiagnosticsByEvent = new WeakMap();
const locationErrorByEvent = new WeakMap();
const pendingRideFormReplies = new Map();
const pendingDispatchSearchPrompts = new Map();
const recentRideDispatches = new Map();
const dispatchSearchTimers = new Map();
const recentLineWebhookEvents = [];
const lineEventContext = new AsyncLocalStorage();
const LINE_MUTED_SOURCES_SETTING = "muted_line_sources";
const HUMAN_ONLY_CUSTOMERS_SETTING = "human_only_customers";
const TEST_DISPATCH_USERS_SETTING = "test_dispatch_users";
const BOT_PAUSED_CUSTOMERS_SETTING = "bot_paused_customers";
// v5.11.69：手動聊天旗標有效期與轉真人靜音一致 5 分鐘（原 2 小時
// 會讓旗標路徑靜音遠超過使用者定的 5 分鐘；standby 期間客人每則
// 訊息都會刷新旗標時間戳，滑動效果不變）。
const MANUAL_CHAT_ACTIVE_MS = 5 * 60 * 1000;
// v5.11.45 手動聊天插話根因：舊值 3 分鐘。2026-12-25 14:46
// 轉真人靜音約 14:49 到期，真人手動聊天（一次 60 分鐘）還在
// 進行，14:53 客人「耶 太感謝了」機器人就插話重新評估轉真人。
// OA 後台手動聊天不會讓 webhook 事件變 mode:"standby"（standby
// 是 module channel 概念），機器人唯一能靠的就是轉真人靜音，
// 時長必須涵蓋手動聊天一次的長度，故當時改 60 分鐘；
// v5.11.69 使用者指定改回 5 分鐘（滑動延長保留，每則訊息
// 重新起算 5 分鐘），其他不動。反方向防護：
// 靜音只限該客人、settings 存到期時間（重啟不永久靜音）、
// 客人明確叫車關鍵字或恢復關鍵字可立即解除、到期只解除
// 不主動發訊，不重演 12-22 整天靜音。
const HUMAN_HANDOFF_AUTO_RESUME_MS = 5 * 60 * 1000;
// 滑動延長總上限：靜音期間客人繼續傳訊可延長，但從首次靜音
// 起算最多 2 小時（與手動聊天旗標有效期一致），到期必恢復。
const HUMAN_HANDOFF_MAX_SILENCE_MS = 2 * 60 * 60 * 1000;
const RIDE_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const RECENT_RIDE_DISPATCH_TTL_MS = 5 * 60 * 1000;
const DISPATCH_SEARCH_NOTICE_MS = 10 * 60 * 1000;
const DISPATCH_SEARCH_PROMPT_TTL_MS = 30 * 60 * 1000;
const HUMAN_HANDOFF_KEYWORDS = new Set([
  "人工介入", "轉人工", "人工客服",
  "手動聊天", "開始手動聊天", "人工聊天", "開始人工聊天"
]);
const BOT_RESUME_KEYWORDS = new Set([
  "解除人工介入", "恢復機器人", "開啟機器人",
  "結束手動聊天", "結束人工聊天", "結束人工介入", "人工結束"
]);
const DEFAULT_LINE_TEST_ALLOWED_NAMES = ["輝”>Σ", "甯", "K", "EP"];
const PICKUP_ETA_LIMIT_MINUTES = 20;
// 定位不設過期門檻（使用者規則）：有最後位置就判斷 20 分鐘車程，
// 後台僅顯示最後更新時間。直線距離超過此值必 >20 分鐘車程，先排除不打 Maps。
const PICKUP_STRAIGHT_LINE_LIMIT_KM = 40;
const ETA_CACHE_MS = 5 * 60 * 1000;

// A2：API/SSE 回應一律去除 password_hash（遞迴，含 drivers 列與
// realtime payload 的 new/old 列），避免雜湊外洩到後台/司機端。
function stripPasswordHash(value) {
  if (Array.isArray(value)) return value.map(item => stripPasswordHash(item));
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "password_hash") continue;
      result[key] = stripPasswordHash(item);
    }
    return result;
  }
  return value;
}

// 第6輪：登入/註冊/後台 token 失敗限流（記憶體滑動窗，單 instance 有效）。
// 只計失敗：正常後台 refresh 不受影響；成功登入清窗。
function authRateLimited(key, maxFailures, windowMs) {
  const now = Date.now();
  const hits = (authFailureWindows.get(key) || []).filter(t => now - t < windowMs);
  if (hits.length) authFailureWindows.set(key, hits);
  else authFailureWindows.delete(key);
  return hits.length >= maxFailures;
}
function recordAuthFailure(key) {
  const hits = authFailureWindows.get(key) || [];
  hits.push(Date.now());
  authFailureWindows.set(key, hits.slice(-100));
  if (authFailureWindows.size > 5000) {
    for (const [k, v] of authFailureWindows) {
      if (!v.length || Date.now() - v[v.length - 1] > 60 * 60 * 1000) {
        authFailureWindows.delete(k);
      }
    }
  }
}
function clearAuthFailures(key) {
  authFailureWindows.delete(key);
}
function clientIpKey(req, scope, extra = "") {
  return `${scope}:${req?.ip || req?.socket?.remoteAddress || "unknown"}:${extra}`;
}

// 第5輪：LINE webhook 重送去重。同一 webhookEventId 只處理一次，
// 避免 Intake（豁免 5 分鐘防護）/測試派單因重送重複建單。
// 無 event id 的舊格式不去重（不誤擋）。
function isDuplicateLineWebhookEvent(event, fleet) {
  const eventId = String(event?.webhookEventId || "").trim();
  if (!eventId || typeof seenLineWebhookEvents === "undefined") return false;
  const now = Date.now();
  for (const [key, seenAt] of seenLineWebhookEvents) {
    if (now - seenAt > 60 * 60 * 1000) seenLineWebhookEvents.delete(key);
    else break;
  }
  const key = `${fleet || "otz"}:${eventId}`;
  if (seenLineWebhookEvents.has(key)) return true;
  seenLineWebhookEvents.set(key, now);
  if (seenLineWebhookEvents.size > 5000) {
    seenLineWebhookEvents.delete(seenLineWebhookEvents.keys().next().value);
  }
  return false;
}

// 第6輪：SSE 一次性短效 ticket，取代 adminToken/driverToken 放 query
// （query 會進 proxy log/瀏覽器歷史，driver JWT 長達 7 天）。
function issueSseTicket(identity) {
  const now = Date.now();
  for (const [ticket, entry] of sseTickets) {
    if (entry.expiresAt <= now) sseTickets.delete(ticket);
  }
  const ticket = crypto.randomBytes(32).toString("hex");
  sseTickets.set(ticket, { ...identity, expiresAt: now + 60 * 1000 });
  return ticket;
}
function consumeSseTicket(ticket) {
  const entry = sseTickets.get(String(ticket || ""));
  if (!entry) return null;
  sseTickets.delete(String(ticket || ""));
  return entry.expiresAt > Date.now() ? entry : null;
}

// 路徑 id 嚴格驗證：只接受正整數（拒 NaN/小數/科學記號/注入字串）。
function parsePositiveId(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,15}$/u.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// 司機端訂單去敏感欄位：pending 未接單司機不看客人電話/LINE id；
// 已接單本人保留電話（聯絡客人用），LINE id 一律不給司機端。
function stripOrderForDriver(order, driverId) {
  if (!order || typeof order !== "object") return order;
  const { customer_line_id: _lineId, customer_phone, ...rest } = order;
  const own = Number(order.assigned_driver_id) === Number(driverId);
  return own && customer_phone ? { ...rest, customer_phone } : rest;
}


// 司機 App / SSE 訂單摘要（v5.6.6）：白名單欄位，絕不含客人電話、
// LINE id、客人姓名與司機定位；派單參數與 LINE 群組派單一致。
function driverOrderSummary(order, extras = null, wallet = null) {
  if (!order || typeof order !== "object") return null;
  const fleet = typeof orderFleet === "function" ? orderFleet(order) : (order.fleet || "otz");
  const dispatch = typeof dispatchSettings === "function"
    ? dispatchSettings(order)
    : { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 };
  const details = typeof sanitizeRideDetailsForDispatch === "function"
    ? sanitizeRideDetailsForDispatch(order.ride_details || "")
    : String(order.ride_details || "");
  return {
    id: Number(order.id) || null,
    order_no: typeof orderNo === "function" ? orderNo(order)
      : `${String(fleet).toUpperCase()}-${String(order.id).padStart(6, "0")}`,
    fleet,
    fleet_brand: typeof fleetBrand === "function" ? fleetBrand(fleet) : "OTZ車隊",
    status: order.status || null,
    assigned_driver_id: order.assigned_driver_id ?? null,
    pickup: order.pickup || "",
    destination: order.destination || "",
    ride_time: order.ride_time || null,
    scheduled_at: order.scheduled_at || null,
    is_reservation: Boolean(order.is_reservation),
    passengers: order.passengers ?? null,
    ride_details: details,
    estimated_fare: order.estimated_fare ?? null,
    final_fare: order.final_fare ?? null,
    // 跳錶費率（v5.7.0）：App 客人上車後依此即時跳錶，車型加價併入。
    meter: typeof meterRatesForFleet === "function"
      ? { ...meterRatesForFleet(fleet),
          surcharge: typeof parseOrderSurcharge === "function"
            ? parseOrderSurcharge(order.ride_details) : 0 }
      : null,
    // v5.7.0 App 需要欄位：抵達/催客/等候狀態、聊天未讀、錢包餘額。
    arrived_at: extras?.arrived_at || null,
    boarded_at: extras?.boarded_at || null,
    urge_count: Number(extras?.urge_count) || 0,
    waiting: typeof waitingStatus === "function"
      ? waitingStatus(extras || {}) : null,
    chat_unread_count: Number(extras?.chat_unread_driver) || 0,
    wallet: wallet || null,
    dispatch: {
      rate: dispatch.rate,
      group_rate: dispatch.group_rate,
      return_bonus: dispatch.return_bonus
    },
    created_at: order.created_at || null
  };
}

// 司機端 SSE 事件（v5.6.6）：新單/可接單推白名單摘要即時通知；
// 已接走/完成/取消只推編號與狀態，讓其他司機畫面即時移除；
// drivers/vehicles 變更只推 ping，不廣播定位等資料。
function buildDriverRealtimeEvent(event) {
  const table = event?.table || "changed";
  const eventType = event?.eventType || "UPDATE";
  if (table !== "orders") return { type: "changed", table, eventType };
  const row = event?.new && typeof event.new === "object" ? event.new : null;
  if (!row?.id) return { type: "changed", table, eventType };
  if (row.status === "pending") {
    return { type: "order_available", table, eventType, order: driverOrderSummary(row) };
  }
  if (["accepted", "completed", "cancelled"].includes(row.status)) {
    const summary = driverOrderSummary(row);
    return {
      type: "order_taken", table, eventType,
      order: {
        id: summary.id, order_no: summary.order_no, fleet: summary.fleet,
        fleet_brand: summary.fleet_brand, status: summary.status,
        assigned_driver_id: summary.assigned_driver_id
      }
    };
  }
  return { type: "changed", table, eventType, order_id: Number(row.id) || null };
}

function broadcastDriverEvent(payload) {
  const message = `data: ${JSON.stringify(payload)}\n\n`;
  for (const [client, identity] of realtimeClients) {
    if (identity?.isAdmin) continue;
    try { client.write(message); } catch { /* 已斷線 client 由 close 清理 */ }
  }
}

// 任一邊接走（App/LINE 群組/完成/取消）即時通知其他線上司機移除該單，
// 不等 Supabase realtime 延遲；payload 欄位最小化同 buildDriverRealtimeEvent。
function broadcastOrderTaken(order, source) {
  const summary = driverOrderSummary(order);
  if (!summary) return;
  broadcastDriverEvent({
    type: "order_taken", table: "orders", eventType: "UPDATE",
    source: source || null,
    order: {
      id: summary.id, order_no: summary.order_no, fleet: summary.fleet,
      fleet_brand: summary.fleet_brand, status: summary.status,
      assigned_driver_id: summary.assigned_driver_id
    }
  });
}

// App 接單車訊（v5.6.9）：車牌/顏色只讀司機帳號與預設車輛，
// 不接受 App 手填覆寫；抵達分鐘由後端依司機定位 ETA 自動計算
// （backendEtaMinutes），預約單提前接顯示「準時」。
function parseDriverClaimInfo(body, driver, vehicleColor, backendEtaMinutes = null, vehicleModel = null) {
  const plate = String(driver?.plate ?? "").trim().toUpperCase();
  const color = String(vehicleColor ?? "").trim();
  const vehicle = String(vehicleModel || driver?.vehicle || "").replace(/[\r\n]+/gu, " ").trim().slice(0, 80);
  let eta = null;
  if (backendEtaMinutes === "準時") {
    eta = "準時";
  } else if (backendEtaMinutes !== null && backendEtaMinutes !== undefined) {
    const minutes = Math.ceil(Number(backendEtaMinutes));
    if (Number.isFinite(minutes) && minutes >= 1) eta = Math.min(minutes, 60);
  }
  if (plate && !/^[\p{L}\p{N}-]{2,12}$/u.test(plate)) {
    return { error: "帳號車牌格式不正確，請聯絡車隊後台修正" };
  }
  if (color && (color.length > 8 || /[\d/]/u.test(color))) {
    return { error: "帳號車輛顏色格式不正確，請聯絡車隊後台修正" };
  }
  return { plate: plate || null, color: color || null, vehicle: vehicle || null, eta_minutes: eta };
}

// 預約單分流（v5.6.9）：預約時間在 30 分鐘後者進「預約單專區」，
// 不進即時派單（不推播、不起 15 秒未接判定），司機可提前接，
// 不受 20 分鐘車程限制；30 分鐘內到期的預約單視同即時單，
// 適用 20 分鐘車程與 15 秒接單規則。
function isFutureReservation(order, now = Date.now()) {
  const RESERVATION_EARLY_MS = 30 * 60 * 1000;
  if (!order?.is_reservation) return false;
  const scheduledMs = Date.parse(order.scheduled_at || "");
  return Number.isFinite(scheduledMs) && scheduledMs - now > RESERVATION_EARLY_MS;
}

function taipeiDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(date);
}

// 預約單專區（v5.6.9）：未來 30 分鐘後到期的 pending 預約單，
// 依預約時間排序；不適用 20 分鐘車程過濾（司機提前規劃），
// 接單走同一 claim endpoint（後端對此類單跳過車程檢查、ETA 準時）。
// 未接單司機不看客人電話/LINE id（stripOrderForDriver）。
app.get("/api/driver/reservations", driverJwtAuth, async (req, res) => {
  try {
    const orders = await listOrders();
    // v5.7.5：預約專區全車隊可接（共用司機池；?fleet= 僅顯示篩選，
    // 未給/all 看全部）；餘額逐單依訂單車隊回金規則檢查。
    const viewFleet = parseDriverViewFleet(req, res);
    if (!viewFleet) return;
    const rebateRules = await rebateRulesByFleet();
    // v5.7.0 儲值回金：餘額不足（<=0 或不足扣預估回金）預約專區不派。
    const wallet = typeof driverWalletSummary === "function"
      ? await driverWalletSummary(req.driver.driverId) : null;
    const reservations = orders
      .filter(order => order.status === "pending" && isFutureReservation(order))
      .filter(order => viewFleet === "all" ||
        orderFleet(order) === viewFleet)
      .filter(order => {
        if (!wallet || typeof walletCanAcceptOrder !== "function") return true;
        const rule = rebateRules[orderFleet(order)];
        return walletCanAcceptOrder(wallet.balance, order.estimated_fare,
          rule.multiplier, rule.fixed_add, rule.min_fare).ok;
      })
      .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))
      .slice(0, 100);
    res.json(reservations.map(order => {
      const summary = driverOrderSummary(order, null, wallet);
      return {
        ...stripOrderForDriver(order, req.driver.driverId),
        order_no: summary.order_no,
        fleet: summary.fleet,
        fleet_brand: summary.fleet_brand,
        dispatch: summary.dispatch,
        meter: summary.meter,
        arrived_at: summary.arrived_at,
        boarded_at: summary.boarded_at,
        urge_count: summary.urge_count,
        waiting: summary.waiting,
        chat_unread_count: summary.chat_unread_count,
        wallet: summary.wallet,
        offered_at: null,
        miss_deadline_at: null
      };
    }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 司機收入統計（v5.6.6）：只計 App 接單且已完成（assigned_driver_id
// 為本人）；LINE 群組接單結案無 assigned_driver_id，不在此統計。
function summarizeDriverIncome(orders, driverId, now = new Date()) {
  const mine = (orders || []).filter(order =>
    Number(order.assigned_driver_id) === Number(driverId) &&
    order.status === "completed");
  const fareOf = order => Number(order.final_fare || order.estimated_fare) || 0;
  const keyOf = order => taipeiDateKey(order.completed_at || order.created_at);
  const todayKey = taipeiDateKey(now);
  const monthKey = todayKey ? todayKey.slice(0, 7) : null;
  const weekKey = taipeiDateKey(new Date(now.getTime() - 6 * 86400000));
  const bucket = predicate => {
    const rows = mine.filter(predicate);
    return { count: rows.length, total: rows.reduce((sum, o) => sum + fareOf(o), 0) };
  };
  return {
    today: bucket(order => keyOf(order) === todayKey),
    last7days: bucket(order => {
      const key = keyOf(order);
      return Boolean(key && weekKey && todayKey && key >= weekKey && key <= todayKey);
    }),
    month: bucket(order => Boolean(monthKey && keyOf(order)?.startsWith(monthKey))),
    all: bucket(() => true),
    recent: [...mine]
      .sort((a, b) => String(b.completed_at || "").localeCompare(String(a.completed_at || "")))
      .slice(0, 20)
      .map(order => {
        const summary = driverOrderSummary(order);
        return {
          id: summary.id, order_no: summary.order_no,
          fleet: summary.fleet, fleet_brand: summary.fleet_brand,
          pickup: summary.pickup,
          destination: summary.destination,
          completed_at: order.completed_at || null, fare: fareOf(order)
        };
      })
  };
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// SSE 推播資格（v5.6.6 派單規則）：線上待命 + 上車點 20 分鐘車程內
// 才推播；超出/離線/無座標不推（LINE 群組派單不受影響）。
async function driverCanReceiveOrder(driverId, order) {
  try {
    if (isFutureReservation(order)) return null;
    const driver = await getDriverById(driverId);
    if (!driver?.is_active || driver.status !== "available") return null;
    // 月費鎖定（未開通/逾期）不推播派單。
    if (typeof monthlyFeeForDriver === "function" &&
        (await monthlyFeeForDriver(driverId)).locked) return null;
    // v5.7.5 共用司機池：跨車隊照推播，歸屬車隊不限制接單。
    // v5.7.0 儲值回金：餘額不足不推播派單（20 分鐘派單過濾，
    // 預估回金依訂單車隊乘數）。
    if (typeof driverWalletSummary === "function" &&
        typeof walletCanAcceptOrder === "function") {
      const wallet = await driverWalletSummary(driverId);
      if (!(await walletCheckForOrder(wallet.balance, order)).ok) {
        return null;
      }
    }
    const nearby = await filterNearbyPickupOrders(driver, [order]);
    if (!nearby.length) return null;
    // 已拒絕或已逾時（15 秒）移除的訂單不再推播給該司機。
    const state = await readDriverMissState();
    const entry = driverMissEntry(state, driverId);
    if (entry.dismissed[String(order.id)]) return null;
    const offeredAt = Number(entry.offered[String(order.id)]);
    if (offeredAt && Date.now() - offeredAt >= DRIVER_MISS_WINDOW_MS) return null;
    return nearby[0];
  } catch {
    return null;
  }
}


// 防呆：連續未接自動下線（v5.6.6）。派給司機（20 分鐘車程內推播/列表）
// 後 15 秒未接且訂單仍 pending 計一次；拒絕立即計一次；被他人/LINE
// 群組接走或客人取消不計（避免誤計）。連續 5 次自動下線，接單成功或
// 手動重新上線歸零。狀態存 settings.driver_miss_state，免 migration。
const DRIVER_MISS_LIMIT = 5;
const DRIVER_MISS_WINDOW_MS = 15 * 1000;
const DRIVER_MISS_STATE_SETTING = "driver_miss_state";

function parseDriverMissState(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function driverMissEntry(state, driverId) {
  const key = String(driverId);
  if (!state[key] || typeof state[key] !== "object") {
    state[key] = { count: 0, auto_offline_at: null, auto_offline_reason: null,
      offered: {}, dismissed: {}, history: [] };
  }
  const entry = state[key];
  entry.count = Number(entry.count) || 0;
  entry.offered = entry.offered && typeof entry.offered === "object" ? entry.offered : {};
  entry.dismissed = entry.dismissed && typeof entry.dismissed === "object" ? entry.dismissed : {};
  entry.history = Array.isArray(entry.history) ? entry.history : [];
  return entry;
}

function recordDriverMiss(state, driverId, orderId, kind, now = Date.now()) {
  const entry = driverMissEntry(state, driverId);
  entry.count += 1;
  delete entry.offered[String(orderId)];
  if (kind === "reject") entry.dismissed[String(orderId)] = now;
  entry.history = [...entry.history,
    { at: new Date(now).toISOString(), kind, order_id: Number(orderId), count: entry.count }
  ].slice(-20);
  const autoOffline = entry.count >= DRIVER_MISS_LIMIT && !entry.auto_offline_at;
  if (autoOffline) {
    entry.auto_offline_at = new Date(now).toISOString();
    entry.auto_offline_reason =
      `連續 ${entry.count} 次未接單（拒絕或 15 秒逾時未接），已自動下線`;
  }
  return { entry, autoOffline };
}

function resetDriverMiss(state, driverId, { clearDismissed = false } = {}) {
  const entry = driverMissEntry(state, driverId);
  entry.count = 0;
  entry.auto_offline_at = null;
  entry.auto_offline_reason = null;
  entry.offered = {};
  if (clearDismissed) entry.dismissed = {};
  return entry;
}

// 逾時判定：offered 超過 15 秒且訂單仍 pending 才計次；
// 已被接走/取消/完成只清除 offered，不計次。15 秒邊界含等號。
function evaluateOfferedTimeouts(state, ordersById, now = Date.now()) {
  const misses = [];
  for (const [driverId, rawEntry] of Object.entries(state)) {
    const entry = driverMissEntry(state, driverId);
    for (const [orderId, offeredAt] of Object.entries(entry.offered)) {
      const order = ordersById[orderId] || ordersById[Number(orderId)];
      if (!order || order.status !== "pending" || isFutureReservation(order, now)) {
        delete entry.offered[orderId];
        continue;
      }
      if (now - Number(offeredAt) >= DRIVER_MISS_WINDOW_MS) {
        misses.push({ driverId: Number(driverId), orderId: Number(orderId) });
      }
    }
    void rawEntry;
  }
  return misses.map(miss => ({
    ...miss,
    ...recordDriverMiss(state, miss.driverId, miss.orderId, "timeout", now)
  }));
}

async function withDriverMissState(mutator) {
  return withSettingsWriteLock(async () => {
    const settings = await loadSettingsKeys([DRIVER_MISS_STATE_SETTING]);
    const state = parseDriverMissState(settings[DRIVER_MISS_STATE_SETTING]);
    const result = await mutator(state);
    await updateSetting(DRIVER_MISS_STATE_SETTING, state);
    cachedSettings = { ...cachedSettings, [DRIVER_MISS_STATE_SETTING]: state };
    return result;
  });
}

async function readDriverMissState() {
  if (cachedSettings && DRIVER_MISS_STATE_SETTING in cachedSettings) {
    return parseDriverMissState(cachedSettings[DRIVER_MISS_STATE_SETTING]);
  }
  const settings = await loadSettings();
  return parseDriverMissState(settings[DRIVER_MISS_STATE_SETTING]);
}

function sendDriverEvent(driverId, payload) {
  // 索引直達該司機連線（v5.7.7）：舊版每事件掃描全部 SSE client，
  // 10000 司機在線時每派單/拒絕/錢包事件 O(10000)。
  const message = `data: ${JSON.stringify(payload)}\n\n`;
  const clients = driverClients.get(Number(driverId));
  if (clients) {
    for (const client of clients) {
      try { client.write(message); } catch {}
    }
    return;
  }
  for (const [client, identity] of realtimeClients) {
    if (!identity?.isAdmin && Number(identity.driverId) === Number(driverId)) {
      try { client.write(message); } catch {}
    }
  }
}

async function applyDriverAutoOffline(driverId, entry) {
  await updateDriver(driverId, { status: "offline" }).catch(error =>
    console.error("Driver auto-offline update failed:", error?.message || error));
  await createAuditLog({ actor_type: "system", actor_id: String(driverId),
    action: "driver.auto_offline", entity_type: "driver",
    entity_id: String(driverId),
    details: { count: entry.count, reason: entry.auto_offline_reason } })
    .catch(() => {});
  sendDriverEvent(driverId, {
    type: "auto_offline", table: "drivers", eventType: "UPDATE",
    miss_count: entry.count, reason: entry.auto_offline_reason
  });
  if (typeof releaseDriverOffers === "function") {
    await releaseDriverOffers(driverId, "auto_offline").catch(() => {});
  }
}

// 每 5 秒掃描逾時未接（15 秒窗）；無 offered 時不打 DB 訂單查詢。
async function sweepDriverMissedOrders(now = Date.now()) {
  const state = await readDriverMissState();
  const hasOffered = Object.values(state).some(entry =>
    entry && typeof entry === "object" &&
    entry.offered && Object.keys(entry.offered).length);
  if (!hasOffered) return [];
  const orders = await listOrders();
  const ordersById = Object.fromEntries(orders.map(order => [order.id, order]));
  let results = [];
  await withDriverMissState(async freshState => {
    results = evaluateOfferedTimeouts(freshState, ordersById, now);
  });
  for (const result of results) {
    if (result.autoOffline) await applyDriverAutoOffline(result.driverId, result.entry);
  }
  return results;
}


// ---- v5.7.0 後端大改版狀態（免 migration）----
// 錢包與訂單附加狀態存 settings JSON（沿用 driver_miss_state 模式，
// 寫入走 withSettingsWriteLock 序列化）；聊天/軌跡存 audit_logs。
const DRIVER_WALLETS_SETTING = "driver_wallets_v570";
const ORDER_EXTRAS_SETTING = "order_extras_v570";

function parseV570State(settings) {
  const parse = raw => {
    let value = raw;
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return {}; }
    }
    return value && typeof value === "object" && !Array.isArray(value)
      ? value : {};
  };
  return {
    wallets: parse(settings?.[DRIVER_WALLETS_SETTING]),
    extras: parse(settings?.[ORDER_EXTRAS_SETTING])
  };
}

async function readV570State() {
  if (cachedSettings && DRIVER_WALLETS_SETTING in cachedSettings &&
      ORDER_EXTRAS_SETTING in cachedSettings) {
    return parseV570State(cachedSettings);
  }
  return parseV570State(await loadSettings());
}

// 讀-改-寫序列化：mutator(state) 回傳值即結果；兩把 key 一併寫回。
async function withV570State(mutator) {
  return withSettingsWriteLock(async () => {
    const state = parseV570State(await loadSettingsKeys(
      [DRIVER_WALLETS_SETTING, ORDER_EXTRAS_SETTING]));
    const result = await mutator(state);
    await updateSetting(DRIVER_WALLETS_SETTING, state.wallets);
    await updateSetting(ORDER_EXTRAS_SETTING, state.extras);
    cachedSettings = { ...cachedSettings,
      [DRIVER_WALLETS_SETTING]: state.wallets,
      [ORDER_EXTRAS_SETTING]: state.extras };
    return result;
  });
}

function walletEntry(state, driverId) {
  const key = String(driverId);
  if (!state.wallets[key] || typeof state.wallets[key] !== "object") {
    state.wallets[key] = { balance: 0, updated_at: null, transactions: [] };
  }
  const entry = state.wallets[key];
  entry.balance = Number.isFinite(Number(entry.balance))
    ? Math.trunc(Number(entry.balance)) : 0;
  entry.transactions = Array.isArray(entry.transactions)
    ? entry.transactions : [];
  return entry;
}

function orderExtrasEntry(state, orderId) {
  const key = String(orderId);
  if (!state.extras[key] || typeof state.extras[key] !== "object") {
    state.extras[key] = {};
  }
  return state.extras[key];
}

async function driverWalletSummary(driverId) {
  const state = await readV570State();
  return walletSummary(walletEntry(state, driverId).balance);
}

// 錢包異動（加值/回金扣款）：餘額與最近 100 筆明細存 settings，
// audit log 另記一筆（呼叫端負責）；回傳異動後摘要與是否跨低餘額門檻。
function applyWalletTransaction(state, driverId, tx) {
  const entry = walletEntry(state, driverId);
  const before = entry.balance;
  entry.balance += Math.trunc(Number(tx.amount) || 0);
  entry.updated_at = new Date().toISOString();
  const record = {
    at: entry.updated_at,
    type: tx.type,
    amount: Math.trunc(Number(tx.amount) || 0),
    balance_after: entry.balance,
    order_id: tx.order_id ?? null,
    fare: tx.fare ?? null,
    fleet: tx.fleet ?? null,
    rebate_multiplier: tx.rebate_multiplier ?? null,
    rebate_fixed_add: tx.rebate_fixed_add ?? null,
    note: tx.note ? String(tx.note).slice(0, 200) : null,
    actor: tx.actor || "system"
  };
  entry.transactions = [...entry.transactions, record].slice(-100);
  return {
    ...walletSummary(entry.balance),
    transaction: record,
    crossed_low_balance: before >= 100 && entry.balance < 100
  };
}

// 後台即時事件：SSE 推給 admin client＋記憶體環形緩衝供輪詢
// GET /api/admin/events（重啟後清空，audit_logs 仍保留紀錄）。
const adminEventBuffer = [];
function broadcastAdminEvent(event) {
  adminEventBuffer.unshift(event);
  adminEventBuffer.splice(200);
  const message = `data: ${JSON.stringify({ type: "admin_event", event })}\n\n`;
  for (const [client, identity] of realtimeClients) {
    if (!identity?.isAdmin) continue;
    try { client.write(message); } catch { /* 已斷線 client 由 close 清理 */ }
  }
}

function emitAdminEvent(type, fields = {}) {
  const event = buildAdminEvent(type, fields);
  broadcastAdminEvent(event);
  return event;
}

// 低餘額提醒節流：同一司機 10 分鐘內只提醒一次（接單被擋時）。
const lowBalanceAlertAt = new Map();
function maybeEmitLowBalance(driver, wallet, order = null, force = false) {
  if (!wallet?.low_balance) return;
  const now = Date.now();
  const last = lowBalanceAlertAt.get(Number(driver.id)) || 0;
  if (!force && now - last < 10 * 60 * 1000) return;
  lowBalanceAlertAt.set(Number(driver.id), now);
  emitAdminEvent("low_balance", {
    driver_id: Number(driver.id), driver_name: driver.name || null,
    order_id: order?.id ?? null,
    order_no: order ? orderNo(order) : null,
    title: "司機儲值餘額不足",
    message: `${driver.name || "司機"} 餘額 ${wallet.balance} 元` +
      (wallet.balance <= 0 ? "，已不可接單，請加值" : "，低於 100 元"),
    extra: { balance: wallet.balance }
  });
}

// 完成訂單扣回金（冪等：同訂單只扣一次，extras.rebate 標記）。
// 回傳 { rebate, wallet } 或 null（無指派司機/已扣過）。
async function deductRebateForOrder(order, finalFare) {
  const driverId = Number(order.assigned_driver_id);
  if (!driverId) return null;
  // v5.7.2：依「訂單車隊」回金規則扣款（settings.fleet_rebate，
  // 預設 OTZ ×10+0、SYD ×10+40、NTR ×10+50）；應收先套該車隊
  // 低消再算回金。規則在鎖外先讀，避免 settings 鎖巢狀等待。
  const fleet = orderFleet(order);
  const rule = await rebateRuleForFleet(fleet);
  const multiplier = rule.multiplier;
  // 假日+50 不計入回金（使用者 2027-01-01 定案）：先扣掉再套低消。
  const holidayAmount = /^假日\+50$/mu.test(String(order.ride_details || ""))
    ? 50 : 0;
  const effectiveFare = Math.max(
    (Number(finalFare) || 0) - holidayAmount, rule.min_fare);
  let outcome = null;
  await withV570State(async state => {
    const extras = orderExtrasEntry(state, order.id);
    if (extras.rebate) return;
    const rebate = rebateForFare(effectiveFare, multiplier, rule.fixed_add);
    extras.rebate = {
      amount: rebate, fare: Number(finalFare) || 0,
      effective_fare: effectiveFare, min_fare: rule.min_fare,
      fleet, multiplier, fixed_add: rule.fixed_add,
      at: new Date().toISOString()
    };
    extras.updated_at = new Date().toISOString();
    if (rebate > 0) {
      outcome = applyWalletTransaction(state, driverId, {
        type: "rebate", amount: -rebate, order_id: Number(order.id),
        fare: Number(finalFare) || 0, actor: "system",
        fleet, rebate_multiplier: multiplier,
        rebate_fixed_add: rule.fixed_add,
        note: `完成訂單 ${orderNo(order)} 回金（${fleetCode(fleet)} 應收 ${effectiveFare} 百位數×${multiplier}+${rule.fixed_add}）`
      });
    } else {
      outcome = { ...walletSummary(walletEntry(state, driverId).balance),
        transaction: null, crossed_low_balance: false };
    }
    outcome = { rebate, fleet, multiplier, fixed_add: rule.fixed_add,
      effective_fare: effectiveFare, min_fare: rule.min_fare,
      wallet: outcome };
  });
  if (outcome?.rebate > 0) {
    await createAuditLog({ actor_type: "system", actor_id: String(driverId),
      action: "wallet.rebate", entity_type: "driver",
      entity_id: String(driverId),
      details: { order_id: Number(order.id), fare: Number(finalFare) || 0,
        fleet: outcome.fleet, multiplier: outcome.multiplier,
        fixed_add: outcome.fixed_add,
        effective_fare: outcome.effective_fare,
        rebate: outcome.rebate, balance_after: outcome.wallet.balance } })
      .catch(() => {});
    sendDriverEvent(driverId, { type: "wallet_updated",
      wallet: walletSummary(outcome.wallet.balance) });
    if (outcome.wallet.low_balance) {
      const driver = await getDriverById(driverId).catch(() => null);
      if (driver) maybeEmitLowBalance(driver, outcome.wallet, order,
        outcome.wallet.crossed_low_balance);
    }
  }
  return outcome;
}


// ---- 單人遞補派單引擎（硬規則）----
// 同一訂單同一時間只派給一個司機（20 分鐘車程內最近、餘額足夠者）；
// 拒絕或 15 秒逾時後遞補下一位最近的；已拒絕/逾時者不再派同一張；
// 全部派完無人接 → 回尋車中、後台事件（不另發群組訊息）。
// 狀態存 settings.dispatch_offers_v570，寫入走 settings 鎖序列化；
// 候選搜尋（ETA）在鎖外進行，提交時在鎖內驗證狀態未被他人推進。
const DISPATCH_OFFERS_SETTING = "dispatch_offers_v570";

function parseDispatchOffers(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? value : {};
}

async function readDispatchOffers() {
  if (cachedSettings && DISPATCH_OFFERS_SETTING in cachedSettings) {
    return parseDispatchOffers(cachedSettings[DISPATCH_OFFERS_SETTING]);
  }
  const settings = await loadSettings();
  return parseDispatchOffers(settings[DISPATCH_OFFERS_SETTING]);
}

async function withDispatchOffers(mutator) {
  return withSettingsWriteLock(async () => {
    const offers = parseDispatchOffers(
      (await loadSettingsKeys([DISPATCH_OFFERS_SETTING]))
        [DISPATCH_OFFERS_SETTING]);
    const result = await mutator(offers);
    await updateSetting(DISPATCH_OFFERS_SETTING, offers);
    cachedSettings = { ...cachedSettings,
      [DISPATCH_OFFERS_SETTING]: offers };
    return result;
  });
}

// 找下一位候選：依直線距離排序，逐一驗證 ETA 20 分鐘車程（上限 10 位
// ETA 檢查）；ETA 超距者標記 tried=eta 不再重派。回傳 {driver, eta, etaTried}
async function findNextDispatchCandidate(order, tried) {
  const [drivers, v570State, rebateRule] =
    await Promise.all([
      listDrivers(), readV570State(),
      rebateRuleForFleet(orderFleet(order))]);
  // v5.7.5 共用司機池：候選不看司機歸屬車隊，任何上線司機都可派；
  // 預估回金依訂單車隊規則（低消後百位數×乘數+固定加額；
  // 單人遞補/20 分鐘/15 秒/餘額規則不變）。
  // v5.7.7 壓測修正：錢包物件直傳 rank（免每搜尋重建 10000 筆對照表）；
  // 月費鎖定只遍歷有紀錄者（無紀錄不鎖，語意不變，免每搜尋評估全員）。
  const feeState = await readMonthlyFeeState();
  const feeLockedTried = {};
  if (feeState.config?.enabled) {
    for (const [driverId, record] of
        Object.entries(feeState.records || {})) {
      if (evaluateMonthlyFee(record, feeState.config).locked) {
        feeLockedTried[String(driverId)] = "monthly_fee_locked";
      }
    }
  }
  const ranked = rankDispatchCandidates(drivers, order,
    { tried: { ...(tried || {}), ...feeLockedTried },
      walletBalances: v570State.wallets || {},
      rebateMultiplier: rebateRule.multiplier,
      rebateFixedAdd: rebateRule.fixed_add, minFare: rebateRule.min_fare });
  // ETA 前 10 位並行驗證（v5.7.7）：舊版逐一 await，Google 慢/逾時時
  // 單次派單最壞 10×8 秒；並行後最壞約一次往返。etaTried 語意不變：
  // 只標記贏家之前驗證失敗者（贏家之後者下次遞補仍可再驗）。
  const top = ranked.slice(0, 10);
  const driversById = new Map(drivers.map(d => [Number(d.id), d]));
  const etaResults = await Promise.all(top.map(async candidate => {
    const driver = driversById.get(candidate.driver_id);
    if (!driver) return null;
    const nearby = await filterNearbyPickupOrders(driver, [order])
      .catch(() => []);
    return nearby.length ? { driver, eta: nearby[0] } : null;
  }));
  const etaTried = [];
  for (let i = 0; i < top.length; i += 1) {
    if (etaResults[i]) {
      return { driver: etaResults[i].driver, eta: etaResults[i].eta, etaTried, diagnostics: null };
    }
    etaTried.push(top[i].driver_id);
  }
  // v5.11.55 診斷：派完無人時講清卡在哪（後台事件可見），
  // 不再只顯示無人接。錢包餘額 0 是新註冊司機最常見原因。
  const online = drivers.filter(d => d?.is_active && d.status === "available");
  const diagnostics = !online.length ? "no_online_driver"
    : online.every(d => d.current_latitude == null || d.current_longitude == null)
      ? "no_driver_location"
      : !ranked.length ? "wallet_or_distance_filtered"
      : "eta_over_20min";
  return { driver: null, eta: null, etaTried, diagnostics };
}

function notifyOfferedDriver(order, offer, eta) {
  if (!offer?.current_driver_id) return;
  const summary = driverOrderSummary(order);
  sendDriverEvent(offer.current_driver_id, {
    type: "order_available", table: "orders", eventType: "UPDATE",
    order: {
      ...summary,
      pickup_eta_minutes: eta?.pickup_eta_minutes ?? null,
      pickup_distance_km: eta?.pickup_distance_km ?? null,
      offered_at: offer.offered_at,
      miss_deadline_at: offer.deadline_at,
      dispatch_attempt: offer.attempt
    }
  });
}

function notifyOfferRemoved(orderId, driverId, reason) {
  if (!driverId) return;
  sendDriverEvent(driverId, {
    type: "order_removed", table: "orders", eventType: "UPDATE",
    order_id: Number(orderId), reason: reason || null
  });
}

// 15 秒逾時立即遞補（v5.7.7）：每張有效派單掛到期計時器，deadline
// 一到馬上重派下一位，不等 5 秒派單掃描、更不等 30 秒監控掃描
// （兩者保留為重啟/計時器遺失時的備援）。拒絕走 advanceDispatchOffer
// 同步立即遞補。計時器以 order id 為鍵，新派單覆蓋舊計時器。
const dispatchTimers = new Map();
function clearDispatchTimer(orderId) {
  const timer = dispatchTimers.get(String(orderId));
  if (timer) clearTimeout(timer);
  dispatchTimers.delete(String(orderId));
}
function scheduleDispatchTimeout(order, offer) {
  clearDispatchTimer(order?.id);
  if (!order?.id || !offerIsActive(offer)) return;
  const delay = Math.max(0, Date.parse(offer.deadline_at) - Date.now()) + 100;
  const timer = setTimeout(() => {
    dispatchTimers.delete(String(order.id));
    void (async () => {
      const freshOrder = await getOrder(order.id).catch(() => null);
      if (freshOrder?.status !== "pending") return;
      const offers = await readDispatchOffers().catch(() => ({}));
      const current = offers[String(order.id)];
      if (offerIsActive(current)) {
        // 提早觸發/已被推進到新司機：依新 deadline 重新掛計時器。
        scheduleDispatchTimeout(freshOrder, current);
        return;
      }
      await ensureDispatchOffer(freshOrder);
    })().catch(error =>
      console.error("Dispatch timeout advance failed:", error?.message || error));
  }, delay);
  timer.unref?.();
  dispatchTimers.set(String(order.id), timer);
}

// v5.10.0 使用者定案：不再發第二則擴大派單訊息到群組，
// 只維持一般派單格式一則；無人接只示警後台並繼續 App 遞補。
async function expandDispatchToGroups(order, offer, reason = "exhausted") {
  return false;
}

// 連續 5 位司機沒接示警（v5.7.7）：即時處置（monitor_alert）＋
// 監控事件紀錄（recordMonitorAction → 後台監控區塊＋audit monitor.*），
// 示警旗標在鎖內 claim，只發一次。呼叫時下一位
// 已派/已 exhausted，示警不擋繼續派單。
async function maybeAlertDispatchMissStreak(order, offer) {
  if (!shouldAlertDispatchMissStreak(offer)) return false;
  let claimed = null;
  await withDispatchOffers(async fresh => {
    const current = fresh[String(order.id)];
    if (current && shouldAlertDispatchMissStreak(current)) {
      current.miss_alerted_at = new Date().toISOString();
      claimed = { ...current };
    }
  }).catch(() => {});
  if (!claimed) return false;
  const count = dispatchMissCount(claimed);
  const message = `${orderNo(order)} 連續 ${count} 位司機拒絕/逾時未接，` +
    "已示警後台並繼續派單";
  emitAdminEvent("monitor_alert", {
    order_id: Number(order.id), order_no: orderNo(order),
    title: "🚨 連續 5 位司機未接單",
    message,
    extra: { type: "dispatch_miss_streak", severity: "critical",
      miss_streak: count }
  });
  recordMonitorAction({ type: "dispatch_miss_streak",
    order_id: Number(order.id), order_no: orderNo(order),
    result: "alerted", message });
  await expandDispatchToGroups(order, claimed, "miss_streak")
    .catch(error => console.error("Miss-streak group expansion failed:",
      error?.message || error));
  return true;
}

// 確保訂單有有效派單（或推進到下一位）。回傳目前 offer（可能 exhausted）。
// prevSnapshot 驗證：搜尋候選期間狀態若已被推進，放棄本次提交。
// 同單 ensure 序列化（v5.7.7 壓測修正）：即時計時器/拒絕遞補/掃描/監控/
// 接單都可能同時 ensure 同一張單。舊版競態下，搜尋期間司機拒絕、另一
// 流程已遞補，慢流程提交時可能把單重派給已拒絕者且擋下正確遞補。
// 以 order id 為鍵串行化，不同訂單仍並行；鏈表只留進行中項目。
const ensureDispatchChains = new Map();
function ensureDispatchOffer(order, options = {}) {
  const key = String(order?.id || "");
  if (!key) return ensureDispatchOfferInner(order, options);
  const prev = ensureDispatchChains.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() =>
    ensureDispatchOfferInner(order, options));
  ensureDispatchChains.set(key, run);
  run.catch(() => {}).finally(() => {
    if (ensureDispatchChains.get(key) === run) {
      ensureDispatchChains.delete(key);
    }
  });
  return run;
}
async function ensureDispatchOfferInner(order, { force = false } = {}) {
  if (!order || order.status !== "pending" || isFutureReservation(order)) {
    return null;
  }
  const offers = await readDispatchOffers();
  const prev = offers[String(order.id)] || null;
  const now = Date.now();
  if (offerIsActive(prev, now) && !force) {
    scheduleDispatchTimeout(order, prev);
    return prev;
  }
  // 已派完且 60 秒內剛試過：不重複搜尋（新司機上線/加值時 force 觸發）
  if (!force && prev?.status === "exhausted" &&
      now - Date.parse(prev.updated_at || "") < 15000) {
    clearDispatchTimer(order.id);
    return prev;
  }
  const expiredDriverId = prev?.current_driver_id &&
    prev.status === "offering" && !offerIsActive(prev, now)
    ? Number(prev.current_driver_id) : null;
  let base = prev;
  if (expiredDriverId) {
    // 原子 claim 逾時轉移：計時器/掃描/列表同時觸發時只有一位
    // 標記 tried 並計連續未接，避免同一逾時重複計次誤觸自動下線。
    let claimedExpired = false;
    await withDispatchOffers(async fresh => {
      const current = fresh[String(order.id)];
      if (current?.status === "offering" &&
          Number(current.current_driver_id) === expiredDriverId &&
          !offerIsActive(current)) {
        fresh[String(order.id)] =
          markOfferTried(current, expiredDriverId, "timeout", now);
        claimedExpired = true;
      }
      base = fresh[String(order.id)] || markOfferTried(prev, expiredDriverId, "timeout", now);
    }).catch(() => {
      base = markOfferTried(prev, expiredDriverId, "timeout", now);
    });
    if (offerIsActive(base)) {
      scheduleDispatchTimeout(order, base);
      return base;
    }
    if (claimedExpired) {
      // 逾時計入連續未接（5 次自動下線）
      let outcome;
      await withDriverMissState(async state => {
        outcome = recordDriverMiss(state, expiredDriverId, order.id, "timeout");
      }).catch(() => {});
      if (outcome?.autoOffline) {
        await applyDriverAutoOffline(expiredDriverId, outcome.entry)
          .catch(() => {});
      }
      notifyOfferRemoved(order.id, expiredDriverId, "timeout");
    }
  }
  // v5.11.55：ETA 超距/暫時失敗的 tried 不永久封鎖同一張單；
  // 司機移動靠近或 Google 恢復後可重派。拒絕/逾時 tried 保留。
  const retryTried = { ...(base?.tried || {}) };
  for (const [id, reason] of Object.entries(retryTried)) {
    if (reason === "eta") delete retryTried[id];
  }
  // v5.11.55：無上車座標的訂單（群組收單/測試單 originLocation=null）
  // 以前 rank 直接回空、永遠不跳司機端。派單前以 pickup 文字
  // 驗證回填座標（成功寫回訂單），失敗才維持不派並診斷。
  if ((order.pickup_latitude == null || order.pickup_longitude == null) &&
      String(order.pickup || "").trim() && order.pickup !== "尚未提供") {
    try {
      const verified = await validateLocation(order.pickup,
        process.env.GOOGLE_MAPS_API_KEY);
      const loc = verified?.location;
      if (loc && Number.isFinite(Number(loc.latitude)) &&
          Number.isFinite(Number(loc.longitude))) {
        order = { ...order, pickup_latitude: Number(loc.latitude),
          pickup_longitude: Number(loc.longitude) };
        await updateOrder(order.id, {
          pickup_latitude: order.pickup_latitude,
          pickup_longitude: order.pickup_longitude }).catch(() => {});
      }
    } catch (error) {
      console.error(`Pickup coords backfill failed for order ${order.id}:`,
        error?.message || error);
    }
  }
  const { driver, eta, etaTried, diagnostics } =
    await findNextDispatchCandidate(order, retryTried);
  let committed = null;
  let exhaustedTransition = false;
  await withDispatchOffers(async fresh => {
    const current = fresh[String(order.id)] || null;
    // 狀態已被其他流程推進（有新的有效派單）→ 不覆寫
    if (offerIsActive(current, Date.now()) &&
        Number(current.current_driver_id) !== Number(prev?.current_driver_id)) {
      committed = current;
      return;
    }
    let nextBase = current || base;
    if (expiredDriverId && current) {
      nextBase = markOfferTried(current, expiredDriverId, "timeout");
    }
    if (nextBase?.tried) {
      const cleaned = { ...nextBase.tried };
      for (const [id, reason] of Object.entries(cleaned)) {
        if (reason === "eta") delete cleaned[id];
      }
      nextBase = { ...nextBase, tried: cleaned };
    }
    for (const etaDriverId of etaTried) {
      nextBase = markOfferTried(nextBase, etaDriverId, "eta");
    }
    const next = makeDispatchOffer(nextBase, driver?.id || null);
    if (next.status === "exhausted" && diagnostics) {
      next.exhausted_reason = diagnostics;
    }
    exhaustedTransition = next.status === "exhausted" &&
      current?.status !== "exhausted";
    fresh[String(order.id)] = next;
    committed = next;
  });
  if (committed?.status === "offering") {
    scheduleDispatchTimeout(order, committed);
  } else {
    clearDispatchTimer(order.id);
  }
  if (committed?.status === "offering" && driver &&
      Number(committed.current_driver_id) === Number(driver.id)) {
    notifyOfferedDriver(order, committed, eta);
  }
  await maybeAlertDispatchMissStreak(order, committed).catch(error =>
    console.error("Dispatch miss-streak alert failed:",
      error?.message || error));
  if (exhaustedTransition) {
    await onDispatchExhausted(order, committed).catch(error =>
      console.error("Dispatch exhausted handling failed:",
        error?.message || error));
  }
  return committed;
}

// 全部派完無人接：回尋車中（訂單維持 pending）、後台事件；
// 不另發擴大派單訊息到群組（v5.10.0）。
// v5.7.5：App 司機池與 LINE 派單群組同為三車隊共用池；群組
// 接單回報（handleDispatchBotTagged）不綁司機帳號、不扣儲值回金
// （completeDispatchOrder 無 assigned_driver_id），App 接單則依
// 訂單車隊費率/低消/回金結算。
async function onDispatchExhausted(order, offer) {
  emitAdminEvent("dispatch_exhausted", {
    order_id: Number(order.id), order_no: orderNo(order),
    title: "派單無人接",
    message: `${orderNo(order)} 已派 ${offer?.attempt || 0} 位司機皆未接，` +
      `回尋車中，繼續派單（原因：${offer?.exhausted_reason || "unknown"}）`,
    extra: { attempt: offer?.attempt || 0 }
  });
  await expandDispatchToGroups(order, offer, "exhausted");
}

// 拒絕/離線/載客：標記 tried 並立即遞補下一位。
async function advanceDispatchOffer(order, driverId, reason) {
  await withDispatchOffers(async fresh => {
    const current = fresh[String(order.id)];
    if (current) {
      fresh[String(order.id)] = markOfferTried(current, driverId, reason);
    }
  }).catch(() => {});
  notifyOfferRemoved(order.id, driverId, reason);
  const freshOrder = await getOrder(order.id).catch(() => order);
  return ensureDispatchOffer(freshOrder, { force: true });
}

async function clearDispatchOffer(orderId) {
  clearDispatchTimer(orderId);
  await withDispatchOffers(async fresh => {
    delete fresh[String(orderId)];
  }).catch(() => {});
}

// 司機離線/載客/自動下線：釋放其目前派單並遞補。
async function releaseDriverOffers(driverId, reason) {
  const offers = await readDispatchOffers().catch(() => ({}));
  const affected = Object.entries(offers)
    .filter(([, offer]) =>
      Number(offer?.current_driver_id) === Number(driverId) &&
      offer?.status === "offering")
    .map(([orderId]) => Number(orderId));
  for (const orderId of affected) {
    const order = await getOrder(orderId).catch(() => null);
    if (order?.status === "pending") {
      await advanceDispatchOffer(order, driverId, reason).catch(() => {});
    }
  }
  return affected;
}

// 定期掃描：逾時遞補、無派單的 pending 補派、清理非 pending 的殘留。
let dispatchSweepRunning = false;
async function sweepDispatchOffers() {
  if (dispatchSweepRunning) return [];
  dispatchSweepRunning = true;
  try {
    const orders = typeof listPendingOrders === "function"
      ? await listPendingOrders(500) : await listOrders();
    const pending = orders.filter(order =>
      order.status === "pending" && !isFutureReservation(order));
    const offers = await readDispatchOffers();
    const pendingIds = new Set(pending.map(order => String(order.id)));
    const stale = orders.length >= 500 ? []
      : Object.keys(offers).filter(id => !pendingIds.has(id));
    if (stale.length) {
      await withDispatchOffers(async fresh => {
        for (const id of stale) delete fresh[id];
      }).catch(() => {});
    }
    const results = [];
    // 最舊優先（v5.7.7）：listOrders 新到舊，舊版 slice(0,50) 只掃最新
    // 50 張，pending 超過 50 時舊單逾時永遠不遞補（飢餓）。逾時即時
    // 遞補走計時器，掃描為備援，須先補最舊。
    const oldestFirst = [...pending].sort((a, b) =>
      String(a.created_at || "").localeCompare(String(b.created_at || "")));
    for (const order of oldestFirst.slice(0, 50)) {
      const offer = offers[String(order.id)];
      if (!offerIsActive(offer)) {
        results.push(await ensureDispatchOffer(order).catch(() => null));
      }
    }
    return results;
  } finally {
    dispatchSweepRunning = false;
  }
}

// 個資最小化（v5.6.5）：後台訂單回應不回完整客人 LINE id，只給末 4 碼。
function maskOrderForAdmin(order) {
  if (!order || typeof order !== "object") return order;
  const { customer_line_id: customerLineId, ...rest } = order;
  return { ...rest, customer_line_id_masked: maskLineUserId(customerLineId) };
}

function envIdSet(name) {
  return new Set(String(process.env[name] || "")
    .split(/[,\r\n]+/u).map(value => value.trim()).filter(Boolean));
}

// B1：訂單歸屬檢查。customer_line_id 可能為原始 userId（OTZ/舊單）或
// 車隊前綴格式（ntr:Uxxx / NTR:Uxxx）；fleet 欄位存在時須與事件車隊一致。
function isOrderOwnedByEvent(order, event) {
  const userId = String(event?.source?.userId || "").trim();
  if (!order || !userId) return false;
  const fleet = typeof currentFleet === "function" ? currentFleet(event) : "otz";
  // fleet 欄位缺失時讀 ride_details 來源標記；皆無視為 OTZ 舊單，
  // NTR/SYD 事件不得確認/取消 OTZ 舊單（反之亦然）。
  const ownedFleet = typeof orderFleet === "function" ? orderFleet(order)
    : (typeof normalizeFleet === "function" ? normalizeFleet(order.fleet) : "otz");
  if (ownedFleet !== fleet) return false;
  const stored = String(order.customer_line_id || "").trim();
  if (!stored) return false;
  const accepted = new Set([
    userId,
    `${fleet}:${userId}`,
    `${fleet.toUpperCase()}:${userId}`,
    typeof fleetCustomerLineId === "function" ? fleetCustomerLineId(fleet, userId) : null
  ].filter(Boolean));
  return accepted.has(stored);
}

// B2：文字取消意圖（明確取消動作，非取消費/政策詢問、非否定句）。
function isCustomerCancelIntent(text) {
  const input = (typeof normalizeSimplifiedText === "function"
    ? normalizeSimplifiedText(String(text || "")) : String(text || "")).normalize("NFKC").trim();
  if (!input) return false;
  if (/不要取消|別取消|不用取消|先不要取消/u.test(input)) return false;
  if (/取消費|取消政策|怎麼取消|如何取消|可以取消嗎|取消要收/u.test(input) &&
      !/我要取消|幫我取消/u.test(input)) return false;
  if (/^(?:先|那就?|好[，,]?)?取消(?:了|喔|哦|吧|好了|謝謝(?:你|您)?)?[。!！~～\s]*$/u.test(input)) return true;
  // v5.11.26 每日檢討：整句「不用了/不要了/先不用」是取消意圖
  // （知識庫同列），試算/表單狀態中不可當上車地點報無法確認。
  // 整句錨定，避免誤傷「不用找零」等非取消句。
  if (/^(?:先)?(?:不用|不要)(?:了|啦|喔|哦)?(?:[，,、\s]*謝謝(?:你|您)?)?[。!！~～\s]*$/u.test(input)) return true;
  if (/^取消\s*(?:OTZ|SYD|NTR)-\d+[。!！~～\s]*$/iu.test(input)) return true;
  // v5.11.79 訓練模擬：不用派車了/朋友來載我了/我自己過去就好是
  // 明確反悔取消，整句錨定歸取消意圖，不當地點也不靜默吞掉。
  if (/^(?:不用派車了|不用來了|車不用了|朋友來載我了|我自己過去就好|自己過去就好)[。!！~～\s]*$/u.test(input)) return true;
  return /(?:取消叫車|我要取消|取消訂單|取消這筆|取消行程|取消預約|幫我取消|先不用了|不用車了|不要車了|不需要車了)/u.test(input);
}

// B5：黑名單檢查下沉共用（建單/postback 確認）。僅私訊客人；
// Intake 群組代叫不以發言者黑名單擋單。
async function isBlacklistedLineCustomer(event) {
  if (event?.source?.type !== "user" || !event.source.userId) return false;
  if (typeof upsertCustomerByLineId !== "function") return false;
  const fleet = typeof currentFleet === "function" ? currentFleet(event) : "otz";
  try {
    const customer = await upsertCustomerByLineId(
      typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId(fleet, event.source.userId)
        : event.source.userId);
    return customer?.customer_type === "blacklist";
  } catch (error) {
    console.error("Blacklist check failed; continuing:", error?.message || error);
    return false;
  }
}


// 永久真人專屬名單（v5.6.1）：settings human_only_customers 存
// ["otz:Uxxx","ntr:Uxxx"] 或 [{fleet,line_user_id}]；名單內客人
// 機器人完全不回復（只紀錄 incoming），由真人處理。
function normalizeHumanOnlyEntry(entry) {
  if (!entry) return null;
  if (typeof entry === "object") {
    const rawId = String(entry.line_user_id || entry.userId || entry.id || "").trim();
    // fleet 未給但 ID 帶車隊前綴時以其前綴為準，不可誤記成 OTZ 名單。
    const prefix = rawId.match(/^(otz|ntr|syd)[:：]/iu)?.[1]?.toLowerCase();
    const fleet = typeof normalizeFleet === "function"
      ? normalizeFleet(entry.fleet || prefix) : (entry.fleet || prefix || "otz");
    const userId = rawId.replace(/^(?:otz|ntr|syd)[:：]/iu, "");
    return userId ? `${fleet}:${userId}` : null;
  }
  const text = String(entry).trim();
  const match = text.match(/^(otz|ntr|syd)[:：](.+)$/iu);
  if (match) return `${match[1].toLowerCase()}:${match[2].trim()}`;
  return text ? `otz:${text}` : null;
}
function humanOnlyCustomerKey(fleet, userId) {
  const id = String(userId || "").trim().replace(/^(?:otz|ntr|syd)[:：]/iu, "");
  if (!id) return null;
  const fleetId = typeof normalizeFleet === "function" ? normalizeFleet(fleet) : "otz";
  return `${fleetId}:${id}`;
}
function isHumanOnlyListed(settings, fleet, userId) {
  const key = humanOnlyCustomerKey(fleet, userId);
  if (!key) return false;
  const list = Array.isArray(settings?.[HUMAN_ONLY_CUSTOMERS_SETTING])
    ? settings[HUMAN_ONLY_CUSTOMERS_SETTING] : [];
  return list.map(normalizeHumanOnlyEntry).includes(key);
}
function toggleHumanOnlyList(list, fleet, userId, enabled) {
  const key = humanOnlyCustomerKey(fleet, userId);
  const entries = [...new Set((Array.isArray(list) ? list : [])
    .map(normalizeHumanOnlyEntry).filter(Boolean))];
  if (!key) return entries;
  return enabled
    ? [...new Set([...entries, key])]
    : entries.filter(entry => entry !== key);
}
// 測試派單授權名單（v5.11.69）：settings test_dispatch_users 存
// ["otz:Uxxx"]，後台客人卡開關；本人帳號由此授權，不寫死 userId。
function isTestDispatchListed(settings, fleet, userId) {
  const key = humanOnlyCustomerKey(fleet, userId);
  if (!key) return false;
  const list = Array.isArray(settings?.[TEST_DISPATCH_USERS_SETTING])
    ? settings[TEST_DISPATCH_USERS_SETTING] : [];
  return list.map(normalizeHumanOnlyEntry).includes(key);
}
async function isHumanOnlyLineCustomer(event) {
  if (event?.source?.type !== "user" || !event.source.userId) return false;
  try {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    return isHumanOnlyListed(settings,
      (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
      event.source.userId);
  } catch (error) {
    console.error("Human-only check failed; continuing:", error?.message || error);
    return false;
  }
}
// 暫停機器人（v5.6.4）：settings bot_paused_customers 存
// [{key:"otz:Uxxx", until:"ISO"}]；未到期前機器人只紀錄不回復，
// 讓真人在 OA 後台聊時機器人不插話。到期自動恢復。
function botPausedUntil(settings, fleet, userId, nowMs = Date.now()) {
  const key = humanOnlyCustomerKey(fleet, userId);
  if (!key) return null;
  const list = Array.isArray(settings?.[BOT_PAUSED_CUSTOMERS_SETTING])
    ? settings[BOT_PAUSED_CUSTOMERS_SETTING] : [];
  for (const entry of list) {
    const entryKey = typeof entry === "object" && entry
      ? normalizeHumanOnlyEntry(entry.key || entry) : normalizeHumanOnlyEntry(entry);
    if (entryKey !== key) continue;
    // v5.8.3：舊版連續跡象自動暫停（auto-human-takeover）已取消，
    // 殘留紀錄不生效，客人立即恢復；後台手動暫停不受影響。
    if (entry?.reason === "auto-human-takeover") continue;
    const untilMs = Date.parse(entry?.until || "");
    if (Number.isFinite(untilMs) && untilMs > nowMs) return new Date(untilMs).toISOString();
  }
  return null;
}
function botPausedReason(settings, fleet, userId, nowMs = Date.now()) {
  const key = humanOnlyCustomerKey(fleet, userId);
  if (!key) return null;
  const list = Array.isArray(settings?.[BOT_PAUSED_CUSTOMERS_SETTING])
    ? settings[BOT_PAUSED_CUSTOMERS_SETTING] : [];
  for (const entry of list) {
    const entryKey = typeof entry === "object" && entry
      ? normalizeHumanOnlyEntry(entry.key || entry) : normalizeHumanOnlyEntry(entry);
    if (entryKey !== key) continue;
    if (entry?.reason === "auto-human-takeover") continue;
    const untilMs = Date.parse(entry?.until || "");
    if (Number.isFinite(untilMs) && untilMs > nowMs) return entry?.reason || "manual";
  }
  return null;
}
function toggleBotPausedList(list, fleet, userId, untilIso, nowMs = Date.now(), reason = "") {
  const key = humanOnlyCustomerKey(fleet, userId);
  const entries = (Array.isArray(list) ? list : [])
    .map(entry => {
      const entryKey = typeof entry === "object" && entry
        ? normalizeHumanOnlyEntry(entry.key || entry) : normalizeHumanOnlyEntry(entry);
      const untilMs = Date.parse(entry?.until || "");
      if (entry?.reason === "auto-human-takeover") return null;
      return entryKey && Number.isFinite(untilMs) && untilMs > nowMs
        ? { key: entryKey, until: new Date(untilMs).toISOString(), ...(entry?.reason ? { reason: String(entry.reason) } : {}) } : null;
    })
    .filter(Boolean)
    .filter(entry => entry.key !== key);
  if (key && untilIso) entries.push({ key, until: untilIso, ...(reason ? { reason } : {}) });
  return entries;
}
async function isBotPausedLineCustomer(event) {
  if (event?.source?.type !== "user" || !event.source.userId) return false;
  try {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    return Boolean(botPausedUntil(settings,
      (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
      event.source.userId));
  } catch (error) {
    console.error("Bot pause check failed; continuing:", error?.message || error);
    return false;
  }
}
// 真人手動聊天進行中：customers.is_manual_chat=true 且更新時間在
// 5 分鐘內（v5.11.69 與轉真人靜音一致；無時間戳視為已過期，
// 不可永久靜音）。
// v5.11.1 緊急修復：is_manual_chat=false 一律非手動聊天，不可再以
// manual_chat_updated_at 近期更新判定——v5.8.2 起每則 mode:"active"
// 正常訊息都會 syncManualChatFlag(false) 寫入新時間戳，舊判定把
// 所有正常客人誤判手動聊天中並每則刷新，三車隊私訊永久靜音。
function isManualChatActive(customer, nowMs = Date.now()) {
  if (!customer || !customer.is_manual_chat) return false;
  const updatedMs = Date.parse(customer.manual_chat_updated_at || "");
  return Number.isFinite(updatedMs) && nowMs - updatedMs <= MANUAL_CHAT_ACTIVE_MS;
}
async function isManualChatLineCustomer(event) {
  if (event?.source?.type !== "user" || !event.source.userId) return false;
  if (typeof getCustomerByLineId !== "function") return false;
  try {
    const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
    const customer = await getCustomerByLineId(
      typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId(fleet, event.source.userId) : event.source.userId);
    return isManualChatActive(customer);
  } catch (error) {
    console.error("Manual chat check failed; continuing:", error?.message || error);
    return false;
  }
}

// 真人接手判定 1（v5.7.9）：LINE 手動聊天旗標即時同步。
// chatControl/manual-chat webhook 事件一到就寫 customers.is_manual_chat
// + manual_chat_updated_at，之後每則客人訊息即時讀 DB 判定（不快取），
// 手動聊天結束（standby/恢復關鍵字）同步清除。欄位不存在時只記 log，
// 仍靠 settings 靜音名單（startHumanHandoff）擋下。
async function syncManualChatFlag(event, active) {
  if (event?.source?.type !== "user" || !event.source.userId) return;
  if (typeof getCustomerByLineId !== "function" ||
      typeof updateCustomer !== "function") return;
  try {
    const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
    const lineId = typeof fleetCustomerLineId === "function"
      ? fleetCustomerLineId(fleet, event.source.userId) : event.source.userId;
    let customer = await getCustomerByLineId(lineId);
    if (!customer && typeof upsertCustomerByLineId === "function") {
      customer = await upsertCustomerByLineId(lineId);
    }
    if (customer?.id) {
      await updateCustomer(customer.id, {
        is_manual_chat: Boolean(active),
        manual_chat_updated_at: new Date().toISOString()
      });
    }
  } catch (error) {
    console.error("Manual chat flag sync failed:", error?.message || error);
  }
}

// 真人接手判定 4（v5.7.9）：訂單已被司機接走（accepted）後，
// 該客人機器人完全靜音到訂單完成/取消，進度詢問由真人/司機處理。
async function hasAcceptedOrderForCustomer(event) {
  if (event?.source?.type !== "user" || !event.source.userId) return false;
  if (typeof listAcceptedOrdersForCustomer !== "function") return false;
  const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
  const userId = event.source.userId;
  const ids = [userId, `${fleet}:${userId}`, `${fleet.toUpperCase()}:${userId}`,
    typeof fleetCustomerLineId === "function" ? fleetCustomerLineId(fleet, userId) : null
  ].filter(Boolean);
  try {
    const orders = await listAcceptedOrdersForCustomer(ids);
    return (orders || []).some(order =>
      order.status === "accepted" && !order.completed_at && !order.cancelled_at &&
      (typeof isOrderOwnedByEvent !== "function" || isOrderOwnedByEvent(order, event)));
  } catch (error) {
    console.error("Accepted order silence check failed; continuing:",
      error?.message || error);
    return false;
  }
}

// 完全靜音判定（1+2+4）：手動聊天旗標/轉真人靜音名單/司機已接單。
// 非地點短語跡象（2）由 handleText 單則靜默攔截（v5.8.3 起不再自動暫停）。
async function isCustomerFullySilenced(event) {
  if (event?.source?.type !== "user") return false;
  if (await isLineSourceMuted(getLineSourceKey(event))) return true;
  if (typeof isManualChatLineCustomer === "function" &&
      await isManualChatLineCustomer(event)) return true;
  return hasAcceptedOrderForCustomer(event);
}

// 後台客人辨識（v5.6.5）：LINE 顯示名稱以客人所屬車隊 token 抓取，
// 記憶體 + settings.customer_display_names 快取（customers 表無
// display_name 欄位）；持久化背景寫入不擋列表，失敗只記 log。
const customerProfileResolver = createLineProfileResolver({
  getAccessToken: fleet => getFleetChannelConfig(fleet).accessToken,
  onCacheUpdate: updates => withSettingsWriteLock(async () => {
    const settings = await loadSettings();
    const merged = mergeDisplayNameCache(
      settings[CUSTOMER_DISPLAY_NAMES_SETTING], updates);
    await updateSetting(CUSTOMER_DISPLAY_NAMES_SETTING, merged);
    cachedSettings = { ...cachedSettings, [CUSTOMER_DISPLAY_NAMES_SETTING]: merged };
  })
});

const BLACKLIST_REPLY = "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。";

subscribeToFleetChanges(event => {
  // 第6輪權限邊界：完整 payload（含客人電話/LINE id、司機定位）只給後台；
  // 司機端只收白名單摘要事件（v5.6.6），不廣播全表資料。
  const adminMessage = `data: ${JSON.stringify(stripPasswordHash(event))}\n\n`;
  const driverEvent = buildDriverRealtimeEvent(event);
  for (const [client, identity] of realtimeClients) {
    if (identity?.isAdmin) {
      client.write(adminMessage);
      continue;
    }
    if (driverEvent.type !== "order_available") {
      // 訂單已接走/完成/取消：所有司機都要收到以移除畫面訂單。
      // drivers/vehicles ping 只給當事司機（v5.7.7）：定位每 3 秒回報
      // 一次 drivers 更新，舊版廣播全員，10000 司機在線時約
      // 3333 事件/秒 × 10000 連線，必爆。
      const isPing = event?.table === "drivers" || event?.table === "vehicles";
      if (!isPing || Number(event?.new?.id) === Number(identity.driverId)) {
        try { client.write(`data: ${JSON.stringify(driverEvent)}\n\n`); } catch {}
      }
    }
    // order_available 不再廣播：單人遞補派單只推給目前被派的司機
    // （ensureDispatchOffer → notifyOfferedDriver）。
  }
  if (driverEvent.type === "order_available" && event.new) {
    void ensureDispatchOffer(event.new).catch(error =>
      console.error("Dispatch offer failed:", error?.message || error));
  }
  if (event?.table === "orders" && event.new?.id &&
      ["accepted", "completed", "cancelled"].includes(event.new.status)) {
    void clearDispatchOffer(event.new.id);
  }
});

setInterval(() => {
  sweepDriverMissedOrders().catch(error =>
    console.error("Driver missed-order sweep failed:", error?.message || error));
  // 單人遞補派單：15 秒逾時遞補、補派、清理殘留（5 秒掃描）。
  sweepDispatchOffers().catch(error =>
    console.error("Dispatch sweep failed:", error?.message || error));
}, 5000).unref?.();

app.get("/", (_req, res) => res.send("OTZ/NTR/SYD V5.11.81 is running"));
// v5.7.6 監控機器人：健康檢查擴充（DB 連線實測、三車隊 webhook、
// AI/Maps key、派單群組、錢包/派單異常摘要）。?deep=1 才實測 DB
// （避免 Railway healthcheck 每幾秒打 DB）；異常同步進後台即時處置。
async function collectHealthChecks({ deep = false } = {}) {
  const fleets = fleetChannelStatus();
  const checks = {
    app: { ok: true, detail: "running" },
    fleets: {
      ok: Object.values(fleets).every(f => f.configured),
      detail: Object.entries(fleets)
        .map(([id, f]) => `${id}:${f.configured ? "ok" : "未設定"}`).join(" ")
    },
    google_maps: { ok: Boolean(process.env.GOOGLE_MAPS_API_KEY),
      detail: process.env.GOOGLE_MAPS_API_KEY ? "key 已設定" : "缺 GOOGLE_MAPS_API_KEY" },
    gemini_ai: { ok: Boolean(process.env.GEMINI_API_KEY),
      detail: process.env.GEMINI_API_KEY ? "key 已設定" : "缺 GEMINI_API_KEY（AI 客服停用）" },
    supabase_config: {
      ok: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY),
      detail: "SUPABASE_URL/SECRET_KEY" },
    jwt: { ok: Boolean(process.env.JWT_SECRET), detail: "JWT_SECRET" },
    admin_token: { ok: Boolean(process.env.ADMIN_TOKEN), detail: "ADMIN_TOKEN" },
    dispatch_group: { ok: getDispatchGroupIds().length > 0,
      detail: `派單群組 ${getDispatchGroupIds().length} 個＋測試單群組 1 個` },
    review_key: { ok: Boolean(process.env.REVIEW_KEY),
      detail: process.env.REVIEW_KEY ? "每日檢討接口已啟用" : "未設定（檢討接口停用）" }
  };
  if (deep) {
    const started = Date.now();
    try {
      await Promise.race([
        loadSettings(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("timeout")), 5000))
      ]);
      checks.database = { ok: true,
        detail: `連線正常 ${Date.now() - started}ms` };
    } catch (error) {
      checks.database = { ok: false,
        detail: `DB 連線失敗：${error?.message || error}` };
    }
    const monitor = lastMonitorResult?.summary;
    checks.dispatch_state = {
      ok: !lastMonitorResult ||
        !lastMonitorResult.findings.some(f => f.severity === "critical"),
      detail: monitor
        ? `待接 ${monitor.immediate_pending} 單、在線司機 ${monitor.online_drivers} 位`
        : "監控尚未掃描"
    };
  }
  return { checks, fleets };
}

app.get("/health", async (req, res) => {
  const deep = req.query.deep === "1" || req.query.deep === "true";
  const { checks, fleets } = await collectHealthChecks({ deep });
  const summary = summarizeHealth(checks);
  // 相容舊欄位（line/google_maps/supabase/realtime 布林）
  res.status(summary.status === "ok" ? 200 : 503).json({
    status: summary.status,
    app: "ok",
    version: "5.11.81",
    line: Boolean(getFleetChannelConfig("otz").configured),
    fleets,
    google_maps: checks.google_maps.ok,
    supabase: checks.supabase_config.ok,
    jwt: checks.jwt.ok,
    realtime: true,
    checks,
    failed: summary.failed,
    monitor: lastMonitorResult ? {
      checked_at: lastMonitorResult.summary.checked_at,
      ...lastMonitorResult.summary,
      findings: lastMonitorResult.findings.length
    } : null,
    time: new Date().toISOString()
  });
});

// v5.7.6 更新檢查：app 啟動/前景時查新版提示。
// ?app_version=0.6.5&app_version_code=12 → update_available/force_update。
// 最新版可用 env 覆寫（發新版 app 時改 Railway env 即可，不需部署）。
app.get("/api/version", (req, res) => {
  res.json({
    ok: true,
    ...buildVersionInfo({
      backendVersion: "5.11.79",
      latestAppVersion: process.env.LATEST_DRIVER_APP_VERSION || "0.6.5",
      latestAppVersionCode:
        process.env.LATEST_DRIVER_APP_VERSION_CODE || 12,
      minAppVersionCode: process.env.MIN_DRIVER_APP_VERSION_CODE || 0,
      appVersion: req.query.app_version,
      appVersionCode: req.query.app_version_code
    }),
    server_time: new Date().toISOString()
  });
});

// 每日檢討唯讀接口：只回去識別化對話紀錄，REVIEW_KEY 未設定時 fail closed。
app.get("/api/review/messages", handleReviewMessages);

// 歷史地址批次驗證（REVIEW_KEY 保護）：逐筆走 LINE 嚴格驗證流程，
// 只回索引與分類，不回客人地址原文。單次上限 600 筆、循序呼叫控速。
app.post("/api/review/validate-addresses", express.json({ limit: "1mb" }), async (req, res) => {
  const configured = String(process.env.REVIEW_KEY || "");
  if (!configured) return res.status(503).json({ ok: false, error: "review endpoint not configured" });
  const provided = Buffer.from(String(req.get("x-review-key") || ""));
  const expected = Buffer.from(configured);
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  const addresses = Array.isArray(req.body?.addresses) ? req.body.addresses : null;
  if (!addresses || addresses.length === 0 || addresses.length > 600) {
    return res.status(400).json({ ok: false, error: "addresses must be 1-600 items" });
  }
  const results = [];
  for (let i = 0; i < addresses.length; i++) {
    const value = String(addresses[i] || "").slice(0, 160);
    try {
      const verified = await validateLocation(value, process.env.GOOGLE_MAPS_API_KEY);
      results.push({ index: i, status: "found", kind: verified.kind || null,
        cached: Boolean(verified.cached),
        selected_match: verified.diagnostics?.provider_selected_match || null });
    } catch (error) {
      const reason = error?.diagnostics?.reason || error?.message || "unknown";
      const notFragment = /not a location fragment/u.test(reason);
      // v5.11.71：附去識別化閘門計數，檢討可直接看出卡在哪一閘門，
      // 不含地址/名稱/客人資料。
      const dg = error?.diagnostics || {};
      results.push({ index: i, status: notFragment ? "invalid" : "not_found",
        kind: dg.query_kind || null, reason: String(reason).slice(0, 120),
        cached: Boolean(dg.cached),
        diagnostics: { alias: Boolean(dg.alias),
          candidate_count: dg.candidate_count ?? null,
          area_match_count: dg.area_match_count ?? null,
          name_match_count: dg.name_match_count ?? null,
          type_match_count: dg.type_match_count ?? null,
          street_match_count: dg.street_match_count ?? null,
          qualified_count: dg.qualified_count ?? null,
          best_score: dg.best_score ?? null,
          side: dg.side || null } });
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  const summary = { total: results.length,
    found: results.filter(r => r.status === "found").length,
    not_found: results.filter(r => r.status === "not_found").length,
    invalid: results.filter(r => r.status === "invalid").length,
    cached: results.filter(r => r.cached).length };
  return res.json({ ok: true, summary, results });
});

async function handleReviewMessages(req, res) {
  const configured = String(process.env.REVIEW_KEY || "");
  if (!configured) {
    return res.status(503).json({ ok: false, error: "review endpoint not configured" });
  }
  const provided = String(req.get("x-review-key") || "");
  const providedBuffer = Buffer.from(provided);
  const configuredBuffer = Buffer.from(configured);
  const authorized = providedBuffer.length === configuredBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, configuredBuffer);
  if (!authorized) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  const since = req.query?.since ? String(req.query.since) : undefined;
  if (since && Number.isNaN(Date.parse(since))) {
    return res.status(400).json({ ok: false, error: "invalid since, expected ISO timestamp" });
  }
  const limit = req.query?.limit ? Number(req.query.limit) : undefined;
  try {
    const messages = await listMessagesSince({ since, limit });
    return res.json({ ok: true, count: messages.length, messages });
  } catch (error) {
    console.error("Review messages query failed:", error?.message || error);
    return res.status(500).json({ ok: false, error: "query failed" });
  }
}

app.use("/admin", express.static("public/admin"));
app.use("/driver", express.static("public/driver"));
// 客人端 v1 手機網頁（v5.9.1）：/guest 下單、查單、取消。
app.use("/guest", express.static("public/guest"));

// 多租戶 webhook：/webhook 與 /webhook/otz 為 OTZ（相容既有設定），
// /webhook/ntr、/webhook/syd 各自驗證該車隊 channel secret。
// v5.5.1：只有真的缺 channel secret（無法驗簽）才回 503；
// access token 缺失不擋 webhook 驗證（LINE Verify 只需 secret 簽章），
// 簽章正確的空 events 一律回 200，簽章錯誤回 401。
function lineWebhookHandler(fleet) {
  return async (req, res) => {
    const config = getFleetChannelConfig(fleet);
    if (!config.secret) {
      console.error(
        `LINE webhook ${fleet}: channel secret not configured ` +
        `(has_secret=false, has_access_token=${Boolean(config.accessToken)}).`);
      return res.status(503).json({ ok: false, error: `${fleetCode(fleet)} LINE channel secret not configured` });
    }
    if (!config.accessToken) {
      console.error(
        `LINE webhook ${fleet}: channel access token not configured; ` +
        "accepting webhook but replies will fail until it is set.");
    }
    if (!isValidLineSignature(req, fleet)) {
      rememberLineWebhookEvent({
        ok: false,
        type: "signature_failed",
        fleet,
        source: null,
        message: null,
        rawSize: Buffer.isBuffer(req.body) ? req.body.length : 0
      });
      console.error(`LINE webhook signature verification failed (${fleet}).`);
      return res.status(401).end();
    }
    let body;
    try {
      body = JSON.parse(req.body.toString("utf8") || "{}");
    } catch (error) {
      console.error("LINE webhook JSON parse failed:", error);
      return res.status(400).end();
    }
    // 畸形 body（null/字串/數字/陣列）或 events 非陣列：400 不進處理，
    // 不可讓 body.events 取值丟例外使請求無回應、LINE 反覆重送。
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        (body.events !== undefined && !Array.isArray(body.events))) {
      return res.status(400).end();
    }
    // LINE 後台 Verify 送簽章正確的空 events：直接回 200。
    // events 內非物件項目（null/字串/數字）直接濾除，不擋同批正常事件。
    const events = (body.events || []).filter(event =>
      event && typeof event === "object" && !Array.isArray(event));
    if (events.length === 0) {
      return res.status(200).end();
    }
    rememberLineWebhookEvents(events, body.destination, fleet);
    res.status(200).end();
    try {
      const results = await Promise.allSettled(events.map(event =>
        handleLineEvent({ ...event, destination: body.destination }, fleet)));
      for (const result of results) {
        if (result.status === "rejected") {
          rememberLineWebhookEvent({ ok: false, type: "handler_error", fleet,
            error: result.reason?.message || String(result.reason),
            status: result.reason?.statusCode || result.reason?.status || null });
          console.error("Webhook event error:", result.reason);
        }
      }
    } catch (error) {
      rememberLineWebhookEvent({ ok: false, type: "handler_error", fleet, error: error.message,
        status: error.statusCode || error.status || null });
      console.error("Webhook error:", error);
    }
  };
}
app.post("/webhook", express.raw({ type: "*/*", limit: "1mb" }), lineWebhookHandler("otz"));
app.post("/webhook/otz", express.raw({ type: "*/*", limit: "1mb" }), lineWebhookHandler("otz"));
app.post("/webhook/ntr", express.raw({ type: "*/*", limit: "1mb" }), lineWebhookHandler("ntr"));
app.post("/webhook/syd", express.raw({ type: "*/*", limit: "1mb" }), lineWebhookHandler("syd"));

function rememberLineWebhookEvents(events, destination, fleet = "otz") {
  for (const event of events) {
    rememberLineWebhookEvent({
      ok: true,
      fleet,
      type: event?.type || "",
      source: event?.source || null,
      destination: destination || null,
      intakeGroup: isIntakeGroup(event),
      message: summarizeLineEventMessage(event),
      timestamp: event?.timestamp || null
    });
  }
}

function rememberLineWebhookEvent(entry) {
  recentLineWebhookEvents.unshift({
    time: new Date().toISOString(),
    ...entry
  });
  recentLineWebhookEvents.splice(30);
}

function summarizeLineEventMessage(event) {
  if (!event?.message) return null;
  const message = event.message;
  if (message.type === "text") return { type: "text", text: message.text || "", id: message.id || null,
    mention: message.mention || null, quotedMessageId: message.quotedMessageId || null };
  return {
    type: message.type || "",
    id: message.id || null
  };
}

function getLineChannelSecrets(fleet = "otz") {
  if (typeof getFleetChannelConfig === "function") {
    const secret = getFleetChannelConfig(fleet).secret;
    return secret ? [secret] : [];
  }
  return [process.env.LINE_CHANNEL_SECRET]
    .map(secret => String(secret || "").trim())
    .filter(Boolean);
}

function isValidLineSignature(req, fleet = "otz") {
  const signature = String(req.get("x-line-signature") || "");
  if (!signature) return false;

  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ""));
  return getLineChannelSecrets(fleet).some(secret => {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(body)
      .digest("base64");

    const expectedBuffer = Buffer.from(expected);
    const signatureBuffer = Buffer.from(signature);
    return expectedBuffer.length === signatureBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
  });
}

// 接單群組判定（v5.8.1）：規則先行；規則抓不到上下車或信心低時
// AI 補位切分，AI 地址經地圖驗證通過才派單，驗不過不派並通知
// 後台即時處置。判定來源（rule/ai）記入 ride_details 供每日檢討。
async function resolveIntakeOrder(event, mainBotId) {
  const ruleParsed = parseIntakeMention(event, mainBotId);
  if (ruleParsed?.intakeCommand === "cancel") return ruleParsed;
  if (ruleParsed && assessIntakeConfidence(ruleParsed) === "high") return ruleParsed;

  const rawText = extractIntakeText(event, mainBotId);
  if (!rawText || isIntakeFollowUpText(rawText.trim())) return ruleParsed;
  const testPrefix = (typeof stripTestOrderPrefix === "function" ? stripTestOrderPrefix : (text => ({ isTest: false, text: String(text || "") })) )(rawText.trim());
  const text = testPrefix.isTest ? testPrefix.text : rawText;
  if (!text) return ruleParsed;

  const notifyAdmin = async (reason, ai) => {
    emitAdminEvent("monitor_alert", {
      title: "接單群組判定失敗",
      message: `接單群組訂單判定${reason}，未派單，請人工處理`,
      extra: { kind: "intake_ai_unverified", reason, source: ai ? "ai" : "rule" }
    });
    if (typeof createAuditLog === "function") {
      await createAuditLog({
        actor_type: "system", action: "intake.parse_failed",
        entity_type: "line_group", entity_id: event.source?.groupId || null,
        details: { reason, source: ai ? "ai" : "rule" }
      }).catch(() => {});
    }
  };

  const ai = await askAiIntakeParse(text).catch(() => null);
  if (!ai) {
    // AI 逾時/無 key/判定作廢：規則有上車地點就降級照規則派，
    // 完全抓不到才通知後台不派。
    if (ruleParsed?.pickup) return ruleParsed;
    await notifyAdmin("失敗（AI 無結果）", null);
    return null;
  }
  try {
    await validateLocation(ai.pickup, process.env.GOOGLE_MAPS_API_KEY);
    if (ai.destination) await validateLocation(ai.destination, process.env.GOOGLE_MAPS_API_KEY);
  } catch {
    // v5.11.25：地名+店名型上車點地圖驗證不過不靜默丟單，
    // 規則已抓到上車點就照規則派單（下車可選）。
    if (ruleParsed?.pickup && typeof isPlaceLikePickup === "function" &&
        isPlaceLikePickup(ruleParsed.pickup)) return ruleParsed;
    await notifyAdmin("地址地圖驗證未通過", ai);
    return null;
  }
  const notes = [];
  if (ai.surcharge !== null) notes.push(`加價+${ai.surcharge}`);
  if (ai.payment) notes.push(`付款${ai.payment}`);
  if (ai.code) notes.push(`代碼${ai.code}`);
  if (ai.notes) notes.push(ai.notes);
  notes.push("判定來源：AI補位");
  return {
    pickup: ai.pickup,
    destination: ai.destination || "",
    passengers: ruleParsed?.passengers ?? null,
    rideTime: ruleParsed?.rideTime || "",
    source: "ai",
    isTestOrder: testPrefix.isTest,
    rideDetails: `百回+30${testPrefix.isTest ? "\n測試單" : ""}\n備註：${notes.join("、")}`
  };
}

async function handleLineEvent(event, fleet) {
  const fleetEvent = {
    ...(event && typeof event === "object" ? event : {}),
    fleet: typeof normalizeFleet === "function"
      ? normalizeFleet(fleet || event?.fleet) : "otz"
  };
  const run = () => lineEventContext.run(fleetEvent, async () => {
    try {
      return await handleLineEventInner(fleetEvent);
    } catch (error) {
      // DB/Google/LINE 任一環節未預期失敗不可沉默：客人會以為已送達
      // 而重複傳送造成重複建單。明確告知異常與勿重複叫車。
      console.error("Line event handling failed:", error?.message || error);
      if (fleetEvent.source?.type === "user" && fleetEvent.replyToken &&
          typeof reply === "function") {
        await reply(fleetEvent.replyToken,
          "系統處理異常，請稍後再試。\n" +
          "若剛才已叫車，請勿重複傳送，客服會確認訂單狀態；" +
          "需要協助請輸入「聯絡客服」。").catch(() => {});
      }
      return undefined;
    }
  });
  // 同一來源事件序列化：客人連續快速傳「路線」+「1」或同批多事件時，
  // 依序處理避免 pending 尚未建立就先處理確認、或兩則同時建單；
  // 不同客人/群組仍平行。無來源識別的畸形事件不排隊直接處理。
  const source = fleetEvent.source || {};
  const sourceId = source.type === "group" ? source.groupId
    : source.type === "room" ? source.roomId : source.userId;
  if (!sourceId || typeof lineEventQueues === "undefined") return run();
  const queueKey = `${fleetEvent.fleet}:${source.type || "user"}:${sourceId}`;
  const previous = lineEventQueues.get(queueKey) || Promise.resolve();
  const current = previous.catch(() => {}).then(run);
  lineEventQueues.set(queueKey, current);
  try {
    return await current;
  } finally {
    if (lineEventQueues.get(queueKey) === current) lineEventQueues.delete(queueKey);
  }
}

async function handleLineEventInner(event) {
  // Old A1-A4 webhooks must not create duplicate orders or consume reply tokens.
  // destination 檢查與接單/派單群組只屬 OTZ 主帳號；NTR/SYD 各自 channel 不套用。
  const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
  const mainBotId = fleet === "otz"
    ? await Promise.resolve(getMainBotId()).catch(() => "") : "";
  if (fleet === "otz" && event.destination && mainBotId && event.destination !== mainBotId) {
    rememberLineWebhookEvent({ ok: false, type: "routing_skipped", reason: "different_bot_destination", source: event.source });
    return;
  }
  if (typeof isDuplicateLineWebhookEvent === "function" &&
      isDuplicateLineWebhookEvent(event, fleet)) {
    console.log(`Duplicate LINE webhook event skipped (${fleet}).`);
    return;
  }
  const sourceKey = getLineSourceKey(event);
  logIncomingMessage(event);

  // LINE standby 模式（v5.8.2）：webhook 事件帶 mode:"standby"
  // （module channel 主導權不在本 channel、事件無 replyToken）
  // 時機器人不應回覆，一律最前靜音並同步旗標，含 AI 路徑
  // （AI 只經 handleText，閘門在其之前）。注意（v5.11.45 查證）：
  // OA 後台「手動聊天」只停 LINE 內建自動回應，不會讓 webhook
  // 事件變 standby、真人回覆也不經 webhook 通知——手動聊天
  // 期間客人事件仍是 mode:"active"，機器人只能靠轉真人靜音
  // （5 分鐘＋滑動延長）與手動聊天旗標不插話。
  // mode:"active" 代表機器人模式，清除殘留手動旗標。
  if (event.source?.type === "user" && event.mode === "standby") {
    await startHumanHandoff(sourceKey, "line-standby-mode").catch(() => {});
    if (typeof syncManualChatFlag === "function") {
      await syncManualChatFlag(event, true).catch(() => {});
    }
    console.log(`LINE standby (manual chat) held silent: ${sourceKey}`);
    return;
  }
  if (event.source?.type === "user" && event.mode === "active") {
    // v5.11.44：active 只代表手動聊天結束。僅當靜音是 standby/
    // 手動聊天造成時才解除；轉真人（AI/規則/關鍵字/付款等）靜音
    // 保留到到期（v5.11.69 起 5 分鐘）或恢復/明確叫車關鍵字。
    // 來源不明（重啟後名單殘留）不清除——名單帶到期時間
    // （v5.11.2），最多擋到到期，不會重演 12-22 整天靜音事故。
    const handoffReason = typeof humanHandoffReasons !== "undefined" ? (humanHandoffReasons.get(sourceKey) || "") : "";
    if (/^(?:line-standby-mode|manual-chat-message|chat-control:)/u.test(handoffReason)) {
      await stopHumanHandoff(sourceKey).catch(() => {});
    }
    if (typeof syncManualChatFlag === "function") {
      await syncManualChatFlag(event, false).catch(() => {});
    }
  }

  // 永久真人專屬名單：只紀錄、不回復、不轉發，由真人處理。
  if (typeof isHumanOnlyLineCustomer === "function" && await isHumanOnlyLineCustomer(event)) {
    console.log(`Human-only customer held for human: ${sourceKey}`);
    return;
  }
  // 後台暫停機器人（2 小時）：只紀錄不回復，真人聊完自動恢復。
  if (typeof isBotPausedLineCustomer === "function" && await isBotPausedLineCustomer(event)) {
    console.log(`Bot paused customer held for human: ${sourceKey}`);
    return;
  }

  // 完全靜音閘門（v5.7.9，判定 1+4）：手動聊天/轉真人/司機已接單
  // 期間客人訊息一律只紀錄不回復。恢復關鍵字例外，但司機已接單
  // 期間仍靜音到訂單完成（恢復不解除接單靜音）。
  if (event.source?.type === "user" &&
      (event.type === "message" || event.type === "postback")) {
    const gateText = event.type === "message" && event.message?.type === "text"
      ? String(event.message.text || "").trim() : "";
    const isResume = BOT_RESUME_KEYWORDS.has(gateText);
    if (!isResume && typeof isCustomerFullySilenced === "function" &&
        await isCustomerFullySilenced(event)) {
      // v5.11.45：客人明確叫車關鍵字（我要叫車/我想叫車/叫車，
      // 可帶後續地點）可解除「轉真人靜音名單」，避免真人沒接手
      // 時客人被鎖叫不到車。手動聊天旗標進行中或司機
      // 已接單時不解除——那句話是講給真人/司機聽的，照常靜音。
      const explicitRideRequest = Boolean(gateText) &&
        ((typeof isRideRequestOnlyText === "function" &&
          isRideRequestOnlyText(gateText)) ||
         /^(?:我要叫車|我想叫車|預約叫車|叫車)[，,、:：\s]/u.test(gateText));
      const manualChat = typeof isManualChatLineCustomer === "function" &&
        await isManualChatLineCustomer(event);
      const acceptedOrder = typeof hasAcceptedOrderForCustomer === "function" &&
        await hasAcceptedOrderForCustomer(event);
      const handoffMuted = typeof isLineSourceMuted === "function" &&
        await isLineSourceMuted(sourceKey).catch(() => false);
      if (explicitRideRequest && handoffMuted && !manualChat && !acceptedOrder) {
        await stopHumanHandoff(sourceKey).catch(() => {});
        console.log(`Explicit ride request released handoff silence: ${sourceKey}`);
        // 落入下方正常處理（叫車表單/解析），不回傳。
      } else {
        // 對話還在進行（客人靜音期間繼續傳訊）：滑動延長靜音，
        // 總長上限 2 小時（refreshHumanHandoffSilence 內把關）；
        // 只延長轉真人靜音名單，已接單/手動旗標靜音不另建名單。
        if (handoffMuted && typeof refreshHumanHandoffSilence === "function") {
          await refreshHumanHandoffSilence(sourceKey).catch(() => {});
        }
        console.log(`Fully silenced customer held for human: ${sourceKey}`);
        return;
      }
    }
    if (isResume && typeof hasAcceptedOrderForCustomer === "function" &&
        await hasAcceptedOrderForCustomer(event)) {
      console.log(`Accepted-order silence holds despite resume: ${sourceKey}`);
      return;
    }
  }

  if (event.type === "message" && event.message?.type === "text") {
    const incomingText = String(event.message.text || "").trim();

    if (/^(?:查(?:詢)?群組\s*ID|查ID)$/iu.test(incomingText)) {
      return replyLineSourceId(event);
    }

    if (fleet === "otz" && isDispatchTestCommand(incomingText)) return dispatchTestOrder(event, incomingText);

    if (fleet === "otz" && isIntakeGroup(event)) {
      // 接單格式（車牌/顏色/分鐘或抵達）即使沒帶單號也走接單處理提示補單號，
      // 絕不把接單文字當上車地點建新單（D6）。
      const claimLike = /(?:\d{4}\s*[\/／]\s*[^\s\/／]+\s*[\/／]\s*(?:\d{1,2}|準時)|(?:^|\n)\s*抵達\s*(?:\n|$))/u
        .test(incomingText.normalize("NFKC"));
      if (isDispatchBotTagged(event, incomingText) && !incomingText.includes("取消") &&
          (claimLike || /(?:01-\d+|(?:OTZ|SYD|NTR)-\d+)/iu.test(incomingText) || isOnlyDispatchBotMention(normalizeMainBotMention(event, incomingText)))) {
        return handleDispatchBotTagged(event, incomingText);
      }
      const parsed = await resolveIntakeOrder(event, mainBotId);
      if (!parsed) {
        rememberLineWebhookEvent({ ok: false, type: "intake_skipped", reason: "missing_or_invalid_bot_mention_or_content", source: event.source });
        // v5.11.25：有標記（@車隊/@All）但判定失敗不靜默，
        // 群組回一句已通知後台人工處理；追問短語仍靜默。
        const intakeText = extractIntakeText(event, mainBotId);
        if (intakeText && !isIntakeFollowUpText(
          intakeText.trim().replace(/^(?:上車(?:地點|點)?|下車(?:地點|點)?|目的地)\s*[：:]\s*/u, ""))) {
          return reply(event.replyToken, "收到，這單我判定不出上下車地點，已通知後台人工處理，請稍等。");
        }
        return;
      }
      if (parsed.intakeCommand === "cancel") return cancelIntakeRide(event, parsed);
      return createLineRideOrder(event, parsed, false, await (typeof loadSettings === "function" ? loadSettings : listSettings)(), { intake: true });
    }

    if (BOT_RESUME_KEYWORDS.has(incomingText)) {
      await stopHumanHandoff(sourceKey);
      if (typeof syncManualChatFlag === "function") await syncManualChatFlag(event, false);
      return reply(event.replyToken, "已恢復機器人自動回覆。");
    }

    if (HUMAN_HANDOFF_KEYWORDS.has(incomingText)) {
      if (typeof clearPendingRideFormState === "function") clearPendingRideFormState(event);
      await startHumanHandoff(sourceKey, "keyword");
      return reply(event.replyToken, "已切換人工處理，機器人先靜音不插話，真人客服會回覆您。");
    }

    if (fleet === "otz" && isDispatchBotTagged(event, incomingText)) {
      return handleDispatchBotTagged(event, incomingText);
    }

    if (fleet === "otz" && isRideDetectionDisabledSource(event)) {
      console.log(`Ride detection disabled for LINE source: ${sourceKey}`);
      return;
    }
  }

  await forwardAllowedWindowMessage(event);

  if (isManualChatMessageEvent(event)) {
    await startHumanHandoff(sourceKey, "manual-chat-message");
    if (typeof syncManualChatFlag === "function") await syncManualChatFlag(event, true);
    return;
  }

  if (event.type === "chatControl") {
    const mode = String(event.chatControl?.chatMode || event.chatControl?.mode || "").toLowerCase();
    const isManual = ["active", "manual", "human", "on"].includes(mode);
    const isBot = ["standby", "bot", "auto", "off"].includes(mode);

    if (isManual) {
      await startHumanHandoff(sourceKey, `chat-control:${mode}`);
      if (typeof syncManualChatFlag === "function") await syncManualChatFlag(event, true);
      console.log(`LINE chat control ${sourceKey}: ${mode}`);
    } else if (isBot) {
      await stopHumanHandoff(sourceKey);
      if (typeof syncManualChatFlag === "function") await syncManualChatFlag(event, false);
      console.log(`LINE chat control ${sourceKey}: ${mode}`);
    }
    return;
  }

  if (await isLineSourceMuted(sourceKey) ||
      (typeof isManualChatLineCustomer === "function" && await isManualChatLineCustomer(event))) {
    // v5.7.9 真人接手/轉真人/手動聊天期間機器人完全靜音：
    // 文字、定位、postback、引用回覆一律只紀錄不回復，不插話。
    // （恢復關鍵字已在上方處理；首次轉真人的一句通知不在此列。）
    console.log(`Muted LINE source held silent for human: ${sourceKey}`);
    return;
  }

  if (event.type === "message" && event.message?.type === "text") return handleText(event);
  if (event.type === "message" && event.message?.type === "location") return handleLocationMessage(event);
  if (event.type === "postback") return handlePostback(event);
  // 圖片/語音/影片/檔案：機器人無法判讀內容。無進行中流程時保持沉默
  // （真人可在 OA 看到）；但客人正在待確認/等補地點/報價卡流程中傳
  // 非文字訊息時不可沉默消失，回引導請改傳文字，pending 狀態保留。
  // 貼圖視為禮貌/情緒訊息，一律不回、不動 pending。
  if (event.type === "message" && event.source?.type === "user" && event.replyToken &&
      ["image", "audio", "video", "file"].includes(event.message?.type)) {
    const hasPending =
      (typeof getPendingRideConfirmation === "function" && getPendingRideConfirmation(event)) ||
      (typeof getPendingMapsPickup === "function" && getPendingMapsPickup(event)) ||
      (typeof getPendingQuoteOrder === "function" && getPendingQuoteOrder(event)) ||
      (typeof getPendingDispatchSearchPrompt === "function" && getPendingDispatchSearchPrompt(event)) ||
      (typeof getPendingRideFormReply === "function" && getPendingRideFormReply(event));
    if (hasPending) {
      return reply(event.replyToken,
        "收到您的訊息，不過我沒辦法判讀圖片/語音內容喔。\n" +
        "請改用文字提供上下車地點；如果正在待確認叫車，輸入\"1\"確認、\"2\"取消。");
    }
  }
}

// B3：LINE location 訊息比照 Maps 連結設上車點：座標走 validateCoordinates
// 驗證服務範圍，確認後等客人補下車地點（pendingMapsPickups 共用流程）。
async function handleLocationMessage(event) {
  if (event.source?.type !== "user" || !event.replyToken) return;
  const message = event.message || {};
  const labelHint = String(message.title || message.address || "").trim();
  let verified;
  try {
    verified = await validateCoordinates(
      message.latitude, message.longitude,
      process.env.GOOGLE_MAPS_API_KEY, labelHint);
  } catch (error) {
    const diagnostics = error.diagnostics || { reason: "line_location_unverified" };
    return reply(event.replyToken,
      "這個定位不在我們的服務範圍，或我無法確認。\n請提供上車地址（鄉鎮市區＋路名門牌），或傳 Google Maps 連結給我確認。",
      { event, meta: { diagnostics } });
  }
  // v5.11.43：座標反查地址為主標籤；LINE title 是地標名時併列顯示，
  // title 為空/泛稱（我的位置等）只顯示反查地址，客人確認的是實際上車點。
  const cleanLabel = value => (typeof toTraditionalLabel === "function" ? toTraditionalLabel : (v => v))(
    String(value || "").replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, "").trim());
  const reverseAddress = cleanLabel(verified.formattedAddress || verified.query || "");
  const title = cleanLabel(message.title || "");
  const genericTitle = !title || /^(?:我的位置|目前位置|所在位置|位置|定位|地點)$/u.test(title);
  const label = !genericTitle && reverseAddress && !reverseAddress.includes(title)
    ? `${title}（${reverseAddress}）`
    : (reverseAddress || title || cleanLabel(labelHint));
  verified = { ...verified, query: label };
  const key = typeof getRideConfirmationKey === "function" ? getRideConfirmationKey(event) : "";
  if (key && typeof pendingMapsPickups !== "undefined") {
    pendingMapsPickups.set(key, { verified, label, createdAt: Date.now(), source: "line-location" });
  }
  return reply(event.replyToken,
    `收到上車地點：${label}。要叫車嗎？傳下車地點可試算。`,
    { event, meta: { diagnostics: { reason: "line_location_pickup_received", has_coordinates: true, reverse_address: Boolean(reverseAddress) } } });
}

// B2：文字取消意圖查客人最新 active 單取消並通知派單群；
// 查不到/狀態不允許轉真人並回覆已通知。待確認狀態由 handleText 視同回 2。
async function handleCustomerCancelIntent(event) {
  const fleet = typeof currentFleet === "function" ? currentFleet(event) : "otz";
  const userId = event.source?.userId || "";
  const acceptedIds = new Set([
    userId, `${fleet}:${userId}`, `${fleet.toUpperCase()}:${userId}`,
    typeof fleetCustomerLineId === "function" ? fleetCustomerLineId(fleet, userId) : null
  ].filter(Boolean));
  let order = null;
  try {
    const orders = typeof listOrders === "function" ? await listOrders() : [];
    order = (orders || [])
      .filter(item => acceptedIds.has(String(item.customer_line_id || "").trim()) &&
        ["pending", "accepted", "awaiting_customer"].includes(item.status) &&
        !item.cancelled_at && !item.completed_at &&
        (typeof orderFleet === "function" ? orderFleet(item) === fleet
          : (!item.fleet || typeof normalizeFleet !== "function" ||
             normalizeFleet(item.fleet) === fleet)))
      .sort((a, b) => (Date.parse(b.created_at || 0) || b.id) -
        (Date.parse(a.created_at || 0) || a.id))[0] || null;
  } catch (error) {
    // 查單失敗（DB select 失敗）不可假裝「已通知真人」了事：
    // 明確告知無法確認，請稍後再試或聯絡客服，不宣稱已取消。
    console.error("Customer cancel lookup failed:", error?.message || error);
    return reply(event.replyToken,
      "目前無法確認訂單狀態，取消尚未完成，請稍後再試；" +
      "如需立即協助請輸入「聯絡客服」。");
  }
  if (!order) {
    if (typeof startHumanHandoff === "function") {
      await startHumanHandoff(getLineSourceKey(event), "customer-cancel-unresolved")
        .catch(error => console.error("Cancel handoff failed:", error?.message || error));
    }
    return reply(event.replyToken,
      "已通知真人客服確認取消，請稍等。有訂單編號可直接傳。");
  }
  const wasDispatched = ["pending", "accepted"].includes(order.status);
  const assignedDriverId = order.assigned_driver_id;
  // 條件更新防競態：查單後狀態已變（完成/已取消）不得覆寫。
  let updated;
  try {
    updated = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(order.id, order.status, {
          status: "cancelled", cancelled_at: new Date().toISOString() })
      : await updateOrder(order.id, {
          status: "cancelled", cancelled_at: new Date().toISOString() });
  } catch (error) {
    // DB update 失敗不可沉默、不可假裝已取消。
    console.error("Customer cancel update failed:", error?.message || error);
    return reply(event.replyToken,
      `訂單 ${orderNo(order)} 取消尚未完成，請稍後再試；` +
      "如需立即協助請輸入「聯絡客服」。");
  }
  if (!updated) {
    return reply(event.replyToken, `訂單 ${orderNo(order)} 已處理，如需協助請聯絡客服。`);
  }
  if (typeof clearDispatchSearchPromptForOrder === "function") {
    clearDispatchSearchPromptForOrder(order.id);
  }
  if (assignedDriverId && typeof updateDriver === "function") {
    await updateDriver(assignedDriverId, { status: "available" })
      .catch(error => console.error("Driver reset after cancel failed:", error?.message || error));
  }
  if (typeof clearPendingQuoteOrder === "function") clearPendingQuoteOrder(event);
  if (typeof clearRecentRideDispatch === "function") clearRecentRideDispatch(event, updated.id);
  if (typeof createAuditLog === "function") {
    await createAuditLog({
      actor_type: "customer", action: "order.cancel_by_text",
      entity_type: "order", entity_id: String(order.id),
      details: { source: event.source, previous_status: order.status }
    }).catch(error => console.error("Cancel audit failed:", error?.message || error));
  }
  let notifyFailed = false;
  if (wasDispatched && typeof pushDispatchLineMessages === "function" &&
      typeof getDispatchGroupIds === "function") {
    try {
      await pushDispatchLineMessages((typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(updated, getDispatchGroupIds()),
        `訂單：${orderNo(updated)}\n此單已取消，請勿前往。\n上車地點：${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(updated.pickup) : updated.pickup}`);
    } catch (error) {
      notifyFailed = true;
      if (typeof logLinePushError === "function") {
        logLinePushError("Customer cancel dispatch notification failed", error);
      }
    }
  }
  return reply(event.replyToken,
    `已取消訂單 ${orderNo(updated)}。` +
    (notifyFailed ? "\n派單群組通知未確認送達，客服會再人工確認。" : ""));
}

// 三車隊統一叫車表單：固定開頭、不拼客人 LINE 顯示名稱，
// 上下車必填，時間/人數/行李/特殊需求一併收集。
function rideRequestFormText() {
  return "請提供上下車地點\n" +
    "🔴➡️ 時間（立即／預約）：\n" +
    "🔴➡️ 上車地點（必填）：\n" +
    "🔴➡️ 下車地點（必填）：\n" +
    "🔴➡️ 人數 ：\n" +
    "🔴➡️ 行李 ：\n" +
    "🔴➡️ 特殊需求：";
}

// v5.11.11：已收上車地點、機器人問「請問要叫車嗎」後，客人的肯定
// 回覆（要／要叫車／好…，含引用回覆）是接續流程，不是新叫車表單，
// 也不是回真人的短確認詞；上車點保留，只補下車地點。
function isPickupAffirmationText(value) {
  return /^(?:要|要叫車|我要叫車|我想叫車|想叫車|叫車|好|好的|好喔|好哦|是|對|需要|可以)[。!！~～\s]*$/u
    .test(String(value || "").trim());
}

async function handleText(event) {
  const rawIncomingText = String(event.message?.text || "").trim();
  // 空訊息/純空白/純標點/純 emoji：不回覆、不建單、不動 pending 狀態
  // （客人按讚/傳表情不視為確認叫車）。
  if (!/[\p{L}\p{N}]/u.test(rawIncomingText)) return;
  // 全形數字/句尾標點的待確認回覆（１、２、1。）視同 1/2，不沉默。
  const normalizedIncomingText = /^[１２12][。!！~～\s]*$/u.test(rawIncomingText)
    ? rawIncomingText.normalize("NFKC").replace(/[。!！~～\s]/gu, "")
    : rawIncomingText;
  // v5.11.69：開頭「測試單」剝除標記後照常解析路線，標記帶進訂單，
  // 派單時只派測試單群組（其餘群組不派）。
  const testOrderPrefix = (typeof stripTestOrderPrefix === "function" ? stripTestOrderPrefix : (text => ({ isTest: false, text: String(text || "") })) )(normalizedIncomingText);
  const incomingText = testOrderPrefix.isTest
    ? testOrderPrefix.text : normalizedIncomingText;
  // v5.11.80 AI 候選確認：機器人剛問「是這裡嗎/請選編號」時，
  // 客人回是/不是/編號/都不對優先處理（蓋過待確認 1/2）；
  // 回其他內容視為改傳新地點或找真人，清掉候選狀態走原流程，
  // 致謝/進度短語維持靜默、候選狀態保留。
  if (event.source?.type === "user" &&
      typeof getPendingLocationCandidates === "function") {
    const candidatePending = getPendingLocationCandidates(event);
    if (candidatePending) {
      if (await handleLocationCandidateAnswer(
          event, candidatePending, incomingText)) return;
      const phraseKind = typeof classifyNonLocationPhrase === "function"
        ? classifyNonLocationPhrase(incomingText)?.kind : null;
      if (!["ack", "progress"].includes(phraseKind)) {
        clearPendingLocationCandidates(event);
      }
    }
  }
  // 非地點短語（上車通知/有嗎/好的/稍等，v5.7.9）：不解析為地點、
  // 不報錯，單則靜默。v5.8.3 起取消連續跡象自動暫停 2 小時——
  // 真人接手靜音靠 standby/手動聊天旗標/轉真人/司機已接單，
  // 避免真人沒接手時客人被鎖 2 小時沒回應。
  if (event.source?.type === "user" &&
      typeof classifyNonLocationPhrase === "function") {
    const phrase = classifyNonLocationPhrase(incomingText);
    if (phrase?.kind === "relay") {
      // v5.11.75 每日檢討：「麻煩幫我跟司機說等一下喔」請真人轉達
      // 給已派司機，舊版掉進 AI 宣稱已轉達（實際沒轉達）。直接轉
      // 真人並靜音（滑動 5 分鐘），不宣稱已轉達給司機；待確認訂單
      // 狀態保留，不清表單。
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event), "driver-relay");
        }
      } catch (error) {
        console.error("Driver relay human handoff failed:", error);
      }
      return reply(event.replyToken,
        "已轉真人客服轉達司機，請稍等。",
        { event, meta: { diagnostics: {
          reason: "driver_relay_escalated" } } });
    }
    if (phrase?.kind === "complaint" || phrase?.kind === "confusion") {
      // v5.11.3：客人已提供完整地址卻被反覆擋下（我已經提供完整的了）：
      // 不是地點、不再要求重傳，直接轉真人確認已提供的地址。
      // v5.11.74：困惑/確認問句（這是什麼意思/這樣就可以了嗎）同理
      // 立即轉真人並靜音，機器人不再逐則回地點錯誤插話；靜音期間
      // 客人後續訊息由完全靜音閘門擋下（滑動延長 5 分鐘）。
      const isConfusion = phrase.kind === "confusion";
      if (typeof clearPendingRideFormState === "function") clearPendingRideFormState(event);
      if (typeof resetFareQuoteFailures === "function") resetFareQuoteFailures(event);
      if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event),
            isConfusion ? "customer-confusion" : "location-complaint");
        }
      } catch (error) {
        console.error("Location complaint human handoff failed:", error);
      }
      const systemComplaint = /(?:系統|網頁|頁面|連結|表單|按鈕|無法叫車|無法下單)/u
        .test(incomingText);
      return reply(event.replyToken,
        isConfusion
          ? "已轉真人客服確認，資料不用再重傳，請稍等。"
          : systemComplaint
            ? "已轉真人客服協助，請稍等。"
            : "已轉真人客服確認，不用再重傳，請稍等。",
        { event, meta: { diagnostics: {
          reason: isConfusion ? "customer_confusion_escalated"
            : "location_complaint_escalated" } } });
    }
    const inFormState = Boolean(getPendingMapsPickup(event) ||
      getPendingRideFormReply(event) || getPendingRideConfirmation(event) ||
      getPendingQuoteOrder(event));
    const quotedReply = Boolean(event.message?.quotedMessageId);
    // v5.11.81：近期轉真人（30 分鐘內）後客人短回覆多半在回答
    // 真人（真人訊息不經 webhook），重新靜音 5 分鐘滑動，不插話。
    const reSilenceRecentHandoff = async () => {
      try {
        const key = typeof getLineSourceKey === "function"
          ? getLineSourceKey(event) : "";
        const lastAt = typeof recentHumanHandoffAt !== "undefined"
          ? recentHumanHandoffAt.get(key) : null;
        if (key && Number.isFinite(lastAt) &&
            Date.now() - lastAt <= RECENT_HANDOFF_SHORT_REPLY_MS &&
            typeof startHumanHandoff === "function") {
          await startHumanHandoff(key, "recent-handoff-short-reply");
        }
      } catch (error) {
        console.error("Recent handoff re-silence failed:", error);
      }
    };
    if (phrase?.kind === "ride-info" && !inFormState) {
      // 人數/行李資訊且不在機器人表單中：多半回答真人提問，靜默。
      await reSilenceRecentHandoff();
      return;
    }
    const awaitingDestination = typeof getPendingMapsPickup === "function"
      ? getPendingMapsPickup(event) : null;
    const pickupAffirmation = Boolean(awaitingDestination &&
      !awaitingDestination.step && typeof isPickupAffirmationText === "function" &&
      isPickupAffirmationText(incomingText));
    if (phrase && phrase.kind !== "ride-info" && !pickupAffirmation &&
        (inFormState || phrase.kind !== "dispatch")) {
      // 進度/時間詢問（有嗎/到底15還是25/還要多久）一律靜默，
      // 不回尋車中、不解析地點；不累計、不自動暫停。
      // v5.11.81：近期轉真人後短回覆（3號/國內/好的）重新靜音。
      if (["ack", "progress", "notice"].includes(phrase.kind)) {
        await reSilenceRecentHandoff();
      }
      return;
    }
    if (quotedReply && !phrase && !pickupAffirmation && incomingText.length <= 16 &&
        !/^[12]$/u.test(incomingText) && !extractMapsLink(incomingText)) {
      // 客人引用回覆真人訊息（例：引用「司機過去15分」回「出」）：
      // 視為與真人對話中，靜默不插話（不累計、不自動暫停）。
      const form = parseRideFormSubmission(incomingText);
      const parsedQuote = parseRideRequest(incomingText);
      if (!form.pickup && !form.destination &&
          !(parsedQuote.pickup && parsedQuote.destination)) {
        return;
      }
    }
  }
  // 短確認詞單獨出現（好/謝謝/收到/OK）：多半回真人客服，機器人不插話。
  // 例外：待確認 1/2、報價卡、尋車提示等明確叫車上下文照常處理。
  if (event.source?.type === "user" &&
      typeof isShortAckText === "function" && isShortAckText(incomingText) &&
      !(typeof getPendingMapsPickup === "function" && getPendingMapsPickup(event) &&
        !getPendingMapsPickup(event).step &&
        typeof isPickupAffirmationText === "function" &&
        isPickupAffirmationText(incomingText)) &&
      !getPendingRideConfirmation(event) && !getPendingQuoteOrder(event) &&
      !getPendingDispatchSearchPrompt(event)) {
    return;
  }
  // 明確要求真人客服（聯絡客服/聯絡真人客服/真人客服/找客服/人工客服等）：
  // 無論是否在 pending form（等補地點/試算意圖）或待確認狀態，
  // 都不可被當上車地點解析；清除 pending form 狀態後走既有真人
  // 轉接機制（replyEscalationByRule 文案＋topic-mute），
  // 待確認叫車依既有 escalate 邏輯保留並提示回 1/2。
  if (event.source?.type === "user" &&
      typeof isHumanServiceRequest === "function" && isHumanServiceRequest(incomingText)) {
    if (typeof clearPendingRideFormState === "function") clearPendingRideFormState(event);
    const rideConfirmationForHuman = getPendingRideConfirmation(event);
    if (rideConfirmationForHuman) rideConfirmationForHuman.createdAt = Date.now();
    return replyEscalationByRule(event, incomingText, rideConfirmationForHuman);
  }
  // 8 人座以上/議價出價（例：多行路線＋「直1000 要8-9人座」）：
  // 超出已知車型/報價規則，無論 pending 狀態都轉真人，
  // 不可自行報價、承諾車型，也不可回地點引導叫客人補地點。
  if (event.source?.type === "user" &&
      typeof isOversizeVehicleOrBargainRequest === "function" &&
      isOversizeVehicleOrBargainRequest(incomingText)) {
    if (typeof clearPendingRideFormState === "function") clearPendingRideFormState(event);
    const rideConfirmationForOversize = getPendingRideConfirmation(event);
    if (rideConfirmationForOversize) rideConfirmationForOversize.createdAt = Date.now();
    return replyEscalationByRule(event, incomingText, rideConfirmationForOversize);
  }
  // 超長訊息（>2000 字）：不進路線解析/AI，避免異常輸入拖慢處理或
  // 把整篇貼文當地點；引導客人濃縮上下車地點，pending 狀態保留。
  // （真人/議價/超載判定已在上方先行，長投訴仍會轉真人。）
  if (event.source?.type === "user" && rawIncomingText.length > 2000) {
    const rideConfirmationForLong = getPendingRideConfirmation(event);
    if (rideConfirmationForLong) rideConfirmationForLong.createdAt = Date.now();
    return reply(event.replyToken,
      "訊息太長，我不逐字判讀。\n" +
      "叫車請傳上下車地點（例：東港到左營高鐵）；" +
      "需要真人協助請輸入「聯絡客服」。" +
      (rideConfirmationForLong
        ? "\n您待確認的叫車先保留，輸入\"1\"確認、\"2\"取消。"
        : ""));
  }
  // B6：ignored_keywords 移到開頭檢查（圖文選單關鍵字不進叫車解析）；
  // 「試算車資」維持引導流程，永遠不被忽略（預設清單已移除，設定含它也例外）。
  if (event.source?.type === "user" && !/^[12]$/u.test(incomingText) &&
      !(typeof isCustomerCancelIntent === "function" && isCustomerCancelIntent(incomingText)) &&
      !(typeof isFareQuoteKeyword === "function" && isFareQuoteKeyword(incomingText)) &&
      !(typeof isFareQuoteInlineRequest === "function" && isFareQuoteInlineRequest(incomingText))) {
    try {
      const earlySettings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
      // v5.11.26 每日檢討：圖文選單關鍵字預設值與後台設定取聯集，
      // 設定清單漏列時「常見問題」曾在試算狀態被當上車地點報錯；
      // 選單關鍵字由 LINE 關鍵字回應處理，機器人永遠不解析。
      const ignoredKeywords = new Set([
        "常見問題", "應徵司機",
        ...(Array.isArray(earlySettings?.ignored_keywords)
          ? earlySettings.ignored_keywords.map(value => String(value).trim()).filter(Boolean)
          : [])
      ]);
      ignoredKeywords.delete("試算車資");
      if (ignoredKeywords.has(incomingText)) {
        // 圖文選單關鍵字維持不回覆（避免與 LINE 內建回應重複），
        // 但要清除 pending form 狀態，後續正常訊息才不會被吃掉。
        if (typeof clearPendingRideFormState === "function") clearPendingRideFormState(event);
        console.log(`Ignored LINE keyword: ${incomingText}`);
        return;
      }
    } catch (error) {
      console.error("Ignored keyword check failed; continuing:", error?.message || error);
    }
  }
  if ((typeof currentFleet === "function" ? currentFleet : () => "otz")(event) === "otz" && isDispatchBotTagged(event, incomingText)) {
    return handleDispatchBotTagged(event, incomingText);
  }

  // 付款/轉帳/收款確認：絕不進叫車解析，轉真人並回一句確認。
  // （手動聊天/靜音期間 classifyMutedText 歸 human，不搶答。）
  if (event.source?.type === "user" &&
      typeof isPaymentNoticeText === "function" && isPaymentNoticeText(incomingText)) {
    const rideConfirmationForPayment = getPendingRideConfirmation(event);
    if (rideConfirmationForPayment) rideConfirmationForPayment.createdAt = Date.now();
    try {
      await startHumanHandoff(getLineSourceKey(event), "payment-notice");
    } catch (error) {
      console.error("Payment notice handoff failed:", error);
    }
    return reply(event.replyToken,
      "已通知真人客服確認收款，請稍等。" +
      (rideConfirmationForPayment
        ? "\n您待確認的叫車先保留，真人客服會一併跟您確認；要先確認叫車也可以輸入\"1\"，不要叫車輸入\"2\"。"
        : ""),
      { event, meta: { diagnostics: { reason: "payment_notice" } } });
  }

  const dispatchSearchPrompt = getPendingDispatchSearchPrompt(event);
  if (dispatchSearchPrompt && incomingText === "1") {
    return continueDispatchSearch(event, dispatchSearchPrompt);
  }
  if (dispatchSearchPrompt && (incomingText === "2" ||
      (typeof isCustomerCancelIntent === "function" && isCustomerCancelIntent(incomingText)))) {
    return cancelDispatchSearch(event, dispatchSearchPrompt);
  }

  const mapsLink = extractMapsLink(incomingText);
  if (mapsLink) return handleMapsLinkText(event, incomingText, mapsLink);

  const rideConfirmation = getPendingRideConfirmation(event);
  if (rideConfirmation && incomingText === "1") {
    let settings;
    try {
      settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    } catch (error) {
      // 設定讀取失敗保留待確認狀態，客人稍後回 1 可重試，不沉默遺失。
      console.error("Pending confirm settings load failed:", error?.message || error);
      return reply(event.replyToken,
        "目前系統忙碌，叫車尚未建立，請稍後再輸入\"1\"確認，或輸入\"2\"取消。");
    }
    // 建單成功才清待確認：DB/Google 失敗時 pending 保留可回 1 重試，
    // 不必重打路線（同源序列化保證不會與第二則 1 併發重複建單）。
    return createLineRideOrder(event, rideConfirmation.parsed, false, settings, {
      onOrderCreated: () => clearPendingRideConfirmation(event)
    });
  }
  if (rideConfirmation && incomingText === "2") {
    clearPendingRideConfirmation(event);
    return reply(event.replyToken, "已取消叫車。");
  }
  if (event.source?.type === "user" &&
      typeof isCustomerCancelIntent === "function" && isCustomerCancelIntent(incomingText)) {
    if (rideConfirmation) {
      // 待確認狀態取消意圖視同回 2：只取消待確認詢問，不動既有訂單。
      clearPendingRideConfirmation(event);
      return reply(event.replyToken, "已取消叫車。");
    }
    if (typeof clearPendingMapsPickup === "function") clearPendingMapsPickup(event);
    return handleCustomerCancelIntent(event);
  }
  const rideRequestOnly = typeof isRideRequestOnlyText === "function"
    ? isRideRequestOnlyText(incomingText)
    : incomingText === "我想叫車" || incomingText === "我要叫車";
  if (rideRequestOnly) {
    // v5.11.11：已收上車地點時「要叫車」是肯定回覆，保留上車點
    // 只問下車地點，不清 pending、不丟完整表單重問上下車。
    const pendingPickupForAffirmation = typeof getPendingMapsPickup === "function"
      ? getPendingMapsPickup(event) : null;
    if (pendingPickupForAffirmation && !pendingPickupForAffirmation.step) {
      return handleMapsPickupDestination(event, incomingText);
    }
    clearPendingRideConfirmation(event);
    clearPendingMapsPickup(event);
    rememberPendingRideFormReply(event, /^我要叫車/u.test(incomingText));
    // v5.11.17：回覆叫車頁連結（簽名 token 綁客人），客人頁下單後
    // 訂單摘要 push 回 LINE 聊天室。無 token（金鑰未設定）退回表單。
    const bookingFleet = (typeof currentFleet === "function"
      ? currentFleet : () => "otz")(event);
    const bookingToken = event.source?.type === "user" &&
        typeof createBookingLinkToken === "function"
      ? createBookingLinkToken({
          fleet: bookingFleet, lineUserId: event.source.userId })
      : null;
    const bookingUrl = bookingToken &&
        typeof bookingPageUrl === "function"
      ? bookingPageUrl({ fleet: bookingFleet, token: bookingToken }) : "";
    if (bookingUrl) {
      // v5.11.21：Flex Message 按鈕「叫車」開叫車頁，不露長網址。
      if (typeof bookingButtonFlex === "function" &&
          typeof replyMessages === "function") {
        return replyMessages(event.replyToken,
          [bookingButtonFlex({ fleet: bookingFleet, url: bookingUrl })]);
      }
      return reply(event.replyToken,
        "🚕 點「叫車」填好地點就能試算車資並下單，下單完成後訂單會出現在這個聊天室。也可以直接在這裡傳上車與下車地點給我。");
    }
    return reply(event.replyToken,
      typeof rideRequestFormText === "function"
        ? rideRequestFormText()
        : "請提供上下車地點\n🔴➡️ 時間（立即／預約）：\n🔴➡️ 上車地點（必填）：\n🔴➡️ 下車地點（必填）：\n🔴➡️ 人數 ：\n🔴➡️ 行李 ：\n🔴➡️ 特殊需求：");
  }
  const existingPickupPending = getPendingMapsPickup(event);
  const singleAddress = event.source?.type === "user" &&
      (!existingPickupPending ||
       (!existingPickupPending.step &&
        /^(?:上車地點|上車地址|上車)[：:\s]/u.test(incomingText)))
    ? extractSingleAddressPickup(incomingText) : null;
  if (singleAddress) return handleSingleAddressPickup(event, singleAddress);
  const pickupFormPending = getPendingMapsPickup(event);
  // v5.11.77：「從X到這裡」下車邊是 pending 地點本身，不可清掉
  // pending 當一般路線（「這裡」會變下車地點驗證失敗）。
  const deicticDestination = Boolean(pickupFormPending) &&
    typeof parseRideRequest === "function" &&
    /^(?:這裡|那裡|這邊|那邊|這兒|那兒|此處)[。!！~～\s]*$/u
      .test(parseRideRequest(incomingText).destination || "");
  if (pickupFormPending?.step &&
      (!(parseRideRequest(incomingText).pickup && parseRideRequest(incomingText).destination) ||
       deicticDestination)) {
    return handleMapsPickupDestination(event, incomingText);
  }
  if (pickupFormPending?.step) clearPendingMapsPickup(event);
  if (pickupFormPending && isFareQuoteInlineRequest(incomingText) &&
      parseRideRequest(incomingText).destination && !deicticDestination) {
    clearPendingMapsPickup(event);
  }
  const earlyForm = parseRideFormSubmission(incomingText);
  const hasLabeledForm = Boolean(earlyForm.pickup && earlyForm.destination);
  if (event.source?.type === "user" &&
      typeof shouldEscalateByRule === "function" && shouldEscalateByRule(incomingText) &&
      (!hasLabeledForm ||
       (typeof isOversizeVehicleOrBargainRequest === "function" &&
        isOversizeVehicleOrBargainRequest(incomingText)))) {
    // 來回/包車/客訴/議價等依規則轉真人：先回覆客人再觸發 handoff，不要沉默。
    // 8 人座以上/議價出價即使是標籤式表單也轉真人，不自行報價或承諾車型。
    // 待確認叫車先保留，真人一併確認（handoff 期間回 1/2 仍由機器人處理）。
    if (rideConfirmation) rideConfirmation.createdAt = Date.now();
    return replyEscalationByRule(event, incomingText, rideConfirmation);
  }
  const pendingRideFormForPickup = event.source?.type === "user"
    ? getPendingRideFormReply(event) : null;
  const labeledPickupOnly = earlyForm.pickup && !earlyForm.destination
    ? earlyForm.pickup : null;
  const singlePickupCandidate = event.source?.type === "user" && !hasLabeledForm &&
      typeof extractSinglePickupCandidate === "function"
    ? (labeledPickupOnly
      ? { pickup: labeledPickupOnly, explicit: true,
          passengers: earlyForm.passengers || parseRideRequest(incomingText).passengers,
          rideTime: earlyForm.rideTime || parseRideRequest(incomingText).rideTime,
          immediate: Boolean(earlyForm.immediate),
          rideDetails: earlyForm.rideDetails || "" }
      : extractSinglePickupCandidate(incomingText,
          { formPending: Boolean(pendingRideFormForPickup) }))
    : null;
  const reservationForSingleLocation = parseReservationText(incomingText);
  const rememberedRideTime = event.source?.type === "user" &&
      typeof getPendingRideTime === "function" ? getPendingRideTime(event) : null;
  const hasExplicitPickupMarker = Boolean(labeledPickupOnly) ||
    /(?:上車地點|上車地址|上車|起點)\s*[：:,，]?\s*[^\s，,。]+/u.test(incomingText) ||
    /[^\s，,。]+上車(?:[。!！~～\s]*)$/u.test(incomingText) ||
    /(?:我現在在|我在|這裡上車)/u.test(incomingText);
  const hasExplicitDestinationMarker = Boolean(earlyForm.destination && !earlyForm.pickup) ||
    new RegExp(`(?:^|[\\s，,、])(?:下車地點|下車地址|下車|目的地|終點|到|去|前往)\\s*[：:,，]?\\s*${String(singlePickupCandidate?.pickup || "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`, "u")
      .test(incomingText);
  const awaitingDestination = Boolean(pickupFormPending && !pickupFormPending.step);
  if (singlePickupCandidate && (!awaitingDestination || labeledPickupOnly) &&
      (reservationForSingleLocation?.scheduledAt || rememberedRideTime) &&
      !hasExplicitPickupMarker &&
      typeof handleReservationSingleLocation === "function") {
    return handleReservationSingleLocation(event, singlePickupCandidate, {
      originalText: incomingText,
      reservation: reservationForSingleLocation,
      rememberedRideTime,
      knownSide: hasExplicitDestinationMarker ? "destination" : null,
      clearRideForm: Boolean(pendingRideFormForPickup),
      clearRideConfirmation: Boolean(rideConfirmation)
    });
  }
  if (singlePickupCandidate && (!awaitingDestination || labeledPickupOnly) &&
      (pendingRideFormForPickup || singlePickupCandidate.explicit ||
       (typeof isKnownSinglePickupLocation === "function" &&
        isKnownSinglePickupLocation(singlePickupCandidate.pickup))) &&
      typeof handleSingleAddressPickup === "function") {
    return handleSingleAddressPickup(event, singlePickupCandidate.pickup, {
      label: singlePickupCandidate.pickup,
      source: "single-pickup",
      originalText: incomingText,
      passengers: singlePickupCandidate.passengers,
      rideTime: singlePickupCandidate.rideTime,
      immediate: Boolean(singlePickupCandidate.immediate),
      rideDetails: singlePickupCandidate.rideDetails || "",
      allowLocationNotice: Boolean(pendingRideFormForPickup?.allowLocationNotice),
      clearRideForm: Boolean(pendingRideFormForPickup),
      clearRideConfirmation: Boolean(rideConfirmation)
    });
  }
  // v5.11.74 真實案例：已給預約時間後補「到南洲火車站」，舊版
  // 「到X」不算下車地點，掉進試算引導重問上下車地點插話。已有
  // 預約時間/表單/試算上下文時，「到/去/前往＋地點」認下車地點
  // 接續流程（驗證失敗計數、第二次轉真人靜音，見
  // handleReservationSingleLocation）；無上下文不攔截，避免閒聊誤判。
  const destinationPrefixOnly = event.source?.type === "user" &&
      !earlyForm.pickup && !earlyForm.destination && !rideConfirmation &&
      !awaitingDestination &&
      (rememberedRideTime || pendingRideFormForPickup ||
        (typeof hasFareQuoteIntentToday === "function" &&
          hasFareQuoteIntentToday(event))) &&
      typeof extractDestinationOnlyText === "function"
    ? extractDestinationOnlyText(incomingText) : null;
  if (destinationPrefixOnly && rememberedRideTime &&
      typeof handleReservationSingleLocation === "function") {
    return handleReservationSingleLocation(event,
      { pickup: destinationPrefixOnly, explicit: true,
        passengers: parseRideRequest(incomingText).passengers,
        rideTime: parseRideRequest(incomingText).rideTime },
      { originalText: incomingText, reservation: reservationForSingleLocation,
        rememberedRideTime, knownSide: "destination",
        clearRideForm: Boolean(pendingRideFormForPickup),
        clearRideConfirmation: Boolean(rideConfirmation) });
  }
  if (destinationPrefixOnly &&
      typeof handleDestinationOnlyLocation === "function") {
    return handleDestinationOnlyLocation(event, destinationPrefixOnly, {
      passengers: parseRideRequest(incomingText).passengers,
      clearRideForm: Boolean(pendingRideFormForPickup)
    });
  }
  if (earlyForm.destination && !earlyForm.pickup &&
      (reservationForSingleLocation?.scheduledAt || rememberedRideTime) &&
      typeof handleReservationSingleLocation === "function") {
    return handleReservationSingleLocation(event,
      { pickup: earlyForm.destination, explicit: true,
        passengers: parseRideRequest(incomingText).passengers,
        rideTime: parseRideRequest(incomingText).rideTime },
      { originalText: incomingText, reservation: reservationForSingleLocation,
        rememberedRideTime, knownSide: "destination",
        clearRideForm: Boolean(pendingRideFormForPickup),
        clearRideConfirmation: Boolean(rideConfirmation) });
  }
  // v5.11.64 每日檢討：客人只補下車地點（「地址下車」「下大寮」
  // 「下車：X」）而上車尚未確認時，舊版把下車地點當上車驗證、
  // 回「無法確認上車地點」還計入上車失敗次數。改為先驗證並記下
  // 下車地點、請客人補上車（await-pickup）；已有待確認叫車或
  // 已確認上車等下車時不攔截，維持原流程。
  if (earlyForm.destination && !earlyForm.pickup &&
      event.source?.type === "user" && !rideConfirmation &&
      !awaitingDestination &&
      typeof handleDestinationOnlyLocation === "function") {
    return handleDestinationOnlyLocation(event, earlyForm.destination, {
      passengers: parseRideRequest(incomingText).passengers,
      clearRideForm: Boolean(pendingRideFormForPickup)
    });
  }
  const vehicleSignal = parseVehicleRequirement(incomingText);
  if (rideConfirmation && vehicleSignal && !hasLabeledForm) {
    // 待確認時指定/詢問車型或人數：更新加價後總價，pending 狀態保留。
    rideConfirmation.createdAt = Date.now();
    return replyPendingVehicleChange(event, rideConfirmation, vehicleSignal);
  }
  const reservation = parseReservationText(incomingText);
  if (rideConfirmation && reservation && !hasLabeledForm) {
    // 待確認時給/改預約時間：記入 pending 並回確認摘要，狀態保留延長，不沉默。
    rideConfirmation.createdAt = Date.now();
    return replyPendingReservationTime(event, rideConfirmation, reservation, vehicleSignal);
  }
  if (rideConfirmation && isPriceQuestion(incomingText) && !hasLabeledForm) {
    // 待確認時問價：回答預估車資，pending 狀態保留（並延長效期），不清除。
    rideConfirmation.createdAt = Date.now();
    return replyPendingPriceQuestion(event, rideConfirmation);
  }
  if (rideConfirmation && !hasLabeledForm && event.source?.type === "user") {
    // 待確認狀態的一般問題/無法歸類訊息不要沉默，也不要掉進路線解析把
    // pending 清掉：新路線（有下車地點）才往下走取代舊 pending，
    // 其餘先回答問題並提醒回 1/2，pending 保留。
    const routeParsed = parseRideRequest(incomingText);
    if (!routeParsed.destination &&
        (isGeneralQuestionText(incomingText) || !routeParsed.pickup ||
         /^(?:好|好的|收到|謝謝|感謝|嗯|喔|ok|OK)[。!！~～\s]*$/u.test(incomingText))) {
      rideConfirmation.createdAt = Date.now();
      return replyPendingGeneralMessage(event, rideConfirmation, incomingText);
    }
  }
  if (reservation && getPendingQuoteOrder(event)) {
    // 報價卡已出、等客人按確認叫車時給預約時間：更新該報價單時間並重發報價卡。
    return replyQuoteReservationTime(event, reservation);
  }
  if (vehicleSignal && getPendingQuoteOrder(event)) {
    // 報價卡已出、等客人按確認叫車時問車型：更新該報價單總價並重發報價卡。
    return replyQuoteVehicleChange(event, vehicleSignal);
  }
  if (vehicleSignal && event.source?.type === "user" && !parseRideRequest(incomingText).destination) {
    // 無路線問車型（例：「七人座多少錢」）：說明加價並引導提供上下車地點，
    // 需求先記下，客人接著給路線時自動套用，不要沉默。
    rememberPendingVehicleRequirement(event, vehicleSignal);
    rememberFareQuoteIntent(event);
    return reply(event.replyToken, vehicleGuidanceText(vehicleSignal));
  }

  if (reservation && event.source?.type === "user" && !getPendingMapsPickup(event) &&
      isReservationOnlyText(incomingText, reservation)) {
    // 裸日期/時間（12/21 12:00）且已有近期對話：多半講給真人聽，
    // 不觸發預約引導、不插話（無上下文的新客人照常引導）。
    if (typeof isBareReservationTimeText === "function" &&
        isBareReservationTimeText(incomingText) &&
        !getPendingRideConfirmation(event) && !getPendingQuoteOrder(event) &&
        !getPendingRideFormReply(event) && !hasFareQuoteIntentToday(event) &&
        typeof listRecentMessages === "function") {
      const history = await listRecentMessages(event.source.userId, 6,
        (typeof currentFleet === "function" ? currentFleet : () => "otz")(event))
        .catch(() => []);
      const prior = (history || []).filter(item =>
        !(item.direction === "in" && item.content === incomingText));
      const lastMs = prior.length
        ? Date.parse(prior[prior.length - 1].created_at || "") : NaN;
      if (prior.length && (!Number.isFinite(lastMs) ||
          Date.now() - lastMs <= 2 * 60 * 60 * 1000)) return;
    }
    // 先說預約時間、還沒給路線：記下時間並引導提供上下車地點，之後自動帶入摘要。
    // 時間已過或沒給時間也要回覆請客人確認，不要沉默。
    const checked = checkReservationTime(reservation);
    if (checked.error) return reply(event.replyToken, checked.error);
    rememberPendingRideTime(event, checked);
    rememberFareQuoteIntent(event);
    return reply(event.replyToken,
      `已記下預約時間：${formatTaipeiScheduleLabel(checked.scheduledAt)}。\n` +
      "請傳上下車地點（例：東港到左營高鐵），我試算。\n" +
      "預約不保證有車，派車後通知。");
  }

  if (!rideConfirmation && !hasLabeledForm && event.source?.type === "user" &&
      isGeneralQuestionText(incomingText) &&
      (!getPendingMapsPickup(event) || generalFaqReplyText(incomingText)) &&
      !parseRideRequest(incomingText).destination) {
    // 一般狀態的明確問題（營業時間、付款、取消等）也要回覆，不要把整句
    // 當地點驗證失敗後沉默。
    return replyPendingGeneralMessage(event, null, incomingText);
  }

  if (getPendingMapsPickup(event) && !/^[12]$/u.test(incomingText)) {
    return handleMapsPickupDestination(event, incomingText);
  }

  if (/^[12]$/u.test(incomingText)) {
    // 無 pending 的裸 1/2：可能是待確認已過期、服務重啟狀態遺失，
    // 或客人對著報價卡打字確認。不可沉默讓客人以為已叫車，明確引導；
    // 群組訊息的裸 1/2 維持不回（避免干擾派單群）。
    if (event.source?.type !== "user") return;
    if (typeof getPendingQuoteOrder === "function" && getPendingQuoteOrder(event)) {
      return reply(event.replyToken,
        "報價待確認，請點卡片「確認叫車」或「取消」。");
    }
    const expiredAt = typeof pendingRideConfirmationExpiries !== "undefined" &&
      typeof getRideConfirmationKey === "function"
      ? pendingRideConfirmationExpiries.get(getRideConfirmationKey(event)) : null;
    if (expiredAt && Date.now() - expiredAt < 30 * 60 * 1000) {
      return reply(event.replyToken,
        "待確認叫車已過期，請重新提供上下車地點，我再幫您試算車資。");
    }
    return reply(event.replyToken,
      "沒有待確認叫車（可能已過期）。\n" +
      "請重傳上下車地點（例：東港到左營高鐵），我試算。");
  }

  if (isDispatchTestCommand(incomingText)) {
    return dispatchTestOrder(event, incomingText);
  }
  if (isFareQuoteKeyword(incomingText)) {
    rememberFareQuoteIntent(event);
    return reply(event.replyToken, "請問上下車地點");
  }
  const isFareQuoteRequest = isFareQuoteInlineRequest(incomingText) || hasFareQuoteIntentToday(event);
  if (isFareQuoteInlineRequest(incomingText)) rememberFareQuoteIntent(event);
  const pendingRideForm = getPendingRideFormReply(event);
  // 標籤式表單（上車：X／下車：Y、起點/終點、地址行+下車標籤）在任何狀態
  // 出現都視為新叫車資訊，不必先按「我要叫車」；驗證後報價進待確認，
  // 取代舊 pending。
  const formSubmission = (pendingRideForm || earlyForm.pickup || earlyForm.destination)
    ? earlyForm : null;
  const isPendingRideFormReply = Boolean(formSubmission?.pickup || formSubmission?.destination);
  let parsed;

  if (isPendingRideFormReply) {
    // 表單回覆只以地址查詢路線；其餘欄位原文附在叫車單，不另作判讀。
    parsed = {
      pickup: formSubmission.pickup,
      destination: formSubmission.destination,
      passengers: formSubmission.passengers || null,
      rideTime: formSubmission.rideTime || "",
      immediate: Boolean(formSubmission.immediate),
      rideDetails: formSubmission.rideDetails
    };
  } else {
    const rideText = incomingText
      .replace(/^我要叫車[，,、:：\s]*/u, "")
      .replace(/^(?:試算車資|我(?:想|想要|要)試算車資)[，,、:：\s]*/u, "");
    parsed = parseRideRequest(rideText);
  }

  if (testOrderPrefix.isTest && parsed) {
    parsed = { ...parsed, isTestOrder: true,
      rideDetails: ["測試單", parsed.rideDetails].filter(Boolean).join("\n") };
  }

  // 招呼/禮貌詞剝除後沒有地點：fare-intent 中給引導，一般狀態交 AI/歡迎訊息，
  // 不再把「你好」當地點驗證失敗而沉默。單純「謝謝」等維持不回覆。
  if (!parsed.pickup && !isPendingRideFormReply) {
    if (isFareQuoteRequest || isPriceQuestion(incomingText)) {
      rememberFareQuoteIntent(event);
      return replyFareQuoteGuidance(event, incomingText);
    }
    if (/^(?:你好|您好|哈囉|哈嘍|早安|午安|晚安)[，,、:：\s。!！~～]*$/u.test(incomingText)) {
      const greetingSettings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
      const greetingCustomer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
        : event.source?.userId || null);
      if (greetingCustomer?.customer_type === "blacklist") {
        return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
      }
      return replyAiOrWelcome(event, incomingText, greetingSettings);
    }
    return;
  }

  // 無明確叫車訊號（閒聊/致謝/敘事句）不進地點驗證、不回無法確認地點：
  // 一般問題走 FAQ/AI，其餘交 AI 簡短回或靜音等真人。
  if (event.source?.type === "user" && !rideConfirmation &&
      typeof hasExplicitRideSignal === "function" &&
      !hasExplicitRideSignal(incomingText, parsed, {
        formPending: Boolean(pendingRideForm),
        fareIntent: isFareQuoteRequest,
        labeledForm: isPendingRideFormReply,
        knownPickup: typeof isKnownSinglePickupLocation === "function" &&
          isKnownSinglePickupLocation(parsed.pickup)
      })) {
    if (isGeneralQuestionText(incomingText) || generalFaqReplyText(incomingText)) {
      return replyPendingGeneralMessage(event, null, incomingText);
    }
    if (await replyAiCustomerService(event, incomingText, {
      contextNote: "客人訊息與叫車無直接關係，請簡短自然回覆，不要假設客人要叫車、不要要求提供地點；需要真人處理時 escalate。"
    })) return;
    return;
  }

  // All input paths, including active fare/form flows, require verified places.
  const formNoticePending = Boolean(
    pendingRideForm?.allowLocationNotice && !pendingRideForm.locationNoticeSent
  );
  const verified = await getVerifiedRideInput(parsed, event);
  if (!verified) {
    // 表單流程已送出地點澄清訊息時不重複回覆（replyToken 只能用一次）。
    if (formNoticePending) return;
    // v5.11.80 AI 候選判斷：先查 Google 候選交 AI 挑、傳客人確認；
    // 無候選/AI 失敗才走下方原本引導與失敗計數。
    if (event.source?.type === "user" &&
        typeof tryOfferLocationCandidates === "function") {
      const locationError = typeof locationErrorByEvent !== "undefined" ? locationErrorByEvent.get(event) || null : null;
      const failedSide = locationError?.side ||
        locationError?.diagnostics?.side ||
        (parsed.destination ? "destination" : "pickup");
      const offered = await tryOfferLocationCandidates(event, {
        query: parsed[failedSide] || parsed.pickup,
        side: failedSide,
        otherLocation: failedSide === "pickup"
          ? (parsed.destination || "") : (parsed.pickup || ""),
        otherVerified: locationError?.otherVerified || null,
        error: locationError,
        resume: { type: "route", parsed, isFareQuoteRequest,
          isPendingRideFormReply, incomingText }
      });
      if (offered) return;
    }
    // fare-intent/問價時地點驗證不過不要沉默：引導客人補完整地點並保留 intent。
    if (isFareQuoteRequest && !rideConfirmation) {
      clearPendingRideConfirmation(event);
      return replyFareQuoteGuidance(event, incomingText, true);
    }
    // 明確表單/路線（含待確認狀態的新表單）驗證不過：回引導文字，
    // 舊 pending 保留讓客人還能回 1/2，不要沉默也不要把 pending 清掉。
    if (event.source?.type === "user" &&
        (isPendingRideFormReply || parsed.destination || rideConfirmation)) {
      if (rideConfirmation) rideConfirmation.createdAt = Date.now();
      return replyUnverifiedRideGuidance(event, rideConfirmation, parsed);
    }
    clearPendingRideConfirmation(event);
    return;
  }
  return continueVerifiedRoute(event, verified,
    { isFareQuoteRequest, isPendingRideFormReply, incomingText });
}

// v5.11.80：路線雙邊驗證通過後的接續（試算/待確認/報價建單），
// 自 handleText 抽出，AI 候選客人確認後也接回這裡，行為不變。
async function continueVerifiedRoute(event, parsedInput, options = {}) {
  let parsed = parsedInput;
  const { isFareQuoteRequest = false, isPendingRideFormReply = false,
    incomingText = "" } = options;
  if (isFareQuoteRequest && !parsed.destination) {
    return replyFareQuoteGuidance(event, incomingText);
  }
  if (isPendingRideFormReply) clearPendingRideFormReply(event);

  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();

  const customer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
        : event.source?.userId || null);
  if (customer?.customer_type === "blacklist") {
    return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
  }

  if (!parsed.pickup) {
    return replyAiOrWelcome(event, incomingText, settings);
  }

  if (!isFareQuoteRequest) {
    const recentDispatch = getRecentRideDispatch(event);
    if (recentDispatch) {
      return reply(
        event.replyToken,
        `5 分鐘內已建立派單：${orderNo(recentDispatch.orderId, recentDispatch.fleet)}，不重複建立。`
      );
    }

    const estimate = parsed.destination ? await estimateRideFare(parsed, settings) : null;
    if (estimate) parsed = { ...parsed, ...estimate };
    parsed = attachVehicleRequirement(event, parsed, incomingText);
    parsed = attachRideTime(event, parsed, incomingText);
    rememberPendingRideConfirmation(event, parsed);
    if (parsed.rideTimeError) {
      return reply(event.replyToken,
        `⚠️ ${parsed.rideTimeError}\n` +
        `${formatCustomerRideSummary(parsed)}\n` +
        "請重新提供預約時間（例：明天早上4:30），或輸入\"1\"立即叫車、\"2\"取消。");
    }
    return reply(
      event.replyToken,
      "偵測到叫車地址：\n" +
        `${formatCustomerRideSummary(parsed)}\n` +
        "是否要叫車？\n" +
        "要叫車請輸入\"1\"\n" +
        "不要叫車請輸入\"2\"",
      parsed.estimateDiagnostics
        ? { event, meta: { diagnostics: parsed.estimateDiagnostics } }
        : { event }
    );
  }

  parsed = attachRideTime(event, parsed, incomingText);
  return createLineRideOrder(event, parsed, isFareQuoteRequest, settings);
}

async function createLineRideOrder(event, parsed, isFareQuoteRequest, settings, options = {}) {
  const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
  settings = typeof currentFareSettings === "function" ? currentFareSettings(settings, fleet) : settings;
  const directIntake = options.intake === true && fleet === "otz" && isIntakeGroup(event) && !isFareQuoteRequest;
  // B5：黑名單檢查下沉建單（所有入口共用，含報價）；Intake 代叫不擋。
  if (!directIntake && typeof isBlacklistedLineCustomer === "function" &&
      await isBlacklistedLineCustomer(event)) {
    return reply(event.replyToken, typeof BLACKLIST_REPLY !== "undefined"
      ? BLACKLIST_REPLY : "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
  }
  // D8：5 分鐘防護下沉建單（與 postback 確認共用）；Intake 豁免
  // （代叫群組可連續建多筆不同客人的單，不以發言者節流）。
  if (!directIntake && !isFareQuoteRequest &&
      typeof getRecentRideDispatch === "function") {
    const recentDispatch = getRecentRideDispatch(event);
    if (recentDispatch) {
      return reply(event.replyToken,
        `5 分鐘內已建立派單：${orderNo(recentDispatch.orderId, recentDispatch.fleet)}，不重複建立。`);
    }
  }
  if (!directIntake) parsed = await getVerifiedRideInput(parsed, event);
  if (directIntake && !String(parsed?.pickup || "").trim()) return;
  let createdOrder = null;
  if (!parsed || (isFareQuoteRequest && !parsed.destination)) {
    if (isFareQuoteRequest) {
      return replyFareQuoteGuidance(event, event.message?.text || "", !parsed);
    }
    return;
  }
  try {
    const schedule = classifyRideSchedule(parsed.rideTime, new Date(), parsed.scheduledAt || null);
    const hasDestination = Boolean(parsed.destination);
    const destination = hasDestination ? parsed.destination : "尚未提供";
    const route = hasDestination && !directIntake
      ? (parsed.verifiedLocations?.pickup?.location && parsed.verifiedLocations?.destination?.location
        ? await getRouteBetweenLocations(
          parsed.verifiedLocations.pickup.location,
          parsed.verifiedLocations.destination.location,
          process.env.GOOGLE_MAPS_API_KEY,
          settings,
          { originAddress: parsed.verifiedLocations.pickup.formattedAddress,
            destinationAddress: parsed.verifiedLocations.destination.formattedAddress }
        )
        : await getRoute(
          parsed.pickup,
          destination,
          process.env.GOOGLE_MAPS_API_KEY,
          settings
        ))
      : {
        distanceKm: 0,
        durationMin: 0,
        originLocation: directIntake ? null : parsed.verifiedLocations.pickup.location,
        destinationLocation: null
      };

    const toll = Number(settings.default_toll ?? process.env.DEFAULT_TOLL ?? 0);
    const fare = hasDestination && settings.donggang_night_fare_enabled !== false &&
        isDonggangTownTrip(parsed.pickup, destination, route) &&
        isDonggangNightFareTime(schedule.scheduledAt ? new Date(schedule.scheduledAt) : new Date())
      ? calculateDonggangTownFare(settings)
      : hasDestination
        ? calculateFare(route.distanceKm, route.durationMin, toll, settings)
        : calculateFare(0, 0, 0, settings);
    const areas = String(process.env.SERVICE_AREAS || "東港,潮州,林邊,佳冬,枋寮").split(",");
    const inServiceArea = areas.some(area =>
      `${parsed.pickup} ${destination}`.includes(area.trim())
    );

    // 車型/人數加價：七人座+350、休旅+100、五人以上+100（七人座不疊加五人）。
    const requirement = resolveVehicleRequirement(event, parsed);
    const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
    if (hasDestination && typeof applyHolidaySurcharge === "function") {
      applyHolidaySurcharge(surcharge,
        schedule.scheduledAt ? new Date(schedule.scheduledAt) : new Date(),
        settings);
    }
    const baseEstimatedFare = fare.estimatedFare;
    const totalEstimatedFare = baseEstimatedFare + surcharge.total;
    // 來源車隊：fleet 欄位為主；NTR/SYD 另記 ride_details（migration 未跑時
    // 仍可辨識），OTZ 不加標記以免破壞既有派單格式比對（如「百回+30」）。
    let rideDetails = [
      parsed.isTestOrder ? "測試單" : null,
      mergeRideDetailsWithVehicle(
        String(parsed.rideDetails || "").replace(/^測試單(?:\r?\n|$)/u, "") || null,
        requirement, surcharge),
      fleet === "otz" ? null
        : `來源車隊：${typeof fleetCode === "function" ? fleetCode(fleet) : fleet.toUpperCase()}`,
      typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge)
        ? "假日+50" : null
    ].filter(Boolean).join("\n") || null;
    // D1：客人文字不得偽造成系統標記（Intake「百回+30」/測試單「測試單」）。
    if (!directIntake && !parsed.isTestOrder && rideDetails &&
        ["百回+30", "測試單"].includes(rideDetails.trim())) {
      rideDetails = `備註：${rideDetails.trim()}`;
    }

    const order = await createOrder({
      fleet,
      customer_line_id: event.source?.userId || null,
      pickup: parsed.pickup,
      destination,
      ride_time: schedule.scheduledAt
        ? formatTaipeiScheduleLabel(schedule.scheduledAt)
        : (parsed.rideTime || null),
      is_reservation: schedule.isReservation,
      scheduled_at: schedule.scheduledAt,
      passengers: requirement.passengers ?? parsed.passengers,
      ride_details: rideDetails,
      pickup_latitude: route.originLocation?.latitude ?? null,
      pickup_longitude: route.originLocation?.longitude ?? null,
      distance_km: Number(route.distanceKm.toFixed(2)),
      duration_min: Number(route.durationMin.toFixed(2)),
      base_fare: fare.baseFare,
      mileage_fare: fare.mileageFare,
      time_fare: fare.timeFare,
      toll,
      night_surcharge: fare.nightSurcharge,
      estimated_fare: totalEstimatedFare,
      in_service_area: inServiceArea,
      status: isFareQuoteRequest ? "awaiting_customer" : "pending"
    });
    createdOrder = order;
    if (typeof options.onOrderCreated === "function") options.onOrderCreated(order);
    clearFareQuoteIntent(event);

    if (!isFareQuoteRequest) {
      // D8：建單成功即記錄 5 分鐘防護（派單推送失敗也算已建單，不重複建）。
      if (!directIntake && typeof rememberRecentRideDispatch === "function") {
        rememberRecentRideDispatch(event, order);
      }
      let intakeSourceFailed = false;
      if (directIntake) {
        try {
          await saveIntakeSource(order.id, event.source, event.message?.id, (typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(order, getDispatchGroupIds()));
        } catch (error) {
          // 來源紀錄寫入失敗不可讓已建訂單變孤兒（不派單又回失敗，
          // 群組重傳會重複建單）：照常派單，取消改以單號人工處理。
          intakeSourceFailed = true;
          console.error("Save intake source failed:", error?.message || error);
        }
      }
      let dispatchError = null;
      const dispatched = await pushOrderToDispatchGroup(order).catch(error => {
        dispatchError = error;
        logLinePushError("Direct order dispatch group push failed", error);
        return false;
      });
      const partialDispatch = !dispatched && Array.isArray(dispatchError?.results) &&
        dispatchError.results.length > 0;
      if (partialDispatch && typeof scheduleDispatchSearchNotice === "function" &&
          !directIntake) {
        // 部分群組已收到：尋車提示照排，失敗部分已由 recordOrderDispatch 記錄。
        scheduleDispatchSearchNotice(order);
      }

      if (directIntake) {
        // D4：Intake 派單失敗不回「好」假裝成功。
        return reply(event.replyToken, dispatched
          ? (intakeSourceFailed
            ? `好（訂單 01-${String(order.id).padStart(5, "0")} 來源紀錄失敗，取消請以單號人工處理）`
            : "好")
          : `訂單 01-${String(order.id).padStart(5, "0")} 已建立，但派單群組通知${partialDispatch ? "部分" : ""}失敗，請人工確認派單。`);
      }

      if (!dispatched) {
        // D4：客人端明確提示派單通知失敗，不假裝已進入派單。
        return reply(event.replyToken,
          `⚠️ 訂單已建立：${orderNo(order)}\n` +
          `${formatCustomerRideSummary({ pickup: parsed.pickup, destination, rideDetails, estimatedFare: hasDestination ? baseEstimatedFare : null, vehicleRequirement: requirement, vehicleSurcharge: surcharge, scheduledAt: schedule.scheduledAt, isReservation: schedule.isReservation })}\n` +
          `但派單群組通知${partialDispatch ? "部分" : ""}失敗，客服會人工確認派單，請稍等；如需取消請直接告知。`);
      }

      return reply(
        event.replyToken,
        `✅ 已建立叫車單\n訂單：${orderNo(order)}\n` +
          `${formatCustomerRideSummary({ pickup: parsed.pickup, destination, rideDetails, estimatedFare: hasDestination ? baseEstimatedFare : null, vehicleRequirement: requirement, vehicleSurcharge: surcharge, scheduledAt: schedule.scheduledAt, isReservation: schedule.isReservation })}\n` +
          (schedule.isReservation
            ? "預約不保證有車，接單通知；不用車請告知取消。"
            : getRideSearchNotice())
      );
    }

    rememberPendingQuoteOrder(event, {
      orderId: order.id, baseEstimatedFare, requirement, createdAt: Date.now()
    });
    return replyMessages(event.replyToken, [quoteFlex({
      ...order,
      vehicle_label: vehicleRequirementLabel(requirement) || null,
      vehicle_surcharge: surcharge.total -
        (typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0),
      holiday_surcharge: typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0
    }, settings)], { event, orderId: order.id });
  } catch (error) {
    if (error.code === "LOCATION_UNVERIFIED") {
      if (error.confirmationMessage) return replyLocationClarificationOnce(event, error.confirmationMessage);
      return;
    }
    console.error("Quote error:", error);
    if (["INVALID_RIDE_TIME", "RIDE_TIME_EXPIRED"].includes(error.code)) {
      return reply(event.replyToken, `⚠️ ${error.message}`);
    }
    if (["LOCATION_OUTSIDE_TAIWAN", "LOCATION_AMBIGUOUS", "LOCATION_CONFLICT", "LOCATION_CITY_REQUIRED"].includes(error.code)) {
      return reply(event.replyToken, `⚠️ ${error.message}\nOTZ 車隊目前只接受台灣本島的上下車地點，不接受外島或國外行程。`);
    }
    if (createdOrder) {
      // 訂單已建立（後續回覆/推播失敗）：不可回「無法完成」讓客人
      // 以為沒建單而重複叫車，明確給單號請勿重複傳送。
      return Promise.resolve(reply(event.replyToken,
        `訂單已建立：${orderNo(createdOrder)}，請勿重複叫車。\n` +
        "客服會確認派單狀態，如需取消請直接告知。")).catch(() => {});
    }
    return reply(event.replyToken, isFareQuoteRequest
      ? "目前無法完成估價，尚未建立訂單，請稍後再試。"
      : "目前無法完成叫車，尚未建立訂單，請稍後再試。");
  }
}

// 真人接手期間完全靜音（v5.7.9）：轉真人/手動聊天/接手跡象期間
// 機器人絕不回復——不回「已通知真人客服」提醒、不搶答叫車/FAQ、
// 進度與時間詢問、引用回覆一律靜默，只紀錄等真人處理。
// 首次轉真人時的一句通知（replyEscalationByRule 等）不在此列。
async function handleMutedText(event) {
  const sourceKey = getLineSourceKey(event);
  const state = humanHandoffUnanswered.get(sourceKey) || { count: 0, reminded: true };
  state.count += 1;
  humanHandoffUnanswered.set(sourceKey, state);
  console.log(`Muted LINE source held silent for human (${state.count} held)`);
  return;
}

// 靜音期間訊息分類："ride"/"faq" 機器人照常處理，"human" 靜音等真人。
function classifyMutedText(event, incomingText) {
  if (event?.message?.type === "location") return "ride";
  const input = String(incomingText || "").trim();
  if (!input) return "human";
  if (typeof isShortAckText === "function" && isShortAckText(input)) return "human";
  // v5.11.3：抱怨短語（我已經提供完整的了）靜音期間歸真人，不當地點搶答。
  if (typeof classifyNonLocationPhrase === "function" &&
      ["complaint", "confusion", "relay"].includes(
        classifyNonLocationPhrase(input)?.kind)) return "human";
  // v5.11.76 每日訓練反方向檢查：進度/致謝短語（我到了/等很久了）
  // 靜音期間歸真人；「我到了」舊版被拆成路線（我→了）歸 ride，
  // 真人接手時機器人可能插話回地點錯誤。
  if (typeof classifyNonLocationPhrase === "function" &&
      ["ack", "progress", "notice", "dispatch"].includes(
        classifyNonLocationPhrase(input)?.kind)) return "human";
  // 已轉真人/靜音時裸日期時間等真人，不觸發預約引導；
  // 明確說「想預約明天4:30」仍歸 ride 照常記下。
  if (typeof isBareReservationTimeText === "function" &&
      isBareReservationTimeText(input) &&
      !getPendingRideConfirmation(event) && !getPendingQuoteOrder(event)) return "human";
  if (typeof isPaymentNoticeText === "function" && isPaymentNoticeText(input)) return "human";
  if (typeof isCustomerCancelIntent === "function" && isCustomerCancelIntent(input)) return "ride";
  // 來回/包車/客訴/議價/遺失物/收據等需真人主題優先靜音，不搶答。
  if (typeof shouldEscalateByRule === "function" && shouldEscalateByRule(input)) {
    return "human";
  }
  if (extractMapsLink(input)) return "ride";
  if (extractSingleAddressPickup(input)) return "ride";
  const form = parseRideFormSubmission(input);
  if (form.pickup || form.destination) return "ride";
  if (typeof isRideRequestOnlyText === "function"
      ? isRideRequestOnlyText(input)
      : input === "我想叫車" || input === "我要叫車") return "ride";
  const formPending = typeof getPendingRideFormReply === "function"
    ? Boolean(getPendingRideFormReply(event)) : false;
  const singlePickup = typeof extractSinglePickupCandidate === "function"
    ? extractSinglePickupCandidate(input, { formPending }) : null;
  if (singlePickup && (formPending || singlePickup.explicit ||
      (typeof isKnownSinglePickupLocation === "function" &&
       isKnownSinglePickupLocation(singlePickup.pickup)))) return "ride";
  if (isFareQuoteKeyword(input) || isFareQuoteInlineRequest(input)) return "ride";
  const rideConfirmation = getPendingRideConfirmation(event);
  const vehicleSignal = parseVehicleRequirement(input);
  const reservation = parseReservationText(input);
  if (rideConfirmation &&
      (/^[12]$/u.test(input) || vehicleSignal || reservation || isPriceQuestion(input))) {
    return "ride";
  }
  if (getPendingQuoteOrder(event) && (vehicleSignal || reservation)) return "ride";
  const dispatchSearchPrompt = getPendingDispatchSearchPrompt(event);
  if (dispatchSearchPrompt && /^[12]$/u.test(input)) return "ride";
  // 車型/人數加價詢問或指定（例：「七人座多少錢」）照常回覆。
  if (vehicleSignal) return "ride";
  // 預約時間（例：「想預約明天早上4:30」「2:30幫我到上車地點」）照常記下。
  if (reservation && isReservationOnlyText(input, reservation)) return "ride";
  const parsed = parseRideRequest(input);
  if (parsed.pickup && parsed.destination) return "ride";
  // 已給 Maps 連結上車、等補下車地點：補地點照常處理（FAQ 先攔，見下）。
  if (getPendingMapsPickup(event) && !generalFaqReplyText(input)) return "ride";
  // 試算車資流程中補地點/問價照常處理。
  if (hasFareQuoteIntentToday(event) && (parsed.pickup || isPriceQuestion(input))) {
    return "ride";
  }
  if (isPriceQuestion(input)) return "ride";
  if (generalFaqReplyText(input)) return "faq";
  return "human";
}

function isFareQuoteKeyword(text) {
  return /^(?:試算車資|我(?:想|想要|要)試算車資)$/u.test(String(text || "").trim());
}

function isFareQuoteInlineRequest(text) {
  const input = String(text || "").trim();
  if (/^(?:試算車資|我(?:想|想要|要)試算車資)(?:[，,、:：\s]|$)/u.test(input)) return true;
  // 一般狀態直接傳「A到B多少錢」也要報價：路線＋句尾價格詢問詞。
  // 只認句尾，避免「西勢車站到多少錢餐廳」這類地名被誤判成問價；
  // 禮貌詞剝除（請問/謝謝）本身不構成問價。
  if (!/(?:到|至|前往|往|→|➡|->)/u.test(input)) return false;
  return /(?:多少錢|多少元|幾多錢|幾錢|車資|費用|價格|價錢|收費|怎麼算|如何算|怎麼計費|如何計費|要多少|收多少|多少)[呢嗎啊]?\s*[?？。!！]*[，,\s]*(?:謝謝(?:你|您)?)?[。!！~～\s]*$/u.test(input);
}

function rememberFareQuoteIntent(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (!key) return;
  const today = getTaipeiDateKey();
  for (const storedKey of dailyFareQuoteIntents.keys()) {
    if (!storedKey.startsWith(`${today}:`)) dailyFareQuoteIntents.delete(storedKey);
  }
  dailyFareQuoteIntents.set(key, Date.now());
}

function clearFareQuoteIntent(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (key) {
    dailyFareQuoteIntents.delete(key);
    fareQuoteFailureCounts.delete(key);
  }
}

function noteFareQuoteFailure(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (!key) return 1;
  const failures = (fareQuoteFailureCounts.get(key) || 0) + 1;
  fareQuoteFailureCounts.set(key, failures);
  return failures;
}

function resetFareQuoteFailures(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (key) fareQuoteFailureCounts.delete(key);
}

function noteLocationValidationFailure(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (!key) return 1;
  const failures = (locationValidationFailureCounts.get(key) || 0) + 1;
  locationValidationFailureCounts.set(key, failures);
  return failures;
}

function resetLocationValidationFailures(event) {
  const key = getDailyFareQuoteIntentKey(event);
  if (key) locationValidationFailureCounts.delete(key);
}

// AI 客服層：只接個人聊天；無金鑰/失敗時回傳 false，呼叫端照舊回歡迎/引導文字。
// options.contextNote 附在客人訊息後給 AI 上下文（例：待確認叫車提醒）；
// options.appendText 固定加在 AI 回覆後（例：回 1/2 提醒）。
async function replyAiCustomerService(event, incomingText, options = {}) {
  if (event.source?.type !== "user" || typeof askAiCustomerService !== "function") return false;
  const history = typeof listRecentMessages === "function"
    ? await listRecentMessages(event.source.userId, 10, (typeof currentFleet === "function" ? currentFleet : () => "otz")(event))
    : [];
  // 來訊已先記錄，history 最後一筆若就是本則訊息要去掉，避免重複送給 AI。
  if (history.length && history[history.length - 1].direction === "in" &&
      history[history.length - 1].content === incomingText) {
    history.pop();
  }
  const aiText = options.contextNote
    ? `${incomingText}\n（系統提示：${options.contextNote}）` : incomingText;
  const rawAi = await askAiCustomerService({
    text: aiText, history, fleet: (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
    fareSettings: typeof currentFareSettings === "function"
      ? currentFareSettings(null, (typeof currentFleet === "function" ? currentFleet : () => "otz")(event)) : null
  });
  const ai = rawAi && typeof sanitizeAiResult === "function"
    ? sanitizeAiResult(rawAi, incomingText, {
        hasContext: history.length > 0,
        fleet: (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
        fareSettings: typeof currentFareSettings === "function"
          ? currentFareSettings(null, (typeof currentFleet === "function" ? currentFleet : () => "otz")(event))
          : null
      }) : rawAi;
  if (!ai) return false;
  // v5.11.45 standby/靜音全路徑含 AI：AI 思考期間真人可能已
  // 接手（standby/轉真人靜音/手動聊天旗標在閘門之後才成立），
  // 回覆前再查一次，已靜音就整則不送（回 true 擋下歡迎文
  // fallback 插話）。查詢失敗 fail-open，不誤靜音正常客人。
  try {
    const silencedNow =
      (typeof isLineSourceMuted === "function" &&
        await isLineSourceMuted(getLineSourceKey(event))) ||
      (typeof isManualChatLineCustomer === "function" &&
        await isManualChatLineCustomer(event));
    if (silencedNow) {
      console.log(`AI reply suppressed, customer silenced for human: ${getLineSourceKey(event)}`);
      return true;
    }
  } catch (error) {
    console.error("AI reply silence recheck failed; continuing:", error?.message || error);
  }
  if (ai.escalate) {
    try {
      await startHumanHandoff(getLineSourceKey(event), "ai-escalate");
    } catch (error) {
      console.error("AI escalate human handoff failed:", error);
    }
  }
  let aiReplyText = ai.escalate && !/真人|客服/u.test(ai.reply)
    ? `${ai.reply}\n已轉真人客服，請稍等`
    : ai.reply;
  if (options.appendText && !aiReplyText.includes(options.appendText)) {
    aiReplyText = `${aiReplyText}\n${options.appendText}`;
  }
  await reply(event.replyToken, aiReplyText, {
    event, senderType: "ai", meta: { intent: ai.intent, escalate: ai.escalate }
  });
  return true;
}

async function replyAiOrWelcome(event, incomingText, settings) {
  if (await replyAiCustomerService(event, incomingText)) return;
  const welcome = String(settings?.line_welcome_message || "").trim();
  // 舊歡迎範本若缺下車地點、或開頭拼了客人顯示名稱，一律改用三車隊統一表單，
  // 避免 NTR/SYD 沿用 OTZ 舊範本出現亂碼前綴與缺欄位。
  const usableWelcome = welcome && !/請提供您的上車地點/u.test(welcome) &&
    !/(?:上車地點|特殊要求|備註)/u.test(welcome);
  return reply(event.replyToken, usableWelcome ? welcome :
    (typeof rideRequestFormText === "function" ? rideRequestFormText() :
      "請提供上下車地點\n🔴➡️ 時間（立即／預約）：\n🔴➡️ 上車地點（必填）：\n🔴➡️ 下車地點（必填）：\n🔴➡️ 人數 ：\n🔴➡️ 行李 ：\n🔴➡️ 特殊需求："));
}

// 明確的一般問題（營業時間、付款、取消、特殊需求等），不是地點也不是路線。
function isGeneralQuestionText(text) {
  const input = (typeof normalizeSimplifiedText === "function"
    ? normalizeSimplifiedText(String(text || "")) : String(text || "")).trim();
  if (!input || input.length > 60) return false;
  return /[?？]|嗎|請問|怎麼|如何|可以|有沒有|是不是|營業|24\s*小時|付款|支付|取消|保證|寵物|輪椅|兒童座椅|抽煙|抽菸|禁菸|服務範圍|跑腿|有車|多久|出口|集合|行李|司機電話|改時間|等待|等候|取消費|小琉球|船班|接機|哪裡等|哪邊等|哪裡上車|哪邊上車/u
    .test(input);
}

// 規則 FAQ：常見問題直接回，不必等 AI；回 null 表示交 AI/引導文字。
// 問法與回法來自 2026-12-20 歷史對話學習（243 檔、16,756 則去識別化統計）。
// 來回/包車/客訴/遺失物/收據等轉真人情境由 shouldEscalateByRule 先攔，
// 不在這裡回答；金額一律不寫死（加價規則除外，皆使用者已確認）。
function generalFaqReplyText(text) {
  const input = typeof normalizeSimplifiedText === "function"
    ? normalizeSimplifiedText(String(text || "")) : String(text || "");
  if (/24\s*小時|營業|半夜|凌晨.*(?:有車|叫車)|幾點.*(?:開始|營業)/u.test(input)) {
    return "24 小時服務，半夜可叫車/預約。";
  }
  const fareCfg = typeof currentFareSettings === "function"
    ? currentFareSettings() : { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100, donggang_night_fare: 150, donggang_night_fare_enabled: true };
  if (/(?:假日|國定假日|連假|颱風).*(?:加價|加成|多少|車資)|(?:加價|加成).*(?:假日|連假|颱風)/u.test(input)) {
    return "國定假日/補假/連假全程/颱風假，車資 +50（只加一次）；一般週末不加。";
  }
  if (/(?:深夜|夜間|半夜|凌晨).*(?:加價|加成|多少)|加價|加成/u.test(input)) {
    return fareCfg.donggang_night_fare_enabled
      ? `東港鎮內 00:00–06:00 單趟 ${fareCfg.donggang_night_fare} 元，其他地區夜間不加價，依里程試算。`
      : "夜間不加價，依里程試算。";
  }
  if (/付款|支付|刷卡|付現|現金|找零|line\s*pay|街口|轉帳/iu.test(input)) {
    return "收現金、轉帳、LINE Pay、街口支付。";
  }
  // v5.11.78 每日訓練模擬：車資怎麼算/起跳多少/有低消嗎舊版 FAQ
  // 不命中（只認費用怎麼算），掉進 AI 或地點解析。金額仍讀設定。
  if (/收費方式|怎麼收費|價格|價錢|費用怎麼算|車資怎麼算|怎麼算錢|起跳|低消/u.test(input)) {
    return `起跳 ${fareCfg.base_fare} 元、每公里 ${fareCfg.per_km} 元、每分鐘 ${fareCfg.per_minute} 元、低消 ${fareCfg.min_fare} 元${fareCfg.donggang_night_fare_enabled ? `；東港鎮內00:00–06:00單趟${fareCfg.donggang_night_fare} 元` : ""}。傳上下車地點我試算。`;
  }
  // 等待政策（SYD：免費5分鐘/逾時2元每分/逾15分鐘離開收200；OTZ 無此規則回 null 交 AI）
  if (/等待|等候|免費.*等|司機到了.*等|等.*分鐘/u.test(input) &&
      typeof fleetWaitingPolicyText === "function") {
    const waiting = fleetWaitingPolicyText(fareCfg);
    if (waiting) return waiting;
  }
  if (/取消/u.test(input)) {
    // 車隊隔離：NTR/SYD 有取消費200/預約20分鐘告知；OTZ 維持免費。
    return typeof fleetCancellationPolicyText === "function"
      ? fleetCancellationPolicyText(fareCfg)
      : "取消不收費，說一聲即可。";
  }
  if (/保證.*有車|一定有車|預約.*保證/u.test(input)) {
    return "預約不保證有車，會提早媒合，接單馬上告知。";
  }
  // 機場接機集合（歷史 66 則）：出口接機，客人報幾號出口司機直接過去。
  if (/(?:機場|接機).*(?:出口|集合|哪裡等|哪邊等)|(?:出口|集合).*(?:機場|接機)|國內線|國際線/u.test(input)) {
    return "機場在出口接：請報國內線或國際線＋幾號出口，拿完行李再通知。";
  }
  // 左營高鐵集合（使用者 2026-12-20 確認）：慣用集合點是高鐵四樓。
  if (/高鐵.*(?:出口|集合|哪裡等|哪邊等|哪裡上車|哪邊上車|上車地點)|(?:出口|集合).*高鐵/u.test(input)) {
    return "左營高鐵請到高鐵四樓集合，到了通知一聲。";
  }
  // 東港碼頭/小琉球（歷史 94 則）：載到東港碼頭搭船，不載到島上。
  if (/小琉球|碼頭.*(?:集合|搭船|船班)|船班/u.test(input)) {
    return "小琉球載到東港碼頭搭船。請傳上車地點＋船班時間，回程可先預約。";
  }
  // 司機聯絡（歷史 24 則）：不提供司機電話，統一客服聯絡，給車牌顏色。
  if (/司機.*(?:電話|聯絡|打給)|(?:電話|聯絡).*司機/u.test(input)) {
    return "司機電話不提供，由客服聯絡；配車給車牌/顏色，司機到會打給您。";
  }
  // 行李（歷史 232 則，多為件數告知）：大件/多件先確認車型，不保證一台載得下。
  if (/行李/u.test(input)) {
    return `請報人數＋行李件數（大件註明尺寸），人多確認大車，七人座 +${fareCfg.seven_seater_surcharge ?? 350} 元、五人以上 +${fareCfg.extra_passengers_surcharge ?? 100} 元。`;
  }
  // 寵物/兒童座椅/輪椅（歷史寵物 9 則、兒童座椅無明確紀錄、輪椅 0 則）：
  // 只收集需求確認司機意願，不承諾一定有座椅或一定載。
  if (/寵物|帶狗|帶貓|毛孩/u.test(input)) {
    return "帶寵物請提前告知種類/大小/有無籠子，我確認司機。";
  }
  if (/兒童座椅|安全座椅|嬰兒座椅|寶寶座椅/u.test(input)) {
    return "兒童座椅請報小朋友年齡，我確認司機，不保證有。";
  }
  if (/輪椅/u.test(input)) {
    return "輪椅請告知能否摺疊、需否協助上下車，我確認司機。";
  }
  // 改時間（歷史 45 則）：直接配合，提醒提早說；航班改時間重新確認落地。
  if (/改時間|提早.*(?:出發|叫車|到)|延後|航班.*改|飛機.*(?:改|延後|提早)/u.test(input)) {
    return "可改時間，傳新時間即可；機場請給新落地時間。";
  }
  // 等車時間（歷史 19 則）：派單需等待，不保證抵達分鐘數。
  if (/等多久|還要等|多久.*(?:到|來)|幾分鐘.*(?:到|來)/u.test(input)) {
    const cancelNote = Number(fareCfg.cancellation_fee || 0) > 0
      ? `取消規則：預約請在出發前 ${fareCfg.reservation_cancel_notice_minutes} 分鐘告知，逾時取消酌收 ${fareCfg.cancellation_fee} 元。`
      : "久候可取消，不收費。";
    return `配到車馬上給車牌/顏色/預計抵達；${cancelNote}`;
  }
  // 抽煙/禁菸（歷史 4 則）：有抽煙需求先告知；要禁菸車可排除抽菸司機。
  if (/抽煙|抽菸|禁菸/u.test(input)) {
    return "禁菸車可排除抽菸司機；抽煙請先告知，我安排。";
  }
  // v5.11.78 每日訓練模擬：有七人座嗎/五個人坐得下嗎舊版交 AI
  // 自由回答，加價金額可能答錯。只攔整句詢問，表單含七人座需求
  // 不在此攔；金額讀設定（七人座/五人以上為使用者已確認規則）。
  if (/^(?:請問)?有?七人座嗎[?？。!！~～\s]*$/u.test(input.trim()) ||
      /坐得下嗎/u.test(input)) {
    return `有七人座（+${fareCfg.seven_seater_surcharge ?? 350} 元），五人以上 +${fareCfg.extra_passengers_surcharge ?? 100} 元；請報人數＋行李。`;
  }
  // 跑腿（2026-12-26 每日檢討）：「有跑腿服務嗎」曾被下方 /跑.*嗎/
  // 服務範圍規則攔走、答非所問。跑腿費用 +100 為使用者 2026-12-23
  // 確認規則（叫車頁 errand 同額），先於服務範圍回答。
  if (/跑腿/u.test(input)) {
    return "有跑腿：里程試算＋100 元。請傳取件＋送達地點，我試算。";
  }
  // v5.11.78 每日訓練模擬：最遠到哪裡被拆成路線、可以去台南嗎/
  // 可以跨縣市嗎 FAQ 不命中。服務範圍問題直接回答不進地點驗證。
  if (/服務範圍|有到|跑.*嗎|最遠|跨縣市|(?:可以|能)去(?:台南|高雄|屏東|台中|台北|嘉義|台東|墾丁|左營|機場)/u.test(input)) {
    return "以東港、潮州、林邊、佳冬、枋寮及南高屏為主，傳上下車地點我確認。";
  }
  return null;
}

// 待確認狀態（或一般狀態）的一般問題/無法歸類訊息：規則 FAQ → AI（帶
// pending 上下文）→ 引導文字，永遠有回應；pending 保留並提醒回 1/2。
async function replyPendingGeneralMessage(event, rideConfirmation, incomingText) {
  const reminder = rideConfirmation
    ? "待確認叫車還在，要叫車輸入\"1\"，不要叫車請輸入\"2\"。"
    : "";
  const faq = generalFaqReplyText(incomingText);
  if (faq) {
    return reply(event.replyToken, reminder ? `${faq}\n${reminder}` : faq, { event });
  }
  const parsed = rideConfirmation?.parsed || {};
  const contextNote = rideConfirmation
    ? `客人有一筆待確認叫車（上車：${parsed.pickup || ""}，下車：${parsed.destination || "尚未提供"}），` +
      "請先回答客人問題，不要建單、不要編造價格；回覆後系統會提醒客人輸入1確認或2取消。"
    : "客人詢問一般問題，請簡短回答；不要編造價格，需要叫車時引導提供上下車地點。";
  if (await replyAiCustomerService(event, incomingText,
      { contextNote, appendText: reminder })) {
    return;
  }
  const guidance = rideConfirmation
    ? "收到，我先記下您的訊息。"
    : "請傳上下車地點（例：東港到左營高鐵），我試算；" +
      "其他問題直接問我。";
  return reply(event.replyToken, reminder ? `${guidance}\n${reminder}` : guidance, { event });
}

// 來回/包車/客訴/議價等轉真人：先回覆客人再觸發 handoff，不要沉默。
async function replyEscalationByRule(event, incomingText, rideConfirmation) {
  try {
    await startHumanHandoff(getLineSourceKey(event), "rule-escalate");
  } catch (error) {
    console.error("Rule escalation human handoff failed:", error);
  }
  const topic = /來回|再回來/u.test(incomingText) ? "來回"
    : /(?:到|去)[^，。！？\n]{1,24}?再(?:到|去)|中途(?:停|去|接|買)|多(?:個)?停點/u.test(incomingText) ? "多停點行程"
    : /包車/u.test(incomingText) ? "包車"
    : /應徵|地區[：:]/u.test(incomingText) ? "應徵資料" : "";
  const head = topic
    ? `${topic}由專人為您確認，已轉真人客服，請稍等。`
    : "已轉真人客服，請稍等。";
  const tail = rideConfirmation
    ? "\n您待確認的叫車先保留，真人客服會一併跟您確認；要先確認叫車也可以輸入\"1\"，不要叫車輸入\"2\"。"
    : "";
  return reply(event.replyToken, `${head}${tail}`,
    { event, meta: { diagnostics: { reason: "rule_escalate" } } });
}

// 明確表單/路線地點驗證不過：回引導文字請補完整地點；舊 pending 保留。
// v5.11.3：連續驗證失敗第 2 次起轉真人（獨立驗證失敗計數器，
// 成功驗證即重置），不再無限回「無法確認地點」擋客人重傳完整地址。
async function replyUnverifiedRideGuidance(event, rideConfirmation, parsed) {
  const diagnostics = locationDiagnosticsByEvent.get(event) || null;
  // 只計真的提供了地點/地址的驗證失敗；純時間/問句誤入路線解析
  // （例：一樣20:30左右到嗎）不累積，避免污染下一次表單失敗計數。
  // v5.11.45：已有驗證診斷＝真的送驗失敗，一律計數。舊 regex
  // 漏「潮麵到烏龍」這類無路街鄉鎮字的地名，第二次失敗沒轉真人。
  const locationLike = Boolean(diagnostics) ||
    /(?:路|街|大道|巷|弄|號|站|碼頭|機場|醫院|學校|宮|廟|市場|縣|市|鄉|鎮|區|村|里)/u
    .test(`${parsed?.pickup || ""}${parsed?.destination || ""}`);
  const failures = locationLike &&
      typeof noteLocationValidationFailure === "function"
    ? noteLocationValidationFailure(event) : 0;
  if (failures >= 2) {
    if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
    if (typeof clearPendingRideFormReply === "function") clearPendingRideFormReply(event);
    try {
      if (typeof startHumanHandoff === "function" &&
          typeof getLineSourceKey === "function") {
        await startHumanHandoff(getLineSourceKey(event),
          "location-validation-unresolved");
      }
    } catch (error) {
      console.error("Location validation human handoff failed:", error);
    }
    const reminder = rideConfirmation
      ? "\n您原來的待確認叫車還在，真人客服會一併跟您確認。"
      : "";
    return reply(event.replyToken,
      "無法確認上下車地點，已轉真人客服，請稍等。" +
      `不用再重傳。${reminder}`,
      { event, meta: { diagnostics: { ...(diagnostics || {}),
        reason: "location_validation_escalated", failures } } });
  }
  const meta = diagnostics ? { diagnostics } : {};
  const reminder = rideConfirmation
    ? "\n原待確認叫車還在，要叫車輸入\"1\"，不要叫車請輸入\"2\"。"
    : "";
  const missing = diagnostics?.side === "pickup" ? "上車地點"
    : diagnostics?.side === "destination" ? "下車地點"
    : !parsed?.pickup ? "上車地點"
    : !parsed?.destination ? "下車地點" : "上下車地點";
  return reply(event.replyToken,
    `無法確認${missing}，請傳更完整地點（鄉鎮＋完整名稱/地址），` +
    `例：上車：東港鎮海宮／下車：左營高鐵站。${reminder}`,
    { event, meta });
}

// 只給預約時間、還沒給路線（含裸時間「2:30幫我到上車地點～」）：
// 剝除時間與意圖詞後沒有實質地點內容才算，避免把路線同句誤判。
function isReservationOnlyText(text, reservation) {
  const input = String(text || "").trim();
  const parsed = parseRideRequest(input);
  if (!parsed.pickup && !parsed.destination) return true;
  const rest = input
    .replace(reservation?.rideTime || "", " ")
    .replace(/(?:我想|我想要|想要|想|我要|要)?預約/gu, " ")
    .replace(/幫我|麻煩|請|到上車地點|來接我|接我|到我這(?:裡|邊)?|左右|大概|約/gu, " ")
    .replace(/[，,、:：\s?？。!！~～]/gu, "");
  return rest.length < 2;
}

// fare-intent 下解析不出地點或地點驗證不過：不要沉默，引導客人補地點並保留 intent。
// 連續失敗第 3 次起改走 AI 客服層；AI 未啟用/無回覆則轉人工提示，避免客人卡死。
// v5.11.3：已提供地點但驗證失敗（unverified）第 2 次起直接轉真人，
// 不再要求客人重傳完整地址；單純還沒給地點的引導維持第 3 次門檻。
async function replyFareQuoteGuidance(event, incomingText, unverified = false) {
  rememberFareQuoteIntent(event);
  const failures = noteFareQuoteFailure(event);
  // 只計真的提供了地點/地址的驗證失敗；純問價/招呼（多少錢/你好）
  // 走既有引導計數與 AI 層，不累積驗證失敗計數。
  const validationFailures = unverified &&
      /(?:到|至|前往|路|街|大道|巷|弄|號|站|碼頭|機場|醫院|學校|宮|廟|市場|鄉|鎮|區|村|里)/u
        .test(String(incomingText || "")) &&
      typeof noteLocationValidationFailure === "function"
    ? noteLocationValidationFailure(event) : 0;
  const diagnostics = locationDiagnosticsByEvent.get(event) || null;
  const meta = diagnostics ? { diagnostics } : {};
  if (failures >= 3 || validationFailures >= 2) {
    resetFareQuoteFailures(event);
    // 驗證失敗未達 2 次時先走 AI 客服層（既有行為）；第 2 次驗證
    // 失敗直接轉真人，AI 無法驗證地址，不再迴圈引導重傳。
    if (validationFailures < 2 &&
        await replyAiCustomerService(event, incomingText)) return;
    if (typeof resetLocationValidationFailures === "function") {
      resetLocationValidationFailures(event);
    }
    try {
      await startHumanHandoff(getLineSourceKey(event), "fare-quote-unresolved");
    } catch (error) {
      console.error("Fare quote human handoff failed:", error);
    }
    return reply(
      event.replyToken,
      "無法確認上下車地點，已轉真人客服，請稍等。\n" +
        "或傳完整地點（例：東港鎮海宮到左營高鐵站）我試算。",
      { event, meta }
    );
  }
  return reply(
    event.replyToken,
    unverified
      ? `目前無法確認${diagnostics?.side === "pickup" ? "上車地點" : diagnostics?.side === "destination" ? "下車地點" : "上下車地點"}，請提供更完整的地點，例如「東港鎮海宮到左營高鐵站」，我試算。`
      : "請傳上下車地點（例：東港到左營高鐵），我試算。",
    { event, meta }
  );
}

// Google Maps 連結上車地點：解析座標/地點名，確認後等客人補下車地點。
function getPendingMapsPickup(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  const pending = pendingMapsPickups.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingMapsPickups.delete(key);
    return null;
  }
  return pending;
}

function clearPendingMapsPickup(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingMapsPickups.delete(key);
}

async function handleMapsLinkText(event, incomingText, link) {
  if (link.kind === "line-chat") {
    return reply(
      event.replyToken,
      "這是 LINE 聊天連結，不是地點。請傳上車地點、Maps 連結或 LINE 定位。",
      { event, meta: { diagnostics: { reason: "line_chat_link_not_location" } } }
    );
  }
  const resolved = await resolveMapsLink(link.url).catch(() => null);
  if (!resolved) {
    return reply(
      event.replyToken,
      "我打不開這個 Google Maps 連結，無法確認地點。\n請直接提供上車地址（鄉鎮市區＋路名門牌），或傳 LINE 定位給我。",
      { event, meta: { diagnostics: { reason: "maps_link_unresolved" } } }
    );
  }
  let verified = null;
  try {
    verified = resolved.location
      ? await validateCoordinates(
          resolved.location.latitude, resolved.location.longitude,
          process.env.GOOGLE_MAPS_API_KEY, resolved.placeName || "")
      : await validateMapsLinkPlace(resolved.placeName, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    const diagnostics = error.diagnostics || { reason: "maps_link_location_unverified" };
    return reply(
      event.replyToken,
      "這個連結的地點不在我們的服務範圍，或我無法確認。\n請提供上車地址，或傳 LINE 定位給我確認。",
      { event, meta: { diagnostics } }
    );
  }
  // 顯示時去掉郵遞區號與「台灣」前綴，地址較乾淨（例：912屏東縣…→屏東縣…）。
  const label = (typeof toTraditionalLabel === "function" ? toTraditionalLabel : (v => v))(String(resolved.placeName || verified.formattedAddress || verified.query || "")
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, ""));
  verified = { ...verified, query: label };
  const key = getRideConfirmationKey(event);
  if (key) {
    pendingMapsPickups.set(key, { verified, label, createdAt: Date.now() });
  }
  // 連結後直接寫了目的地（例：連結＋「到左營高鐵」）就接續處理，不必再問一次。
  const restText = incomingText.replace(/https?:\/\/[^\s]+/gu, "").trim();
  const destinationMatch = restText.match(/(?:^|[，,、\s])(?:到|去|前往)\s*([^\s，,。]+)/u);
  if (destinationMatch && !/這裡上車|上車地點/u.test(restText.slice(0, destinationMatch.index))) {
    return handleMapsPickupDestination(event, destinationMatch[1]);
  }
  return reply(
    event.replyToken,
    `收到上車地點：${label}。要叫車嗎？傳下車地點可試算。`,
    { event, meta: { diagnostics: { reason: "maps_link_pickup_received",
      has_coordinates: Boolean(resolved.location) } } }
  );
}

// 單一上車地點（完整地址、明確地標、鄉鎮）：驗證後進待補下車狀態，
// 接 v5.4.13 逐步表單（下車→時間→人數車型→報價），不要沉默。
// v5.11.80 AI 候選判斷（使用者核准）：地點驗證失敗/不明確時不直接
// 回錯誤或轉真人，先用 Google 候選（同一次查詢已有優先，沒有才
// 補查，總補查上限 2 次）交 Gemini 判斷；AI 只能挑編號、不能編
// 地址。AI 有把握挑中 → 傳客人確認（附鄉鎮＋路名＋完整地址區別
// 資訊）；AI 沒把握 → 列 2-3 筆讓客人選；AI 掛掉/無候選 → 回
// false，呼叫端退回原本流程。客人確認才接續建單流程，訂單保留
// 客人原始寫法、座標用確認候選的；都不對 → 原本失敗處理
// （計數、第二次轉真人靜音不變）。
const LOCATION_CANDIDATE_MAX_SUPPLEMENT_SEARCHES = 2;

function getPendingLocationCandidates(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  const pending = pendingLocationCandidates.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingLocationCandidates.delete(key);
    return null;
  }
  return pending;
}

function clearPendingLocationCandidates(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingLocationCandidates.delete(key);
}

function candidateAreaText(candidate) {
  const address = String(candidate?.formattedAddress || "")
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, "");
  const city = address.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0] || "";
  const district = address.slice(city.length)
    .match(/^[\p{Script=Han}]{1,4}[區鄉鎮市]/u)?.[0] || "";
  const road = address.slice(city.length + district.length)
    .match(/^[\p{Script=Han}]{1,6}[村里]?([\p{Script=Han}]{1,8}(?:路|街|大道)(?:\d+段)?)/u)?.[1] || "";
  return [city, district, road].filter(Boolean).join("");
}

function candidateDisplayLabel(candidate) {
  const toTrad = typeof toTraditionalLabel === "function"
    ? toTraditionalLabel : (value => value);
  const address = toTrad(String(candidate?.formattedAddress || "")
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, ""));
  const name = toTrad(String(candidate?.name || "").trim());
  const area = toTrad(candidateAreaText(candidate));
  if (name && area && !name.includes(area)) return `${name}（${area}）`;
  return name || address;
}

function candidateFullAddress(candidate) {
  const toTrad = typeof toTraditionalLabel === "function"
    ? toTraditionalLabel : (value => value);
  return toTrad(String(candidate?.formattedAddress || "")
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, ""));
}

// v5.11.81：顯示名稱與地址都空白的候選不進清單（真實案例
// 清單第 1 筆空白）；在交 AI 挑選前就過濾，編號才對得上。
function displayableCandidates(candidates) {
  return (candidates || []).filter(candidate =>
    candidateDisplayLabel(candidate).trim() &&
    candidateFullAddress(candidate).trim());
}

function candidateListLines(listed) {
  return listed.map((candidate, index) =>
    `${index + 1}. ${candidateDisplayLabel(candidate)}` +
    `｜${candidateFullAddress(candidate)}`).join("\n");
}

function enrichCandidates(candidates, otherVerified) {
  const otherLocation = otherVerified?.location || null;
  return (candidates || []).map(candidate => {
    const enriched = { ...candidate, area: candidateAreaText(candidate) };
    if (otherLocation && candidate.location &&
        typeof haversineKm === "function") {
      const km = haversineKm(otherLocation.latitude, otherLocation.longitude,
        candidate.location.latitude, candidate.location.longitude);
      if (Number.isFinite(km)) enriched.distanceKm = Math.round(km * 10) / 10;
    }
    return enriched;
  });
}

function mergeCandidates(existing, extra) {
  const seen = new Set(existing.map(candidate =>
    candidate.placeId || candidate.formattedAddress));
  const merged = [...existing];
  for (const candidate of extra || []) {
    const key = candidate.placeId || candidate.formattedAddress;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(candidate);
    if (merged.length >= 5) break;
  }
  return merged;
}

// 回 true 表示已回覆客人（確認/選單），呼叫端不要再回錯誤訊息；
// 回 false 表示無候選/AI 失敗，呼叫端照原本失敗流程走。
async function tryOfferLocationCandidates(event, offer) {
  const { query, side = "pickup", otherLocation = "", otherVerified = null,
    error = null, resume } = offer || {};
  if (event.source?.type !== "user" || !query || !resume) return false;
  if (typeof askAiPickLocationCandidate !== "function") return false;
  const reason = error?.diagnostics?.reason || "";
  if (["not a location fragment", "API key missing", "pickup missing"]
      .includes(reason)) return false;
  if (/HTTP|provider/u.test(error?.message || "")) return false;
  let supplementSearches = 0;
  let candidates = Array.isArray(error?.candidates) ? error.candidates : [];
  if (!candidates.length &&
      typeof searchLocationCandidates === "function") {
    supplementSearches += 1;
    candidates = await searchLocationCandidates(
      query, process.env.GOOGLE_MAPS_API_KEY,
      { biasLocation: otherVerified?.location || null }).catch(() => []);
  }
  if (!candidates.length) return false;
  candidates = enrichCandidates(displayableCandidates(candidates).slice(0, 5), otherVerified);
  if (!candidates.length) return false;
  let pick = await askAiPickLocationCandidate(
    { query, side, otherLocation, candidates }).catch(() => null);
  if (!pick) return false;
  // AI 沒把握且提出改寫查詢：補查（總補查上限內）後再挑一次。
  if (!(pick.index >= 0 && pick.confident) &&
      Array.isArray(pick.rewrites) && pick.rewrites.length &&
      typeof searchLocationCandidates === "function") {
    let added = false;
    for (const rewrite of pick.rewrites) {
      if (supplementSearches >= LOCATION_CANDIDATE_MAX_SUPPLEMENT_SEARCHES) break;
      if (rewrite === query) continue;
      supplementSearches += 1;
      const extra = await searchLocationCandidates(
        rewrite, process.env.GOOGLE_MAPS_API_KEY,
        { biasLocation: otherVerified?.location || null }).catch(() => []);
      const before = candidates.length;
      candidates = enrichCandidates(displayableCandidates(mergeCandidates(candidates, extra)),
        otherVerified);
      if (candidates.length > before) added = true;
    }
    if (added) {
      const secondPick = await askAiPickLocationCandidate(
        { query, side, otherLocation, candidates }).catch(() => null);
      if (secondPick) pick = secondPick;
    }
  }
  const sideLabel = side === "destination" ? "下車地點"
    : side === "pickup" ? "上車地點" : "地點";
  const key = getRideConfirmationKey(event);
  if (!key) return false;
  const diagnostics = {
    reason: "location_candidate_offered", side,
    candidate_count: candidates.length,
    ai_index: pick.index, ai_confident: Boolean(pick.confident),
    supplement_searches: supplementSearches
  };
  if (pick.index >= 0 && pick.confident &&
      candidates[pick.index]) {
    const candidate = candidates[pick.index];
    pendingLocationCandidates.set(key, {
      createdAt: Date.now(), mode: "confirm-one", query, side,
      candidates, suggestedIndex: pick.index, resume
    });
    await reply(event.replyToken,
      `${sideLabel}是「${candidateDisplayLabel(candidate)}」嗎？\n` +
      `${candidateFullAddress(candidate)}\n` +
      "是回「是」，不是回「不是」。",
      { event, meta: { diagnostics } });
    return true;
  }
  const listed = candidates.slice(0, 3);
  pendingLocationCandidates.set(key, {
    createdAt: Date.now(), mode: "choose-list", query, side,
    candidates: listed, suggestedIndex: -1, resume
  });
  await reply(event.replyToken,
    `${sideLabel}「${query}」是哪個？回編號：\n` +
    candidateListLines(listed) +
    "\n都不對回「都不對」。",
    { event, meta: { diagnostics } });
  return true;
}

function parseLocationCandidateAnswer(pending, incomingText) {
  const text = String(incomingText || "").trim().normalize("NFKC")
    .replace(/[。!！~～\s]/gu, "");
  if (/^(?:都不對|都不是|沒有|都沒有|以上皆非)$/u.test(text)) {
    return { kind: "none" };
  }
  if (pending.mode === "confirm-one") {
    if (/^(?:是|是的|對|對的|正確|沒錯|yes|y|1)$/iu.test(text)) {
      return { kind: "confirm", index: pending.suggestedIndex };
    }
    if (/^(?:不是|不對|否|no|n|2)$/iu.test(text)) {
      return { kind: "reject-one" };
    }
    return null;
  }
  const number = text.match(/^([1-9])$/u);
  if (number) {
    const index = Number(number[1]) - 1;
    if (index < pending.candidates.length) return { kind: "confirm", index };
  }
  return null;
}

async function handleLocationCandidateAnswer(event, pending, incomingText) {
  const answer = parseLocationCandidateAnswer(pending, incomingText);
  if (!answer) return false;
  pending.createdAt = Date.now();
  if (answer.kind === "reject-one") {
    // AI 挑的不是：列其他候選（排除已否認那筆）讓客人選；
    // 沒有其他候選就走都不對的原本失敗處理。
    const rest = pending.candidates
      .filter((_, index) => index !== pending.suggestedIndex).slice(0, 3);
    if (!rest.length) {
      clearPendingLocationCandidates(event);
      return rejectAllLocationCandidates(event, pending);
    }
    pending.mode = "choose-list";
    pending.candidates = rest;
    pending.suggestedIndex = -1;
    await reply(event.replyToken,
      "那是哪個？回編號：\n" + candidateListLines(rest) +
      "\n都不對回「都不對」。",
      { event, meta: { diagnostics: {
        reason: "location_candidate_rejected_one", side: pending.side } } });
    return true;
  }
  if (answer.kind === "none") {
    clearPendingLocationCandidates(event);
    return rejectAllLocationCandidates(event, pending);
  }
  const candidate = pending.candidates[answer.index];
  clearPendingLocationCandidates(event);
  return resumeWithConfirmedCandidate(event, pending, candidate);
}

// 都不對：回到原本失敗處理（計數、第二次轉真人靜音），不無限迴圈。
async function rejectAllLocationCandidates(event, pending) {
  const resume = pending.resume || {};
  const sideLabel = pending.side === "destination" ? "下車地點"
    : pending.side === "pickup" ? "上車地點" : "地點";
  const failures = typeof noteLocationValidationFailure === "function"
    ? noteLocationValidationFailure(event) : 1;
  if (failures >= 2) {
    if (typeof resetLocationValidationFailures === "function") {
      resetLocationValidationFailures(event);
    }
    if (typeof clearPendingRideFormReply === "function") {
      clearPendingRideFormReply(event);
    }
    try {
      await startHumanHandoff(getLineSourceKey(event),
        "location-validation-unresolved");
    } catch (error) {
      console.error("Location candidate reject handoff failed:", error);
    }
    await reply(event.replyToken,
      `無法確認${sideLabel}，已轉真人客服，不用再重傳。`,
      { event, meta: { diagnostics: {
        reason: "location_candidate_all_rejected_escalated",
        side: pending.side, failures } } });
    return true;
  }
  await reply(event.replyToken,
    `請傳更完整${sideLabel}（鄉鎮＋完整名稱/地址），` +
    "或傳 Maps 連結/LINE 定位。",
    { event, meta: { diagnostics: {
      reason: "location_candidate_all_rejected", side: pending.side,
      failures } } });
  return true;
}

async function resumeWithConfirmedCandidate(event, pending, candidate) {
  const resume = pending.resume || {};
  if (typeof resetLocationValidationFailures === "function") {
    resetLocationValidationFailures(event);
  }
  // 訂單保留客人原始寫法（query），座標用確認候選的。
  const verified = {
    query: pending.query,
    kind: candidate.kind || "place",
    placeId: candidate.placeId || null,
    formattedAddress: candidate.formattedAddress,
    location: candidate.location,
    diagnostics: { provider_selected_match: "ai_candidate_confirmed" }
  };
  // 去識別化學習記錄：原始寫法→確認地點（無姓名電話），供之後
  // 在地別名字典學習；這版只記錄、不自動改別名表。
  const learnDiagnostics = {
    reason: "location_candidate_confirmed", side: pending.side,
    original_query: pending.query,
    confirmed_name: candidate.name || "",
    confirmed_address: candidate.formattedAddress || "",
    ai_suggested: pending.mode === "confirm-one"
  };
  console.log("Location candidate confirmed:",
    JSON.stringify(learnDiagnostics));

  if (resume.type === "single-pickup") {
    const options = resume.options || {};
    const key = getRideConfirmationKey(event);
    if (options.clearRideForm) clearPendingRideFormReply(event);
    if (options.clearRideConfirmation) clearPendingRideConfirmation(event);
    const vehicleSignal = parseVehicleRequirement(options.originalText || pending.query);
    if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
    const reservation = parseReservationText(options.originalText || "");
    if (reservation?.scheduledAt) {
      const checked = checkReservationTime(reservation);
      if (!checked.error) rememberPendingRideTime(event, checked);
    }
    if (key) pendingMapsPickups.set(key, {
      verified, label: pending.query, createdAt: Date.now(),
      source: options.source || "address",
      seed: { passengers: options.passengers || null,
        rideTime: options.rideTime || "",
        immediate: Boolean(options.immediate),
        rideDetails: options.rideDetails || "" }
    });
    return reply(event.replyToken,
      `收到上車地點：${candidateDisplayLabel(candidate)}。` +
      "要叫車嗎？傳下車地點可試算。",
      { event, meta: { diagnostics: learnDiagnostics } });
  }
  if (resume.type === "destination-only") {
    const options = resume.options || {};
    const key = getRideConfirmationKey(event);
    if (options.clearRideForm) clearPendingRideFormReply(event);
    if (key) pendingMapsPickups.set(key, {
      verified, label: pending.query, createdAt: Date.now(),
      source: "destination-only", step: "await-pickup",
      destinationVerified: verified, destinationLabel: pending.query,
      seed: { passengers: options.passengers || null, rideTime: "" }
    });
    return reply(event.replyToken,
      `收到下車地點：${candidateDisplayLabel(candidate)}。請傳上車地點，我試算。`,
      { event, meta: { diagnostics: learnDiagnostics } });
  }
  if (resume.type === "reservation-single") {
    const { candidate: singleCandidate, options } = resume;
    const reservation = options.reservation?.scheduledAt
      ? options.reservation : options.rememberedRideTime;
    const checked = checkReservationTime(reservation);
    if (checked.error) {
      return reply(event.replyToken,
        `${checked.error}\n地點「${pending.query}」我先記下，請重新提供預約時間，並告訴我它是上車還是下車地點。`,
        { event, meta: { diagnostics: learnDiagnostics } });
    }
    if (options.clearRideForm) clearPendingRideFormReply(event);
    if (options.clearRideConfirmation) clearPendingRideConfirmation(event);
    const vehicleSignal = parseVehicleRequirement(options.originalText || "");
    if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
    rememberPendingRideTime(event, checked);
    const key = getRideConfirmationKey(event);
    const mapsPending = {
      verified, label: pending.query, createdAt: Date.now(),
      source: "reservation-single-location",
      step: options.knownSide === "destination" ? "await-pickup" : "location-side",
      seed: {
        passengers: singleCandidate.passengers || null,
        rideTime: checked.rideTime,
        scheduledAt: checked.scheduledAt,
        isReservation: checked.isReservation
      }
    };
    if (options.knownSide === "destination") {
      mapsPending.destinationVerified = verified;
      mapsPending.destinationLabel = pending.query;
    }
    if (key) pendingMapsPickups.set(key, mapsPending);
    if (options.knownSide === "destination") {
      return reply(event.replyToken,
        `已記下預約時間：${checked.rideTime}，下車地點：${candidateDisplayLabel(candidate)}。\n請傳上車地點，我試算。`,
        { event, meta: { diagnostics: learnDiagnostics } });
    }
    return reply(event.replyToken,
      `已記下預約時間：${checked.rideTime}，地點：${candidateDisplayLabel(candidate)}。\n` +
      `請問「${pending.query}」是上車還是下車地點？也請補另一邊地點。\n` +
      `例如回「下車：東港碼頭」（${pending.query}上車）或「上車：東港碼頭」（${pending.query}下車）。`,
      { event, meta: { diagnostics: learnDiagnostics } });
  }
  if (resume.type === "reservation-route") {
    const parsed = { ...resume.parsed,
      verifiedLocations: { ...(resume.parsed.verifiedLocations || {}),
        [pending.side]: verified } };
    return completeReservationRoute(event, resume.pendingSnapshot,
      parsed, resume.incomingText || "");
  }
  // route（含 maps-destination）：確認邊帶入 verifiedLocations，
  // 另一邊照常驗證、距離異常攔截照常跑，再接回試算/待確認。
  const parsed = { ...resume.parsed,
    verifiedLocations: { ...(resume.parsed?.verifiedLocations || {}),
      [pending.side]: verified } };
  let verifiedRoute;
  try {
    verifiedRoute = await validateRideLocations(
      parsed, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    const failedSide = error.side ||
      (pending.side === "pickup" ? "destination" : "pickup");
    // 另一邊也判斷不了：再 offer 一次候選（已確認邊保留）；
    // 同一邊距離異常等情況不重複 offer，避免迴圈。
    if (failedSide !== pending.side && parsed[failedSide]) {
      const offered = await tryOfferLocationCandidates(event, {
        query: parsed[failedSide], side: failedSide,
        otherLocation: pending.query, otherVerified: verified,
        error,
        resume: { ...resume, parsed }
      });
      if (offered) return true;
    }
    const failures = typeof noteLocationValidationFailure === "function"
      ? noteLocationValidationFailure(event) : 1;
    if (failures >= 2) {
      if (typeof resetLocationValidationFailures === "function") {
        resetLocationValidationFailures(event);
      }
      try {
        await startHumanHandoff(getLineSourceKey(event),
          "location-validation-unresolved");
      } catch (handoffError) {
        console.error("Location candidate resume handoff failed:", handoffError);
      }
      return reply(event.replyToken,
        "無法確認上下車地點，已轉真人客服，不用再重傳。",
        { event, meta: { diagnostics: {
          ...(error.diagnostics || {}),
          reason: "location_validation_escalated", failures } } });
    }
    return reply(event.replyToken,
      `目前無法確認${failedSide === "pickup" ? "上車地點" : "下車地點"}，` +
      "請提供更完整的地點（鄉鎮市區＋完整名稱或地址）。",
      { event, meta: { diagnostics: error.diagnostics || {} } });
  }
  if (resume.clearMapsPending) clearPendingMapsPickup(event);
  return continueVerifiedRoute(event, verifiedRoute, {
    isFareQuoteRequest: Boolean(resume.isFareQuoteRequest),
    isPendingRideFormReply: Boolean(resume.isPendingRideFormReply),
    incomingText: resume.incomingText || ""
  });
}

async function handleSingleAddressPickup(event, address, options = {}) {
  let verified;
  try {
    verified = await validateLocation(address, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    // v5.11.80 AI 候選判斷：先 offer 候選確認，無候選/AI 失敗才計數引導。
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: address, side: "pickup", error,
      resume: { type: "single-pickup", options }
    })) return;
    const diagnostics = { ...(error.diagnostics || { reason: "pickup_unverified" }), side: "pickup" };
    locationDiagnosticsByEvent.set(event, diagnostics);
    // v5.11.3：單一上車地點連續驗證失敗第 2 次起轉真人，不無限迴圈。
    const failures = typeof noteLocationValidationFailure === "function"
      ? noteLocationValidationFailure(event) : 1;
    if (failures >= 2) {
      if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
      if (typeof clearPendingRideFormReply === "function") clearPendingRideFormReply(event);
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event),
            "location-validation-unresolved");
        }
      } catch (handoffError) {
        console.error("Location validation human handoff failed:", handoffError);
      }
      return reply(event.replyToken,
        "無法確認上車地點，已轉真人客服，不用再重傳。",
        { event, meta: { diagnostics: { ...diagnostics,
          reason: "location_validation_escalated", failures } } });
    }
    if (options.allowLocationNotice && error.confirmationMessage &&
        typeof replyLocationClarificationOnce === "function") {
      return replyLocationClarificationOnce(event, error.confirmationMessage);
    }
    return reply(event.replyToken,
      `目前無法確認上車地點「${address}」，請提供鄉鎮市區＋完整名稱或地址（路名與門牌），或傳 Maps 連結/LINE 定位。`,
      { event, meta: { diagnostics } });
  }
  if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
  const label = (typeof toTraditionalLabel === "function" ? toTraditionalLabel : (v => v))(String(options.label || verified.formattedAddress || address)
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, ""));
  verified = { ...verified, query: label };
  if (options.clearRideForm) clearPendingRideFormReply(event);
  if (options.clearRideConfirmation) clearPendingRideConfirmation(event);
  const originalText = options.originalText || address;
  const vehicleSignal = parseVehicleRequirement(originalText);
  if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
  const reservation = parseReservationText(originalText);
  if (reservation?.scheduledAt) {
    const checked = checkReservationTime(reservation);
    if (!checked.error) rememberPendingRideTime(event, checked);
  }
  const key = getRideConfirmationKey(event);
  if (key) pendingMapsPickups.set(key, {
    verified, label, createdAt: Date.now(), source: options.source || "address",
    seed: { passengers: options.passengers || null, rideTime: options.rideTime || "", immediate: Boolean(options.immediate), rideDetails: options.rideDetails || "" }
  });
  return reply(event.replyToken,
    `收到上車地點：${label}。要叫車嗎？傳下車地點可試算。`,
    { event, meta: { diagnostics: {
      reason: options.source === "single-pickup"
        ? "single_pickup_received" : "single_address_pickup_received" } } });
}

// v5.11.64：只給下車地點（無預約時間）——先驗證下車、記下等上車。
// 驗證失敗回下車地點錯誤（不是上車），連續失敗第 2 次轉真人，
// 與單一上車地點的失敗處理一致。
async function handleDestinationOnlyLocation(event, destination, options = {}) {
  let verified;
  try {
    verified = await validateLocation(destination, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: destination, side: "destination", error,
      resume: { type: "destination-only", options }
    })) return;
    const diagnostics = { ...(error.diagnostics || { reason: "destination_unverified" }),
      side: "destination" };
    locationDiagnosticsByEvent.set(event, diagnostics);
    const failures = typeof noteLocationValidationFailure === "function"
      ? noteLocationValidationFailure(event) : 1;
    if (failures >= 2) {
      if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
      if (typeof clearPendingRideFormReply === "function") clearPendingRideFormReply(event);
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event),
            "location-validation-unresolved");
        }
      } catch (handoffError) {
        console.error("Location validation human handoff failed:", handoffError);
      }
      return reply(event.replyToken,
        "無法確認下車地點，已轉真人客服，不用再重傳。",
        { event, meta: { diagnostics: { ...diagnostics,
          reason: "location_validation_escalated", failures } } });
    }
    return reply(event.replyToken,
      `目前無法確認下車地點「${destination}」，請提供鄉鎮市區＋完整名稱或地址（路名與門牌），或傳 Maps 連結/LINE 定位。`,
      { event, meta: { diagnostics } });
  }
  if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
  const label = destination;
  verified = { ...verified, query: label };
  if (options.clearRideForm) clearPendingRideFormReply(event);
  const key = getRideConfirmationKey(event);
  if (key) pendingMapsPickups.set(key, {
    verified, label, createdAt: Date.now(), source: "destination-only",
    step: "await-pickup",
    destinationVerified: verified,
    destinationLabel: label,
    seed: { passengers: options.passengers || null, rideTime: "" }
  });
  return reply(event.replyToken,
    `收到下車地點：${label}。請傳上車地點，我試算。`,
    { event, meta: { diagnostics: { reason: "destination_only_received" } } });
}

// 預約時間＋單一未標籤地點：地點可能上車也可能下車，先記下時間與地點
// 並詢問方向與另一邊地點，不要直接誤判為上車。
async function handleReservationSingleLocation(event, candidate, options = {}) {
  const reservation = options.reservation?.scheduledAt
    ? options.reservation : options.rememberedRideTime;
  const checked = checkReservationTime(reservation);
  if (checked.error) {
    return reply(event.replyToken,
      `${checked.error}\n地點「${candidate.pickup}」我先記下，請重新提供預約時間，並告訴我它是上車還是下車地點。`);
  }
  let verified;
  try {
    verified = await validateLocation(candidate.pickup, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    rememberPendingRideTime(event, checked);
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: candidate.pickup,
      side: options.knownSide === "destination" ? "destination" : "pickup",
      error,
      resume: { type: "reservation-single", candidate, options }
    })) return;
    const diagnostics = { ...(error.diagnostics || { reason: "reservation_location_unverified" }),
      side: options.knownSide === "destination" ? "destination" : "unknown" };
    locationDiagnosticsByEvent.set(event, diagnostics);
    rememberPendingRideTime(event, checked);
    // v5.11.74 真實案例：預約單一地點驗證失敗舊版不計數、不轉真人，
    // 客人分次補時間/下車點時機器人逐則回引導插話。與其他地點
    // 驗證路徑一致計數，連續失敗第 2 次起轉真人並靜音。
    const failures = typeof noteLocationValidationFailure === "function"
      ? noteLocationValidationFailure(event) : 1;
    if (failures >= 2) {
      if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
      if (typeof clearPendingRideFormReply === "function") clearPendingRideFormReply(event);
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event),
            "location-validation-unresolved");
        }
      } catch (handoffError) {
        console.error("Location validation human handoff failed:", handoffError);
      }
      return reply(event.replyToken,
        `已記下預約時間：${checked.rideTime}。\n` +
        "無法確認地點，已轉真人客服，不用再重傳。",
        { event, meta: { diagnostics: { ...diagnostics,
          reason: "location_validation_escalated", failures } } });
    }
    return reply(event.replyToken,
      `已記下預約時間：${checked.rideTime}。\n` +
      `但我無法確認地點「${candidate.pickup}」，請提供鄉鎮市區＋完整名稱或地址，並告訴我是上車還是下車地點。`,
      { event, meta: { diagnostics } });
  }
  if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
  const label = candidate.pickup;
  verified = { ...verified, query: label };
  if (options.clearRideForm) clearPendingRideFormReply(event);
  if (options.clearRideConfirmation) clearPendingRideConfirmation(event);
  const vehicleSignal = parseVehicleRequirement(options.originalText || "");
  if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
  rememberPendingRideTime(event, checked);
  const key = getRideConfirmationKey(event);
  const pending = {
    verified, label, createdAt: Date.now(), source: "reservation-single-location",
    step: options.knownSide === "destination" ? "await-pickup" : "location-side",
    seed: {
      passengers: candidate.passengers || null,
      rideTime: checked.rideTime,
      scheduledAt: checked.scheduledAt,
      isReservation: checked.isReservation
    }
  };
  if (options.knownSide === "destination") {
    pending.destinationVerified = verified;
    pending.destinationLabel = label;
  }
  if (key) pendingMapsPickups.set(key, pending);
  if (options.knownSide === "destination") {
    return reply(event.replyToken,
      `已記下預約時間：${checked.rideTime}，下車地點：${label}。\n請傳上車地點，我試算。`,
      { event, meta: { diagnostics: { reason: "reservation_destination_received" } } });
  }
  return reply(event.replyToken,
    `已記下預約時間：${checked.rideTime}，地點：${label}。\n` +
    `請問「${label}」是上車還是下車地點？也請補另一邊地點。\n` +
    `例如回「下車：東港碼頭」（${label}上車）或「上車：東港碼頭」（${label}下車）。`,
    { event, meta: { diagnostics: { reason: "reservation_single_location_clarify" } } });
}

function reservationLocationReminder(pending) {
  const time = pending.seed?.rideTime ? `預約時間：${pending.seed.rideTime}。\n` : "";
  return `${time}請問「${pending.label}」是上車還是下車地點？也請補另一邊地點。\n` +
    `例如回「下車：東港碼頭」或「上車：東港碼頭」。`;
}

async function completeReservationRoute(event, pending, parsedInput, incomingText) {
  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
  const customer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
        : event.source?.userId || null);
  if (customer?.customer_type === "blacklist") {
    clearPendingMapsPickup(event);
    return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
  }
  const parsed = {
    ...parsedInput,
    passengers: parsedInput.passengers || pending.seed?.passengers || null,
    rideTime: parsedInput.rideTime || pending.seed?.rideTime || "",
    scheduledAt: parsedInput.scheduledAt || pending.seed?.scheduledAt || null,
    isReservation: parsedInput.isReservation ?? pending.seed?.isReservation,
    rideDetails: parsedInput.rideDetails ||
      (pending.seed?.rideTime ? "預約地點由客人補齊確認" : "地點由客人分次補齊確認")
  };
  clearPendingMapsPickup(event);
  const timedParsed = attachRideTime(event, parsed, incomingText);
  const vehicleParsed = attachVehicleRequirement(event, timedParsed, incomingText);
  const estimate = await estimateRideFare(vehicleParsed, settings);
  const confirmedParsed = estimate ? { ...vehicleParsed, ...estimate } : vehicleParsed;
  rememberPendingRideConfirmation(event, confirmedParsed);
  if (confirmedParsed.rideTimeError) {
    return reply(event.replyToken,
      `⚠️ ${confirmedParsed.rideTimeError}\n` +
      `${formatCustomerRideSummary(confirmedParsed)}\n` +
      "請重新提供預約時間（例：明天早上4:30），或輸入\"1\"立即叫車、\"2\"取消。");
  }
  return reply(event.replyToken,
    "偵測到叫車地址：\n" +
      `${formatCustomerRideSummary(confirmedParsed)}\n` +
      "預約不保證有車，派車後通知。\n" +
      "是否要叫車？\n要叫車請輸入\"1\"\n不要叫車請輸入\"2\"",
    confirmedParsed.estimateDiagnostics
      ? { event, meta: { diagnostics: confirmedParsed.estimateDiagnostics } }
      : { event });
}

async function handleReservationLocationSide(event, pending, incomingText) {
  const input = String(incomingText || "").trim();
  pending.createdAt = Date.now();
  if (/^(?:取消|不用了|不要了|先不用)[。!！~～\s]*$/u.test(input)) {
    clearPendingMapsPickup(event);
    clearPendingRideTime(event);
    return reply(event.replyToken, "已取消這筆預約詢問。");
  }
  const reservation = parseReservationText(input);
  if (reservation?.scheduledAt) {
    const checked = checkReservationTime(reservation);
    if (checked.error) {
      return reply(event.replyToken, `${checked.error}\n${reservationLocationReminder(pending)}`);
    }
    pending.seed = { ...pending.seed, rideTime: checked.rideTime,
      scheduledAt: checked.scheduledAt, isReservation: checked.isReservation };
    rememberPendingRideTime(event, checked);
  }
  const vehicleSignal = parseVehicleRequirement(input);
  if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
  const passengers = parseRideRequest(input).passengers;
  if (passengers) pending.seed = { ...pending.seed, passengers };

  const faq = generalFaqReplyText(input);
  if (faq && /[?？]|嗎/u.test(input)) {
    return reply(event.replyToken, `${faq}\n${reservationLocationReminder(pending)}`);
  }
  if (isPriceQuestion(input) &&
      !/(?:上車|下車|到|去|前往|起點|目的地|終點)/u.test(input)) {
    return reply(event.replyToken,
      `補齊上下車地點後我馬上試算。\n${reservationLocationReminder(pending)}`);
  }

  const form = parseRideFormSubmission(input);
  const parsedText = parseRideRequest(input);
  const route = form.pickup && form.destination
    ? { pickup: form.pickup, destination: form.destination }
    : parsedText.pickup && parsedText.destination
      ? { pickup: parsedText.pickup, destination: parsedText.destination }
      : null;
  if (route) {
    let verifiedRoute;
    try {
      const verifiedLocations = {};
      if (route.pickup === pending.label) verifiedLocations.pickup = pending.verified;
      if (route.destination === pending.label) verifiedLocations.destination = pending.verified;
      verifiedRoute = await validateRideLocations(
        { ...route, passengers, rideTime: pending.seed?.rideTime || "", verifiedLocations },
        process.env.GOOGLE_MAPS_API_KEY);
    } catch (error) {
      const failedSide = error.side || error.diagnostics?.side || "pickup";
      if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
        query: route[failedSide], side: failedSide,
        otherLocation: failedSide === "pickup" ? route.destination : route.pickup,
        otherVerified: error.otherVerified || null, error,
        resume: { type: "reservation-route", pendingSnapshot: pending,
          parsed: { ...route, passengers,
            rideTime: pending.seed?.rideTime || "" },
          incomingText: input }
      })) return;
      const diagnostics = { ...(error.diagnostics || {}),
        side: error.diagnostics?.side || "unknown" };
      locationDiagnosticsByEvent.set(event, diagnostics);
      return reply(event.replyToken,
        `我無法確認其中一個地點，請提供鄉鎮市區＋完整名稱或地址。\n${reservationLocationReminder(pending)}`,
        { event, meta: { diagnostics } });
    }
    return completeReservationRoute(event, pending, verifiedRoute, input);
  }

  let knownSide = null;
  let other = null;
  if (form.pickup && !form.destination) {
    knownSide = "destination"; other = form.pickup;
  } else if (form.destination && !form.pickup) {
    knownSide = "pickup"; other = form.destination;
  } else {
    const sideOnly = input.match(/^(上車|下車)(?:地點)?(?:是|在)?[。!！~～\s]*$/u);
    const pickupPrefix = input.match(/^(?:上車地點|上車地址|上車|起點|從)\s*[：:,，]?\s*(.+)$/u);
    const destinationPrefix = input.match(/^(?:下車地點|下車地址|下車|目的地|終點|到|去|前往)\s*[：:,，]?\s*(.+)$/u);
    const suffix = input.match(/^(.+?)(上車|下車)[。!！~～\s]*$/u);
    if (sideOnly) {
      knownSide = sideOnly[1] === "上車" ? "pickup" : "destination";
    } else if (pickupPrefix) {
      other = pickupPrefix[1].trim();
      knownSide = other === pending.label ? "pickup" : "destination";
      if (other === pending.label) other = null;
    } else if (destinationPrefix) {
      other = destinationPrefix[1].trim();
      knownSide = other === pending.label ? "destination" : "pickup";
      if (other === pending.label) other = null;
    } else if (suffix) {
      other = suffix[1].trim();
      if (other === pending.label) {
        knownSide = suffix[2] === "上車" ? "pickup" : "destination";
        other = null;
      } else {
        knownSide = suffix[2] === "上車" ? "destination" : "pickup";
      }
    }
  }

  if (!knownSide) {
    const candidate = typeof extractSinglePickupCandidate === "function"
      ? extractSinglePickupCandidate(input, { formPending: true }) : null;
    if (candidate && candidate.pickup !== pending.label) {
      return reply(event.replyToken,
        `收到另一邊地點「${candidate.pickup}」，但還需要確認方向。\n` +
        `如果「${pending.label}」上車，請回「下車：${candidate.pickup}」；` +
        `如果「${pending.label}」下車，請回「上車：${candidate.pickup}」。`);
    }
    return reply(event.replyToken, reservationLocationReminder(pending));
  }

  if (!other) {
    if (knownSide === "pickup") {
      pending.step = undefined;
      return reply(event.replyToken,
        `已確認「${pending.label}」是上車地點，預約時間：${pending.seed?.rideTime || ""}。\n請傳下車地點，我試算。`);
    }
    pending.step = "await-pickup";
    pending.destinationVerified = pending.verified;
    pending.destinationLabel = pending.label;
    return reply(event.replyToken,
      `已確認「${pending.label}」是下車地點，預約時間：${pending.seed?.rideTime || ""}。\n請傳上車地點，我試算。`);
  }

  other = other.replace(/[，,、\s]*(?:多少錢|多少元|幾多錢|幾錢)[呢嗎啊]?[?？。!！~～\s]*$/u, "").trim();
  let otherVerified;
  try {
    otherVerified = await validateLocationWithAreaFallback(
      other, pending.verified, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    const otherSide = knownSide === "pickup" ? "destination" : "pickup";
    const parsedTemplate = knownSide === "pickup"
      ? { pickup: pending.label, destination: other,
          verifiedLocations: { pickup: pending.verified } }
      : { pickup: other, destination: pending.label,
          verifiedLocations: { destination: pending.verified } };
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: other, side: otherSide, otherLocation: pending.label,
      otherVerified: pending.verified, error,
      resume: { type: "reservation-route", pendingSnapshot: pending,
        parsed: { ...parsedTemplate, passengers }, incomingText: input }
    })) return;
    const diagnostics = { ...(error.diagnostics || {}), side: otherSide };
    locationDiagnosticsByEvent.set(event, diagnostics);
    return reply(event.replyToken,
      `我無法確認${otherSide === "pickup" ? "上車" : "下車"}地點「${other}」，請提供鄉鎮市區＋完整名稱或地址。\n${reservationLocationReminder(pending)}`,
      { event, meta: { diagnostics } });
  }
  const parsed = knownSide === "pickup"
    ? { pickup: pending.label, destination: otherVerified.query,
        verifiedLocations: { pickup: pending.verified, destination: otherVerified } }
    : { pickup: otherVerified.query, destination: pending.label,
        verifiedLocations: { pickup: otherVerified, destination: pending.verified } };
  return completeReservationRoute(event, pending,
    { ...parsed, passengers }, input);
}

async function handleReservationAwaitPickup(event, pending, incomingText) {
  const input = String(incomingText || "").trim();
  pending.createdAt = Date.now();
  if (/^(?:取消|不用了|不要了|先不用)[。!！~～\s]*$/u.test(input)) {
    clearPendingMapsPickup(event);
    clearPendingRideTime(event);
    return reply(event.replyToken,
      pending.seed?.rideTime ? "已取消這筆預約詢問。" : "已取消這筆叫車詢問。");
  }
  const form = parseRideFormSubmission(input);
  const parsedText = parseRideRequest(input);
  if ((form.pickup && form.destination) || (parsedText.pickup && parsedText.destination)) {
    pending.step = "location-side";
    return handleReservationLocationSide(event, pending, input);
  }
  const candidate = form.pickup ||
    (typeof extractSinglePickupCandidate === "function"
      ? extractSinglePickupCandidate(input, { formPending: true })?.pickup : null) ||
    extractSingleAddressPickup(input);
  if (!candidate) {
    return reply(event.replyToken,
      `下車地點是「${pending.destinationLabel}」${pending.seed?.rideTime ? `，預約時間：${pending.seed.rideTime}` : ""}。\n請傳上車地點，我試算。`);
  }
  let pickupVerified;
  try {
    pickupVerified = await validateLocationWithAreaFallback(
      candidate, pending.destinationVerified, process.env.GOOGLE_MAPS_API_KEY);
  } catch (error) {
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: candidate, side: "pickup",
      otherLocation: pending.destinationLabel,
      otherVerified: pending.destinationVerified, error,
      resume: { type: "reservation-route", pendingSnapshot: pending,
        parsed: { pickup: candidate, destination: pending.destinationLabel,
          passengers: parsedText.passengers || null,
          verifiedLocations: { destination: pending.destinationVerified } },
        incomingText: input }
    })) return;
    const diagnostics = { ...(error.diagnostics || {}), side: "pickup" };
    locationDiagnosticsByEvent.set(event, diagnostics);
    return reply(event.replyToken,
      `我無法確認上車地點「${candidate}」，請提供鄉鎮市區＋完整名稱或地址。`,
      { event, meta: { diagnostics } });
  }
  return completeReservationRoute(event, pending, {
    pickup: pickupVerified.query,
    destination: pending.destinationLabel,
    passengers: parsedText.passengers || null,
    verifiedLocations: { pickup: pickupVerified, destination: pending.destinationVerified }
  }, input);
}

// 上車地址表單逐步補齊：時間（立即/預約）→ 人數車型 → 報價進待確認。
async function handlePickupFormStep(event, pending, incomingText) {
  const input = String(incomingText || "").trim();
  if (pending.step === "time") {
    if (/^(?:立即|現在|馬上|立刻|即時)/u.test(input)) {
      pending.parsed = { ...pending.parsed, rideTime: "", immediate: true };
    } else {
      const reservation = parseReservationText(input);
      if (!reservation?.scheduledAt) {
        return reply(event.replyToken,
          "請問立即出發，還是要預約？立即請回「立即」，預約請回時間（例：明天早上4:30）。");
      }
      const checked = checkReservationTime(reservation);
      if (checked.error) return reply(event.replyToken, checked.error);
      rememberPendingRideTime(event, checked);
      pending.parsed = { ...pending.parsed, rideTime: reservation.rideTime };
    }
    pending.step = "passengers";
    return reply(event.replyToken,
      "請問幾個人搭車？需要七人座或休旅車嗎？（例：2人一般車、6人七人座、不用指定請回「一般車」）");
  }
  // passengers step
  const vehicleSignal = parseVehicleRequirement(input);
  const passengers = parseRideRequest(input).passengers;
  if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
  if (!vehicleSignal && !passengers && !/一般車|不用|跳過|都可以|隨便/u.test(input)) {
    return reply(event.replyToken,
      "請問幾個人搭車？需要七人座或休旅車嗎？（例：2人一般車、6人七人座）");
  }
  const parsed = { ...pending.parsed, passengers: passengers || pending.parsed.passengers || null };
  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
  const customer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
        : event.source?.userId || null);
  if (customer?.customer_type === "blacklist") {
    clearPendingMapsPickup(event);
    return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
  }
  clearPendingMapsPickup(event);
  const timedParsed = attachRideTime(event, parsed, pending.parsed.rideTime || "");
  const vehicleParsed = attachVehicleRequirement(event, timedParsed, input);
  const estimate = await estimateRideFare(vehicleParsed, settings);
  const confirmedParsed = estimate ? { ...vehicleParsed, ...estimate } : vehicleParsed;
  rememberPendingRideConfirmation(event, confirmedParsed);
  return reply(event.replyToken,
    "偵測到叫車地址：\n" +
      `${formatCustomerRideSummary(confirmedParsed)}\n` +
      "是否要叫車？\n要叫車請輸入\"1\"\n不要叫車請輸入\"2\"",
    confirmedParsed.estimateDiagnostics
      ? { event, meta: { diagnostics: confirmedParsed.estimateDiagnostics } }
      : { event });
}

async function handleMapsPickupDestination(event, incomingText) {
  const pending = getPendingMapsPickup(event);
  if (!pending) return;
  pending.createdAt = Date.now();
  // v5.11.77 每日檢討：等下車點時客人回複合致謝（沒事 好 謝謝😊）
  // 或等待短語（稍等我一下喔）不是下車地點，單則靜默、pending
  // 保留，不計驗證失敗、不轉真人。「好/好的」肯定回覆例外照常
  // 進叫車確認（isPickupAffirmationText）。
  const pendingPhrase = typeof classifyNonLocationPhrase === "function"
    ? classifyNonLocationPhrase(incomingText) : null;
  if (pendingPhrase &&
      ["ack", "progress"].includes(pendingPhrase.kind) &&
      !(typeof isPickupAffirmationText === "function" &&
        isPickupAffirmationText(incomingText))) {
    return;
  }
  // v5.11.77：明確新雙邊路線以新路線為準、不沿用舊 pending 上車
  // 點；「從X到這裡」pending 地點作下車點、X 作上車點。
  const parsedTextEarly = typeof parseRideRequest === "function"
    ? parseRideRequest(incomingText)
    : { pickup: "", destination: "", passengers: null, rideTime: "" };
  const formTextEarly = typeof parseRideFormSubmission === "function"
    ? parseRideFormSubmission(incomingText) : { pickup: "", destination: "" };
  const pendingRoute = typeof resolvePendingPickupRoute === "function" &&
      typeof validateRideLocations === "function"
    ? resolvePendingPickupRoute(parsedTextEarly, pending.label, {
        labeledForm: Boolean(formTextEarly.pickup && formTextEarly.destination)
      })
    : null;
  if (pending.step === "location-side" && !pendingRoute?.destinationIsPending) {
    return handleReservationLocationSide(event, pending, incomingText);
  }
  if (pending.step === "await-pickup" && !pendingRoute?.destinationIsPending) {
    return handleReservationAwaitPickup(event, pending, incomingText);
  }
  if ((pending.step === "time" || pending.step === "passengers") &&
      !pendingRoute?.destinationIsPending) {
    return handlePickupFormStep(event, pending, incomingText);
  }
  if (typeof isPickupAffirmationText === "function"
      ? isPickupAffirmationText(incomingText)
      : /^(?:要|要叫車|我要叫車|好|好的|叫車)[。!！~～\s]*$/u.test(String(incomingText || "").trim())) {
    // v5.11.11 使用者規則：不一定要下車點才能叫車。只給上車點
    // 也直接進叫車確認（回 1 派單），下車點可選、提供可試算車資，
    // 不卡著等下車點。
    const customer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
          ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
          : event.source?.userId || null);
    if (customer?.customer_type === "blacklist") {
      clearPendingMapsPickup(event);
      return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
    }
    const parsed = {
      pickup: pending.label,
      destination: "",
      passengers: pending.seed?.passengers || null,
      rideTime: pending.seed?.rideTime || "",
      rideDetails: [pending.seed?.rideDetails,
        pending.source === "address" || pending.source === "single-pickup" ? ""
        : pending.source === "line-location" ? "上車地點由 LINE 定位提供"
        : "上車地點由 Google Maps 連結提供"].filter(Boolean).join("\n"),
      verifiedLocations: { pickup: pending.verified }
    };
    clearPendingMapsPickup(event);
    const timedParsed = attachRideTime(event, parsed, incomingText);
    const vehicleParsed = attachVehicleRequirement(event, timedParsed, incomingText);
    rememberPendingRideConfirmation(event, vehicleParsed);
    return reply(event.replyToken,
      "偵測到叫車地址：\n" +
        `${formatCustomerRideSummary(vehicleParsed)}\n` +
        "下車地點可選，傳了可試算。\n" +
        "是否要叫車？\n" +
        "要叫車請輸入\"1\"\n" +
        "不要叫車請輸入\"2\"");
  }
  // 價格詢問不是下車地點：請先提供下車地點才能試算，狀態保留。
  const priceOnlyText = String(incomingText || "")
    .replace(/(?:多少錢|幾多錢|幾錢|車資|費用|價格|價錢|收費|要多少|多少元|怎麼算|如何算|請問|謝謝)/gu, "")
    .replace(/[，,、:：\s?？。!！~～]/gu, "");
  if (isPriceQuestion(incomingText) && priceOnlyText.length < 2) {
    return reply(event.replyToken,
      `上車地點是「${pending.label}」。\n請先提供下車地點，例如「左營高鐵站」，我才能幫您試算車資。`);
  }
  const reservationOnly = parseReservationText(incomingText);
  if (reservationOnly && isReservationOnlyText(incomingText, reservationOnly)) {
    // 連結上車後先給預約時間：記下並繼續等下車地點，不要當地點驗證失敗。
    const checked = checkReservationTime(reservationOnly);
    if (checked.error) return reply(event.replyToken, checked.error);
    rememberPendingRideTime(event, checked);
    return reply(event.replyToken,
      `已記下預約時間：${formatTaipeiScheduleLabel(checked.scheduledAt)}。\n` +
      `上車地點是「${pending.label}」，請傳下車地點，我試算。`);
  }
  const parsedText = parsedTextEarly;
  // 剝除句首目的地 前綴：「下東港」→東港、「下東港鎮海宮」→東港鎮海宮、
  // 「到/去/前往/目的地：X」→X。「下」只在後面還剩至少 2 字時剝，
  // 避免誤傷「下營」這類本身以「下」開頭的地名。
  const stripDestinationPrefix = value => {
    let text = String(value || "").trim();
    let previous;
    do {
      previous = text;
      text = text
        .replace(/^(?:下車地點|下車地址|目的地|下車|到|去|前往)\s*[：:,，]?\s*/u, "")
        .replace(/^下(?=.{2,})/u, "")
        .trim();
    } while (text !== previous);
    return text;
  };
  // v5.11.77：pendingRoute 存在時上下車以新路線（或指示詞補邊）
  // 為準雙邊驗證；不存在時維持舊流程只驗下車候選。
  let pickupCandidate = pending.label;
  let pickupVerified = pending.verified;
  let destinationCandidate = pendingRoute
    ? pendingRoute.destination
    : stripDestinationPrefix(stripRouteFareQuestion(
        parsedText.destination || parsedText.pickup || incomingText
      )).replace(/^(?:試算車資|我(?:想|想要|要)試算車資)[，,、:：\s]*/u, "").trim();
  if (pendingRoute) pickupCandidate = pendingRoute.pickup;
  if (!pendingRoute &&
      (!destinationCandidate || destinationCandidate === pending.label)) {
    return reply(event.replyToken,
      `上車地點是「${pending.label}」。\n請提供下車地點，例如「左營高鐵站」，我試算。`);
  }
  let destinationVerified;
  try {
    if (pendingRoute) {
      const validatedRoute = await validateRideLocations({
        pickup: pendingRoute.pickup,
        destination: pendingRoute.destination,
        verifiedLocations: {
          ...(pendingRoute.pickupIsPending
            ? { pickup: pending.verified } : {}),
          ...(pendingRoute.destinationIsPending
            ? { destination: pending.verified } : {})
        }
      }, process.env.GOOGLE_MAPS_API_KEY);
      pickupCandidate = validatedRoute.pickup;
      destinationCandidate = validatedRoute.destination;
      pickupVerified = validatedRoute.verifiedLocations.pickup;
      destinationVerified = validatedRoute.verifiedLocations.destination;
    } else {
      destinationVerified = await validateLocationWithAreaFallback(destinationCandidate, pending.verified, process.env.GOOGLE_MAPS_API_KEY);
    }
  } catch (error) {
    const failedSide = error.side === "pickup" ? "pickup" : "destination";
    const failedCandidate = failedSide === "pickup"
      ? pickupCandidate : destinationCandidate;
    const failedLabel = failedSide === "pickup" ? "上車地點" : "下車地點";
    // v5.11.80 AI 候選判斷：補下車（或新路線任一邊）失敗先 offer 候選。
    if (typeof tryOfferLocationCandidates === "function" && await tryOfferLocationCandidates(event, {
      query: failedCandidate, side: failedSide,
      otherLocation: failedSide === "pickup"
        ? destinationCandidate : pickupCandidate,
      otherVerified: error.otherVerified ||
        (failedSide === "destination" ? pending.verified : null),
      error,
      resume: { type: "route", clearMapsPending: true,
        parsed: { pickup: pickupCandidate, destination: destinationCandidate,
          passengers: parsedText.passengers || pending.seed?.passengers || null,
          rideTime: parsedText.rideTime || pending.seed?.rideTime || "",
          rideDetails: pending.seed?.rideDetails || "",
          verifiedLocations: failedSide === "destination"
            ? { pickup: pending.verified } : {} },
        isFareQuoteRequest: isFareQuoteInlineRequest(incomingText) ||
          hasFareQuoteIntentToday(event),
        incomingText }
    })) return;
    const diagnostics = { ...(error.diagnostics || {}), side: failedSide };
    locationDiagnosticsByEvent.set(event, diagnostics);
    // v5.11.3：補下車地點連續驗證失敗第 2 次起轉真人，不無限迴圈。
    const failures = typeof noteLocationValidationFailure === "function"
      ? noteLocationValidationFailure(event) : 1;
    if (failures >= 2) {
      if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
      if (typeof clearPendingMapsPickup === "function") clearPendingMapsPickup(event);
      try {
        if (typeof startHumanHandoff === "function" &&
            typeof getLineSourceKey === "function") {
          await startHumanHandoff(getLineSourceKey(event),
            "location-validation-unresolved");
        }
      } catch (handoffError) {
        console.error("Location validation human handoff failed:", handoffError);
      }
      return reply(event.replyToken,
        pendingRoute
          ? `無法確認${failedLabel}，已轉真人客服，不用再重傳。`
          : `上車「${pending.label}」已收到，無法確認下車地點，已轉真人客服，不用再重傳。`,
        { event, meta: { diagnostics: { ...diagnostics,
          reason: "location_validation_escalated", failures } } });
    }
    return reply(
      event.replyToken,
      pendingRoute
        ? `我無法確認${failedLabel}「${failedCandidate}」。\n請提供更完整的${failedLabel}（鄉鎮市區＋完整名稱或地址）。`
        : `上車地點「${pending.label}」已收到，但我無法確認下車地點「${destinationCandidate}」。\n請提供更完整的下車地點（鄉鎮市區＋完整名稱或地址）。`,
      { event, meta: { diagnostics } }
    );
  }
  if (typeof resetLocationValidationFailures === "function") resetLocationValidationFailures(event);
  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
  const customer = await upsertCustomerByLineId(typeof fleetCustomerLineId === "function"
        ? fleetCustomerLineId((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), event.source?.userId)
        : event.source?.userId || null);
  if (customer?.customer_type === "blacklist") {
    clearPendingMapsPickup(event);
    return reply(event.replyToken, "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
  }
  const parsed = {
    pickup: pickupCandidate,
    destination: destinationVerified.query,
    passengers: parsedText.passengers || pending.seed?.passengers || null,
    rideTime: parsedText.rideTime || pending.seed?.rideTime || "",
    rideDetails: [pending.seed?.rideDetails,
      // v5.11.77：新路線不用舊 pending 時不宣稱上車點來自連結；
      // 指示詞補邊時依實際補的那邊註記來源。
      pendingRoute?.explicitRoute ? ""
      : pending.source === "address" || pending.source === "single-pickup" ? ""
      : pending.source === "reservation-single-location" ? "預約地點由客人補齊確認"
      : pendingRoute?.destinationIsPending
        ? (pending.source === "line-location"
          ? "下車地點由 LINE 定位提供" : "下車地點由 Google Maps 連結提供")
      : pending.source === "line-location" ? "上車地點由 LINE 定位提供"
      : "上車地點由 Google Maps 連結提供"].filter(Boolean).join("\n"),
    verifiedLocations: { pickup: pickupVerified, destination: destinationVerified }
  };
  if ((pending.source === "address" || pending.source === "single-pickup") &&
      !isFareQuoteInlineRequest(incomingText) &&
      !hasFareQuoteIntentToday(event)) {
    // 只給上車地址建表單逐步補齊：下車已收到，依序問時間、人數車型。
    pending.parsed = parsed;
    const hasTime = Boolean(parsed.rideTime || pending.seed?.immediate || getPendingRideTime(event));
    const vehicleSignal = parseVehicleRequirement(incomingText);
    if (vehicleSignal) rememberPendingVehicleRequirement(event, vehicleSignal);
    if (!hasTime) {
      pending.step = "time";
      return reply(event.replyToken,
        `下車地點收到：${parsed.destination}\n請問立即出發，還是要預約？\n立即請回「立即」，預約請回時間（例：明天早上4:30）。`);
    }
    const rememberedVehicle = typeof getPendingVehicleRequirement === "function"
      ? getPendingVehicleRequirement(event) : null;
    if (!vehicleSignal && !rememberedVehicle && !parsed.passengers) {
      pending.step = "passengers";
      return reply(event.replyToken,
        `下車地點收到：${parsed.destination}\n請問幾個人搭車？需要七人座或休旅車嗎？（例：2人一般車、6人七人座）`);
    }
  }
  clearPendingMapsPickup(event);
  const timedParsed = attachRideTime(event, parsed, incomingText);
  if (isFareQuoteInlineRequest(incomingText) || hasFareQuoteIntentToday(event)) {
    rememberFareQuoteIntent(event);
    return createLineRideOrder(event, timedParsed, true, settings);
  }
  const vehicleParsed = attachVehicleRequirement(event, timedParsed, incomingText);
  const estimate = await estimateRideFare(vehicleParsed, settings);
  const confirmedParsed = estimate ? { ...vehicleParsed, ...estimate } : vehicleParsed;
  rememberPendingRideConfirmation(event, confirmedParsed);
  if (confirmedParsed.rideTimeError) {
    return reply(event.replyToken,
      `⚠️ ${confirmedParsed.rideTimeError}\n` +
      `${formatCustomerRideSummary(confirmedParsed)}\n` +
      "請重新提供預約時間（例：明天早上4:30），或輸入\"1\"立即叫車、\"2\"取消。");
  }
  return reply(
    event.replyToken,
    "偵測到叫車地址：\n" +
      `${formatCustomerRideSummary(confirmedParsed)}\n` +
      "是否要叫車？\n" +
      "要叫車請輸入\"1\"\n" +
      "不要叫車請輸入\"2\"",
    confirmedParsed.estimateDiagnostics
      ? { event, meta: { diagnostics: confirmedParsed.estimateDiagnostics } }
      : { event }
  );
}

function hasFareQuoteIntentToday(event) {
  const key = getDailyFareQuoteIntentKey(event);
  return key ? dailyFareQuoteIntents.has(key) : false;
}

async function getVerifiedRideInput(parsed, event) {
  try {
    const verified = await validateRideLocations(parsed, process.env.GOOGLE_MAPS_API_KEY);
    // v5.11.3：驗證成功即重置連續失敗計數，避免舊失敗累積誤轉真人。
    if (event && typeof resetFareQuoteFailures === "function") {
      resetFareQuoteFailures(event);
    }
    if (event && typeof resetLocationValidationFailures === "function") {
      resetLocationValidationFailures(event);
    }
    return verified;
  } catch (error) {
    if (event && error.diagnostics) locationDiagnosticsByEvent.set(event, error.diagnostics);
    if (event && typeof locationErrorByEvent !== "undefined") locationErrorByEvent.set(event, error);
    if (event && error.confirmationMessage) await replyLocationClarificationOnce(event, error.confirmationMessage);
    console.log("Ignored unverified ride locations:", error.code || "VALIDATION_FAILED",
      error.diagnostics ? JSON.stringify(error.diagnostics) : "");
    return null;
  }
}

function rememberPendingRideConfirmation(event, parsed) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  cleanupPendingRideConfirmations();
  pendingRideConfirmations.set(key, {
    parsed: { ...parsed },
    createdAt: Date.now()
  });
}

async function replyLocationClarificationOnce(event, message) {
  const pending = getPendingRideFormReply(event);
  if (!pending?.allowLocationNotice || pending.locationNoticeSent) return;
  pending.locationNoticeSent = true;
  return reply(event.replyToken, message);
}

function rememberPendingRideFormReply(event, allowLocationNotice = false) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  // v5.11.3：新表單流程開始，驗證失敗計數重新起算，避免先前無關
  // 訊息的失敗累積造成第一次表單失敗就誤轉真人。
  if (typeof resetLocationValidationFailures === "function") {
    resetLocationValidationFailures(event);
  }
  cleanupPendingRideFormReplies();
  pendingRideFormReplies.set(key, { createdAt: Date.now(), allowLocationNotice, locationNoticeSent: false });
}

function getPendingRideFormReply(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  cleanupPendingRideFormReplies();
  const pending = pendingRideFormReplies.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingRideFormReplies.delete(key);
    return null;
  }
  return pending;
}

function clearPendingRideFormReply(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingRideFormReplies.delete(key);
}

// 清除「等客人補地點」的 pending form 狀態（叫車表單、Maps 上車點、
// 試算車資意圖），不動待確認叫車（pending confirmation 依既有
// escalate 邏輯保留並提示回 1/2）。真人客服關鍵字與圖文選單
// ignored_keywords 出現時使用，避免後續訊息被 pending 狀態吃掉。
function clearPendingRideFormState(event) {
  if (typeof clearPendingRideFormReply === "function") clearPendingRideFormReply(event);
  if (typeof clearPendingMapsPickup === "function") clearPendingMapsPickup(event);
  if (typeof clearPendingLocationCandidates === "function") clearPendingLocationCandidates(event);
  if (typeof clearFareQuoteIntent === "function") clearFareQuoteIntent(event);
}

function getPendingRideConfirmation(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  cleanupPendingRideConfirmations();
  const pending = pendingRideConfirmations.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingRideConfirmations.delete(key);
    if (typeof pendingRideConfirmationExpiries !== "undefined") {
      pendingRideConfirmationExpiries.set(key, Date.now());
    }
    return null;
  }
  return pending;
}

function clearPendingRideConfirmation(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingRideConfirmations.delete(key);
}

function rememberRecentRideDispatch(event, order) {
  const key = getRideConfirmationKey(event);
  if (!key || !order?.id) return;
  cleanupRecentRideDispatches();
  recentRideDispatches.set(key, {
    orderId: order.id,
    fleet: typeof orderFleet === "function" ? orderFleet(order) : (order.fleet || "otz"),
    createdAt: Date.now()
  });
}

function getRecentRideDispatch(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  cleanupRecentRideDispatches();
  const recent = recentRideDispatches.get(key);
  if (!recent) return null;
  if (Date.now() - recent.createdAt > RECENT_RIDE_DISPATCH_TTL_MS) {
    recentRideDispatches.delete(key);
    return null;
  }
  return recent;
}

// v5.11.45：訂單取消後解除 5 分鐘防重複，客人取消後馬上改
// 預約/重叫不可被已取消的舊單擋下（2026-12-25 檢討實例）。
function clearRecentRideDispatch(event, orderId) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  const recent = recentRideDispatches.get(key);
  if (recent && Number(recent.orderId) === Number(orderId)) {
    recentRideDispatches.delete(key);
  }
}

function cleanupRecentRideDispatches() {
  const now = Date.now();
  for (const [key, recent] of recentRideDispatches.entries()) {
    if (now - recent.createdAt > RECENT_RIDE_DISPATCH_TTL_MS) {
      recentRideDispatches.delete(key);
    }
  }
}

function cleanupPendingRideConfirmations() {
  const now = Date.now();
  for (const [key, pending] of pendingRideConfirmations.entries()) {
    if (now - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
      pendingRideConfirmations.delete(key);
      if (typeof pendingRideConfirmationExpiries !== "undefined") {
        pendingRideConfirmationExpiries.set(key, now);
      }
    }
  }
  if (typeof pendingRideConfirmationExpiries !== "undefined") {
    for (const [key, expiredAt] of pendingRideConfirmationExpiries.entries()) {
      if (now - expiredAt > 30 * 60 * 1000) pendingRideConfirmationExpiries.delete(key);
    }
  }
}

function cleanupPendingRideFormReplies() {
  const now = Date.now();
  for (const [key, pending] of pendingRideFormReplies.entries()) {
    if (now - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
      pendingRideFormReplies.delete(key);
    }
  }
}

function scheduleDispatchSearchNotice(order) {
  if (!order?.id || !order.customer_line_id) return;
  // D7：Intake 單不排尋車提示（客人不在此對話，提示由代叫群組人工跟進）。
  if (/^百回\+30(?:\r?\n|$)/u.test(String(order.ride_details || ""))) return;
  // D7：預約單排到上車前 30 分鐘內才啟動尋車提示（提早建單不催問，
  // 也不像舊版直接不排）；進入窗口後仍等 10 分鐘無接單才提示。
  const scheduledMs = Date.parse(order.scheduled_at || "");
  let delayMs = DISPATCH_SEARCH_NOTICE_MS;
  if (order.is_reservation && Number.isFinite(scheduledMs)) {
    const windowStartMs = scheduledMs - 30 * 60 * 1000;
    delayMs = Math.max(DISPATCH_SEARCH_NOTICE_MS, windowStartMs - Date.now());
    // 上車時間在 10 分鐘內：提示不得晚於上車時間才跳（至少留 60 秒反應）。
    const untilPickupMs = scheduledMs - Date.now();
    if (untilPickupMs > 0 && delayMs > untilPickupMs) {
      delayMs = Math.max(60 * 1000, untilPickupMs - 60 * 1000);
    }
  }
  clearDispatchSearchPromptForOrder(order.id);

  const timer = setTimeout(async () => {
    dispatchSearchTimers.delete(order.id);
    try {
      const latestOrder = await getOrder(order.id);
      if (latestOrder.status !== "pending" || latestOrder.completed_at || latestOrder.cancelled_at) {
        return;
      }
      rememberPendingDispatchSearchPrompt(latestOrder);
      await notifyCustomer(latestOrder, "dispatch_search_delay");
    } catch (error) {
      logLinePushError("Dispatch search delay customer notification failed", error);
    }
  }, delayMs);

  dispatchSearchTimers.set(order.id, timer);
}

function rememberPendingDispatchSearchPrompt(order) {
  const key = getLineCustomerKey(order.customer_line_id,
    typeof orderFleet === "function" ? orderFleet(order) : order.fleet);
  if (!key || !order?.id) return;
  cleanupPendingDispatchSearchPrompts();
  pendingDispatchSearchPrompts.set(key, {
    orderId: order.id,
    createdAt: Date.now()
  });
}

function getPendingDispatchSearchPrompt(event) {
  const key = getLineCustomerKey(event?.source?.userId, (typeof currentFleet === "function" ? currentFleet : () => "otz")(event));
  if (!key) return null;
  cleanupPendingDispatchSearchPrompts();
  const pending = pendingDispatchSearchPrompts.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > DISPATCH_SEARCH_PROMPT_TTL_MS) {
    pendingDispatchSearchPrompts.delete(key);
    return null;
  }
  return pending;
}

function clearPendingDispatchSearchPrompt(event) {
  const key = getLineCustomerKey(event?.source?.userId, (typeof currentFleet === "function" ? currentFleet : () => "otz")(event));
  if (key) pendingDispatchSearchPrompts.delete(key);
}

function clearDispatchSearchPromptForOrder(orderId) {
  if (!orderId) return;
  const timer = dispatchSearchTimers.get(orderId);
  if (timer) clearTimeout(timer);
  dispatchSearchTimers.delete(orderId);
  for (const [key, pending] of pendingDispatchSearchPrompts.entries()) {
    if (pending.orderId === orderId) pendingDispatchSearchPrompts.delete(key);
  }
}

function cleanupPendingDispatchSearchPrompts() {
  const now = Date.now();
  for (const [key, pending] of pendingDispatchSearchPrompts.entries()) {
    if (now - pending.createdAt > DISPATCH_SEARCH_PROMPT_TTL_MS) {
      pendingDispatchSearchPrompts.delete(key);
    }
  }
}

function getLineCustomerKey(userId, fleet = "otz") {
  // customer_line_id 可能帶車隊前綴（ntr:Uxxx），事件 userId 為原始值；
  // 先剝前綴再組 key，否則 NTR/SYD 尋車提示回 1/2 對不上 key。
  const value = String(userId || "").trim().replace(/^(?:otz|ntr|syd)[:：]/iu, "");
  if (!value) return "";
  const base = `user:${value}`;
  return typeof fleetScopedKey === "function" ? fleetScopedKey(fleet, base) : base;
}

async function continueDispatchSearch(event, pending) {
  clearPendingDispatchSearchPrompt(event);
  try {
    const order = await getOrder(pending.orderId);
    if (order.status !== "pending" || order.completed_at || order.cancelled_at) {
      clearDispatchSearchPromptForOrder(order.id);
      return reply(event.replyToken, `訂單 ${orderNo(order)} 已處理。`);
    }
    scheduleDispatchSearchNotice(order);
    return reply(event.replyToken, "已收到，會繼續為您尋車。");
  } catch (error) {
    console.error("Continue dispatch search failed:", error);
    return reply(event.replyToken, "目前無法更新尋車狀態，請稍後再試。");
  }
}

async function cancelDispatchSearch(event, pending) {
  clearPendingDispatchSearchPrompt(event);
  try {
    const order = await getOrder(pending.orderId);
    clearDispatchSearchPromptForOrder(order.id);
    if (order.status === "completed" || order.completed_at) {
      return reply(event.replyToken, `訂單 ${orderNo(order)} 已完成。`);
    }
    if (order.status === "cancelled" || order.cancelled_at) {
      return reply(event.replyToken, `訂單 ${orderNo(order)} 已取消。`);
    }
    // 條件更新：查單後若已被接單完成，不得把 completed 覆寫成 cancelled。
    const cancelledOrder = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(order.id, "pending", {
          status: "cancelled", cancelled_at: new Date().toISOString() })
      : await updateOrder(order.id, {
          status: "cancelled", cancelled_at: new Date().toISOString() });
    if (!cancelledOrder) {
      return reply(event.replyToken, `訂單 ${orderNo(order)} 已處理。`);
    }
    if (typeof clearRecentRideDispatch === "function") clearRecentRideDispatch(event, order.id);
    await createAuditLog({
      actor_type: "customer",
      action: "order.cancel_dispatch_search",
      entity_type: "order",
      entity_id: String(order.id),
      details: { source: event.source }
    });
    // D7：回 2 取消須通知派單群，避免司機繼續前往。
    let notifyFailed = false;
    if (typeof pushDispatchLineMessages === "function" &&
        typeof getDispatchGroupIds === "function") {
      try {
        await pushDispatchLineMessages((typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(order, getDispatchGroupIds()),
          `訂單：${orderNo(order)}\n此單已取消，請勿前往。\n上車地點：${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(order.pickup) : order.pickup}`);
      } catch (error) {
        notifyFailed = true;
        if (typeof logLinePushError === "function") {
          logLinePushError("Cancel dispatch search notification failed", error);
        }
      }
    }
    return reply(event.replyToken, `已取消訂單 ${orderNo(order)}。` +
      (notifyFailed ? "\n派單群組通知未確認送達，客服會再人工確認。" : ""));
  } catch (error) {
    console.error("Cancel dispatch search failed:", error);
    return reply(event.replyToken, "目前無法取消訂單，請稍後再試。");
  }
}

function getRideConfirmationKey(event) {
  const sourceKey = getLineSourceKey(event);
  const userId = event?.source?.userId || "";
  return sourceKey ? `${sourceKey}:${userId}` : "";
}

function getDailyFareQuoteIntentKey(event) {
  const sourceKey = getLineSourceKey(event);
  return sourceKey ? `${getTaipeiDateKey()}:${sourceKey}` : "";
}

function getTaipeiDateKey() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
}

async function handlePostback(event) {
  try {
    const params = new URLSearchParams(event.postback?.data || "");
    const action = params.get("action");
    const idText = String(params.get("id") || "").trim();
    const id = /^\d{1,15}$/u.test(idText) ? Number(idText) : NaN;
    if (["edit_time","edit_pickup","edit_dropoff","edit_note"].includes(action)) {
      const editOrder = Number.isInteger(id) && id > 0 ? await getOrder(id).catch(() => null) : null;
      if (!editOrder || !isOrderOwnedByEvent(editOrder, event)) {
        return reply(event.replyToken, "這筆訂單已處理。");
      }
      const label = { edit_time: "新的預約日期時間", edit_pickup: "新的上車地點",
        edit_dropoff: "新的下車地點", edit_note: "新的備註" }[action];
      await startHumanHandoff(getLineSourceKey(event), `order-${action}`).catch(() => {});
      createAuditLog({ actor_type: "customer", action: `order.${action}`,
        entity_type: "order", entity_id: String(id), details: { source: event.source } }).catch(() => {});
      return reply(event.replyToken,
        `好的，訂單 ${orderNo(editOrder)} 要修改。\n請直接傳${label}給我，客服會協助您修改喔 🧸`);
    }
    if (!["confirm", "cancel"].includes(action)) {
      return reply(event.replyToken,
        "這個操作已失效，請重新提供上下車地點試算車資，或聯絡客服協助。");
    }
    if (!Number.isInteger(id) || id <= 0) {
      return reply(event.replyToken, "訂單資料異常，請重新試算或聯絡客服。");
    }
    const order = await getOrder(id);

    // B1：歸屬檢查（customer_line_id 原始/車隊前綴格式皆可），
    // 非本人訂單一律回「這筆訂單已處理」，不洩漏訂單狀態。
    const owned = typeof isOrderOwnedByEvent === "function"
      ? isOrderOwnedByEvent(order, event) : true;
    if (!owned || order.status !== "awaiting_customer") {
      if (typeof createAuditLog === "function") {
        createAuditLog({
          actor_type: "customer",
          action: `order.${action}_rejected`,
          entity_type: "order",
          entity_id: String(id),
          details: { reason: owned ? "status_not_awaiting" : "not_owner",
            status: order.status, source: event.source }
        }).catch(error => console.error("Postback reject audit failed:", error));
      }
      return reply(event.replyToken, "這筆訂單已處理。");
    }

    if (action === "cancel") {
      // B1：報價卡取消僅 awaiting_customer（上方已檢查）+歸屬+audit。
      clearPendingQuoteOrder(event);
      clearDispatchSearchPromptForOrder(id);
      const cancelledOrder = typeof updateOrderIfStatus === "function"
        ? await updateOrderIfStatus(id, "awaiting_customer", {
            status: "cancelled", cancelled_at: new Date().toISOString() })
        : await updateOrder(id, {
            status: "cancelled", cancelled_at: new Date().toISOString() });
      if (!cancelledOrder) return reply(event.replyToken, "這筆訂單已處理。");
      if (typeof clearRecentRideDispatch === "function") clearRecentRideDispatch(event, id);
      if (typeof createAuditLog === "function") {
        await createAuditLog({
          actor_type: "customer",
          action: "order.cancel_quote",
          entity_type: "order",
          entity_id: String(id),
          details: { source: event.source }
        }).catch(error => console.error("Order cancel audit failed:", error));
      }
      return reply(event.replyToken, `已取消訂單 ${orderNo(order)}。`);
    }

    // action === "confirm"
    // B5：黑名單客人不得確認叫車（下沉檢查，報價後被列黑名單也擋）。
    if (typeof isBlacklistedLineCustomer === "function" &&
        await isBlacklistedLineCustomer(event)) {
      return reply(event.replyToken, typeof BLACKLIST_REPLY !== "undefined"
        ? BLACKLIST_REPLY : "此帳號目前無法使用自動叫車，請聯絡 OTZ 車隊客服。");
    }
    // D8：5 分鐘防護與建單共用（同一筆單不算重複）。
    if (typeof getRecentRideDispatch === "function") {
      const recentDispatch = getRecentRideDispatch(event);
      if (recentDispatch && Number(recentDispatch.orderId) !== id) {
        return reply(event.replyToken,
          `5 分鐘內已建立派單：${orderNo(recentDispatch.orderId, recentDispatch.fleet)}，不重複建立。`);
      }
    }

    clearPendingQuoteOrder(event);
    // 原子確認：連點/重送只有第一筆能把 awaiting_customer 改成 pending，
    // 其餘回已處理，不重複派單。
    const updatedOrder = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(id, "awaiting_customer", { status: "pending" })
      : await updateOrder(id, { status: "pending" });
    if (!updatedOrder) return reply(event.replyToken, "這筆訂單已處理。");
    // D8：確認建單成功即記錄（派單推送失敗也算，不重複確認建單）。
    if (typeof rememberRecentRideDispatch === "function") {
      rememberRecentRideDispatch(event, updatedOrder);
    }
    createAuditLog({
      actor_type: "customer",
      action: "order.confirm",
      entity_type: "order",
      entity_id: String(id),
      details: { status: "pending" }
    }).catch(error => {
      console.error("Order confirm audit log failed:", error);
    });
    let dispatchError = null;
    const dispatched = await pushOrderToDispatchGroup(updatedOrder).catch(error => {
      dispatchError = error;
      logLinePushError("Confirmed order dispatch group push failed", error);
      return false;
    });
    const partialDispatch = !dispatched && Array.isArray(dispatchError?.results) &&
      dispatchError.results.length > 0;
    if (partialDispatch && typeof scheduleDispatchSearchNotice === "function") {
      scheduleDispatchSearchNotice(updatedOrder);
    }

    if (!dispatched) {
      // D4：派單推送失敗明確告知，不假裝已進入派單系統。
      return reply(event.replyToken,
        `⚠️ 叫車已確認，訂單：${orderNo(updatedOrder)}\n` +
        `${formatCustomerRideSummary({ pickup: updatedOrder.pickup, destination: updatedOrder.destination, estimatedFare: null, scheduledAt: updatedOrder.scheduled_at, isReservation: updatedOrder.is_reservation, rideDetails: updatedOrder.ride_details })}\n` +
        `但派單群組通知${partialDispatch ? "部分" : ""}失敗，客服會人工確認派單，請稍等；如需取消請直接告知。`);
    }

    return (typeof replyMessages === "function" && typeof dispatchFlex === "function" ? replyMessages(event.replyToken, [dispatchFlex(updatedOrder),
      { type: "text", text:
      `✅ 叫車已確認\n訂單：${orderNo(updatedOrder)}\n` +
        `${formatCustomerRideSummary({ pickup: updatedOrder.pickup, destination: updatedOrder.destination, estimatedFare: null, scheduledAt: updatedOrder.scheduled_at, isReservation: updatedOrder.is_reservation, rideDetails: updatedOrder.ride_details })}\n` +
        (updatedOrder.is_reservation
          ? "預約不保證有車，接單通知；不用車請告知取消。"
          : `已進入派單系統\n${getRideSearchNotice()}`) }]) : reply(event.replyToken, `✅ 叫車已確認\n訂單：${orderNo(updatedOrder)}`));
  } catch (error) {
    console.error("Postback handling failed:", error);
    return reply(event.replyToken, "叫車確認失敗，請重新試算或聯絡客服。");
  }
}

async function cancelIntakeRide(event, command) {
  if (command.invalid || (!command.orderId && !event.message?.quotedMessageId)) {
    return reply(event.replyToken, "請引用原叫車訊息並標記 OTZ 輸入取消，或提供單號：取消 01-XXXXX。");
  }
  try {
    const match = await findIntakeCancellation(event.source.groupId, command.orderId, event.message.quotedMessageId);
    if (!match) return reply(event.replyToken, "找不到此群組對應的訂單，請提供正確單號；不會建立新單。");
    if (!match.groupIds.length) return reply(event.replyToken, "此舊單未保存派單群組，請人工確認取消，避免通知錯群。");
    const cancelled = await cancelIntakeBeforeArrival(match.orderId);
    if (!cancelled) return reply(event.replyToken, "此單已取消、已抵達或狀態不允許取消；已抵達行程請人工聯絡處理。");
    const { order, driverSource } = cancelled;
    clearDispatchSearchPromptForOrder(order.id);
    const number = `01-${String(order.id).padStart(5, "0")}`;
    try {
      const groupIds = (typeof isTestDispatchOrder === "function" ? isTestDispatchOrder(order) : Boolean(order?.is_test || order?.ride_details === "測試單"))
        ? [(typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")]
        : [...new Set([...match.groupIds,
          ...(driverSource?.type === "group" && driverSource.groupId ? [driverSource.groupId] : [])])];
      await pushDispatchLineMessages(groupIds, `訂單：${number}\n此單已取消，請勿前往。\n上車地點：${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(order.pickup) : order.pickup}`, {
        mentionUserId: driverSource?.userId,
        mentionGroupId: driverSource?.groupId
      });
    } catch (error) {
      logLinePushError("Intake cancellation dispatch notification failed", error);
      await createAuditLog({ actor_type: "line", action: "order.intake_cancel_notify_failed", entity_type: "order",
        entity_id: String(order.id), details: { source: event.source, groupIds: match.groupIds } });
      return reply(event.replyToken, `訂單 ${number} 已取消，但部分派單群組通知失敗，請人工確認。`);
    }
    await createAuditLog({ actor_type: "line", action: "order.intake_cancel", entity_type: "order",
      entity_id: String(order.id), details: { source: event.source, groupIds: match.groupIds } });
    return reply(event.replyToken, `訂單 ${number} 已取消，已通知派單群組。`);
  } catch (error) {
    console.error("Intake cancellation failed:", error);
    return reply(event.replyToken, "取消處理失敗，請聯絡後台確認；不會建立新單。");
  }
}

async function handleDispatchBotTagged(event, incomingText) {
  // D6：接單/抵達回報僅限派單群組與 Intake 群組，其他群組/私訊不受理。
  // v5.7.5：LINE 群組與 App 同為三車隊共用司機池，跨車隊不擋單。
  const dispatchGroupIds = typeof getDispatchGroupIds === "function"
    ? [...getDispatchGroupIds(), (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")]
    : ["C72bb1066c19a12f1655218370fb7f30a", (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")];
  const inDispatchGroup = event.source?.type === "group" &&
    dispatchGroupIds.includes(event.source.groupId);
  const inIntakeGroup = typeof isIntakeGroup === "function" && isIntakeGroup(event);
  if (!inDispatchGroup && !inIntakeGroup) {
    return reply(event.replyToken, "接單回報請在派單群組標記機器人處理。");
  }
  incomingText = normalizeMainBotMention(event, incomingText);
  const quotedGroup = event.source?.groupId === "C72bb1066c19a12f1655218370fb7f30a";
  // 引用綁單適用所有派單群（deliveries 皆有紀錄），不限專用群；
  // Intake 群引用的是客人原訊息而非派單訊息，不在此綁單。
  const quotedDispatch = inDispatchGroup && Boolean(event.message?.quotedMessageId);
  if (isOnlyDispatchBotMention(incomingText) && !quotedDispatch) {
    const nickname = await getLineNickname(event);
    return replyMentionUser(
      event.replyToken,
      event.source?.userId || "",
      nickname || "回覆者",
      "連同單訊一起標記"
    );
  }

  const completion = parseDispatchCompletionText(incomingText);
  if (completion.ambiguousOrderIds) {
    return reply(event.replyToken, "訊息中有兩個不同訂單編號，請確認後只留正確單號重新標記。");
  }
  if (quotedDispatch) {
    try {
      const quotedOrderId = await findDispatchQuotedOrder(event.source.groupId, event.message.quotedMessageId);
      if (quotedOrderId && completion.orderId && quotedOrderId !== completion.orderId) {
        return reply(event.replyToken, "引用訊息與輸入的單號不同，請確認後重新標記。");
      }
      if (quotedOrderId) completion.orderId = quotedOrderId;
    } catch (error) {
      console.error("Quoted dispatch lookup failed:", error.message);
      return reply(event.replyToken, "目前無法確認引用的派單，請稍後再試。");
    }
  }
  if (!completion.orderId) {
    return reply(event.replyToken, inIntakeGroup
      ? "接單資料已收到，但缺少訂單編號，請補上單號（例：01-00123）再標記一次；不會建立新單。"
      : "請在標記訊息中包含訂單編號，例如 SYD-000123。");
  }
  try {
    const order = await getOrder(completion.orderId);
    if (order.status === "cancelled" || order.cancelled_at) {
      return reply(event.replyToken, "此訂單已取消，不接受車訊或抵達回報。");
    }
    const displayOrderNo = formatIntakeDispatch(order) ? `01-${String(order.id).padStart(5, "0")}` : orderNo(order);
    if (order.status === "completed" || order.completed_at) {
      if (isDispatchArrivalText(incomingText)) {
        return await handleDispatchArrival(event, order, displayOrderNo);
      }
      return reply(event.replyToken, `此訂單已記錄完成 ${displayOrderNo}，不接受第二位回覆。`);
    }
    if (order.status !== "pending") {
      // D6：結案限 pending；awaiting_customer（報價未確認）不可接單結案。
      return reply(event.replyToken, order.status === "awaiting_customer"
        ? "此訂單尚未確認叫車（報價待確認），不可接單。"
        : "此訂單狀態不允許接單結案，請確認訂單狀態。");
    }
    if (!completion.fourDigits || !completion.color || !completion.twoDigits) {
      return reply(event.replyToken, "資料不完整，請提供四位數字、顏色、一至兩位數字（1–60 分鐘）或準時。");
    }

    clearDispatchSearchPromptForOrder(order.id);
    const updated = await completeDispatchOrder(order.id);
    if (!updated) return reply(event.replyToken, "此訂單狀態已變更，請確認是否已取消或已由其他人回報。");
    // v5.6.6：LINE 群組接走即時同步司機 App，該單立刻不可再接/消失。
    if (typeof broadcastOrderTaken === "function") broadcastOrderTaken(updated, "line_group");
    await (typeof recordGuestClaim === "function" ? recordGuestClaim(updated, {
      source: "line_group",
      plate: completion.fourDigits,
      color: completion.color,
      eta_minutes: completion.twoDigits === "準時" ? "準時" : Number(completion.twoDigits)
    }) : null);
    await createAuditLog({
      actor_type: "line",
      action: "order.dispatch_tag_complete",
      entity_type: "order",
      entity_id: String(order.id),
      details: {
        source: event.source,
        raw_text: incomingText,
        four_digits: completion.fourDigits,
        plate: completion.fourDigits,
        color: completion.color,
        two_digits: completion.twoDigits,
        eta_minutes: completion.twoDigits
      }
    });
    let notificationFailed = false;
    await notifyCustomer(updated, "complete", {
      dispatchCompletion: completion, requireDelivery: quotedGroup
    }).catch(error => {
      notificationFailed = true;
      logLinePushError("Dispatch tag complete customer notification failed", error);
    });
    const nickname = await getLineNickname(event);
    if (quotedGroup) {
      await createAuditLog({ actor_type: "line", action: "order.dispatch_customer_notification", entity_type: "order",
        entity_id: String(order.id), details: { source: event.source, notification_status: notificationFailed ? "failed_or_unknown" : "sent" } });
      return replyMentionUser(event.replyToken, event.source?.userId || "", nickname || "回覆者",
        notificationFailed ? "車訊已記錄，客人通知未確認送達，請後台確認。" : "已通知");
    }
    return replyMentionUser(
      event.replyToken,
      event.source?.userId || "",
      nickname || "回覆者",
      `"出發"已紀錄完成 ${displayOrderNo}\n` +
        `車牌/顏色/抵達時間：${completion.fourDigits}/${completion.color}/${completion.twoDigits}\n` +
        "加入回金群回報：https://lin.ee/OO0qPnJ"
    );
  } catch (error) {
    console.error("Dispatch bot tag completion failed:", error);
    return reply(event.replyToken, "紀錄完成失敗，請確認訂單編號是否正確。");
  }
}

function isDispatchArrivalText(text) {
  return String(text || "").normalize("NFKC")
    .replace(/@(?:派單機器人(?:\s*[AＡ]?\s*[1-4])?|OTZ|[AＡ]\s*[1-4])/giu, "")
    .split(/[\r\n]+/u).some(line => {
      // 接受「抵達」「已抵達了」「OTZ-000123 抵達」「1234/白/12 抵達」；
      // 否定句（尚未/還沒/未抵達）與地名含抵達不算抵達回報。
      const cleaned = line
        .replace(/(?:(?:OTZ|SYD|NTR)[ \t]*-?[ \t]*|01-)0*\d+/giu, " ")
        .replace(/訂單[：: \t#]*0*\d+/gu, " ")
        .replace(/\d{4}\s*\/\s*\S+\s*\/\s*(?:準時|\d{1,2})/gu, " ")
        .trim();
      return /^(?:已|已經)?抵達(?:了|囉|現場)?[。.!！]?$/u.test(cleaned);
    });
}

async function handleDispatchArrival(event, order, displayOrderNo) {
  // 客人網頁單無 LINE 客人：抵達寫入附加狀態供查單頁顯示，不推 LINE。
  if (typeof isGuestOrder === "function" && isGuestOrder(order) &&
      !order.customer_line_id) {
    const nowIso = new Date().toISOString();
    await withV570State(async state => {
      const extras = orderExtrasEntry(state, order.id);
      if (!extras.arrived_at) extras.arrived_at = nowIso;
      extras.updated_at = nowIso;
    });
    const nickname = await getLineNickname(event);
    return replyMentionUser(event.replyToken, event.source?.userId || "",
      nickname || "回覆者", `抵達已紀錄，客人查單頁會顯示已抵達 ${displayOrderNo}`);
  }
  let target = order.customer_line_id;
  if (formatIntakeDispatch(order)) {
    const source = await getIntakeSource(order.id);
    if (!source || !isIntakeGroup({ source })) throw new Error("Intake source group missing");
    target = source.groupId;
  }
  if (!target) throw new Error("Arrival notification recipient missing");
  const claimId = await claimDispatchArrival(order.id, event.source);
  if (!claimId) {
    return reply(event.replyToken, `訂單 ${displayOrderNo} 已有抵達回報紀錄，不重複發送；通知結果請查看後台紀錄。`);
  }
  try {
    await pushLineMessage(target, [{ type: "text",
      text: `訂單：${displayOrderNo}\n司機已抵達。` }], { event, orderId: order.id });
    await finishDispatchArrival(claimId, event.source, "sent");
  } catch (error) {
    await finishDispatchArrival(claimId, event.source, "failed_or_unknown");
    logLinePushError("Arrival notification failed", error);
    return reply(event.replyToken, `訂單 ${displayOrderNo} 抵達通知未確認送達，請後台確認。`);
  }
  const nickname = await getLineNickname(event);
  return replyMentionUser(event.replyToken, event.source?.userId || "", nickname || "回覆者",
    event.source?.groupId === "C72bb1066c19a12f1655218370fb7f30a" ? "已通知" : `抵達已紀錄完成 ${displayOrderNo}`);
}

function isDispatchBotTagged(event, text) {
  const sourceType = event?.source?.type;
  if (!["group", "room"].includes(sourceType)) return false;
  const mentionees = event?.message?.mention?.mentionees || [];
  const selfMention = mentionees.some(item => item.type === "user" &&
    (item.isSelf === true || (event.destination && item.userId === event.destination)));
  if (!selfMention) return false;
  // D6：僅派單群+Intake 群；其他群組即使帶訂單編號也不觸發接單。
  return isIntakeGroup(event) || getDispatchGroupIds().includes(event.source?.groupId) || event.source?.groupId === (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee");
}

function normalizeMainBotMention(event, text) {
  let result = String(text || "");
  const ranges = (event.message?.mention?.mentionees || []).filter(item => item.type === "user" &&
    (item.isSelf === true || (event.destination && item.userId === event.destination)) &&
    Number.isInteger(item.index) && Number.isInteger(item.length) && item.index >= 0 && item.length > 0 &&
    item.index + item.length <= result.length).sort((a, b) => b.index - a.index);
  for (const item of ranges) result = result.slice(0, item.index) + "@OTZ" + result.slice(item.index + item.length);
  return result;
}

function isOnlyDispatchBotMention(text) {
  const remaining = String(text || "")
    .replace(/@(?:派單機器人(?:\s*[AＡ]?\s*[1-4])?|OTZ|[AＡ]\s*[1-4])/giu, "")
    .replace(/[\s　,，、:：;；。.!！?？\-_—~～]+/gu, "");
  return remaining.length === 0;
}

function parseDispatchCompletionText(text) {
  const source = String(text || "").normalize("NFKC");
  // 訂單前綴與序號只能以連字號或同行空白分隔，不可跨行：
  // 否則「來源車隊：NTR\n1234/白/12」會把車牌四碼誤吞成訂單序號。
  // D5：序號放寬 7 位以上（id 超過 999999 仍可接單）。
  const orderMatch = source.match(/(?:(?:OTZ|SYD|NTR)[ \t]*-?[ \t]*|01-)0*(\d+)(?!\d)/iu) || source.match(/訂單[：: \t#]*0*(\d+)(?![\d-])/u);
  // 同一訊息出現兩個不同單號（複製錯單/手誤）視為歧義，拒絕綁單，
  // 不默默取第一個完成錯單；同號重複（訂單:NTR-000374）不算歧義。
  const mentionedOrderIds = new Set([
    ...source.matchAll(/(?:(?:OTZ|SYD|NTR)[ \t]*-?[ \t]*|01-)0*(\d+)(?!\d)/giu),
    ...source.matchAll(/訂單[：: \t#]*0*(\d+)(?![\d-])/gu)
  ].map(match => match[1].replace(/^0+(?=\d)/u, "")));
  const ambiguousOrderIds = mentionedOrderIds.size > 1;
  const colorPattern = "(黑色|白色|灰色|銀色|紅色|藍色|綠色|黃色|金色|橘色|紫色|棕色|咖啡色|粉紅色|粉色|米色|黑|白|灰|銀|紅|藍|綠|黃|金|橘|紫|棕|咖啡|粉紅|粉|米)";
  const sanitized = source
    .replace(/(?:50|60)\s*\/\s*20\s*\/\s*2/gu, " ")
    .replace(/(?:OTZ|SYD|NTR)[ \t]*-?[ \t]*0*\d+(?!\d)/giu, " ")
    .replace(/01-0*\d+(?!\d)/gu, " ")
    .replace(/訂單[：: \t#]*0*\d+/gu, " ")
    // 尾隨 @mention（@OTZ車隊、@派單機器人等）不是接單資料
    .replace(/@[^\s@\/]+/gu, " ");
  const completion = parseDispatchCompletionSegment(sanitized, colorPattern);
  const parsedOrderId = orderMatch ? Number(orderMatch[1]) : null;
  return {
    // 0/超大單號（精度遺失）不綁單，請司機補正確單號。
    orderId: Number.isSafeInteger(parsedOrderId) && parsedOrderId > 0
      ? parsedOrderId : null,
    ...(ambiguousOrderIds ? { ambiguousOrderIds: true } : {}),
    fourDigits: completion.fourDigits,
    color: completion.color,
    twoDigits: completion.twoDigits
  };
}

function parseDispatchCompletionSegment(text, colorPattern) {
  const empty = { fourDigits: "", color: "", twoDigits: "" };
  const segments = String(text || "")
    .split(/[\r\n]+/u)
    .map(segment => segment.trim())
    .filter(Boolean);
  if (!segments.length) return empty;
  // D5：分鐘限 1–60（準時除外），0/61+ 視為資料不完整不結案。
  const validMinutes = value => value === "準時" ||
    (/^\d{1,2}$/u.test(value) && Number(value) >= 1 && Number(value) <= 60);
  const slashClaimOf = segment => {
    const match = segment.match(new RegExp(`(?<!\\d)(\\d{4})\\s*\\/\\s*${colorPattern}\\s*\\/\\s*(準時|\\d{1,2})(?!\\d)`, "u")) ||
      segment.match(new RegExp(`${colorPattern}\\s*\\/\\s*(準時|\\d{1,2})\\s*\\/\\s*(\\d{4})(?!\\d)`, "u"));
    if (!match) return null;
    const fourFirst = /^\d{4}$/u.test(match[1]);
    const claim = {
      fourDigits: fourFirst ? match[1] : match[3],
      color: fourFirst ? match[2] : match[1],
      twoDigits: fourFirst ? match[3] : match[2]
    };
    return validMinutes(claim.twoDigits) ? claim : null;
  };
  const looseClaimOf = segment => {
    const colorMatch = segment.match(new RegExp(colorPattern, "u"));
    const digitMatches = [...segment.matchAll(/(?<!\d)(\d{1,4})(?!\d)/gu)].map(match => match[1]);
    const fourDigits = digitMatches.find(value => value.length === 4) || "";
    const arrivalValue = segment.includes("準時")
      ? "準時"
      : digitMatches.find(value => value.length <= 2 && validMinutes(value)) || "";
    return fourDigits && colorMatch && arrivalValue
      ? { fourDigits, color: colorMatch[1], twoDigits: arrivalValue } : null;
  };
  // D5：只接受最後一行（斜線或鬆散格式）或含斜線格式的行，不跨行拼湊
  // （派單內文的車牌/顏色/分鐘散在不同行不得組合成接單）。
  const last = segments[segments.length - 1];
  const lastClaim = slashClaimOf(last) || looseClaimOf(last);
  if (lastClaim) return lastClaim;
  for (const segment of [...segments.slice(0, -1)].reverse()) {
    const claim = slashClaimOf(segment);
    if (claim) return claim;
  }
  return empty;
}

function getRideSearchNotice() {
  return [
    "已開始尋車～請稍等",
    "請您耐心等候5~10分鐘",
    "",
    "人工找車需要時間請勿催促",
    "提供下車點能提高司機承接率",
    "配對到車輛會請司機直接出發",
    "不需要車車請主動告知取消",
    "",
    "➪如有攜帶寵物、5位以上乘客、或其他需求",
    "請提前告知避免司機到場無法承載而產生空趟"
  ].join("\n");
}

app.use(["/api/driver/orders", "/api/admin/orders"],
  express.json({ limit: "3mb" }));
app.use(express.json({ limit: "100kb" }));
// JSON body 非物件（null/陣列/字串）一律視為空物件，避免 req.body.xxx 拋錯 500。
app.use((req, _res, next) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    req.body = {};
  }
  next();
});
// JSON 解析/過大錯誤回 JSON，不洩漏 stack/HTML 錯誤頁。
app.use((error, _req, res, next) => {
  if (error?.type === "entity.parse.failed" || error instanceof SyntaxError) {
    return res.status(400).json({ error: "JSON 格式不正確" });
  }
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ error: "請求內容過大" });
  }
  return next(error);
});


// ---- v5.9.1 客人端 v1 手機網頁 API ----
// 公開端點一律限流；入口開關由後台控制（預設關閉）。
// 查單/取消只認隨機 access token（header，不進 URL），不可用流水號。
// 下單進既有派單（LINE 派單群組＋司機 App 單人遞補），來源標記客人網頁。
// 不做即時追蹤、不做線上扣款；取消費只記錄。
const guestRateLimiter = createGuestRateLimiter();
let guestConfigCache = { at: 0, value: null };

async function readGuestConfig() {
  if (guestConfigCache.value && Date.now() - guestConfigCache.at < 5000) {
    return guestConfigCache.value;
  }
  const settings = await loadSettingsKeys([GUEST_CONFIG_SETTING])
    .catch(() => cachedSettings || {});
  const value = parseGuestConfig({ ...cachedSettings, ...settings });
  guestConfigCache = { at: Date.now(), value };
  return value;
}

function guestRateLimit(req, res, scope, limit, windowMs) {
  const result = guestRateLimiter.check(
    clientIpKey(req, `guest-${scope}`), limit, windowMs);
  if (result.ok) return true;
  res.set("Retry-After", String(result.retry_after_seconds));
  res.status(429).json({
    error: "操作太頻繁，請稍後再試",
    code: "RATE_LIMITED",
    retry_after_seconds: result.retry_after_seconds
  });
  return false;
}

async function requireGuestEnabled(res) {
  const config = await readGuestConfig();
  if (config.enabled) return config;
  res.status(503).json({
    error: "客人網頁叫車尚未開放，請聯絡客服",
    code: "GUEST_WEB_DISABLED",
    contact_url: guestContactUrl(config, "otz") || null
  });
  return null;
}

async function computeGuestQuote(input) {
  const settings = await ensureFleetSettings();
  const fareSettings = fleetFareSettings(settings, input.fleet);
  // 客人頁放寬地點比對（地址/地標），LINE 客服維持嚴格驗證。
  // v5.11.21：使用目前位置時座標走 validateCoordinates 反查地址，
  // 下車仍走放寬地點驗證。
  const preVerifiedPickup = input.pickup_location
    ? await validateCoordinates(input.pickup_location.latitude,
        input.pickup_location.longitude, process.env.GOOGLE_MAPS_API_KEY,
        input.pickup && !/目前位置$/u.test(input.pickup) ? input.pickup : "")
    : null;
  const verified = await validateRideLocations(
    { pickup: preVerifiedPickup?.query || input.pickup,
      destination: input.destination,
      ...(preVerifiedPickup
        ? { verifiedLocations: { pickup: preVerifiedPickup } } : {}) },
    process.env.GOOGLE_MAPS_API_KEY, { relaxed: true });
  // v5.11.27：下車點非必填。沒下車點只驗上車點，不跑路線/預估車資；
  // 訂單下車標「尚未提供」照常派單，車資待提供下車點後試算。
  if (!input.destination) {
    const schedule = classifyRideSchedule(
      null, new Date(), input.scheduled_at || null);
    const requirement = {
      vehicleType: input.vehicle_type === "standard" ? null : input.vehicle_type,
      passengers: input.passengers
    };
    const surcharge = computeVehicleSurcharge(
      requirement, fleetSurchargeAmounts(fareSettings));
    if (input.service_type === "errand") {
      surcharge.items.push({ key: "errand", label: "跑腿費用", amount: 100 });
      surcharge.total += 100;
    }
    return {
      input: { ...input, pickup: verified.pickup, destination: "尚未提供",
        has_destination: false },
      fareSettings,
      route: { distanceKm: 0, durationMin: 0,
        originLocation: verified.verifiedLocations.pickup.location,
        destinationLocation: null },
      fare: { baseFare: 0, mileageFare: 0, timeFare: 0,
        nightSurcharge: 0, estimatedFare: null },
      toll: 0,
      requirement,
      surcharge,
      estimatedFare: null,
      schedule,
      quote: {
        fleet: input.fleet,
        fleet_brand: fleetBrand(input.fleet),
        service_type: input.service_type || "ride",
        service_label: input.service_label || "叫車",
        pickup: verified.pickup,
        destination: "尚未提供",
        has_destination: false,
        distance_km: null,
        duration_min: null,
        base_fare: null,
        mileage_fare: null,
        time_fare: null,
        toll: null,
        night_surcharge: null,
        min_fare: Number(fareSettings.min_fare) || 0,
        service_fee: input.service_type === "errand" ? 100 : 0,
        surcharge_items: surcharge.items,
        surcharge_total: surcharge.total,
        estimated_fare: null,
        is_reservation: schedule.isReservation,
        scheduled_at: schedule.scheduledAt,
        disclaimer: "車資待提供下車地點後試算；" +
          "實際應收以司機跳錶與後端結算為準。"
      }
    };
  }
  const route = await getRouteBetweenLocations(
    verified.verifiedLocations.pickup.location,
    verified.verifiedLocations.destination.location,
    process.env.GOOGLE_MAPS_API_KEY,
    fareSettings,
    {
      originAddress: verified.verifiedLocations.pickup.formattedAddress,
      destinationAddress: verified.verifiedLocations.destination.formattedAddress
    });
  const schedule = classifyRideSchedule(
    null, new Date(), input.scheduled_at || null);
  const toll = Number(fareSettings.default_toll ?? 0) || 0;
  const fare = fareSettings.donggang_night_fare_enabled !== false &&
      isDonggangTownTrip(verified.pickup, verified.destination, route) &&
      isDonggangNightFareTime(
        schedule.scheduledAt ? new Date(schedule.scheduledAt) : new Date())
    ? calculateDonggangTownFare(fareSettings)
    : calculateFare(route.distanceKm, route.durationMin, toll, fareSettings);
  const requirement = {
    vehicleType: input.vehicle_type === "standard" ? null : input.vehicle_type,
    passengers: input.passengers
  };
  const surcharge = computeVehicleSurcharge(
    requirement, fleetSurchargeAmounts(fareSettings));
  // 跑腿 +100：併入加價明細，估價/訂單金額/派單備註一致。
  if (input.service_type === "errand") {
    surcharge.items.push({ key: "errand", label: "跑腿費用", amount: 100 });
    surcharge.total += 100;
  }
  applyHolidaySurcharge(surcharge,
    schedule.scheduledAt ? new Date(schedule.scheduledAt) : new Date(),
    fareSettings);
  const estimatedFare = fare.estimatedFare + surcharge.total;
  return {
    input: { ...input, pickup: verified.pickup, destination: verified.destination },
    fareSettings,
    route,
    fare,
    toll,
    requirement,
    surcharge,
    estimatedFare,
    schedule,
    quote: {
      fleet: input.fleet,
      fleet_brand: fleetBrand(input.fleet),
      service_type: input.service_type || "ride",
      service_label: input.service_label || "叫車",
      pickup: verified.pickup,
      destination: verified.destination,
      has_destination: true,
      distance_km: Number(route.distanceKm.toFixed(2)),
      duration_min: Number(route.durationMin.toFixed(2)),
      base_fare: fare.baseFare,
      mileage_fare: fare.mileageFare,
      time_fare: fare.timeFare,
      toll,
      night_surcharge: fare.nightSurcharge,
      min_fare: Number(fareSettings.min_fare) || 0,
      service_fee: input.service_type === "errand" ? 100 : 0,
      surcharge_items: surcharge.items,
      surcharge_total: surcharge.total,
      holiday_surcharge: typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0,
      estimated_fare: estimatedFare,
      is_reservation: schedule.isReservation,
      scheduled_at: schedule.scheduledAt,
      disclaimer:
        "此為預估車資，已套用該車隊低消與車型／人數加價；" +
        "實際應收以司機跳錶與後端結算為準。"
    }
  };
}

// 客人頁錯誤訊息全中文：內部英文原因（place name mismatch 等）只進
// diagnostics/log，絕不回給客人；並指出哪一邊地點無法確認。
function guestQuoteError(res, error, input = {}) {
  if (["LOCATION_UNVERIFIED", "LOCATION_OUTSIDE_TAIWAN",
    "LOCATION_AMBIGUOUS", "LOCATION_CONFLICT", "LOCATION_CITY_REQUIRED"]
    .includes(error?.code)) {
    const side = error.side || error.diagnostics?.side;
    const sideLabel = side === "destination" ? "下車地點"
      : side === "pickup" ? "上車地點" : "地點";
    const sideValue = side === "destination" ? input.destination
      : side === "pickup" ? input.pickup : "";
    const ambiguous = /ambiguous/u.test(error.diagnostics?.reason || "");
    return res.status(400).json({
      error: `${sideLabel}${sideValue ? `「${sideValue}」` : ""}` +
        (ambiguous ? "找到多個相近地點，無法確定是哪一個。" : "無法確認。") +
        "請補上縣市與鄉鎮市區，地址請填完整路名與門牌；" +
        "店家或地標請填鄉鎮市區加完整名稱，再重新估價。",
      code: error.code,
      side: side || null
    });
  }
  if (["INVALID_RIDE_TIME", "RIDE_TIME_EXPIRED"].includes(error?.code)) {
    const message = /[\u4e00-\u9fff]/u.test(error.message || "")
      ? error.message : "預約時間不正確，請重新選擇";
    return res.status(400).json({ error: message, code: error.code });
  }
  console.error("Guest quote/order failed:", error?.message || error);
  return res.status(502).json({
    error: "目前無法完成估價，請稍後再試或聯絡客服",
    code: "GUEST_QUOTE_FAILED"
  });
}

// 三端接單（司機 App／後台派單／LINE 群組）統一寫入客人可查車訊。
async function recordGuestClaim(order, claim) {
  if (!order?.id) return;
  await withV570State(async state => {
    const extras = orderExtrasEntry(state, order.id);
    extras.guest_claim = {
      source: claim.source,
      plate: claim.plate || null,
      color: claim.color || null,
      vehicle: claim.vehicle || null,
      eta_minutes: claim.eta_minutes ?? null,
      at: new Date().toISOString()
    };
    extras.updated_at = extras.guest_claim.at;
  }).catch(error => {
    console.error("Guest claim save failed:", error?.message || error);
  });
}

async function readGuestOrderExtras(orderId) {
  const state = await readV570State().catch(() => ({ extras: {} }));
  return state.extras[String(orderId)] || {};
}

async function guestDriverInfo(order, extras) {
  const claim = extras?.guest_claim || {};
  let plate = claim.plate || order.driver_plate || null;
  let color = claim.color || null;
  let vehicle = claim.vehicle || null;
  if (order.assigned_driver_id && (!plate || !color || !vehicle)) {
    const driver = await getDriverById(order.assigned_driver_id).catch(() => null);
    plate = plate || driver?.plate || null;
    vehicle = vehicle || driver?.vehicle || null;
    if ((!color || !vehicle) && driver?.vehicle_id) {
      const veh = await getVehicleById(driver.vehicle_id).catch(() => null);
      color = color || veh?.color || null;
      vehicle = vehicle || veh?.model || veh?.brand || null;
    }
  }
  let etaMinutes = claim.eta_minutes ?? null;
  if (typeof etaMinutes === "number" && claim.at &&
      !extras?.arrived_at && !extras?.boarded_at) {
    const elapsed = Math.floor((Date.now() - Date.parse(claim.at)) / 60000);
    etaMinutes = Math.max(1, etaMinutes - Math.max(0, elapsed));
  }
  return {
    plate: plate || null,
    color: color || null,
    vehicle: vehicle || null,
    eta_minutes: etaMinutes,
    claimed_at: claim.at || null
  };
}

async function buildGuestOrderStatus(order, config) {
  const extras = await readGuestOrderExtras(order.id);
  const phase = guestOrderPhase(order, extras);
  const fleet = orderFleet(order);
  const driver = ["accepted", "arrived", "boarded", "completed"].includes(phase)
    ? await guestDriverInfo(order, extras)
    : { plate: null, color: null, vehicle: null, eta_minutes: null, claimed_at: null };
  return {
    order_no: orderNo(order),
    fleet,
    fleet_brand: fleetBrand(fleet),
    source: "guest_web",
    phase,
    phase_label: GUEST_PHASE_LABELS[phase] || phase,
    pickup: order.pickup,
    destination: order.destination,
    passengers: order.passengers ?? null,
    is_reservation: Boolean(order.is_reservation),
    scheduled_at: order.scheduled_at || null,
    ride_time: order.ride_time || null,
    estimated_fare: order.destination === "尚未提供"
      ? null : order.estimated_fare ?? null,
    // 完成應收以後端 final_fare 為準；未完成不假裝已結算。
    amount_due: phase === "completed"
      ? Number(order.final_fare || order.estimated_fare) || null
      : null,
    cancellation_fee_recorded: extras.cancellation_fee ?? null,
    driver,
    arrived_at: extras.arrived_at || null,
    boarded_at: extras.boarded_at || null,
    completed_at: phase === "completed" ? order.completed_at || null : null,
    cancelled_at: order.cancelled_at || null,
    can_cancel: guestCanCancel(order, extras),
    contact_url: guestContactUrl(config, fleet) || null,
    created_at: order.created_at || null
  };
}

function guestAccessTokenFromRequest(req) {
  const bearer = String(req.get("authorization") || "")
    .match(/^Bearer\s+(.+)$/iu)?.[1] || "";
  return String(req.get("x-guest-access-token") || bearer || "").trim();
}

async function findGuestOrderByToken(token) {
  if (!isGuestAccessToken(token)) return null;
  const settings = await loadSettingsKeys([GUEST_ORDERS_SETTING])
    .catch(() => cachedSettings || {});
  const state = parseGuestOrdersState({ ...cachedSettings, ...settings });
  const record = state.by_token_hash[guestTokenHash(token)];
  if (!record?.order_id) return null;
  const created = Date.parse(record.created_at || "");
  if (!Number.isFinite(created) ||
      Date.now() - created > 30 * 24 * 60 * 60 * 1000) return null;
  const order = await getOrder(record.order_id).catch(() => null);
  return order ? { order, record } : null;
}


// 客人註冊/登入（v5.10.0）：手機+密碼，帳號存 settings internal，
// 密碼 scrypt 雜湊；登入限流+連續失敗鎖定防爆破。免註冊下單保留。
function guestSessionTokenFromRequest(req) {
  return String(req.get("x-guest-session-token") || "").trim();
}

async function withGuestAccounts(task) {
  return withSettingsWriteLock(async () => {
    const settings = await loadSettingsKeys([GUEST_ACCOUNTS_SETTING]);
    const state = pruneGuestAccountsState(
      parseGuestAccountsState({ ...cachedSettings, ...settings }));
    const outcome = await task(state);
    if (outcome?.dirty) {
      await updateSetting(GUEST_ACCOUNTS_SETTING, state);
      cachedSettings = { ...cachedSettings, [GUEST_ACCOUNTS_SETTING]: state };
    }
    return outcome;
  });
}

async function resolveGuestSession(req) {
  const token = guestSessionTokenFromRequest(req);
  if (!isGuestAccessToken(token)) return null;
  const settings = await loadSettingsKeys([GUEST_ACCOUNTS_SETTING])
    .catch(() => cachedSettings || {});
  const state = pruneGuestAccountsState(
    parseGuestAccountsState({ ...cachedSettings, ...settings }));
  const session = state.sessions[guestTokenHash(token)];
  const accountId = session?.account_id || session?.phone || "";
  const account = accountId ? state.accounts[accountId] : null;
  return account ? { account, token, account_id: accountId } : null;
}

function issueGuestSession(state, accountId) {
  const token = crypto.randomBytes(32).toString("base64url");
  state.sessions[guestTokenHash(token)] = {
    account_id: accountId,
    phone: state.accounts[accountId]?.phone || null,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + GUEST_SESSION_TTL_MS).toISOString()
  };
  return token;
}

app.post("/api/guest/auth/register", async (req, res) => {
  if (!guestRateLimit(req, res, "register", 5, 10 * 60 * 1000)) return;
  const config = await requireGuestEnabled(res);
  if (!config) return;
  const phone = normalizeGuestPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: "請輸入正確手機號碼（09 開頭）" });
  const passwordError = validateGuestPassword(req.body?.password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  const passwordHash = hashGuestPassword(req.body.password);
  const outcome = await withGuestAccounts(async state => {
    if (state.accounts[phone]) return { exists: true };
    state.accounts[phone] = {
      id: phone, phone, password_hash: passwordHash,
      favorites: [], order_ids: [],
      created_at: new Date().toISOString()
    };
    const token = issueGuestSession(state, phone);
    return { dirty: true, token, account: state.accounts[phone] };
  }).catch(() => null);
  if (!outcome) return res.status(502).json({ error: "註冊失敗，請稍後再試" });
  if (outcome.exists) {
    return res.status(409).json({
      error: "此手機已註冊，請直接登入", code: "GUEST_ACCOUNT_EXISTS" });
  }
  res.status(201).json({ ok: true, session_token: outcome.token,
    account: publicGuestAccount(outcome.account) });
});

app.post("/api/guest/auth/login", async (req, res) => {
  if (!guestRateLimit(req, res, "login", 10, 10 * 60 * 1000)) return;
  const config = await requireGuestEnabled(res);
  if (!config) return;
  const phone = normalizeGuestPhone(req.body?.phone);
  const password = String(req.body?.password || "");
  if (!phone || !password) {
    return res.status(400).json({ error: "請輸入手機號碼與密碼" });
  }
  const outcome = await withGuestAccounts(async state => {
    const failure = state.login_failures[phone];
    const lockedUntil = Date.parse(failure?.locked_until || "");
    if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
      return { locked: true,
        retry_after_seconds: Math.ceil((lockedUntil - Date.now()) / 1000) };
    }
    const account = state.accounts[phone];
    if (!account || !verifyGuestPassword(password, account.password_hash)) {
      const count = (Number(failure?.count) || 0) + 1;
      state.login_failures[phone] = {
        count, last_at: new Date().toISOString(),
        locked_until: count >= GUEST_LOGIN_MAX_FAILURES
          ? new Date(Date.now() + GUEST_LOGIN_LOCK_MS).toISOString() : null
      };
      return { dirty: true, invalid: true };
    }
    delete state.login_failures[phone];
    const token = issueGuestSession(state, phone);
    return { dirty: true, token, account };
  }).catch(() => null);
  if (!outcome) return res.status(502).json({ error: "登入失敗，請稍後再試" });
  if (outcome.locked) {
    res.set("Retry-After", String(outcome.retry_after_seconds));
    return res.status(429).json({
      error: "登入失敗次數過多，請 15 分鐘後再試",
      code: "GUEST_LOGIN_LOCKED",
      retry_after_seconds: outcome.retry_after_seconds });
  }
  if (outcome.invalid) {
    return res.status(401).json({ error: "手機號碼或密碼不正確" });
  }
  res.json({ ok: true, session_token: outcome.token,
    account: publicGuestAccount(outcome.account) });
});

app.post("/api/guest/auth/logout", async (req, res) => {
  const token = guestSessionTokenFromRequest(req);
  if (isGuestAccessToken(token)) {
    await withGuestAccounts(async state => {
      delete state.sessions[guestTokenHash(token)];
      return { dirty: true };
    }).catch(() => {});
  }
  res.json({ ok: true });
});

app.get("/api/guest/auth/me", async (req, res) => {
  if (!guestRateLimit(req, res, "me", 60, 60 * 1000)) return;
  const session = await resolveGuestSession(req);
  if (!session) return res.status(401).json({ error: "尚未登入" });
  res.json({ ok: true, account: publicGuestAccount(session.account) });
});


// LINE Login（v5.11.1）：env 未設定時停用（按鈕隱藏、維持手機+密碼）。
// state 只存 SHA-256、10 分鐘、一次性消費防 CSRF；id_token 經 LINE
// verify endpoint 後端驗證（iss/aud/exp/nonce/sub 再本地檢查）。
function lineLoginRedirectUri(req, lineConfig) {
  return lineConfig.callback_url ||
    `${req.protocol}://${req.get("host")}/api/guest/auth/line/callback`;
}
function guestLineErrorRedirect(res, fleet, code) {
  const query = fleet && fleet !== "otz" ? `?fleet=${fleet}&` : "?";
  return res.redirect(`/guest/${query}line_error=${encodeURIComponent(code)}`);
}
async function startGuestLineLogin(req, res) {
  if (!guestRateLimit(req, res, "line-login", 10, 10 * 60 * 1000)) return;
  const config = await requireGuestEnabled(res);
  if (!config) return;
  const lineConfig = lineLoginConfig();
  if (!lineConfig.enabled) {
    return res.status(503).json({
      error: "LINE 登入尚未開放，請用手機號碼登入",
      code: "LINE_LOGIN_DISABLED" });
  }
  const fleetRaw = String(req.body?.fleet || req.query?.fleet || "otz")
    .trim().toLowerCase();
  const fleet = ["otz", "syd", "ntr"].includes(fleetRaw) ? fleetRaw : "otz";
  // 已登入（手機帳號）時綁定到同一帳號，歷史/常用地址共用。
  const session = await resolveGuestSession(req).catch(() => null);
  const state = crypto.randomBytes(32).toString("base64url");
  const nonce = crypto.randomBytes(32).toString("base64url");
  const redirectUri = lineLoginRedirectUri(req, lineConfig);
  const saved = await withGuestAccounts(async accountsState => {
    accountsState.oauth_states[guestTokenHash(state)] = {
      nonce, fleet, redirect_uri: redirectUri,
      link_account_id: session?.account_id || null,
      expires_at: new Date(Date.now() + GUEST_LINE_OAUTH_STATE_TTL_MS)
        .toISOString()
    };
    return { dirty: true };
  }).catch(() => null);
  if (!saved) return res.status(502).json({ error: "LINE 登入啟動失敗，請稍後再試" });
  const authorizeUrl = buildLineAuthorizeUrl({
    channelId: lineConfig.channel_id, redirectUri, state, nonce });
  if (req.method === "GET") return res.redirect(authorizeUrl);
  return res.json({ ok: true, authorize_url: authorizeUrl });
}
app.get("/api/guest/auth/line/start", startGuestLineLogin);
app.post("/api/guest/auth/line/start", startGuestLineLogin);

app.get("/api/guest/auth/line/callback", async (req, res) => {
  const fleetRaw = "otz";
  if (!guestRateLimit(req, res, "line-callback", 20, 10 * 60 * 1000)) return;
  const lineConfig = lineLoginConfig();
  if (!lineConfig.enabled) return guestLineErrorRedirect(res, fleetRaw, "disabled");
  if (req.query.error) return guestLineErrorRedirect(res, fleetRaw, "cancelled");
  const code = String(req.query.code || "").trim();
  const state = String(req.query.state || "").trim();
  if (!code || !state) return guestLineErrorRedirect(res, fleetRaw, "state");
  // 一次性消費 state（防 CSRF / 重放）。
  const consumed = await withGuestAccounts(async accountsState => {
    const record = accountsState.oauth_states[guestTokenHash(state)];
    if (record) delete accountsState.oauth_states[guestTokenHash(state)];
    const expires = Date.parse(record?.expires_at || "");
    if (!record || !Number.isFinite(expires) || expires < Date.now()) {
      return { dirty: Boolean(record), invalid: true };
    }
    return { dirty: true, record };
  }).catch(() => null);
  if (!consumed || consumed.invalid) {
    return guestLineErrorRedirect(res, fleetRaw, "state");
  }
  const oauth = consumed.record;
  const fleet = ["otz", "syd", "ntr"].includes(oauth.fleet) ? oauth.fleet : "otz";
  try {
    const tokenResponse = await fetch("https://api.line.me/oauth2/v2.1/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code,
        redirect_uri: oauth.redirect_uri,
        client_id: lineConfig.channel_id,
        client_secret: lineConfig.channel_secret
      }),
      signal: AbortSignal.timeout(8000)
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.id_token || !tokenData.access_token) {
      return guestLineErrorRedirect(res, fleet, "failed");
    }
    // id_token 後端驗證：LINE verify endpoint + 本地 claims 檢查。
    const verifyResponse = await fetch("https://api.line.me/oauth2/v2.1/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        id_token: tokenData.id_token, client_id: lineConfig.channel_id }),
      signal: AbortSignal.timeout(8000)
    });
    const claims = await verifyResponse.json().catch(() => ({}));
    const lineUserId = verifyResponse.ok
      ? validateLineIdTokenClaims(claims, lineConfig.channel_id, oauth.nonce)
      : "";
    if (!lineUserId) return guestLineErrorRedirect(res, fleet, "failed");
    let displayName = String(claims.name || "");
    const profileResponse = await fetch("https://api.line.me/v2/profile", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(8000)
    }).catch(() => null);
    if (profileResponse?.ok) {
      const profile = await profileResponse.json().catch(() => ({}));
      if (profile.userId === lineUserId && profile.displayName) {
        displayName = String(profile.displayName);
      }
    }
    const outcome = await withGuestAccounts(async accountsState => {
      const resolved = resolveLineGuestAccount(accountsState, {
        lineUserId, displayName,
        linkAccountId: oauth.link_account_id || "" });
      if (resolved.conflict) return { conflict: true };
      const token = issueGuestSession(accountsState, resolved.account_key);
      return { dirty: true, token, created: Boolean(resolved.created),
        linked: Boolean(resolved.linked) };
    }).catch(() => null);
    if (!outcome) return guestLineErrorRedirect(res, fleet, "failed");
    if (outcome.conflict) return guestLineErrorRedirect(res, fleet, "conflict");
    await createAuditLog({
      actor_type: "guest", action: "guest.line_login",
      entity_type: "guest_account", entity_id: "line",
      details: { fleet, created: outcome.created, linked: outcome.linked }
    }).catch(() => {});
    const query = fleet === "otz" ? "" : `?fleet=${fleet}`;
    // session token 放 URL fragment（不送伺服器、不進 log），頁面讀完清除。
    return res.redirect(`/guest/${query}#line_session=${outcome.token}`);
  } catch {
    return guestLineErrorRedirect(res, fleet, "failed");
  }
});

app.get("/api/guest/account/orders", async (req, res) => {
  if (!guestRateLimit(req, res, "history", 30, 60 * 1000)) return;
  const session = await resolveGuestSession(req);
  if (!session) return res.status(401).json({ error: "尚未登入" });
  const config = await readGuestConfig();
  const ids = [...(session.account.order_ids || [])].reverse().slice(0, 50);
  const orders = [];
  for (const id of ids) {
    const order = await getOrder(id).catch(() => null);
    if (order) orders.push(await buildGuestOrderStatus(order, config));
  }
  res.json({ ok: true, orders });
});

app.post("/api/guest/account/favorites", async (req, res) => {
  if (!guestRateLimit(req, res, "favorites", 30, 10 * 60 * 1000)) return;
  const session = await resolveGuestSession(req);
  if (!session) return res.status(401).json({ error: "尚未登入" });
  const normalized = normalizeGuestFavorite(req.body);
  if (normalized.error) return res.status(400).json({ error: normalized.error });
  const outcome = await withGuestAccounts(async state => {
    const account = state.accounts[session.account_id];
    if (!account) return { missing: true };
    account.favorites = Array.isArray(account.favorites) ? account.favorites : [];
    const existing = account.favorites.findIndex(
      f => f.address === normalized.value.address);
    if (existing >= 0) account.favorites[existing] = normalized.value;
    else {
      if (account.favorites.length >= GUEST_FAVORITES_MAX) {
        return { full: true };
      }
      account.favorites.push(normalized.value);
    }
    return { dirty: true, account };
  }).catch(() => null);
  if (!outcome || outcome.missing) {
    return res.status(502).json({ error: "儲存失敗，請稍後再試" });
  }
  if (outcome.full) {
    return res.status(400).json({
      error: `常用地址最多 ${GUEST_FAVORITES_MAX} 筆，請先刪除舊的` });
  }
  res.json({ ok: true, account: publicGuestAccount(outcome.account) });
});

app.post("/api/guest/account/favorites/delete", async (req, res) => {
  if (!guestRateLimit(req, res, "favorites", 30, 10 * 60 * 1000)) return;
  const session = await resolveGuestSession(req);
  if (!session) return res.status(401).json({ error: "尚未登入" });
  const address = String(req.body?.address || "").trim();
  const outcome = await withGuestAccounts(async state => {
    const account = state.accounts[session.account_id];
    if (!account) return { missing: true };
    account.favorites = (account.favorites || [])
      .filter(f => f.address !== address);
    return { dirty: true, account };
  }).catch(() => null);
  if (!outcome || outcome.missing) {
    return res.status(502).json({ error: "刪除失敗，請稍後再試" });
  }
  res.json({ ok: true, account: publicGuestAccount(outcome.account) });
});

app.get("/api/guest/config", async (req, res) => {
  if (!guestRateLimit(req, res, "config", 60, 60 * 1000)) return;
  const config = await readGuestConfig();
  res.json({
    enabled: config.enabled,
    line_login_enabled: lineLoginConfig().enabled,
    fleets: ["otz", "syd", "ntr"].map(fleet => ({
      id: fleet,
      brand: fleetBrand(fleet),
      contact_url: guestContactUrl(config, fleet) || null
    })),
    notice: "預估車資僅供參考，實際應收以司機跳錶與後端結算為準；不提供即時追蹤與線上扣款。"
  });
});

app.post("/api/guest/quote", async (req, res) => {
  if (!guestRateLimit(req, res, "quote", 20, 10 * 60 * 1000)) return;
  const config = await requireGuestEnabled(res);
  if (!config) return;
  const normalized = normalizeGuestRideInput(req.body);
  if (normalized.error) {
    return res.status(400).json({
      error: normalized.error,
      code: normalized.code || "GUEST_INPUT_INVALID",
      contact_url: guestContactUrl(config, normalized.value?.fleet || "otz") || null
    });
  }
  try {
    const computed = await computeGuestQuote(normalized.value);
    res.json({ ok: true, quote: computed.quote });
  } catch (error) {
    guestQuoteError(res, error, normalized.value);
  }
});

app.post("/api/guest/orders", async (req, res) => {
  if (!guestRateLimit(req, res, "orders", 10, 10 * 60 * 1000)) return;
  const config = await requireGuestEnabled(res);
  if (!config) return;
  // 已登入客人自動帶帳號電話；未登入維持免註冊下單。
  const guestSession = await resolveGuestSession(req).catch(() => null);
  if (guestSession?.account.phone) {
    req.body = { ...req.body, phone: guestSession.account.phone };
  }
  const normalized = normalizeGuestRideInput(req.body);
  if (normalized.error) {
    return res.status(400).json({
      error: normalized.error,
      code: normalized.code || "GUEST_INPUT_INVALID"
    });
  }
  const idempotencyKey = normalizeIdempotencyKey(
    req.body.idempotency_key || req.get("idempotency-key"));
  if (!idempotencyKey) {
    return res.status(400).json({
      error: "缺少冪等鍵，請重新整理後再下單",
      code: "IDEMPOTENCY_KEY_REQUIRED"
    });
  }
  const input = normalized.value;
  // v5.11.17：LINE 叫車連結 token 驗簽，綁定客人與車隊；
  // 無 token / 過期 / 車隊不符維持原流程不 push。
  const lineBooking = verifyBookingLinkToken(
    req.body?.line_booking_token || req.get("x-line-booking-token"));
  const lineBookingValid = Boolean(lineBooking &&
    lineBooking.fleet === input.fleet);
  const requestHash = guestRequestHash(input);
  const idempotencyHash = guestTokenHash(idempotencyKey);

  let computed;
  try {
    computed = await computeGuestQuote(input);
  } catch (error) {
    return guestQuoteError(res, error, input);
  }

  let created = null;
  let replay = null;
  try {
    const outcome = await withSettingsWriteLock(async () => {
      const settings = await loadSettingsKeys([GUEST_ORDERS_SETTING]);
      const state = pruneGuestOrdersState(
        parseGuestOrdersState({ ...cachedSettings, ...settings }));
      const existing = state.by_idempotency[idempotencyHash];
      if (existing?.order_id) {
        if (existing.request_hash !== requestHash) {
          return { conflict: true };
        }
        const order = await getOrder(existing.order_id).catch(() => null);
        if (order) return { replay: { order, token: existing.access_token } };
      }
      const areas = String(
        process.env.SERVICE_AREAS || "東港,潮州,林邊,佳冬,枋寮").split(",");
      const rideDetails = [
        mergeRideDetailsWithVehicle(
          buildGuestRideDetails(computed.input, idempotencyHash),
          computed.requirement, computed.surcharge),
        hasHolidaySurcharge(computed.surcharge) ? "假日+50" : null
      ].filter(Boolean).join("\n") || null;
      const order = await createOrder({
        fleet: input.fleet,
        customer_line_id: lineBookingValid
          ? fleetCustomerLineId(input.fleet, lineBooking.lineUserId) : null,
        customer_phone: input.phone,
        pickup: computed.input.pickup,
        destination: computed.input.destination,
        ride_time: computed.schedule.scheduledAt
          ? formatTaipeiScheduleLabel(computed.schedule.scheduledAt)
          : "即時叫車",
        is_reservation: computed.schedule.isReservation,
        scheduled_at: computed.schedule.scheduledAt,
        passengers: input.passengers,
        ride_details: rideDetails,
        pickup_latitude: computed.route.originLocation?.latitude ?? null,
        pickup_longitude: computed.route.originLocation?.longitude ?? null,
        distance_km: Number(computed.route.distanceKm.toFixed(2)),
        duration_min: Number(computed.route.durationMin.toFixed(2)),
        base_fare: computed.fare.baseFare,
        mileage_fare: computed.fare.mileageFare,
        time_fare: computed.fare.timeFare,
        toll: computed.toll,
        night_surcharge: computed.fare.nightSurcharge,
        estimated_fare: computed.estimatedFare ?? 0,
        in_service_area: areas.some(area =>
          `${computed.input.pickup} ${computed.input.destination}`
            .includes(area.trim())),
        status: "pending"
      });
      const accessToken = crypto.randomBytes(32).toString("base64url");
      const record = {
        order_id: order.id,
        access_token: accessToken,
        request_hash: requestHash,
        fleet: input.fleet,
        created_at: new Date().toISOString()
      };
      state.by_idempotency[idempotencyHash] = record;
      state.by_token_hash[guestTokenHash(accessToken)] = record;
      await updateSetting(GUEST_ORDERS_SETTING, state);
      cachedSettings = { ...cachedSettings, [GUEST_ORDERS_SETTING]: state };
      return { created: { order, token: accessToken } };
    });
    if (outcome.conflict) {
      return res.status(409).json({
        error: "同一冪等鍵已用於不同下單內容，請重新整理",
        code: "IDEMPOTENCY_CONFLICT"
      });
    }
    created = outcome.created || null;
    replay = outcome.replay || null;
  } catch (error) {
    console.error("Guest order create failed:", error?.message || error);
    return res.status(502).json({
      error: "下單失敗，尚未確認建單，請稍後再試或聯絡客服",
      code: "GUEST_ORDER_FAILED"
    });
  }

  if (guestSession) {
    const historyOrderId = (created || replay)?.order?.id;
    if (historyOrderId) {
      await withGuestAccounts(async state => {
        const account = state.accounts[guestSession.account_id];
        if (!account) return {};
        account.order_ids = Array.isArray(account.order_ids)
          ? account.order_ids : [];
        if (!account.order_ids.includes(historyOrderId)) {
          account.order_ids.push(historyOrderId);
          account.order_ids = account.order_ids.slice(-GUEST_HISTORY_MAX);
        }
        return { dirty: true };
      }).catch(() => {});
    }
  }

  if (replay) {
    return res.json({
      ok: true,
      replayed: true,
      access_token: replay.token,
      order: await buildGuestOrderStatus(replay.order, config)
    });
  }

  const order = created.order;
  // v5.11.61：使用者定案重開叫車頁派群組。依後台開關派進群組
  // （預設開，強制暫停留下的舊 false 不算手動關閉，見 guest.js）；
  // 旗標存 extras 供取消時判斷是否需通知群組。
  const guestDispatchToGroup = config.dispatch_to_group === true ||
    (typeof isTestDispatchOrder === "function" && isTestDispatchOrder(order));
  await withV570State(async state => {
    const extras = orderExtrasEntry(state, order.id);
    extras.guest = {
      source: "guest_web",
      fleet: input.fleet,
      group_dispatched: guestDispatchToGroup,
      created_at: new Date().toISOString()
    };
    extras.updated_at = extras.guest.created_at;
  }).catch(error => {
    console.error("Guest extras save failed:", error?.message || error);
  });
  await createAuditLog({
    actor_type: "guest",
    action: "order.guest_create",
    entity_type: "order",
    entity_id: String(order.id),
    details: { source: "guest_web", fleet: input.fleet }
  }).catch(() => {});
  emitAdminEvent("guest_order", {
    order_id: Number(order.id),
    order_no: orderNo(order),
    title: "客人網頁新訂單",
    message: `${orderNo(order)} 客人網頁下單：${order.pickup} → ${order.destination}`,
    extra: { source: "guest_web", fleet: input.fleet }
  });

  let dispatchError = null;
  const dispatched = guestDispatchToGroup
    ? await pushOrderToDispatchGroup(order).catch(error => {
        dispatchError = error;
        logLinePushError("Guest order dispatch group push failed", error);
        return false;
      })
    : false;
  // 司機 App 單人遞補（預約單自動跳過即時派單，進預約專區）。
  await ensureDispatchOffer(order).catch(error => {
    console.error("Guest dispatch offer failed:", error?.message || error);
  });

  // v5.11.17：帶 LINE token 下單，訂單摘要 push 回客人聊天室（一則，
    // 吃 push 額度）。失敗不擋下單回應。
  if (lineBookingValid) {
    const summary = [
      "✅ 叫車成功，訂單已建立",
      `訂單編號：${orderNo(order)}`,
      `時間：${order.ride_time || "即時叫車"}`,
      `上車地點：${order.pickup}`,
      `下車地點：${order.destination}`,
      computed.estimatedFare == null
        ? "車資：待提供下車地點後試算"
        : `預估車資：NT$${Number(order.estimated_fare || computed.estimatedFare || 0).toLocaleString("zh-TW")}`,
      guestDispatchToGroup
        ? "狀態：派車中，司機接單後會再通知您。"
        : "狀態：訂單已收到，客服確認後會再通知您。"
    ].join("\n");
    await pushLineMessage(lineBooking.lineUserId,
      [dispatchFlex(order, { estimatedFare: computed.estimatedFare })],
      { fleet: input.fleet }).catch(error => {
        logLinePushError("Guest order LINE summary push failed", error);
      });
  }

  res.status(201).json({
    ok: true,
    replayed: false,
    access_token: created.token,
    dispatch_paused: !guestDispatchToGroup,
    dispatch_notice_failed: guestDispatchToGroup && !dispatched,
    dispatch_partial: guestDispatchToGroup && !dispatched &&
      Array.isArray(dispatchError?.results) && dispatchError.results.length > 0,
    order: await buildGuestOrderStatus(order, config)
  });
});

app.get("/api/guest/orders/status", async (req, res) => {
  if (!guestRateLimit(req, res, "status", 120, 60 * 1000)) return;
  const config = await readGuestConfig();
  const found = await findGuestOrderByToken(guestAccessTokenFromRequest(req));
  if (!found) {
    return res.status(404).json({
      error: "查不到訂單，請確認查單連結或聯絡客服",
      code: "GUEST_ORDER_NOT_FOUND"
    });
  }
  res.json({
    ok: true,
    order: await buildGuestOrderStatus(found.order, config)
  });
});

app.post("/api/guest/orders/cancel", async (req, res) => {
  if (!guestRateLimit(req, res, "cancel", 20, 10 * 60 * 1000)) return;
  const config = await readGuestConfig();
  const found = await findGuestOrderByToken(guestAccessTokenFromRequest(req));
  if (!found) {
    return res.status(404).json({
      error: "查不到訂單，請確認查單連結或聯絡客服",
      code: "GUEST_ORDER_NOT_FOUND"
    });
  }
  const order = found.order;
  const extras = await readGuestOrderExtras(order.id);
  if (order.status === "cancelled" || order.cancelled_at) {
    return res.json({
      ok: true,
      order: await buildGuestOrderStatus(order, config)
    });
  }
  if (!guestCanCancel(order, extras)) {
    return res.status(409).json({
      error: "司機已抵達或行程進行中，無法線上取消，請聯絡客服",
      code: "GUEST_CANCEL_NOT_ALLOWED",
      contact_url: guestContactUrl(config, orderFleet(order)) || null,
      order: await buildGuestOrderStatus(order, config)
    });
  }
  const fareSettings = fleetFareSettings(
    await ensureFleetSettings(), orderFleet(order));
  const cancellationFee = guestCancellationFee(order, fareSettings);
  const nowIso = new Date().toISOString();
  const updated = await updateOrderIfStatus(order.id, order.status, {
    status: "cancelled",
    cancelled_at: nowIso
  }).catch(() => null);
  if (!updated) {
    const latest = await getOrder(order.id).catch(() => order);
    return res.status(409).json({
      error: "訂單狀態已變更，無法線上取消，請聯絡客服",
      code: "GUEST_CANCEL_CONFLICT",
      order: await buildGuestOrderStatus(latest, config)
    });
  }
  await clearDispatchOffer(order.id).catch(() => {});
  clearDispatchSearchPromptForOrder(order.id);
  await withV570State(async state => {
    const entry = orderExtrasEntry(state, order.id);
    entry.cancellation_fee = cancellationFee;
    entry.cancellation_reason = "guest_web_cancel";
    entry.finished_at = nowIso;
    entry.updated_at = nowIso;
  }).catch(() => {});
  if (order.assigned_driver_id) {
    await updateDriver(order.assigned_driver_id, { status: "available" })
      .catch(() => {});
  }
  await createAuditLog({
    actor_type: "guest",
    action: "order.guest_cancel",
    entity_type: "order",
    entity_id: String(order.id),
    details: {
      source: "guest_web",
      cancellation_fee_recorded: cancellationFee
    }
  }).catch(() => {});
  emitAdminEvent("guest_order_cancelled", {
    order_id: Number(order.id),
    order_no: orderNo(order),
    title: "客人網頁取消訂單",
    message: `${orderNo(order)} 客人已線上取消` +
      (cancellationFee ? `，取消費記錄 ${cancellationFee} 元（未線上扣款）` : ""),
    extra: { source: "guest_web", cancellation_fee: cancellationFee }
  });
  // 通知派單群組勿前往；失敗不回滾取消，後台事件已提示人工確認。
  // v5.11.25：未派進群組的叫車頁訂單取消時不通知群組。
  let notifyFailed = false;
  try {
    if (extras?.guest?.group_dispatched !== false) {
    await pushDispatchLineMessages((typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(order, getDispatchGroupIds()),
      `訂單：${orderNo(order)}\n此單已由客人取消，請勿前往。\n` +
      `上車地點：${sanitizeDispatchField(order.pickup)}`);
    }
  } catch (error) {
    notifyFailed = true;
    logLinePushError("Guest cancel dispatch notify failed", error);
  }
  broadcastOrderTaken(updated, "guest_web");
  res.json({
    ok: true,
    cancellation_fee_recorded: cancellationFee,
    dispatch_notify_failed: notifyFailed,
    order: await buildGuestOrderStatus(updated, config)
  });
});

// 所有 :id 路徑參數嚴格正整數，注入/NaN/小數一律 400 不進 DB。
app.param("id", (req, res, next, value) => {
  if (!parsePositiveId(value)) {
    return res.status(400).json({ error: "編號不正確" });
  }
  return next();
});

// SSE ticket：以 header 驗證（admin token / driver JWT）換一次性 60 秒
// ticket 再連 EventSource，長期 token 不進 URL/log/歷史紀錄。
app.post("/api/admin/events-ticket", adminAuth, (_req, res) => {
  res.json({ ticket: issueSseTicket({ isAdmin: true, driverId: null }) });
});
app.post("/api/driver/events-ticket", driverJwtAuth, (req, res) => {
  res.json({ ticket: issueSseTicket({
    isAdmin: false, driverId: req.driver.driverId }) });
});

app.get("/api/events", async (req, res) => {
  const identity = consumeSseTicket(req.query.ticket);
  if (!identity) {
    return res.status(401).json({ error: "未授權" });
  }
  if (!identity.isAdmin) {
    // 連線當下再查停用狀態，ticket 核發後被停用也不放行。
    try {
      const driver = await getDriverById(identity.driverId);
      if (!driver?.is_active) return res.status(401).json({ error: "未授權" });
    } catch {
      return res.status(401).json({ error: "未授權" });
    }
  }

  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive"
  });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ table: "connected", eventType: "READY" })}\n\n`);
  realtimeClients.set(res, identity);
  if (!identity.isAdmin && identity.driverId) {
    const key = Number(identity.driverId);
    if (!driverClients.has(key)) driverClients.set(key, new Set());
    driverClients.get(key).add(res);
  }

  const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 25000);
  req.on("close", () => {
    clearInterval(heartbeat);
    realtimeClients.delete(res);
    if (!identity.isAdmin && identity.driverId) {
      const set = driverClients.get(Number(identity.driverId));
      if (set) {
        set.delete(res);
        if (!set.size) driverClients.delete(Number(identity.driverId));
      }
    }
  });
});

app.post("/api/driver/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!username || !password || username.length > 64 || password.length > 200) {
      return res.status(400).json({ error: "請輸入帳號與密碼" });
    }
    // 失敗限流：同 IP+帳號 10 分鐘 10 次失敗後 429（防密碼爆破）。
    const rateKey = clientIpKey(req, "driver-login", username.toLowerCase());
    if (authRateLimited(rateKey, 10, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "登入失敗次數過多，請稍後再試" });
    }

    const driver = await getDriverByUsername(username);

    if (!driver || !driver.is_active || !driver.password_hash) {
      // dummy compare 等化回應時間，避免以時序枚舉帳號是否存在/停用。
      await bcrypt.compare(password,
        "$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234")
        .catch(() => false);
      recordAuthFailure(rateKey);
      return res.status(401).json({ error: "帳號或密碼錯誤" });
    }

    const valid = await bcrypt.compare(password, driver.password_hash);

    if (!valid) {
      recordAuthFailure(rateKey);
      return res.status(401).json({ error: "帳號或密碼錯誤" });
    }
    clearAuthFailures(rateKey);

    // 月費鎖定：密碼正確後才檢查（不枚舉帳號狀態）；未開通/逾期
    // 未續繳回 403 MONTHLY_FEE_UNPAID，不發 token、不轉上線。
    const monthlyFee = await monthlyFeeForDriver(driver.id);
    if (monthlyFee.locked) {
      return monthlyFeeLockedResponse(res, monthlyFee);
    }

    const loginStatus = driver.status === "offline" ? "available" : driver.status;
    await updateDriver(driver.id, {
      last_login_at: new Date().toISOString(),
      status: loginStatus
    });

    // v5.7.2：登入回歸屬車隊與該車隊回金規則（JWT fleet 僅顯示
    // 提示，授權一律以伺服器對照表即時判定，改車隊立即生效）。
    const driverFleetId = await resolveDriverFleet(driver);
    const rebateRule = await rebateRuleForFleet(driverFleetId);
    const token = jwt.sign(
      {
        driverId: driver.id,
        username: driver.username,
        name: driver.name,
        fleet: driverFleetId
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d", algorithm: "HS256" }
    );

    res.json({
      token,
      driver: {
        id: driver.id,
        name: driver.name,
        phone: driver.phone,
        plate: driver.plate,
        vehicle: driver.vehicle,
        vehicle_id: driver.vehicle_id,
        member_role: driver.member_role,
        status: loginStatus,
        fleet: driverFleetId,
        fleet_brand: fleetBrand(driverFleetId),
        // v5.7.5 共用司機池：歸屬僅顯示/統計，可接全部三車隊訂單；
        // rebate_*/min_fare 為歸屬車隊顯示值，實際依訂單車隊計算。
        shared_pool: true,
        can_take_fleets: ["otz", "syd", "ntr"],
        rebate_scope: "order_fleet",
        rebate_multiplier: rebateRule.multiplier,
        rebate_fixed_add: rebateRule.fixed_add,
        min_fare: rebateRule.min_fare,
        // 月費狀態（到期時間/剩餘天數供 App 提醒續繳）。
        monthly_fee: monthlyFee
      },
      monthly_fee: monthlyFee
    });
  } catch (error) {
    console.error("Driver login failed:", error?.message || error);
    res.status(500).json({ error: "登入失敗，請稍後再試" });
  }
});

app.post("/api/driver/register", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    const phone = String(req.body.phone || "").trim();
    const plate = String(req.body.plate || "").trim().toUpperCase();
    const vehicle = String(req.body.vehicle || req.body.vehicleModel || "").trim();
    const vehicleName = String(req.body.vehicleName || "").trim();
    // v5.11.61：車輛顏色必填（客人接單通知要顯示車型/顏色，
    // 舊版寫死 color:null，客人永遠收不到顏色）。
    const vehicleColor = String(req.body.vehicle_color || req.body.vehicleColor || req.body.color || "").trim();
    // v5.7.2：自助註冊選車隊（未給預設 otz，不合法回 400）。
    const fleet = parseFleetSelection(req.body.fleet);
    if (!fleet) return invalidFleetResponse(res);

    // v5.7.5：暱稱（name）、車牌、車型必填。
    if (!name || !username || !phone || !plate || !vehicle || !vehicleColor ||
        password.length < 8 || password.length > 200 ||
        name.length > 50 || username.length > 64 || phone.length > 20 ||
        plate.length > 20 || vehicle.length > 80 || vehicleName.length > 80 ||
        vehicleColor.length > 8 || /[\d/\r\n]/u.test(vehicleColor)) {
      return res.status(400).json({ error: "暱稱、手機、帳號、車牌、車型、車輛顏色必填，密碼至少 8 個字元" });
    }
    // 註冊限流：同 IP 每小時 10 次嘗試（防大量假帳號/車牌佔用）。
    const rateKey = clientIpKey(req, "driver-register");
    if (authRateLimited(rateKey, 10, 60 * 60 * 1000)) {
      return res.status(429).json({ error: "註冊次數過多，請稍後再試" });
    }
    recordAuthFailure(rateKey);

    if (!/^09\d{8}$/.test(username) && !/^09\d{8}$/.test(phone)) {
      return res.status(400).json({ error: "帳號或手機請輸入 09 開頭共 10 碼電話" });
    }

    const existing = await getDriverByUsername(username);
    if (existing) {
      return res.status(409).json({ error: "司機帳號已存在，請直接登入" });
    }

    // A4：車牌已存在拒絕註冊（避免冒用他人車輛），請聯絡管理員處理。
    {
      const vehicles = await listVehicles();
      if ((vehicles || []).some(item =>
          String(item.plate || "").trim().toUpperCase() === plate)) {
        return res.status(409).json({ error: "車牌已存在，請聯絡管理員確認" });
      }
    }
    const passwordHash = await bcrypt.hash(password, 12);
    let assignedVehicle = null;
    {
      try {
        assignedVehicle = await createVehicle({
          plate,
          brand: vehicleName || null,
          model: vehicle,
          color: vehicleColor,
          seats: 4,
          is_active: true
        });
      } catch (error) {
        if (String(error.code) === "23505") {
          return res.status(409).json({ error: "車牌已存在，請聯絡管理員確認" });
        }
        throw error;
      }
    }
    const driver = await createDriver({
      name,
      username,
      password_hash: passwordHash,
      phone,
      plate: assignedVehicle?.plate || plate || null,
      vehicle: assignedVehicle?.model || vehicle || vehicleName || null,
      vehicle_id: assignedVehicle?.id || null,
      member_role: "driver",
      fleet,
      // v5.11.50：使用者定案自助註冊直接啟用，註冊後即可登入（status 仍 offline，上線接單由司機自行切換）。
      status: "offline",
      is_active: true
    });
    await persistDriverFleet(driver.id, fleet);

    await createAuditLog({
      actor_type: "driver",
      actor_id: String(driver.id),
      action: "driver.self_register",
      entity_type: "driver",
      entity_id: String(driver.id),
      details: { username, phone, plate, vehicle,
        vehicle_name: vehicleName, vehicle_color: vehicleColor, fleet }
    });

    res.status(201).json({
      id: driver.id,
      name: driver.name,
      username: driver.username,
      phone: driver.phone,
      plate: driver.plate,
      vehicle: driver.vehicle,
      vehicle_color: vehicleColor,
      status: driver.status,
      is_active: driver.is_active,
      fleet,
      fleet_brand: fleetBrand(fleet),
      message: "註冊完成，已啟用，請直接登入"
    });
  } catch (error) {
    console.error("Driver register failed:", error?.message || error);
    res.status(500).json({ error: "註冊失敗，請稍後再試" });
  }
});

app.get("/api/admin/orders", adminAuth, async (req, res) => {
  try {
    // v5.7.2：?fleet=otz|syd|ntr|all 篩選（未給=全部）。
    const fleetFilter = parseFleetFilter(req.query?.fleet);
    if (!fleetFilter) return invalidFleetResponse(res);
    const state = await readV570State().catch(() => ({ extras: {} }));
    const offers = await readDispatchOffers().catch(() => ({}));
    const fleetMap = await readDriverFleetMap();
    const driversById = Object.fromEntries(
      (await listDrivers().catch(() => [])).map(d => [String(d.id), d]));
    const orders = filterByFleet(await listOrders(), fleetFilter,
      order => orderFleet(order));
    res.json(orders.map(order => {
      const extras = state.extras[String(order.id)] || {};
      const offer = offers[String(order.id)] || null;
      const assignedDriver = order.assigned_driver_id
        ? driversById[String(order.assigned_driver_id)] : null;
      return {
        ...maskOrderForAdmin(order),
        source: isGuestOrder(order, extras) ? "guest_web" : null,
        source_label: orderSourceLabel(order, extras),
        fleet: orderFleet(order),
        fleet_brand: fleetBrand(orderFleet(order)),
        assigned_driver_fleet: assignedDriver
          ? driverFleet(assignedDriver, fleetMap) : null,
        arrived_at: extras.arrived_at || null,
        boarded_at: extras.boarded_at || null,
        urge_count: Number(extras.urge_count) || 0,
        waiting: waitingStatus(extras),
        cancellation_fee: extras.cancellation_fee ?? null,
        chat_unread_count: Number(extras.chat_unread_admin) || 0,
        has_track: Boolean(extras.track_saved_at),
        rebate: extras.rebate || null,
        dispatch_offer: offer ? {
          status: offer.status,
          current_driver_id: offer.current_driver_id ?? null,
          current_driver_name: offer.current_driver_id
            ? driversById[String(offer.current_driver_id)]?.name || null
            : null,
          attempt: offer.attempt || 0,
          offered_at: offer.offered_at || null,
          deadline_at: offer.deadline_at || null,
          countdown_seconds: offer.deadline_at
            ? Math.max(0, Math.ceil(
                (Date.parse(offer.deadline_at) - Date.now()) / 1000))
            : null,
          tried_count: Object.keys(offer.tried || {}).length
        } : null
      };
    }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/admin/drivers", adminAuth, async (req, res) => {
  try {
    // v5.7.2：?fleet=otz|syd|ntr|all 篩選（未給=全部）。
    const fleetFilter = parseFleetFilter(req.query?.fleet);
    if (!fleetFilter) return invalidFleetResponse(res);
    // v5.6.6：附司機即時定位年齡與地圖連結供後台顯示（不設過期離線）。
    const fleetMap = await readDriverFleetMap();
    const drivers = filterByFleet(await listDrivers(), fleetFilter,
      driver => driverFleet(driver, fleetMap));
    const missState = await readDriverMissState();
    const v570State = await readV570State().catch(() => ({ wallets: {} }));
    const feeState = await readMonthlyFeeState();
    res.json(stripPasswordHash(drivers.map(driver => {
      const missEntry = driverMissEntry(missState, driver.id);
      const locatedAt = Date.parse(driver.last_location_at || "");
      const hasLocation = driver.current_latitude != null &&
        driver.current_longitude != null;
      return {
        ...withDriverFleet(driver, fleetMap),
        location_age_seconds: Number.isFinite(locatedAt)
          ? Math.max(0, Math.round((Date.now() - locatedAt) / 1000)) : null,
        location_maps_url: hasLocation
          ? `https://www.google.com/maps/search/?api=1&query=${driver.current_latitude},${driver.current_longitude}`
          : null,
        miss_count: missEntry.count,
        miss_limit: DRIVER_MISS_LIMIT,
        auto_offline_at: missEntry.auto_offline_at || null,
        auto_offline_reason: missEntry.auto_offline_reason || null,
        miss_history: missEntry.history.slice(-5),
        wallet_balance: walletEntry(v570State, driver.id).balance,
        wallet_low_balance:
          walletEntry(v570State, driver.id).balance < 100,
        wallet_can_accept: walletEntry(v570State, driver.id).balance > 0,
        monthly_fee: evaluateMonthlyFee(
          feeState.records[String(driver.id)], feeState.config)
      };
    })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// v5.7.2 後台車隊統計：各車隊司機/訂單數與回金總額，
// ?fleet= 指定時 selected 為該車隊（all 為總計），fleets 永遠
// 回三車隊明細供後台對照。回金總額依 order_extras 實際扣款
// 紀錄彙總；完成逾 3 天的 extras 清理後不再計入（rebate_scope
// 揭露，不假裝全歷史）。訂單範圍同 listOrders 近 500 筆。
app.get("/api/admin/fleet-stats", adminAuth, async (req, res) => {
  try {
    const fleetFilter = parseFleetFilter(req.query?.fleet);
    if (!fleetFilter) return invalidFleetResponse(res);
    const [orders, drivers, state, fleetMap, settings] = await Promise.all([
      listOrders(), listDrivers(),
      readV570State().catch(() => ({ extras: {} })),
      readDriverFleetMap(), ensureFleetSettings()]);
    const stats = summarizeFleetStats({
      orders, drivers, extrasByOrderId: state.extras || {},
      driverFleetMap: fleetMap, settings });
    res.json({
      fleet_filter: fleetFilter,
      selected: fleetFilter === "all"
        ? stats.totals : stats.fleets[fleetFilter],
      fleets: stats.fleets,
      totals: stats.totals,
      fleet_rebate: parseFleetRebateSettings(settings),
      rebate_scope: "order_extras_retention",
      rebate_note: "回金總額依訂單附加狀態實際扣款紀錄彙總（近500筆訂單；完成逾3天清理後不計）"
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/admin/vehicles", adminAuth, async (_req, res) => {
  try {
    res.json(await listVehicles());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/vehicles", adminAuth, async (req, res) => {
  try {
    const plate = String(req.body.plate || "").trim().toUpperCase();
    const model = String(req.body.model || "").trim();
    const seats = Number(req.body.seats || 4);

    if (!plate || !model || plate.length > 20 || model.length > 80 ||
        String(req.body.brand || "").length > 80 ||
        String(req.body.color || "").length > 30 ||
        !Number.isInteger(seats) || seats < 1 || seats > 20) {
      return res.status(400).json({ error: "車牌、車型必填，座位數需為 1～20" });
    }

    const vehicle = await createVehicle({
      plate,
      brand: String(req.body.brand || "").trim() || null,
      model,
      color: String(req.body.color || "").trim() || null,
      seats,
      is_active: true
    });

    await createAuditLog({ actor_type: "admin", action: "vehicle.create", entity_type: "vehicle", entity_id: String(vehicle.id), details: { plate, model } });

    res.status(201).json(vehicle);
  } catch (error) {
    const status = String(error.code) === "23505" ? 409 : 500;
    res.status(status).json({ error: status === 409 ? "車牌已存在" : error.message });
  }
});

app.post("/api/admin/vehicles/:id/toggle", adminAuth, async (req, res) => {
  try {
    const vehicle = await getVehicleById(Number(req.params.id));
    const updated = await updateVehicle(vehicle.id, { is_active: !vehicle.is_active });
    await createAuditLog({ actor_type: "admin", action: "vehicle.toggle", entity_type: "vehicle", entity_id: String(vehicle.id), details: { is_active: updated.is_active } });
    res.json(updated);
  } catch (error) {
    if (String(error.code) === "PGRST116" || /not found/iu.test(error.message || "")) {
      return res.status(404).json({ error: "找不到車輛" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/drivers", adminAuth, async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    // v5.7.2：後台新增司機選車隊（未給預設 otz，不合法回 400）。
    const fleet = parseFleetSelection(req.body.fleet);
    if (!fleet) return invalidFleetResponse(res);

    if (!req.body.name || String(req.body.name).length > 50 || !username ||
        username.length > 64 || password.length < 8 || password.length > 200 ||
        String(req.body.phone || "").length > 20) {
      return res.status(400).json({
        error: "姓名、帳號必填，密碼至少 8 個字元"
      });
    }

    const existing = await getDriverByUsername(username);

    if (existing) {
      return res.status(409).json({ error: "司機帳號已存在" });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const allowedRoles = ["driver", "dispatcher", "manager"];
    const memberRole = allowedRoles.includes(req.body.memberRole)
      ? req.body.memberRole
      : "driver";
    const vehicleId = req.body.vehicleId ? parsePositiveId(req.body.vehicleId) : null;
    if (req.body.vehicleId && !vehicleId) {
      return res.status(400).json({ error: "車輛編號不正確" });
    }
    const assignedVehicle = vehicleId ? await getVehicleById(vehicleId) : null;

    if (assignedVehicle && !assignedVehicle.is_active) {
      return res.status(409).json({ error: "無法指派已停用的車輛" });
    }

    const driver = await createDriver({
      name: req.body.name,
      username,
      password_hash: passwordHash,
      phone: req.body.phone || null,
      plate: assignedVehicle?.plate || null,
      vehicle: assignedVehicle?.model || null,
      vehicle_id: assignedVehicle?.id || null,
      member_role: memberRole,
      fleet,
      status: "available",
      is_active: true
    });
    await persistDriverFleet(driver.id, fleet);

    await createAuditLog({ actor_type: "admin", action: "member.create", entity_type: "driver", entity_id: String(driver.id), details: { username, member_role: memberRole, fleet } });

    res.json({
      id: driver.id,
      name: driver.name,
      username: driver.username,
      phone: driver.phone,
      plate: driver.plate,
      vehicle: driver.vehicle,
      vehicle_id: driver.vehicle_id,
      member_role: driver.member_role,
      status: driver.status,
      is_active: driver.is_active,
      fleet,
      fleet_brand: fleetBrand(fleet)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});



// v5.6.9：刪除全部未處理訂單（pending＋awaiting_customer，不可逆）。
// 需 admin token＋確認文字；進行中/已完成/已取消保留；寫 audit log。
app.delete("/api/admin/orders/pending", adminAuth, async (req, res) => {
  try {
    if (String(req.body?.confirm || "") !== "刪除全部未處理訂單") {
      return res.status(400).json({ error: "請輸入確認文字「刪除全部未處理訂單」" });
    }
    const result = await deletePendingOrders();
    await withDispatchOffers(async fresh => {
      for (const key of Object.keys(fresh)) delete fresh[key];
    }).catch(() => {});
    await createAuditLog({
      actor_type: "admin",
      action: "order.delete_pending_all",
      entity_type: "order",
      entity_id: "pending",
      details: result
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// v5.6.7：刪除全部司機帳號（不可逆）。需 admin token＋確認文字，
// 訂單保留（assigned_driver_id 設 null），寫 audit log，回傳刪除筆數。
app.delete("/api/admin/drivers/all", adminAuth, async (req, res) => {
  try {
    if (String(req.body?.confirm || "") !== "刪除全部司機帳號") {
      return res.status(400).json({ error: "請輸入確認文字「刪除全部司機帳號」" });
    }
    const result = await deleteAllDrivers();
    // 連續未接狀態一併清空，避免新帳號沿用舊計數。
    await updateSetting(DRIVER_MISS_STATE_SETTING, {}).catch(() => {});
    // v5.7.0：司機全刪時錢包一併清空，避免新帳號沿用舊餘額。
    await updateSetting(DRIVER_WALLETS_SETTING, {}).catch(() => {});
    // v5.7.2：車隊歸屬對照一併清空，避免新帳號沿用舊歸屬。
    await updateSetting(DRIVER_FLEETS_SETTING, {}).catch(() => {});
    if (typeof cachedSettings === "object" && cachedSettings) {
      cachedSettings = { ...cachedSettings,
        [DRIVER_MISS_STATE_SETTING]: {}, [DRIVER_WALLETS_SETTING]: {},
        [DRIVER_FLEETS_SETTING]: {} };
    }
    await createAuditLog({
      actor_type: "admin",
      action: "driver.delete_all",
      entity_type: "driver",
      entity_id: "all",
      details: result
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/drivers/:id/vehicle", adminAuth, async (req, res) => {
  try {
    const driver = await getDriverById(Number(req.params.id));
    const vehicleId = req.body.vehicleId ? parsePositiveId(req.body.vehicleId) : null;
    if (req.body.vehicleId && !vehicleId) {
      return res.status(400).json({ error: "車輛編號不正確" });
    }
    const vehicle = vehicleId ? await getVehicleById(vehicleId) : null;

    if (vehicle && !vehicle.is_active) {
      return res.status(409).json({ error: "無法指派已停用的車輛" });
    }

    const updated = await updateDriver(driver.id, {
      vehicle_id: vehicle?.id || null,
      plate: vehicle?.plate || null,
      vehicle: vehicle?.model || null
    });
    await createAuditLog({ actor_type: "admin", action: "driver.vehicle.update", entity_type: "driver", entity_id: String(driver.id), details: { vehicle_id: updated.vehicle_id } });
    res.json(stripPasswordHash(await enrichDriverFleet(updated)));
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND" || String(error.code) === "PGRST116") {
      return res.status(404).json({ error: "找不到司機或車輛" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/drivers/:id/toggle", adminAuth, async (req, res) => {
  try {
    const driver = await getDriverById(Number(req.params.id));

    const updated = await updateDriver(driver.id, {
      is_active: !driver.is_active,
      status: driver.is_active ? "offline" : "available"
    });
    await createAuditLog({ actor_type: "admin", action: "driver.toggle", entity_type: "driver", entity_id: String(driver.id), details: { is_active: updated.is_active } });
    res.json(stripPasswordHash(await enrichDriverFleet(updated)));
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到司機" });
    }
    res.status(500).json({ error: error.message });
  }
});


// v5.11.57：刪除單一司機帳號（不可逆）。adminAuth＋確認文字
// 「刪除司機帳號」；訂單保留解除指派，錢包/未接/車隊/月費紀錄一併
// 清除避免新帳號沿用，寫 audit log。/all 路由在前，不會被 :id 吃掉。
app.delete("/api/admin/drivers/:id", adminAuth, async (req, res) => {
  try {
    const driverId = parsePositiveId(req.params.id);
    if (!driverId) {
      return res.status(400).json({ error: "司機編號不正確" });
    }
    if (String(req.body?.confirm || "") !== "刪除司機帳號") {
      return res.status(400).json({ error: "請輸入確認文字「刪除司機帳號」" });
    }
    const driver = await getDriverById(driverId);
    const result = await deleteDriver(driver.id);
    if (!result.deleted_drivers) {
      return res.status(404).json({ error: "找不到司機" });
    }
    const key = String(driver.id);
    await withSettingsWriteLock(async () => {
      const settings = await loadSettings();
      const parse = raw => {
        let v = raw;
        if (typeof v === "string") { try { v = JSON.parse(v); } catch { return {}; } }
        return v && typeof v === "object" && !Array.isArray(v) ? v : {};
      };
      for (const settingKey of [DRIVER_MISS_STATE_SETTING,
        DRIVER_WALLETS_SETTING, DRIVER_FLEETS_SETTING,
        MONTHLY_FEE_RECORDS_SETTING]) {
        const map = parse(settings[settingKey]);
        if (key in map) {
          delete map[key];
          await updateSetting(settingKey, map);
          if (typeof cachedSettings === "object" && cachedSettings) {
            cachedSettings = { ...cachedSettings, [settingKey]: map };
          }
        }
      }
    }).catch(error => console.error("Driver delete settings cleanup failed:",
      error?.message || error));
    await createAuditLog({
      actor_type: "admin",
      action: "driver.delete",
      entity_type: "driver",
      entity_id: key,
      details: { username: driver.username || null, ...result }
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到司機" });
    }
    res.status(500).json({ error: error.message });
  }
});

// v5.7.2 後台改司機歸屬車隊：寫 settings 對照表（權威）並鏡像
// drivers.fleet（欄位未建時 db.js 自動退回）。v5.7.5 共用司機池：
// 歸屬僅顯示/統計，改車隊不釋放目前派單、不影響接單資格。
app.put("/api/admin/drivers/:id/fleet", adminAuth, async (req, res) => {
  try {
    const fleet = parseFleetSelection(req.body?.fleet);
    if (!fleet || req.body?.fleet === undefined ||
        String(req.body.fleet).trim() === "") {
      return invalidFleetResponse(res);
    }
    const driver = await getDriverById(Number(req.params.id));
    const previousFleet = await resolveDriverFleet(driver);
    await persistDriverFleet(driver.id, fleet);
    const updated = await updateDriver(driver.id, { fleet })
      .catch(error => {
        console.error("Driver fleet mirror update failed:",
          error?.message || error);
        return driver;
      });
    await createAuditLog({ actor_type: "admin",
      action: "driver.fleet.update", entity_type: "driver",
      entity_id: String(driver.id),
      details: { fleet, previous_fleet: previousFleet } });
    res.json(stripPasswordHash({
      ...updated, fleet, fleet_brand: fleetBrand(fleet) }));
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到司機" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/orders/:id/assign", adminAuth, async (req, res) => {
  try {
    const orderId = parsePositiveId(req.params.id);
    const driverId = parsePositiveId(req.body.driverId);
    if (!orderId || !driverId) {
      return res.status(400).json({ error: "訂單或司機資料格式不正確，請重新整理後再派單" });
    }

    const order = await getOrder(orderId);

    if (order.status !== "pending") {
      return res.status(409).json({ error: "只有待接單可以派單" });
    }

    const driver = await getDriverById(driverId);

    if (!driver || !driver.is_active) {
      return res.status(404).json({ error: "找不到可用司機" });
    }

    // 月費鎖定（未開通/逾期）後台人工派單亦擋（無 force 繞過，
    // 請先在月費管理開通）。
    const assignMonthlyFee = await monthlyFeeForDriver(driver.id);
    if (assignMonthlyFee.locked) {
      return res.status(409).json({
        error: "司機月費未開通/已逾期鎖定，無法派單（請先開通月費）",
        code: MONTHLY_FEE_LOCKED_CODE, monthly_fee: assignMonthlyFee
      });
    }

    // v5.7.5 共用司機池：後台人工派單跨車隊不擋（不需 force）；
    // 費率/低消/回金依訂單車隊，歸屬僅記錄顯示/統計。
    const driverFleetId = await resolveDriverFleet(driver);
    const crossFleet = driverFleetId !== orderFleet(order);

    // v5.7.0 儲值回金：餘額不足不派單；後台人工派單可 force 強制
    // （完成時照訂單車隊規則扣回金，餘額可為負，之後不可接單）。
    const assignWallet = await driverWalletSummary(driver.id);
    const assignCheck = await walletCheckForOrder(
      assignWallet.balance, order);
    if (!assignCheck.ok && req.body.force !== true) {
      maybeEmitLowBalance(driver, assignWallet, order);
      return res.status(409).json({
        error: "司機儲值餘額不足，無法派單（可先加值，或 force 強制派單）",
        code: "WALLET_INSUFFICIENT", wallet: assignWallet,
        estimated_rebate: assignCheck.estimated_rebate,
        fleet: assignCheck.fleet,
        rebate_multiplier: assignCheck.rebate_multiplier,
        rebate_fixed_add: assignCheck.rebate_fixed_add
      });
    }

    // A7：finalFare 有提供須為 >0 整數；未提供才用預估車資。
    const finalFare = req.body.finalFare === undefined || req.body.finalFare === null || req.body.finalFare === ""
      ? Number(order.estimated_fare)
      : Number(req.body.finalFare);
    if (!Number.isInteger(finalFare) || finalFare <= 0) {
      return res.status(400).json({ error: "最終車資須為大於 0 的整數" });
    }
    const updated = await claimOrder(order.id, driver.id, finalFare);
    await clearDispatchOffer(order.id).catch(() => {});
    const assignVehicle = driver.vehicle_id
      ? await getVehicleById(driver.vehicle_id).catch(() => null) : null;
    const assignClaim = {
      source: "admin_assign",
      plate: driver.plate || null,
      color: assignVehicle?.color || null,
      vehicle: driver.vehicle || assignVehicle?.model || assignVehicle?.brand || null,
      eta_minutes: null
    };
    await (typeof recordGuestClaim === "function"
      ? recordGuestClaim(updated, assignClaim) : null);

    await createAuditLog({ actor_type: "admin", action: "order.assign", entity_type: "order", entity_id: String(order.id), details: { driver_id: driver.id, final_fare: updated.final_fare, order_fleet: orderFleet(order), driver_fleet: driverFleetId, cross_fleet: crossFleet, fleet_override: false } });

    // 派單已成功寫入 DB：LINE 通知失敗不可回 500 假裝派單失敗
    // （後台重試會撞已接單），改回成功＋notification_failed 供人工確認。
    let notificationFailed = false;
    await notifyCustomer(updated, "accept", { driverClaim: assignClaim }).catch(error => {
      notificationFailed = true;
      logLinePushError("Admin assign customer notification failed", error);
    });

    res.json({ ...stripOrderForDriver(updated, driver.id),
      fleet: orderFleet(order), driver_fleet: driverFleetId,
      cross_fleet: crossFleet, fleet_override: false, shared_pool: true,
      notification_failed: notificationFailed });
  } catch (error) {
    if (sendClaimError(res, error)) return;
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/orders/:id/action", adminAuth, async (req, res) => {
  try {
    const order = await getOrder(Number(req.params.id));
    const action = req.body.action;
    let values = {};
    // A7：狀態白名單，已完成/已取消不可再操作；完成限 pending/accepted，
    // 取消限 awaiting_customer/pending/accepted。
    if (!["complete", "cancel"].includes(action)) {
      return res.status(400).json({ error: "未知操作" });
    }
    const allowedFrom = action === "complete"
      ? ["pending", "accepted"]
      : ["awaiting_customer", "pending", "accepted"];
    if (!allowedFrom.includes(order.status) || order.completed_at || order.cancelled_at) {
      return res.status(409).json({ error: "此訂單狀態不允許此操作" });
    }

    if (action === "complete") {
      values = {
        status: "completed",
        completed_at: new Date().toISOString()
      };
    } else if (action === "cancel") {
      values = {
        status: "cancelled",
        cancelled_at: new Date().toISOString()
      };
    } else {
      return res.status(400).json({ error: "未知操作" });
    }

    // 條件更新防競態（司機同時完成/客人同時取消不互相覆寫）。
    const updated = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(order.id, order.status, values)
      : await updateOrder(order.id, values);
    if (!updated) {
      return res.status(409).json({ error: "此訂單狀態已變更，請重新整理" });
    }

    await createAuditLog({ actor_type: "admin", action: `order.${action}`, entity_type: "order", entity_id: String(order.id), details: values });

    // v5.7.0：後台完成已指派訂單同樣扣回金（冪等）；取消/完成標記
    // finished_at 供附加狀態 3 天後清理。
    let rebateResult = null;
    if (action === "complete") {
      rebateResult = await deductRebateForOrder(updated,
        Number(updated.final_fare || updated.estimated_fare) || 0)
        .catch(error => {
          console.error("Rebate deduction failed:", error?.message || error);
          return null;
        });
    }
    await withV570State(async state => {
      const extras = orderExtrasEntry(state, updated.id);
      extras.finished_at = new Date().toISOString();
      extras.updated_at = extras.finished_at;
    }).catch(() => {});

    if (order.assigned_driver_id) {
      await updateDriver(order.assigned_driver_id, { status: "available" })
        .catch(error => console.error("Driver reset after admin action failed:",
          error?.message || error));
    }

    let notificationFailed = false;
    await notifyCustomer(updated, action).catch(error => {
      notificationFailed = true;
      logLinePushError("Admin action customer notification failed", error);
    });
    // 後台無 req.driver（僅司機 JWT 有）：原寫法成功後拋錯回 500，
    // 後台以為操作失敗重試。改以訂單指派司機判讀去敏感欄位。
    res.json({ ...stripOrderForDriver(updated, updated.assigned_driver_id),
      notification_failed: notificationFailed,
      rebate: rebateResult?.rebate ?? null,
      rebate_detail: rebateResult ? {
        fleet: rebateResult.fleet,
        multiplier: rebateResult.multiplier,
        fixed_add: rebateResult.fixed_add,
        effective_fare: rebateResult.effective_fare,
        min_fare: rebateResult.min_fare
      } : null,
      wallet: rebateResult?.wallet
        ? walletSummary(rebateResult.wallet.balance) : null });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/orders/:id/fare", adminAuth, async (req, res) => {
  try {
    const amount = Number(req.body.finalFare);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000) {
      return res.status(400).json({ error: "車資須為大於 0 的整數" });
    }
    const order = await getOrder(Number(req.params.id));
    // 已收款改車資會與收據金額不一致；已取消單不可改。
    if (order.payment_status === "paid" || order.status === "cancelled") {
      return res.status(409).json({ error: "已收款或已取消訂單不可修改車資" });
    }
    // 條件更新：檢查後若同時收款完成，不可再改車資與收據不一致。
    const updated = typeof updateOrderFareIfUnpaid === "function"
      ? await updateOrderFareIfUnpaid(order.id, amount)
      : await updateOrder(order.id, { final_fare: amount });
    if (!updated) {
      return res.status(409).json({ error: "訂單狀態已變更（已收款或已取消），不可修改車資" });
    }
    await createAuditLog({ actor_type: "admin", action: "order.fare.update", entity_type: "order", entity_id: String(updated.id), details: { final_fare: updated.final_fare } });
    res.json(maskOrderForAdmin(updated));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 個資最小化（v5.6.5）：內部名單/快取 settings 含完整 LINE user id，
// 不回給前端；後台設定頁只需要一般費率/文案欄位。
const INTERNAL_SETTINGS_KEYS = new Set([
  LINE_MUTED_SOURCES_SETTING, HUMAN_ONLY_CUSTOMERS_SETTING,
  BOT_PAUSED_CUSTOMERS_SETTING, CUSTOMER_DISPLAY_NAMES_SETTING,
  DRIVER_WALLETS_SETTING, ORDER_EXTRAS_SETTING, DRIVER_MISS_STATE_SETTING,
  DISPATCH_OFFERS_SETTING, DRIVER_FLEETS_SETTING, GUEST_ORDERS_SETTING,
  GUEST_ACCOUNTS_SETTING,
  // 月費紀錄走專用端點，不進一般設定回應。
  MONTHLY_FEE_RECORDS_SETTING
]);
function publicSettings(settings) {
  return {
    ...Object.fromEntries(Object.entries(settings || {})
      .filter(([key]) => !INTERNAL_SETTINGS_KEYS.has(key))),
    // v5.7.2：每車隊回金規則永遠回完整值（含預設），後台直接顯示。
    [FLEET_REBATE_SETTING]: parseFleetRebateSettings(settings || {}),
    // 月費設定永遠回完整值（含預設：啟用、1 個月、寬限 0、提前 7 天）。
    [MONTHLY_FEE_CONFIG_SETTING]:
      parseMonthlyFeeConfig(settings?.[MONTHLY_FEE_CONFIG_SETTING]),
    // 客人網頁入口開關/客服連結（v5.9.1）永遠回完整值供後台顯示。
    [GUEST_CONFIG_SETTING]: parseGuestConfig(settings || {})
  };
}

app.get("/api/admin/settings", adminAuth, async (_req, res) => {
  try {
    res.json(publicSettings(
      await (typeof loadSettings === "function" ? loadSettings : listSettings)()));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/settings", adminAuth, async (req, res) => {
  try {
    const allowed = new Set([
      "fleet_name", "base_fare", "per_km", "per_minute", "default_toll",
      "night_surcharge", "line_welcome_message", "ignored_keywords", "receipt_prefix",
      // v5.7.2：每車隊回金乘數與固定加額（物件，部分更新合併）。
      FLEET_REBATE_SETTING,
      // v5.9.1：客人網頁入口開關與客服連結。
      GUEST_CONFIG_SETTING,
      // v5.11.80：颱風假車資 +50 後台開關（布林）。
      TYPHOON_SURCHARGE_SETTING
    ]);
    const entries = Object.entries(req.body || {}).filter(([key]) => allowed.has(key));

    if (!entries.length) return res.status(400).json({ error: "沒有可更新的設定" });

    // A7：settings 數值/型別驗證，全部通過才寫入（不部分更新）。
    const numericRules = {
      base_fare: value => Number.isFinite(value) && value > 0 && value <= 100000,
      per_km: value => Number.isFinite(value) && value >= 0 && value <= 100000,
      per_minute: value => Number.isFinite(value) && value >= 0 && value <= 100000,
      night_surcharge: value => Number.isFinite(value) && value >= 0 && value <= 100000,
      default_toll: value => Number.isFinite(value) && value >= 0 && value <= 100000
    };
    // fleet_rebate 先驗證並正規化為完整三車隊設定再寫入。
    const fleetRebateEntry = entries.find(
      ([key]) => key === FLEET_REBATE_SETTING);
    if (fleetRebateEntry) {
      const normalized = normalizeFleetRebateInput(
        fleetRebateEntry[1], await ensureFleetSettings());
      if (normalized.error) {
        return res.status(400).json({ error: normalized.error });
      }
      fleetRebateEntry[1] = normalized.value;
    }
    const guestConfigEntry = entries.find(
      ([key]) => key === GUEST_CONFIG_SETTING);
    if (guestConfigEntry) {
      const normalized = normalizeGuestConfigInput(guestConfigEntry[1]);
      if (normalized.error) {
        return res.status(400).json({ error: normalized.error });
      }
      guestConfigEntry[1] = normalized.value;
    }
    for (const [key, value] of entries) {
      if (key === FLEET_REBATE_SETTING || key === GUEST_CONFIG_SETTING) {
        continue; // 已於上方驗證
      } else if (key in numericRules) {
        if (typeof value !== "number" || !numericRules[key](value)) {
          return res.status(400).json({ error: `設定 ${key} 須為有效數值` });
        }
      } else if (key === TYPHOON_SURCHARGE_SETTING) {
        if (typeof value !== "boolean") {
          return res.status(400).json({ error: "颱風假開關須為布林值" });
        }
      } else if (key === "ignored_keywords") {
        if (!Array.isArray(value) || value.length > 50 ||
            value.some(item => typeof item !== "string" || item.length > 50)) {
          return res.status(400).json({ error: "ignored_keywords 須為字串陣列" });
        }
      } else if (typeof value !== "string" || value.length > 2000) {
        return res.status(400).json({ error: `設定 ${key} 須為字串` });
      }
    }

    for (const [key, value] of entries) await updateSetting(key, value);
    if (fleetRebateEntry) {
      cachedSettings = { ...cachedSettings,
        [FLEET_REBATE_SETTING]: fleetRebateEntry[1] };
      fleetSettingsCacheLoaded = true;
    }
    if (guestConfigEntry) {
      cachedSettings = { ...cachedSettings,
        [GUEST_CONFIG_SETTING]: guestConfigEntry[1] };
      guestConfigCache = { at: 0, value: null };
    }
    const typhoonEntry = entries.find(
      ([key]) => key === TYPHOON_SURCHARGE_SETTING);
    if (typhoonEntry) {
      cachedSettings = { ...cachedSettings,
        [TYPHOON_SURCHARGE_SETTING]: typhoonEntry[1] };
    }
    await createAuditLog({
      actor_type: "admin", action: "settings.update", entity_type: "settings",
      details: Object.fromEntries(entries)
    });
    res.json(publicSettings(
      await (typeof loadSettings === "function" ? loadSettings : listSettings)()));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/line/dispatch-test", adminAuth, async (req, res) => {
  const text = normalizeLineText(req.body.text || "OTZ 派單群組測試\n60/20/2\n上車地點:測試\n下車地點:測試");
  const isTest = (typeof stripTestOrderPrefix === "function" ? stripTestOrderPrefix : (text => ({ isTest: false, text: String(text || "") })) )(text).isTest;
  const groupIds = req.body.groupId
    ? [String(req.body.groupId).trim()]
    : isTest
      ? [(typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")] : getDispatchGroupIds();
  try {
    const results = await pushDispatchLineMessages(groupIds, text, { isTest });
    await createAuditLog({ actor_type: "admin", action: "line.dispatch_test", entity_type: "line", details: { groupIds } });
    res.json({ ok: true, groupIds, results });
  } catch (error) {
    const details = getLinePushErrorDetails(error);
    console.error("Dispatch group test push failed:", details);
    res.status(502).json({ ok: false, groupIds, error: details });
  }
});

app.post("/api/admin/line/main-push-test", adminAuth, async (req, res) => {
  const to = String(req.body.to || "").trim();
  const text = normalizeLineText(req.body.text || "OTZ 主帳號測試");
  if (!to) return res.status(400).json({ ok: false, error: "缺少 to" });

  try {
    await pushLineMessage(to, [{ type: "text", text }], { senderType: "system", meta: { admin_test: true } });
    await createAuditLog({ actor_type: "admin", action: "line.main_push_test", entity_type: "line", details: { to } });
    res.json({ ok: true, to });
  } catch (error) {
    const details = getLinePushErrorDetails(error);
    console.error("Main LINE push test failed:", details);
    res.status(502).json({ ok: false, to, error: details });
  }
});

app.post("/api/admin/line/resume-all", adminAuth, async (_req, res) => {
  try {
    for (const timer of humanHandoffTimers.values()) clearTimeout(timer);
    humanHandoffTimers.clear();
    humanHandoffReasons.clear();
    humanHandoffStartedAt.clear();
    humanHandoffExpiryAt.clear();
    humanHandoffUnanswered.clear();
    await updateSetting(LINE_MUTED_SOURCES_SETTING, []);
    await createAuditLog({ actor_type: "admin", action: "line.resume_all", entity_type: "line", details: {} });
    res.json({ ok: true, muted: [] });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/line/webhook-events", adminAuth, async (_req, res) => {
  res.json({ ok: true, events: recentLineWebhookEvents });
});

app.get("/api/admin/line/dispatch-status", adminAuth, async (req, res) => {
  const orderId = req.query.orderId === undefined ? null : Number(req.query.orderId);
  if (orderId !== null && (!Number.isSafeInteger(orderId) || orderId <= 0)) return res.status(400).json({ error: "Invalid order ID" });
  try {
    res.json(await getLineDispatchStatus(orderId));
  } catch {
    res.status(502).json({ error: "Dispatch diagnostics unavailable" });
  }
});

async function getLineDispatchStatus(orderId = null) {
  const groupIds = getDispatchGroupIds();
  const token = typeof getFleetChannelConfig === "function"
    ? getFleetChannelConfig("otz").accessToken
    : process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return { configured: false, groupIds,
    fleets: typeof fleetChannelStatus === "function" ? fleetChannelStatus() : {} };
  const read = async (path, body) => {
    try {
      const response = await fetch(`https://api.line.me/v2/bot/${path}`, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000)
      });
      return { status: response.status, data: await response.json() };
    } catch {
      return { status: null, data: null };
    }
  };
  const [quota, consumption, bot, ...groups] = await Promise.all([
    read("message/quota"), read("message/quota/consumption"), read("info"),
    ...[...groupIds, (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")].map(id => read(`group/${encodeURIComponent(id)}/summary`))
  ]);
  const limit = quota.data?.type === "limited" ? quota.data.value : null;
  const used = consumption.data?.totalUsage ?? null;
  let validation = null;
  if (orderId !== null) {
    const order = await getOrder(orderId);
    const result = await read("message/validate/push", { messages: [createDispatchTextMessage(formatDispatchOrderText(order))] });
    validation = { orderId, status: result.status, error: result.status === 200 ? null : result.data };
  }
  return {
    configured: true, groupIds, testDispatchGroupId: (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee"), intakeGroupIds: getIntakeGroupIds(), validation,
    fleets: typeof fleetChannelStatus === "function" ? fleetChannelStatus() : {},
    bot: { status: bot.status, userId: bot.data?.userId ?? null, displayName: bot.data?.displayName ?? null },
    groups: groups.map((result, index) => {
      const groupId = [...groupIds, (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")][index];
      return { groupId, status: result.status,
        accessible: result.status === 200 && result.data?.groupId === groupId };
    }),
    quota: { status: quota.status, consumptionStatus: consumption.status,
      type: quota.data?.type ?? null, limit, used,
      exhausted: typeof limit === "number" && typeof used === "number" ? used >= limit : null }
  };
}

// 後台客人辨識（v5.6.5）：顯示名稱（快取優先）/車隊品牌/最近訊息/
// 最近訂單/真人專屬與暫停狀態，依最近訊息排序；完整 LINE user id
// 只留在後端（遮罩末 4 碼），真人專屬/暫停仍以 customer id 操作。
app.get("/api/admin/customers", adminAuth, async (req, res) => {
  try {
    const [customers, settings, latestMessages, orders] = await Promise.all([
      listCustomers(),
      (typeof loadSettings === "function" ? loadSettings : listSettings)(),
      typeof listLatestCustomerMessages === "function"
        ? listLatestCustomerMessages().catch(() => ({})) : {},
      listOrders().catch(() => [])
    ]);
    res.json(await buildAdminCustomers({
      customers, settings, latestMessages, orders,
      profileResolver: customerProfileResolver,
      isHumanOnly: (fleet, userId) => isHumanOnlyListed(settings, fleet, userId),
      isTestDispatchAllowed: (fleet, userId) => isTestDispatchListed(settings, fleet, userId),
      botPausedUntil: (fleet, userId) => botPausedUntil(settings, fleet, userId),
      botPausedReason: (fleet, userId) => botPausedReason(settings, fleet, userId),
      query: req.query?.q || req.query?.search || ""
    }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/customers/:id/human-only", adminAuth, async (req, res) => {
  try {
    if (typeof req.body?.human_only !== "boolean") {
      return res.status(400).json({ error: "human_only 須為 true/false" });
    }
    const customers = await listCustomers();
    const customer = (customers || []).find(item => Number(item.id) === Number(req.params.id));
    if (!customer?.line_user_id) return res.status(404).json({ error: "找不到客戶" });
    const stored = String(customer.line_user_id);
    const match = stored.match(/^(otz|ntr|syd)[:：](.+)$/iu);
    const fleet = match ? match[1].toLowerCase() : "otz";
    const userId = match ? match[2] : stored;
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const next = toggleHumanOnlyList(
      settings[HUMAN_ONLY_CUSTOMERS_SETTING], fleet, userId, req.body.human_only);
    await updateSetting(HUMAN_ONLY_CUSTOMERS_SETTING, next);
    cachedSettings = { ...settings, [HUMAN_ONLY_CUSTOMERS_SETTING]: next };
    await createAuditLog({ actor_type: "admin", action: "customer.human_only",
      entity_type: "customer", entity_id: String(customer.id),
      details: { fleet, human_only: req.body.human_only } });
    res.json({ ok: true, id: customer.id, fleet, human_only: req.body.human_only });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/customers/:id/test-dispatch", adminAuth, async (req, res) => {
  try {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ error: "enabled 須為 true/false" });
    }
    const customers = await listCustomers();
    const customer = (customers || []).find(item => Number(item.id) === Number(req.params.id));
    if (!customer?.line_user_id) return res.status(404).json({ error: "找不到客戶" });
    const stored = String(customer.line_user_id);
    const match = stored.match(/^(otz|ntr|syd)[:：](.+)$/iu);
    const fleet = match ? match[1].toLowerCase() : "otz";
    const userId = match ? match[2] : stored;
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const next = toggleHumanOnlyList(
      settings[TEST_DISPATCH_USERS_SETTING], fleet, userId, req.body.enabled);
    await updateSetting(TEST_DISPATCH_USERS_SETTING, next);
    cachedSettings = { ...settings, [TEST_DISPATCH_USERS_SETTING]: next };
    await createAuditLog({ actor_type: "admin", action: "customer.test_dispatch",
      entity_type: "customer", entity_id: String(customer.id),
      details: { fleet, enabled: req.body.enabled } });
    res.json({ ok: true, id: customer.id, fleet, test_dispatch_allowed: req.body.enabled });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/customers/:id/bot-pause", adminAuth, async (req, res) => {
  try {
    if (typeof req.body?.paused !== "boolean") {
      return res.status(400).json({ error: "paused 須為 true/false" });
    }
    const hours = Number(req.body?.hours ?? 2);
    if (req.body.paused && (!Number.isFinite(hours) || hours <= 0 || hours > 24)) {
      return res.status(400).json({ error: "hours 須為 0–24" });
    }
    const customers = await listCustomers();
    const customer = (customers || []).find(item => Number(item.id) === Number(req.params.id));
    if (!customer?.line_user_id) return res.status(404).json({ error: "找不到客戶" });
    const stored = String(customer.line_user_id);
    const match = stored.match(/^(otz|ntr|syd)[:：](.+)$/iu);
    const fleet = match ? match[1].toLowerCase() : "otz";
    const userId = match ? match[2] : stored;
    const until = req.body.paused
      ? new Date(Date.now() + hours * 60 * 60 * 1000).toISOString() : null;
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const next = toggleBotPausedList(
      settings[BOT_PAUSED_CUSTOMERS_SETTING], fleet, userId, until);
    await updateSetting(BOT_PAUSED_CUSTOMERS_SETTING, next);
    cachedSettings = { ...settings, [BOT_PAUSED_CUSTOMERS_SETTING]: next };
    await createAuditLog({ actor_type: "admin", action: "customer.bot_pause",
      entity_type: "customer", entity_id: String(customer.id),
      details: { fleet, paused: req.body.paused, until } });
    res.json({ ok: true, id: customer.id, fleet, bot_paused_until: until });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put("/api/admin/customers/:id", adminAuth, async (req, res) => {
  try {
    const allowedTypes = ["regular", "vip", "blacklist"];
    if (!allowedTypes.includes(req.body.customer_type)) {
      return res.status(400).json({ error: "客戶類型不正確" });
    }
    if (String(req.body.name || "").length > 50 ||
        String(req.body.phone || "").length > 20 ||
        String(req.body.notes || "").length > 500) {
      return res.status(400).json({ error: "客戶資料長度不正確" });
    }
    const customer = await updateCustomer(Number(req.params.id), {
      name: String(req.body.name || "").trim() || null,
      phone: String(req.body.phone || "").trim() || null,
      customer_type: req.body.customer_type,
      notes: String(req.body.notes || "").trim() || null
    });
    await createAuditLog({ actor_type: "admin", action: "customer.update", entity_type: "customer", entity_id: String(customer.id), details: req.body });
    const { line_user_id: updatedLineUserId, ...safeCustomer } = customer;
    res.json({ ...safeCustomer,
      line_user_id_masked: maskLineUserId(updatedLineUserId) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/orders/:id/payment", adminAuth, async (req, res) => {
  const orderId = parsePositiveId(req.params.id);
  if (!orderId) return res.status(400).json({ error: "訂單編號不正確" });
  let claimed = null;
  let paymentCreated = false;
  try {
    const order = await getOrder(orderId);
    const method = String(req.body.method || "");
    if (!["cash", "line_pay"].includes(method)) {
      return res.status(400).json({ error: "付款方式不正確" });
    }
    // A7：payment 冪等，已收款重複呼叫回既有收據，不重複建 payment。
    if (order.payment_status === "paid") {
      let receipt = await getReceiptByOrderId(order.id);
      if (!receipt) {
        // 上次收款 payment 已建立但 receipt 失敗：補開收據，不重複建 payment。
        const healAmount = Number(order.final_fare || order.estimated_fare || 0);
        const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)()
          .catch(() => ({}));
        receipt = await createReceipt({
          order_id: order.id,
          receipt_no: `${settings.receipt_prefix || "OTZR"}-${String(order.id).padStart(8, "0")}`,
          amount: healAmount,
          payment_method: order.payment_method || method
        });
      }
      return res.json({ ok: true, already_paid: true, receipt });
    }
    if (order.status !== "completed") {
      return res.status(409).json({ error: "只有已完成訂單可以收款" });
    }
    const amount = req.body.amount === undefined || req.body.amount === null || req.body.amount === ""
      ? Number(order.final_fare || order.estimated_fare || 0)
      : Number(req.body.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000) {
      return res.status(400).json({ error: "收款金額須為大於 0 的整數" });
    }
    const transactionRef = req.body.transactionRef
      ? String(req.body.transactionRef).slice(0, 100) : null;
    // 原子搶佔收款：併發雙擊只有一筆能把未付款改 paid，另一筆回既有收據。
    claimed = typeof updateOrderIfUnpaid === "function"
      ? await updateOrderIfUnpaid(order.id, {
          payment_method: method, payment_status: "paid",
          paid_at: new Date().toISOString() })
      : await updateOrder(order.id, {
          payment_method: method, payment_status: "paid",
          paid_at: new Date().toISOString() });
    if (!claimed) {
      const receipt = await getReceiptByOrderId(order.id);
      return res.json({ ok: true, already_paid: true, receipt });
    }
    const payment = await createPayment({ order_id: order.id, method, amount, status: "paid", transaction_ref: transactionRef, recorded_by: "admin" });
    paymentCreated = true;
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const receipt = await createReceipt({
      order_id: order.id,
      receipt_no: `${settings.receipt_prefix || "OTZR"}-${String(order.id).padStart(8, "0")}`,
      amount,
      payment_method: method
    });
    await createAuditLog({ actor_type: "admin", action: "payment.record", entity_type: "order", entity_id: String(order.id), details: { method, amount } });
    res.json({ payment, receipt });
  } catch (error) {
    // 已搶佔但 payment 未建立就失敗：回復未付款可重試。
    // payment 已建立、receipt 失敗時不可回復：重試會再建一筆 payment
    // 重複收款；保留 paid，重試時走 already_paid 補開收據。
    if (claimed && !paymentCreated) {
      await updateOrder(claimed.id, {
        payment_method: null, payment_status: "unpaid", paid_at: null
      }).catch(() => {});
    }
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/admin/orders/:id/receipt", adminAuth, async (req, res) => {
  try {
    const receipt = await getReceiptByOrderId(Number(req.params.id));
    if (!receipt) return res.status(404).json({ error: "尚未開立收據" });
    res.json(receipt);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/orders/:id/rebook", adminAuth, async (req, res) => {
  try {
    const source = await getOrder(Number(req.params.id));
    const schedule = classifyRideSchedule(req.body.rideTime);
    const duplicate = await createOrder({
      fleet: source.fleet || "otz",
      ride_details: source.ride_details || null,
      customer_line_id: source.customer_line_id,
      customer_phone: source.customer_phone,
      pickup: source.pickup,
      destination: source.destination,
      ride_time: req.body.rideTime || null,
      is_reservation: schedule.isReservation,
      scheduled_at: schedule.scheduledAt,
      passengers: source.passengers,
      pickup_latitude: source.pickup_latitude,
      pickup_longitude: source.pickup_longitude,
      distance_km: source.distance_km,
      duration_min: source.duration_min,
      base_fare: source.base_fare,
      mileage_fare: source.mileage_fare,
      time_fare: source.time_fare,
      toll: source.toll,
      night_surcharge: source.night_surcharge,
      estimated_fare: source.estimated_fare,
      in_service_area: source.in_service_area,
      status: "pending"
    });
    await createAuditLog({ actor_type: "admin", action: "order.rebook", entity_type: "order", entity_id: String(duplicate.id), details: { source_order_id: source.id } });
    // A6：rebook 後發派單推播；失敗不假裝成功，回 dispatch_failed 供後台人工確認。
    let dispatchFailed = false;
    let partialDispatch = false;
    try {
      await pushOrderToDispatchGroup(duplicate);
    } catch (error) {
      dispatchFailed = true;
      partialDispatch = Array.isArray(error.results) && error.results.length > 0;
      logLinePushError("Rebook dispatch push failed", error);
    }
    res.status(201).json({ ...maskOrderForAdmin(duplicate), dispatch_failed: dispatchFailed, partial_dispatch: partialDispatch });
  } catch (error) {
    if (["INVALID_RIDE_TIME", "RIDE_TIME_EXPIRED"].includes(error.code)) {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/admin/audit-logs", adminAuth, async (_req, res) => {
  try {
    res.json(await listAuditLogs());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/driver/me", driverJwtAuth, async (req, res) => {
  try {
    const driver = await getDriverById(req.driver.driverId);
    // v5.6.6：預設車輛顏色/品牌供 App 一鍵接單帶入（查不到不擋登入）。
    let vehicleColor = null;
    let vehicleBrand = null;
    if (driver.vehicle_id && typeof getVehicleById === "function") {
      try {
        const vehicle = await getVehicleById(driver.vehicle_id);
        vehicleColor = vehicle?.color || null;
        vehicleBrand = vehicle?.brand || null;
      } catch { /* 預設車輛資訊缺失時 App 可手填 */ }
    }

    const missEntry = driverMissEntry(await readDriverMissState(), driver.id);
    const wallet = await driverWalletSummary(driver.id).catch(() => null);
    // v5.7.2：profile 回歸屬車隊與回金規則。v5.7.5 共用司機池：
    // 可查看/可接全部三車隊，歸屬僅顯示/統計；rebate_*/min_fare
    // 為歸屬車隊顯示值，實際費率/低消/回金依訂單車隊計算。
    const driverFleetId = await resolveDriverFleet(driver);
    const rebateRule = await rebateRuleForFleet(driverFleetId);
    res.json({
      wallet,
      fleet: driverFleetId,
      fleet_brand: fleetBrand(driverFleetId),
      rebate_multiplier: rebateRule.multiplier,
      rebate_fixed_add: rebateRule.fixed_add,
      min_fare: rebateRule.min_fare,
      fleet_rebate: await readFleetRebate(),
      shared_pool: true,
      rebate_scope: "order_fleet",
      can_view_fleets: ["otz", "syd", "ntr"],
      can_take_fleets: ["otz", "syd", "ntr"],
      available_fleets: ["otz", "syd", "ntr"].map(id => ({
        id, code: fleetCode(id), brand: fleetBrand(id),
        is_own: id === driverFleetId
      })),
      id: driver.id,
      name: driver.name,
      username: driver.username,
      phone: driver.phone,
      plate: driver.plate,
      vehicle: driver.vehicle,
      vehicle_id: driver.vehicle_id,
      vehicle_color: vehicleColor,
      miss_count: missEntry.count,
      miss_limit: DRIVER_MISS_LIMIT,
      miss_window_seconds: DRIVER_MISS_WINDOW_MS / 1000,
      auto_offline_at: missEntry.auto_offline_at || null,
      auto_offline_reason: missEntry.auto_offline_reason || null,
      vehicle_brand: vehicleBrand,
      member_role: driver.member_role,
      status: driver.status,
      is_active: driver.is_active,
      // 月費狀態（到期時間/剩餘天數供 App 提醒續繳）。
      monthly_fee: req.monthlyFee ||
        await monthlyFeeForDriver(driver.id)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/driver/location", driverJwtAuth, async (req, res) => {
  try {
    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);
    const accuracy = Number(req.body.accuracy);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return res.status(400).json({ error: "無法取得有效的 GPS 定位" });
    }
    if (latitude < 21.75 || latitude > 25.35 || longitude < 120 || longitude > 122) {
      return res.status(400).json({ error: "司機目前位置不在台灣本島範圍" });
    }
    if (Number.isFinite(accuracy) && accuracy > 1000) {
      return res.status(400).json({ error: "GPS 定位誤差過大，請移至訊號較佳處" });
    }

    const updated = await updateDriver(req.driver.driverId, {
      current_latitude: latitude,
      current_longitude: longitude,
      last_location_at: new Date().toISOString()
    });
    // v5.11.55：定位更新觸發補派。司機剛登入/移動進 20 分鐘範圍時，
    // 原本要等 exhausted 60 秒節流到期才重派，App 看起來不跳單。
    if (updated.status === "available") {
      void sweepDispatchOffers().catch(() => {});
    }
    res.json({
      latitude: updated.current_latitude,
      longitude: updated.current_longitude,
      last_location_at: updated.last_location_at
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/driver/orders", driverJwtAuth, async (req, res) => {
  try {
    const orders = await listOrders();
    const driver = await getDriverById(req.driver.driverId);
    // v5.7.5 共用司機池：待接單全車隊可見（實際只顯示目前單人
    // 遞補派給我的）；?fleet= 僅顯示篩選，未給/all 看全部，
    // 已接的自己訂單永遠顯示。餘額逐單依訂單車隊規則檢查。
    const viewFleet = parseDriverViewFleet(req, res);
    if (!viewFleet) return;
    const rebateRules = await rebateRulesByFleet();
    const ownOrders = orders.filter(order =>
      order.status === "accepted" &&
      Number(order.assigned_driver_id) === Number(driver.id)
    );
    const pendingOrders = orders.filter(order =>
      order.status === "pending" && !isFutureReservation(order) &&
      (viewFleet === "all" || orderFleet(order) === viewFleet));
    const wallet = await driverWalletSummary(driver.id);
    // 單人遞補派單：待接單只顯示目前派給我的（15 秒倒計時內）；
    // 無派單的 pending 觸發補派（我可能是最近者），逾時的觸發遞補。
    let offers = await readDispatchOffers().catch(() => ({}));
    const needEnsure = pendingOrders.filter(order =>
      !offerIsActive(offers[String(order.id)]));
    if (needEnsure.length && driver.status === "available") {
      for (const order of needEnsure.slice(0, 20)) {
        await ensureDispatchOffer(order).catch(() => {});
      }
      offers = await readDispatchOffers().catch(() => offers);
    }
    const nearbyOrders = pendingOrders
      .filter(order => {
        const offer = offers[String(order.id)];
        const rule = rebateRules[orderFleet(order)];
        return offerIsActive(offer) &&
          Number(offer.current_driver_id) === Number(driver.id) &&
          walletCanAcceptOrder(wallet.balance, order.estimated_fare,
            rule.multiplier, rule.fixed_add, rule.min_fare).ok;
      })
      .map(order => {
        const offer = offers[String(order.id)];
        return { ...order,
          offered_at: offer.offered_at,
          miss_deadline_at: offer.deadline_at,
          dispatch_attempt: offer.attempt };
      });
    const visible = [...ownOrders, ...nearbyOrders];
    const v570State = await readV570State().catch(() => ({ extras: {} }));
    res.json(visible.map(order => {
      const summary = driverOrderSummary(order,
        v570State.extras[String(order.id)] || null, wallet);
      return {
        ...stripOrderForDriver(order, driver.id),
        order_no: summary.order_no,
        fleet: summary.fleet,
        fleet_brand: summary.fleet_brand,
        dispatch: summary.dispatch,
        meter: summary.meter,
        arrived_at: summary.arrived_at,
        boarded_at: summary.boarded_at,
        urge_count: summary.urge_count,
        waiting: summary.waiting,
        chat_unread_count: summary.chat_unread_count,
        wallet: summary.wallet,
        offered_at: order.offered_at || null,
        miss_deadline_at: order.miss_deadline_at || null,
        dispatch_attempt: order.dispatch_attempt ?? null
      };
    }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 司機收入統計（v5.6.6）：今日/近7日/本月/累計 + 最近完成單。
// 資料來自 listOrders 近 500 筆；LINE 群組接單結案不在此統計。
app.get("/api/driver/income", driverJwtAuth, async (req, res) => {
  try {
    const orders = await listOrders();
    res.json(summarizeDriverIncome(orders, req.driver.driverId));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/driver/orders/:id/reject", driverJwtAuth, handleDriverRejectOrder);

// 拒絕接單（v5.6.6 防呆）：立即計一次連續未接並從該司機畫面移除；
// 訂單已被接走/取消時不計次。連續 5 次自動下線。
async function handleDriverRejectOrder(req, res) {
  try {
    const order = await getOrder(Number(req.params.id));
    if (order.status !== "pending") {
      return res.json({ ok: true, counted: false, error: "訂單已被接走或取消，不計次" });
    }
    if (isFutureReservation(order)) {
      // 預約單專區按拒絕只是不接此預約，不計連續未接。
      return res.json({ ok: true, counted: false, error: "預約單不計未接次數" });
    }
    // 單人遞補：只有目前被派的司機拒絕才計次並遞補下一位；
    // 未被派到此單者按拒絕不計次、不影響派單。
    const offers = await readDispatchOffers().catch(() => ({}));
    const offer = offers[String(order.id)];
    if (!offerIsActive(offer) ||
        Number(offer.current_driver_id) !== Number(req.driver.driverId)) {
      return res.json({ ok: true, counted: false,
        error: "此訂單目前未派給您，不計次" });
    }
    // 原子 claim 拒絕轉移：並發重複拒絕只有一位計次/遞補。
    let claimedReject = false;
    await withDispatchOffers(async fresh => {
      const current = fresh[String(order.id)];
      if (offerIsActive(current) &&
          Number(current.current_driver_id) === Number(req.driver.driverId)) {
        fresh[String(order.id)] =
          markOfferTried(current, req.driver.driverId, "rejected");
        claimedReject = true;
      }
    }).catch(() => {});
    if (!claimedReject) {
      return res.json({ ok: true, counted: false,
        error: "此訂單目前未派給您，不計次" });
    }
    let outcome;
    await withDriverMissState(async state => {
      outcome = recordDriverMiss(state, req.driver.driverId, order.id, "reject");
    });
    await createAuditLog({ actor_type: "driver", actor_id: String(req.driver.driverId),
      action: "order.reject", entity_type: "order", entity_id: String(order.id),
      details: { miss_count: outcome.entry.count } }).catch(() => {});
    if (outcome.autoOffline) {
      await applyDriverAutoOffline(req.driver.driverId, outcome.entry);
    }
    // 立即遞補下一位最近的司機（已拒絕者不再派同一張）。
    await advanceDispatchOffer(order, req.driver.driverId, "rejected")
      .catch(() => {});
    res.json({
      ok: true, counted: true,
      miss_count: outcome.entry.count,
      miss_limit: DRIVER_MISS_LIMIT,
      auto_offline: outcome.autoOffline,
      auto_offline_reason: outcome.entry.auto_offline_reason || null
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

// v5.11.61：舊司機補填/修改車輛顏色（註冊時沒填、客人收不到顏色）。
app.post("/api/driver/vehicle-color", driverJwtAuth, async (req, res) => {
  try {
    const color = String(req.body.vehicle_color || req.body.color || "").trim();
    if (!color || color.length > 8 || /[\d/\r\n]/u.test(color)) {
      return res.status(400).json({ error: "車輛顏色必填（例：白色）" });
    }
    const driver = await getDriverById(req.driver.driverId);
    if (!driver?.vehicle_id) {
      return res.status(409).json({ error: "帳號尚無車輛資料，請聯絡車隊後台" });
    }
    await updateVehicle(driver.vehicle_id, { color });
    res.json({ ok: true, vehicle_color: color, vehicle: driver.vehicle || null });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/driver/orders/:id/claim", driverJwtAuth, handleDriverClaimOrder);

// App 接單同步標記 LINE 派單群組（v5.6.6）：無 @All、best-effort，
// 失敗不影響接單結果；群組司機再回報會被狀態檢查擋下。
async function notifyDispatchGroupsOrderTaken(order) {
  const groupIds = typeof getDispatchGroupIds === "function"
    ? (typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(order, getDispatchGroupIds()) : [];
  const text = `訂單：${orderNo(order)}\n此單已由司機 App 接走，請勿重複接單。`;
  await Promise.allSettled(groupIds.map(groupId =>
    pushLineMessage(groupId, [{ type: "text", text }],
      { orderId: order.id, fleet: "otz" })));
}

// v5.11.61 接單鎖定：司機在 15 秒期限內按下接單後，先原子延長
// 派單期限 30 秒再做 ETA 等慢檢查。舊版先重打 Google ETA（最久
// 8 秒）才驗派單歸屬，檢查期間期限到期、計時器把單遞補給下一位，
// 司機明明按了接單卻被回「未派給您」，畫面看起來就是按了沒用。
// 網路延遲讓請求晚到幾秒（期限剛過、尚未遞補）也給 10 秒寬限。
async function holdDispatchOfferForClaim(order, driverId) {
  const tryHold = async () => {
    let held = null;
    await withDispatchOffers(async fresh => {
      const current = fresh[String(order.id)];
      const deadlineMs = Date.parse(current?.deadline_at || "");
      const mine = current?.status === "offering" &&
        Number(current.current_driver_id) === Number(driverId) &&
        !current.tried?.[String(driverId)];
      if (mine && Number.isFinite(deadlineMs) &&
          deadlineMs > Date.now() - 10000) {
        const nowIso = new Date().toISOString();
        current.deadline_at =
          new Date(Date.now() + 30000).toISOString();
        current.claiming_at = nowIso;
        current.updated_at = nowIso;
        held = { ...current };
      }
    }).catch(() => {});
    if (held) scheduleDispatchTimeout(order, held);
    return held;
  };
  if (await tryHold()) return true;
  const offers = await readDispatchOffers().catch(() => ({}));
  if (!offerIsActive(offers[String(order.id)])) {
    await ensureDispatchOffer(order).catch(() => {});
    if (await tryHold()) return true;
  }
  return false;
}

async function handleDriverClaimOrder(req, res) {
  try {
    const order = await getOrder(Number(req.params.id));

    if (order.status !== "pending") {
      return res.status(409).json({ error: "訂單已被接走" });
    }

    const driver = await getDriverById(req.driver.driverId);

    if (!driver.is_active) {
      return res.status(403).json({ error: "司機帳號已停用" });
    }

    // v5.7.5 共用司機池：跨車隊可接單（即時單與預約單皆可）；
    // 費率/低消/回金依訂單車隊，歸屬僅記錄顯示/統計。
    const driverFleetId = await resolveDriverFleet(driver);
    const crossFleet = driverFleetId !== orderFleet(order);

    // v5.7.0 儲值回金：餘額 <=0 或不足扣預估回金不可接單
    // （即時單與預約單都擋；預估回金依訂單車隊規則、低消後計算）。
    if (typeof driverWalletSummary === "function" &&
        typeof walletCanAcceptOrder === "function") {
      const wallet = await driverWalletSummary(driver.id);
      const check = await walletCheckForOrder(wallet.balance, order);
      if (!check.ok) {
        if (typeof maybeEmitLowBalance === "function") {
          maybeEmitLowBalance(driver, wallet, order);
        }
        return res.status(403).json({
          error: "儲值餘額不足，無法接單，請聯絡車隊後台加值",
          code: "WALLET_INSUFFICIENT", wallet,
          estimated_rebate: check.estimated_rebate,
          fleet: check.fleet,
          rebate_multiplier: check.rebate_multiplier,
          rebate_fixed_add: check.rebate_fixed_add,
          min_fare: check.min_fare
        });
      }
    }

    // v5.11.61 單人遞補硬規則前移：即時單先鎖定派單（延長期限）
    // 再做 ETA 慢檢查；未派給我立即回覆，不等 ETA 打完才拒絕。
    // 預約專區提前接不受此限。
    if (!isFutureReservation(order) &&
        !(await holdDispatchOfferForClaim(order, driver.id))) {
      return res.status(409).json({
        error: "此訂單目前未派給您（單人遞補派單中）",
        code: "NOT_OFFERED"
      });
    }

    // v5.6.6：一鍵接單可帶車牌/顏色/分鐘，未帶用預設車輛。
    let vehicleColor = null;
    let vehicleModel = driver.vehicle || null;
    if (driver.vehicle_id && typeof getVehicleById === "function") {
      try {
        const veh = await getVehicleById(driver.vehicle_id);
        vehicleColor = veh?.color || null;
        vehicleModel = vehicleModel || veh?.model || veh?.brand || null;
      } catch { /* 查不到車輛時以司機帳號車型處理 */ }
    }
    let claimInfo;
    if (isFutureReservation(order)) {
      // 預約單提前接：不受 20 分鐘車程限制，抵達時間顯示準時。
      claimInfo = parseDriverClaimInfo(req.body, driver, vehicleColor, "準時", vehicleModel);
    } else {
      // v5.11.61 不再 bypassCache：派單當下已驗證 ETA 並快取
      // （同 1.1km 桶 5 分鐘），接單重打 Google 只會拖慢、且 API
      // 暫時失敗時直線估算可能把已派的單誤擋。司機移動跨桶仍重算。
      const nearby = await filterNearbyPickupOrders(driver, [order]);
      if (!nearby.length) {
        return res.status(409).json({
          error: "此訂單距離目前位置超過 20 分鐘車程，或尚無定位，無法接單",
          code: "ETA_TOO_FAR"
        });
      }
      // 抵達分鐘由後端依司機當下定位到上車點 ETA 自動計算。
      claimInfo = parseDriverClaimInfo(req.body, driver, vehicleColor,
        nearby[0].pickup_eta_minutes, vehicleModel);
    }
    if (claimInfo.error) {
      return res.status(400).json({ error: claimInfo.error });
    }

    // 競態先接先得：claimOrder 為條件更新（pending 才成功），
    // 與 LINE 群組 completeDispatchOrder 共用同一狀態門檻。
    const updated = await claimOrder(order.id, driver.id, order.estimated_fare);
    await (typeof recordGuestClaim === "function" ? recordGuestClaim(updated, {
      source: "driver_app",
      plate: claimInfo.plate,
      color: claimInfo.color,
      vehicle: claimInfo.vehicle,
      eta_minutes: claimInfo.eta_minutes
    }) : null);

    await createAuditLog({ actor_type: "driver", actor_id: String(driver.id), action: "order.claim", entity_type: "order", entity_id: String(order.id), details: { source: "driver_app", claim: claimInfo } });
    // 接單成功：連續未接計數歸零、清除派單狀態。
    await withDriverMissState(async state => {
      resetDriverMiss(state, driver.id);
    }).catch(() => {});
    if (typeof clearDispatchOffer === "function") {
      await clearDispatchOffer(order.id).catch(() => {});
    }

    // v5.6.6：其他線上司機畫面即時移除；LINE 群組同步標記已接走。
    if (typeof broadcastOrderTaken === "function") broadcastOrderTaken(updated, "driver_app");
    if (typeof notifyDispatchGroupsOrderTaken === "function") {
      void notifyDispatchGroupsOrderTaken(updated).catch(() => {});
    }

    let notificationFailed = false;
    await notifyCustomer(updated, "accept", { driverClaim: claimInfo }).catch(error => {
      notificationFailed = true;
      logLinePushError("Driver claim customer notification failed", error);
    });

    res.json({ ...stripOrderForDriver(updated, driver.id),
      fleet: orderFleet(order), driver_fleet: driverFleetId,
      cross_fleet: crossFleet, shared_pool: true,
      claim: claimInfo,
      notification_failed: notificationFailed });
  } catch (error) {
    if (sendClaimError(res, error)) return;
    res.status(500).json({ error: error.message });
  }
}

app.post("/api/driver/orders/:id/action", driverJwtAuth, async (req, res) => {
  try {
    const order = await getOrder(Number(req.params.id));

    if (Number(order.assigned_driver_id) !== Number(req.driver.driverId)) {
      return res.status(403).json({ error: "這不是您的訂單" });
    }

    if (order.status !== "accepted") {
      return res.status(409).json({ error: "只有已接單訂單可以操作" });
    }

    const action = req.body.action;
    const nowIso = new Date().toISOString();
    const fleet = orderFleet(order);
    const state = await readV570State();
    const extras = { ...(state.extras[String(order.id)] || {}) };
    const wallet = walletSummary(walletEntry(state, req.driver.driverId).balance);
    const extrasResponse = extra => ({
      ...stripOrderForDriver(order, req.driver.driverId),
      arrived_at: extra.arrived_at || null,
      boarded_at: extra.boarded_at || null,
      urge_count: Number(extra.urge_count) || 0,
      waiting: waitingStatus(extra),
      chat_unread_count: Number(extra.chat_unread_driver) || 0,
      wallet
    });

    if (action === "start") {
      // 重複 start 冪等：不覆寫原開始時間。
      if (order.started_at) return res.json(extrasResponse(extras));
      const updated = await updateOrderIfStatus(order.id, "accepted",
        { started_at: nowIso });
      if (!updated) {
        return res.status(409).json({ error: "此訂單狀態已變更，請重新整理" });
      }
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId), action: "order.start",
        entity_type: "order", entity_id: String(order.id),
        details: { started_at: nowIso } });
      let notificationFailed = false;
      await notifyCustomer(updated, "start").catch(error => {
        notificationFailed = true;
        logLinePushError("Driver start customer notification failed", error);
      });
      return res.json({ ...extrasResponse(extras),
        started_at: updated.started_at,
        notification_failed: notificationFailed });
    }

    if (action === "arrived") {
      // 我到了（v5.7.0）：記錄抵達時間（冪等，不覆寫首次抵達），
      // 用該車隊官方帳號推播客人「車輛已抵達」＋車牌顏色；
      // 客人 id 剝除 ntr:/syd: 前綴、同訂單只成功推一次，
      // 推播失敗記錄不擋流程（重按 arrived 可重試，上限 3 次）。
      const firstArrival = !extras.arrived_at;
      if (firstArrival) extras.arrived_at = nowIso;
      const decision = shouldNotifyArrival(extras);
      let notifyStatus = extras.arrived_notify_status || null;
      if (decision.notify) {
        const customerLineId = stripFleetPrefixFromLineId(order.customer_line_id);
        if (!customerLineId) {
          notifyStatus = "skipped_no_customer";
        } else {
          const driver = await getDriverById(req.driver.driverId)
            .catch(() => null);
          let vehicleColor = null;
          let vehicleModel = driver?.vehicle || null;
          if (driver?.vehicle_id) {
            const veh = await getVehicleById(driver.vehicle_id)
              .catch(() => null);
            vehicleColor = veh?.color || null;
            vehicleModel = vehicleModel || veh?.model || veh?.brand || null;
          }
          const text = buildArrivalMessage({
            fleetBrand: fleetBrand(fleet),
            orderNoText: orderNo(order),
            plate: order.driver_plate || driver?.plate || null,
            color: vehicleColor,
            vehicle: vehicleModel
          });
          try {
            await pushLineMessage(customerLineId,
              [{ type: "text", text }],
              { orderId: order.id, fleet });
            notifyStatus = "sent";
          } catch (error) {
            notifyStatus = "failed";
            logLinePushError("Driver arrived customer notification failed",
              error);
          }
        }
        extras.arrived_notify_status = notifyStatus;
        extras.arrived_notify_attempts =
          (Number(extras.arrived_notify_attempts) || 0) + 1;
        if (notifyStatus === "sent") extras.arrived_notified_at = nowIso;
      }
      extras.updated_at = nowIso;
      await withV570State(async fresh => {
        Object.assign(orderExtrasEntry(fresh, order.id), extras);
      });
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId), action: "order.arrived",
        entity_type: "order", entity_id: String(order.id),
        details: { arrived_at: extras.arrived_at,
          notify_status: notifyStatus, first_arrival: firstArrival } });
      if (firstArrival) {
        emitAdminEvent("arrived", {
          order_id: Number(order.id), order_no: orderNo(order),
          driver_id: Number(req.driver.driverId),
          driver_name: order.driver_name || null,
          title: "司機已抵達",
          message: `${orderNo(order)} 司機已抵達上車地點` +
            (notifyStatus === "failed" ? "（客人推播失敗）" : ""),
          extra: { notify_status: notifyStatus }
        });
      } else if (notifyStatus === "failed") {
        emitAdminEvent("arrived_notify_failed", {
          order_id: Number(order.id), order_no: orderNo(order),
          driver_id: Number(req.driver.driverId),
          title: "抵達推播失敗",
          message: `${orderNo(order)} 車輛已抵達推播客人失敗，請人工聯絡`
        });
      }
      return res.json({ ...extrasResponse(extras),
        arrived_notify_status: notifyStatus,
        notification_failed: notifyStatus === "failed" });
    }

    if (action === "urge") {
      // 催客（v5.7.0）：最多兩次、抵達後 5 分鐘緩衝內拒絕、
      // 兩次間隔至少 2 分鐘；每次通知後台即時事件，第一次催客後
      // 等候費每分鐘 2 元起算，客人上車時併入 final_fare。
      const verdict = evaluateUrge(extras);
      if (!verdict.ok) {
        return res.status(409).json({ error: verdict.error,
          code: verdict.code,
          retry_after_seconds: verdict.retry_after_seconds ?? null,
          waiting: waitingStatus(extras) });
      }
      extras.urge_count = verdict.urge_count;
      extras.urge_at = [...(Array.isArray(extras.urge_at)
        ? extras.urge_at : []), nowIso];
      if (!extras.first_urge_at) extras.first_urge_at = nowIso;
      extras.updated_at = nowIso;
      await withV570State(async fresh => {
        Object.assign(orderExtrasEntry(fresh, order.id), extras);
      });
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId), action: "order.urge",
        entity_type: "order", entity_id: String(order.id),
        details: { urge_count: extras.urge_count, at: nowIso } });
      emitAdminEvent("urge", {
        order_id: Number(order.id), order_no: orderNo(order),
        driver_id: Number(req.driver.driverId),
        driver_name: order.driver_name || null,
        title: "司機催客",
        message: `${orderNo(order)} 第 ${extras.urge_count} 次催客，` +
          "等候費每分鐘 2 元起算",
        extra: { urge_count: extras.urge_count }
      });
      return res.json(extrasResponse(extras));
    }

    if (action === "boarded") {
      // 客人上車：跳錶起算點＋等候費結算點（冪等）。
      if (extras.boarded_at) return res.json(extrasResponse(extras));
      extras.boarded_at = nowIso;
      const waiting = computeWaitingFee({
        firstUrgeAt: extras.first_urge_at, endedAt: nowIso });
      extras.waiting_minutes = waiting.waiting_minutes;
      extras.waiting_fee = waiting.waiting_fee;
      extras.updated_at = nowIso;
      await withV570State(async fresh => {
        Object.assign(orderExtrasEntry(fresh, order.id), extras);
      });
      const details = String(order.ride_details || "");
      if (!/客人上車：/u.test(details)) {
        await updateOrderIfStatus(order.id, "accepted", {
          ride_details: [details, `客人上車：${nowIso}`,
            waiting.waiting_fee > 0
              ? `等候費：${waiting.waiting_fee} 元（催客後等候 ${waiting.waiting_minutes} 分鐘）`
              : null].filter(Boolean).join("\n")
        }).catch(() => {});
      }
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId), action: "order.boarded",
        entity_type: "order", entity_id: String(order.id),
        details: { boarded_at: nowIso, ...waiting } });
      return res.json(extrasResponse(extras));
    }

    if (action === "cancel") {
      // 等候逾時取消（v5.7.0）：總等候逾 15 分鐘且客人未上車，
      // 司機可取消；SYD/NTR 取消費 200 只記錄不自動收費，OTZ 免費。
      const status = waitingStatus(extras);
      if (!status.can_cancel_waiting) {
        return res.status(409).json({
          error: extras.arrived_at
            ? "總等候逾 15 分鐘才可取消"
            : "尚未記錄抵達，不可等候取消",
          code: "WAITING_CANCEL_NOT_ALLOWED", waiting: status });
      }
      const cancellationFee = cancellationFeeForFleet(fleet);
      const waiting = computeWaitingFee({
        firstUrgeAt: extras.first_urge_at, endedAt: nowIso });
      const details = [String(order.ride_details || ""),
        `等候逾時取消：等候 ${Math.floor(status.waited_seconds / 60)} 分鐘，` +
        `取消費 ${cancellationFee} 元（只記錄，未自動收費）`]
        .filter(Boolean).join("\n");
      const updated = await updateOrderIfStatus(order.id, "accepted", {
        status: "cancelled", cancelled_at: nowIso, ride_details: details
      });
      if (!updated) {
        return res.status(409).json({ error: "此訂單狀態已變更，請重新整理" });
      }
      extras.cancellation_fee = cancellationFee;
      extras.cancellation_reason = "waiting_timeout";
      extras.waiting_minutes = waiting.waiting_minutes;
      extras.waiting_fee = waiting.waiting_fee;
      extras.finished_at = nowIso;
      extras.updated_at = nowIso;
      await withV570State(async fresh => {
        Object.assign(orderExtrasEntry(fresh, order.id), extras);
      });
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId),
        action: "order.waiting_cancel", entity_type: "order",
        entity_id: String(order.id),
        details: { cancellation_fee: cancellationFee, fleet,
          waited_seconds: status.waited_seconds, ...waiting } });
      broadcastOrderTaken(updated, "driver_app");
      await updateDriver(req.driver.driverId, { status: "available" })
        .catch(() => {});
      emitAdminEvent("waiting_cancelled", {
        order_id: Number(order.id), order_no: orderNo(order),
        driver_id: Number(req.driver.driverId),
        driver_name: order.driver_name || null,
        title: "等候逾時取消",
        message: `${orderNo(order)} 等候逾 15 分鐘司機取消，` +
          `取消費 ${cancellationFee} 元（只記錄）`,
        extra: { cancellation_fee: cancellationFee }
      });
      let notificationFailed = false;
      await notifyCustomer(updated, "cancel").catch(error => {
        notificationFailed = true;
        logLinePushError("Driver waiting-cancel notification failed", error);
      });
      return res.json({ ...stripOrderForDriver(updated, req.driver.driverId),
        cancellation_fee: cancellationFee, waiting: waitingStatus(extras),
        wallet, notification_failed: notificationFailed });
    }

    if (action === "complete") {
      // 跳錶結算（v5.7.0）：後端依車隊費率重算，不信任 App 金額；
      // 有軌跡時距離以軌跡累計（防漂移/跳點）為準，有上車時間時
      // 行程分鐘以伺服器時間為準；等候費併入 final_fare；
      // 軌跡＋跳錶明細保存 3 天供後台路線圖與車資爭議驗證。
      const meterInput = req.body?.meter &&
        typeof req.body.meter === "object" ? req.body.meter : null;
      const rawTrack = req.body?.track ?? meterInput?.track ?? null;
      const rawPoints = Array.isArray(rawTrack) ? rawTrack
        : Array.isArray(rawTrack?.points) ? rawTrack.points : null;
      if (rawPoints && rawPoints.length > TRACK_MAX_INPUT_POINTS) {
        return res.status(400).json({
          error: `軌跡筆數上限 ${TRACK_MAX_INPUT_POINTS} 筆` });
      }
      const track = rawPoints ? sanitizeTrack(rawPoints) : null;
      const boardedAt = extras.boarded_at || null;
      const waiting = boardedAt &&
          Number.isFinite(Number(extras.waiting_fee))
        ? { waiting_minutes: Number(extras.waiting_minutes) || 0,
            waiting_fee: Number(extras.waiting_fee) || 0 }
        : computeWaitingFee({
            firstUrgeAt: extras.first_urge_at, endedAt: nowIso });
      let meter = null;
      const meterHasData = Boolean(meterInput && [
        meterInput.distance_km, meterInput.duration_min
      ].some(value => (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && value.trim() !== "" &&
          Number.isFinite(Number(value)))));
      if (meterHasData || (track && track.points.length >= 2)) {
        const trackKm = track && track.points.length >= 2
          ? accumulateTrackMeters(track.points) / 1000 : null;
        const boardedMinutes = boardedAt
          ? Math.max(0, (Date.parse(nowIso) - Date.parse(boardedAt)) / 60000)
          : null;
        meter = computeMeterFare({
          fleet,
          distanceKm: trackKm ?? meterInput?.distance_km,
          durationMin: boardedMinutes ?? meterInput?.duration_min,
          surcharge: parseOrderSurcharge(order.ride_details)
        });
        meter = { ...meter,
          distance_source: trackKm !== null ? "track" : "app",
          duration_source: boardedMinutes !== null ? "server" : "app" };
      }
      // 司機端最後跟客人收取金額套用該車隊低消（OTZ100/SYD150/
      // NTR120，跳錶金額已含低消；無跳錶時以低消為下限），
      // 等候費另加；回金再依此應收計算。
      const minFare = meterRatesForFleet(fleet).min_fare;
      const baseFare = meter ? meter.amount
        : Math.max(Number(order.final_fare || order.estimated_fare) || 0,
            minFare);
      const finalFare = baseFare + waiting.waiting_fee;
      const detailLines = String(order.ride_details || "")
        .split("\n")
        .filter(line => !/^(跳錶實際車資|等候費)：/u.test(line.trim()))
        .join("\n");
      const values = {
        status: "completed",
        completed_at: nowIso,
        final_fare: finalFare,
        ride_details: [detailLines,
          meter
            ? `跳錶實際車資：${meter.amount} 元（${meter.distance_km} 公里 / ${meter.duration_min} 分鐘` +
              `${meter.surcharge > 0 ? `，含車型加價 ${meter.surcharge} 元` : ""}）`
            : null,
          waiting.waiting_fee > 0
            ? `等候費：${waiting.waiting_fee} 元（催客後等候 ${waiting.waiting_minutes} 分鐘）`
            : null].filter(Boolean).join("\n")
      };
      const updated = await updateOrderIfStatus(order.id, "accepted", values);
      if (!updated) {
        return res.status(409).json({ error: "此訂單狀態已變更，請重新整理" });
      }
      // 軌跡保存（audit_logs，3 天後每日清理刪除）；失敗不擋完成，
      // 但記錄 track_saved=false 供後台知悉。
      let trackSaved = false;
      if (track && track.points.length) {
        try {
          await createAuditRecord({
            actor_type: "driver", actor_id: String(req.driver.driverId),
            action: "order.track", entity_type: "order",
            entity_id: String(order.id),
            details: {
              points: track.points, input_count: track.input_count,
              rejected: track.rejected, meter, waiting,
              final_fare: finalFare,
              expires_at: new Date(Date.parse(nowIso) + TRACK_RETENTION_MS)
                .toISOString()
            }
          });
          trackSaved = true;
        } catch (error) {
          console.error("Track save failed:", error?.message || error);
        }
      }
      extras.waiting_minutes = waiting.waiting_minutes;
      extras.waiting_fee = waiting.waiting_fee;
      if (trackSaved) {
        extras.track_saved_at = nowIso;
        extras.track_points = track.points.length;
      }
      extras.finished_at = nowIso;
      extras.updated_at = nowIso;
      await withV570State(async fresh => {
        Object.assign(orderExtrasEntry(fresh, order.id), extras);
      }).catch(() => {});
      await createAuditLog({ actor_type: "driver",
        actor_id: String(req.driver.driverId), action: "order.complete",
        entity_type: "order", entity_id: String(order.id),
        details: { ...values, meter, waiting, track_saved: trackSaved } });
      broadcastOrderTaken(updated, "driver_app");
      await updateDriver(req.driver.driverId, { status: "available" })
        .catch(error => console.error("Driver reset after complete failed:",
          error?.message || error));
      // 儲值回金：依訂單車隊規則扣款（應收套低消後百位數×乘數
      // +固定加額，冪等）。
      const rebateResult = await deductRebateForOrder(updated, finalFare)
        .catch(error => {
          console.error("Rebate deduction failed:", error?.message || error);
          return null;
        });
      emitAdminEvent("order_completed", {
        order_id: Number(order.id), order_no: orderNo(order),
        driver_id: Number(req.driver.driverId),
        driver_name: order.driver_name || null,
        title: "訂單完成",
        message: `${orderNo(order)} 已完成，車資 ${finalFare} 元` +
          (rebateResult?.rebate
            ? `，扣回金 ${rebateResult.rebate} 元` : ""),
        extra: { final_fare: finalFare,
          rebate: rebateResult?.rebate ?? null, track_saved: trackSaved }
      });
      let notificationFailed = false;
      await notifyCustomer(updated, "complete").catch(error => {
        notificationFailed = true;
        logLinePushError("Driver complete customer notification failed",
          error);
      });
      return res.json({
        ...stripOrderForDriver(updated, req.driver.driverId),
        meter, waiting: waitingStatus(extras),
        waiting_fee: waiting.waiting_fee,
        rebate: rebateResult?.rebate ?? null,
        rebate_detail: rebateResult ? {
          fleet: rebateResult.fleet,
          multiplier: rebateResult.multiplier,
          fixed_add: rebateResult.fixed_add,
          effective_fare: rebateResult.effective_fare,
          min_fare: rebateResult.min_fare
        } : null,
        wallet: rebateResult?.wallet
          ? walletSummary(rebateResult.wallet.balance) : wallet,
        track_saved: trackSaved,
        notification_failed: notificationFailed
      });
    }

    return res.status(400).json({ error: "未知操作" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/driver/status", driverJwtAuth, async (req, res) => {
  try {
    const allowed = ["available", "busy", "offline"];
    const status = String(req.body.status || "");

    if (!allowed.includes(status)) {
      return res.status(400).json({ error: "狀態不正確" });
    }

    const updated = await updateDriver(req.driver.driverId, { status });
    // 單人遞補：離線/載客釋放目前派單遞補他人；上線觸發補派。
    if (status !== "available") {
      await releaseDriverOffers(req.driver.driverId, status).catch(() => {});
    } else {
      void sweepDispatchOffers().catch(() => {});
    }
    let missEntry = null;
    if (status === "available") {
      // 手動重新上線：連續未接計數與自動下線紀錄歸零，拒絕清單清除。
      await withDriverMissState(async state => {
        missEntry = resetDriverMiss(state, req.driver.driverId,
          { clearDismissed: true });
      }).catch(() => {});
    } else {
      missEntry = driverMissEntry(await readDriverMissState(), req.driver.driverId);
    }
    res.json({
      ...stripPasswordHash(await enrichDriverFleet(updated)),
      miss_count: missEntry?.count ?? 0,
      miss_limit: DRIVER_MISS_LIMIT,
      auto_offline_at: missEntry?.auto_offline_at || null,
      auto_offline_reason: missEntry?.auto_offline_reason || null
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


// ---- v5.7.0 儲值回金錢包 API ----
// App 查餘額/明細；低於 100 元 low_balance=true 供 App 通知司機加值。
app.get("/api/driver/wallet", driverJwtAuth, async (req, res) => {
  try {
    const state = await readV570State();
    const entry = walletEntry(state, req.driver.driverId);
    const driver = await getDriverById(req.driver.driverId)
      .catch(() => ({ id: req.driver.driverId }));
    const driverFleetId = await resolveDriverFleet(driver);
    const rule = await rebateRuleForFleet(driverFleetId);
    res.json({
      driver_id: Number(req.driver.driverId),
      username: driver.username || null,
      driver_name: driver.name || null,
      fleet: driverFleetId,
      fleet_brand: fleetBrand(driverFleetId),
      rebate_multiplier: rule.multiplier,
      rebate_fixed_add: rule.fixed_add,
      min_fare: rule.min_fare,
      fleet_rebate: await readFleetRebate(),
      ...walletSummary(entry.balance),
      shared_pool: true,
      rebate_scope: "order_fleet",
      rebate_rule: `回金依訂單所屬車隊計算：應收先套該車隊低消，再依百位數×乘數+固定加額扣回金（您歸屬${fleetBrand(driverFleetId)}，該車隊例應收 970 扣 ${rebateForFare(970, rule.multiplier, rule.fixed_add)}；三車隊完整規則見 fleet_rebate）`,
      transactions: [...entry.transactions].reverse().slice(0, 50)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 後台看單一司機餘額與扣款/加值紀錄。
app.get("/api/admin/drivers/:id/wallet", adminAuth, async (req, res) => {
  try {
    const driver = await getDriverById(Number(req.params.id));
    const state = await readV570State();
    const entry = walletEntry(state, driver.id);
    const driverFleetId = await resolveDriverFleet(driver);
    const rule = await rebateRuleForFleet(driverFleetId);
    res.json({
      driver_id: Number(driver.id), driver_name: driver.name,
      fleet: driverFleetId, fleet_brand: fleetBrand(driverFleetId),
      rebate_multiplier: rule.multiplier,
      rebate_fixed_add: rule.fixed_add, min_fare: rule.min_fare,
      ...walletSummary(entry.balance),
      transactions: [...entry.transactions].reverse().slice(0, 100)
    });
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到司機" });
    }
    res.status(500).json({ error: error.message });
  }
});

// v5.7.5 認帳號儲值：輸入司機帳號（電話帳號）查暱稱/車隊/餘額確認後加值。
app.get("/api/admin/wallet/lookup", adminAuth, async (req, res) => {
  try {
    const username = String(req.query.username || "").trim();
    if (!username) return res.status(400).json({ error: "請輸入司機帳號" });
    const driver = await getDriverByUsername(username);
    if (!driver) return res.status(404).json({ error: "查無此帳號，請確認帳號是否正確" });
    const state = await readV570State();
    const entry = walletEntry(state, driver.id);
    const driverFleetId = await resolveDriverFleet(driver);
    res.json({
      driver_id: Number(driver.id), username: driver.username,
      driver_name: driver.name, fleet: driverFleetId,
      fleet_brand: fleetBrand(driverFleetId),
      plate: driver.plate || null, is_active: Boolean(driver.is_active),
      ...walletSummary(entry.balance)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

async function topupDriverWallet(driver, amount, note) {
  let outcome;
  await withV570State(async state => {
    outcome = applyWalletTransaction(state, driver.id, {
      type: amount > 0 ? "topup" : "adjustment", amount,
      note: note || "後台人工加值", actor: "admin"
    });
  });
  await createAuditLog({ actor_type: "admin", action: "wallet.topup",
    entity_type: "driver", entity_id: String(driver.id),
    details: { amount, note, balance_after: outcome.balance,
      username: driver.username || null } });
  sendDriverEvent(driver.id, { type: "wallet_updated",
    wallet: walletSummary(outcome.balance) });
  void sweepDispatchOffers().catch(() => {});
  emitAdminEvent("wallet_topup", {
    driver_id: Number(driver.id), driver_name: driver.name,
    title: "司機儲值加值",
    message: `${driver.name}（${driver.username || ""}）加值 ${amount} 元，餘額 ${outcome.balance} 元`,
    extra: { amount, balance: outcome.balance }
  });
  return outcome;
}

function validTopupAmount(amount, note) {
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000) {
    return "加值金額須為非 0 整數（上限 100000，負數為人工調整）";
  }
  if (amount < 0 && !note) return "人工調整（負數）須填備註";
  return null;
}

// 認帳號加值：須帶查詢確認過的 confirm_username 與 expected_driver_id，
// 與帳號查到的司機不一致一律拒絕，防輸錯帳號加值給別人。
app.post("/api/admin/wallet/topup-by-account", adminAuth, async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const confirmUsername = String(req.body.confirm_username || "").trim();
    const expectedDriverId = Number(req.body.expected_driver_id) || 0;
    const amount = typeof req.body.amount === "boolean" ? NaN : Number(req.body.amount);
    const note = String(req.body.note || "").trim().slice(0, 200);
    if (!username || confirmUsername !== username || !expectedDriverId) {
      return res.status(400).json({ error: "請先查帳號確認暱稱/車隊/餘額後再加值" });
    }
    const amountError = validTopupAmount(amount, note);
    if (amountError) return res.status(400).json({ error: amountError });
    const driver = await getDriverByUsername(username);
    if (!driver) return res.status(404).json({ error: "查無此帳號，請確認帳號是否正確" });
    if (Number(driver.id) !== expectedDriverId) {
      return res.status(409).json({ error: "帳號與確認的司機不一致，請重新查詢確認" });
    }
    const outcome = await topupDriverWallet(driver, amount, note);
    const driverFleetId = await resolveDriverFleet(driver);
    res.json({ driver_id: Number(driver.id), username: driver.username,
      driver_name: driver.name, fleet_brand: fleetBrand(driverFleetId),
      ...walletSummary(outcome.balance), transaction: outcome.transaction });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 批次加值（v5.7.7 壓測修正）：全員各 +100 這類操作舊版須逐人呼叫，
// 每人一次全域鎖+整包錢包 blob 讀寫，10000 人序列化數十分鐘且堵派單。
// 本端點一次鎖寫入全部；須 confirm=true，driver_ids 省略=全部啟用司機。
app.post("/api/admin/wallet/topup-bulk", adminAuth, async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    const note = String(req.body.note || "").trim().slice(0, 200);
    if (req.body.confirm !== true) {
      return res.status(400).json({ error: "批次加值須帶 confirm=true 確認" });
    }
    const amountError = validTopupAmount(amount, note);
    if (amountError) return res.status(400).json({ error: amountError });
    let driverIds = Array.isArray(req.body.driver_ids)
      ? [...new Set(req.body.driver_ids.map(Number)
          .filter(id => Number.isInteger(id) && id > 0))]
      : null;
    if (driverIds && driverIds.length > 20000) {
      return res.status(400).json({ error: "單次批次上限 20000 位司機" });
    }
    if (!driverIds) {
      const drivers = await listDrivers();
      driverIds = drivers.filter(d => d.is_active).map(d => Number(d.id));
    }
    if (!driverIds.length) {
      return res.status(400).json({ error: "無可加值司機" });
    }
    let totalAfter = 0;
    await withV570State(async state => {
      for (const driverId of driverIds) {
        const outcome = applyWalletTransaction(state, driverId, {
          type: amount > 0 ? "topup" : "adjustment", amount,
          note: note || "後台批次加值", actor: "admin"
        });
        totalAfter += outcome.balance;
      }
    });
    await createAuditLog({ actor_type: "admin", action: "wallet.topup_bulk",
      entity_type: "driver", entity_id: "bulk",
      details: { amount, note, driver_count: driverIds.length } })
      .catch(() => {});
    void sweepDispatchOffers().catch(() => {});
    emitAdminEvent("wallet_topup_bulk", {
      title: "司機儲值批次加值",
      message: `${driverIds.length} 位司機各加值 ${amount} 元`,
      extra: { amount, driver_count: driverIds.length }
    });
    res.json({ ok: true, amount, driver_count: driverIds.length,
      total_balance_after: totalAfter });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 後台人工加值（線上金流未接）：金額/備註寫入明細與 audit log；
// 負數為人工調整（須填備註）。加值後推 SSE 給司機 App 更新餘額。
app.post("/api/admin/drivers/:id/wallet/topup", adminAuth, async (req, res) => {
  try {
    const driver = await getDriverById(Number(req.params.id));
    const amount = typeof req.body.amount === "boolean" ? NaN : Number(req.body.amount);
    const note = String(req.body.note || "").trim().slice(0, 200);
    const amountError = validTopupAmount(amount, note);
    if (amountError) return res.status(400).json({ error: amountError });
    const outcome = await topupDriverWallet(driver, amount, note);
    res.json({ driver_id: Number(driver.id),
      ...walletSummary(outcome.balance),
      transaction: outcome.transaction });
  } catch (error) {
    if (error.message === "DRIVER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到司機" });
    }
    res.status(500).json({ error: error.message });
  }
});


// ---- 司機月費開通狀態（免 migration，settings JSON）----
// 後台依帳號開通/未開通：開通自當下起算一個月到期，未到期續繳
// 自原到期時間順延一個月；未開通或到期未續繳自動鎖定（禁止
// 登入、已登入者下次驗證 403 MONTHLY_FEE_UNPAID、強制下線、
// 不派單）。未設定過的司機不鎖定（後台清單列未設定提醒逐一
// 開通，避免上線全員被鎖）。無金額設定；週期預設 1 個月、
// 寬限 0 天、提前 7 天提醒，config 可調，enabled 為總開關。
// 讀取走 30 秒快取（登入/JWT 驗證/派單高頻路徑不逐次打 DB；
// 後台寫入同程序立即更新快取）。settings 讀取失敗且無快取時
// 退回預設（未設定不鎖，fail-open，避免 DB 異常全員鎖死；
// 此時 driverJwtAuth 的司機查詢本身亦會失敗擋下）。
let monthlyFeeCacheAt = 0;
const MONTHLY_FEE_CACHE_MS = 30 * 1000;

function parseMonthlyFeeState(settings) {
  return {
    config: parseMonthlyFeeConfig(settings?.[MONTHLY_FEE_CONFIG_SETTING]),
    records: parseMonthlyFeeRecords(settings?.[MONTHLY_FEE_RECORDS_SETTING])
  };
}

async function readMonthlyFeeState(force = false) {
  if (!force && monthlyFeeCacheAt &&
      Date.now() - monthlyFeeCacheAt < MONTHLY_FEE_CACHE_MS) {
    return parseMonthlyFeeState(cachedSettings);
  }
  try {
    const settings = await loadSettings();
    monthlyFeeCacheAt = Date.now();
    return parseMonthlyFeeState(settings);
  } catch (error) {
    console.error("Monthly fee settings load failed; using cache/defaults:",
      error?.message || error);
    return parseMonthlyFeeState(cachedSettings);
  }
}

async function monthlyFeeForDriver(driverId) {
  const { config, records } = await readMonthlyFeeState();
  return evaluateMonthlyFee(records[String(driverId)], config);
}

function monthlyFeeLockedResponse(res, fee) {
  return res.status(403).json({
    error: MONTHLY_FEE_LOCKED_MESSAGE,
    code: MONTHLY_FEE_LOCKED_CODE,
    monthly_fee: fee
  });
}

// 鎖定處置：強制下線＋釋放派單＋推播 App 顯示月費未開通。
async function lockDriverForMonthlyFee(driver) {
  if (driver.status !== "offline") {
    await updateDriver(driver.id, { status: "offline" }).catch(error =>
      console.error("Monthly fee lock offline failed:",
        error?.message || error));
  }
  await releaseDriverOffers(driver.id, "monthly_fee_locked")
    .catch(() => {});
  sendDriverEvent(driver.id, {
    type: "monthly_fee_locked",
    code: MONTHLY_FEE_LOCKED_CODE,
    message: MONTHLY_FEE_LOCKED_MESSAGE
  });
}

async function withMonthlyFeeRecords(mutator) {
  return withSettingsWriteLock(async () => {
    const settings = await loadSettings();
    const { config, records } = parseMonthlyFeeState(settings);
    const result = await mutator(records, config);
    await updateSetting(MONTHLY_FEE_RECORDS_SETTING, records);
    cachedSettings = { ...cachedSettings,
      [MONTHLY_FEE_RECORDS_SETTING]: records };
    monthlyFeeCacheAt = Date.now();
    return result;
  });
}

// 後台開通/未開通/設定到期日/清除設定共用（認帳號與依 id 兩入口）。
// action: activate（開通/續繳一個月）/ deactivate（未開通鎖定）/
// set_due（paid_until_date=YYYY-MM-DD）/ clear（清除回未設定）。
async function applyMonthlyFeeAction(driver, action, options = {}) {
  const note = options.note
    ? String(options.note).trim().slice(0, 200) : null;
  let outcome;
  await withMonthlyFeeRecords(async (records, config) => {
    const key = String(driver.id);
    const previous = records[key] || null;
    if (action === "activate") {
      const { record, extended } =
        activateMonthlyFeeRecord(previous, config);
      if (note) record.note = note;
      records[key] = record;
      outcome = { record, extended };
    } else if (action === "deactivate") {
      const record = deactivateMonthlyFeeRecord(previous);
      if (note) record.note = note;
      records[key] = record;
      outcome = { record, extended: false };
    } else if (action === "set_due") {
      const result = setMonthlyFeeDueRecord(
        previous, options.paidUntilDate);
      if (result.error) {
        const error = new Error(result.error);
        error.code = "INVALID_MONTHLY_FEE_DUE_DATE";
        throw error;
      }
      if (note) result.record.note = note;
      records[key] = result.record;
      outcome = { record: result.record, extended: false };
    } else if (action === "clear") {
      delete records[key];
      outcome = { record: null, extended: false };
    } else {
      const error = new Error(
        "action 須為 activate、deactivate、set_due 或 clear");
      error.code = "INVALID_MONTHLY_FEE_ACTION";
      throw error;
    }
    outcome.config = config;
  });
  const fee = evaluateMonthlyFee(outcome.record, outcome.config);
  await createAuditLog({
    actor_type: "admin", action: `monthly_fee.${action}`,
    entity_type: "driver", entity_id: String(driver.id),
    details: { username: driver.username || null,
      status: fee.status, paid_until: fee.paid_until,
      extended: outcome.extended, note }
  }).catch(() => {});
  const driverFleetId = await resolveDriverFleet(driver);
  emitAdminEvent("monthly_fee_updated", {
    driver_id: Number(driver.id), driver_name: driver.name,
    title: "司機月費狀態變更",
    message: `${driver.name}（${driver.username || ""}）月費` +
      (action === "activate"
        ? `已${outcome.extended ? "續繳順延" : "開通"}，到期 ${fee.paid_until}`
        : action === "deactivate" ? "設為未開通，已鎖定"
        : action === "set_due" ? `到期日設為 ${fee.paid_until}`
        : "設定已清除（未設定）"),
    extra: { action, status: fee.status, paid_until: fee.paid_until,
      extended: outcome.extended }
  });
  sendDriverEvent(driver.id, {
    type: "monthly_fee_updated", monthly_fee: fee,
    code: fee.locked ? MONTHLY_FEE_LOCKED_CODE : null,
    message: fee.locked ? MONTHLY_FEE_LOCKED_MESSAGE : null
  });
  if (fee.locked) await lockDriverForMonthlyFee(driver);
  return {
    driver_id: Number(driver.id), username: driver.username,
    driver_name: driver.name, fleet: driverFleetId,
    fleet_brand: fleetBrand(driverFleetId),
    is_active: Boolean(driver.is_active),
    action, extended: outcome.extended, monthly_fee: fee
  };
}

function monthlyFeeActionError(res, error) {
  if (error.code === "INVALID_MONTHLY_FEE_ACTION" ||
      error.code === "INVALID_MONTHLY_FEE_DUE_DATE") {
    return res.status(400).json({ error: error.message, code: error.code });
  }
  return res.status(500).json({ error: error.message });
}

// 後台月費總覽：設定＋統計＋已鎖定/即將到期/未設定清單
// （?fleet=otz|syd|ntr|all 篩選，未給=全部）。
app.get("/api/admin/monthly-fee", adminAuth, async (req, res) => {
  try {
    const fleetFilter = parseFleetFilter(req.query?.fleet);
    if (!fleetFilter) return invalidFleetResponse(res);
    const [drivers, fleetMap, state] = await Promise.all([
      listDrivers(), readDriverFleetMap(), readMonthlyFeeState(true)]);
    const enriched = drivers.map(driver => ({
      ...driver, fleet: driverFleet(driver, fleetMap) }));
    const visible = filterByFleet(enriched, fleetFilter,
      driver => driver.fleet);
    const overview = buildMonthlyFeeOverview(
      visible, state.records, state.config);
    const withBrand = row => ({ ...row,
      fleet_brand: fleetBrand(row.fleet || "otz") });
    res.json({
      config: overview.config,
      fleet_filter: fleetFilter,
      summary: overview.summary,
      drivers: overview.drivers.map(withBrand),
      locked_drivers: overview.locked_drivers.map(withBrand),
      expiring_drivers: overview.expiring_drivers.map(withBrand),
      unset_drivers: overview.unset_drivers.map(withBrand),
      server_time: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 認帳號查月費狀態：輸入司機帳號查暱稱/車隊/月費狀態確認後再改。
app.get("/api/admin/monthly-fee/lookup", adminAuth, async (req, res) => {
  try {
    const username = String(req.query.username || "").trim();
    if (!username) return res.status(400).json({ error: "請輸入司機帳號" });
    const driver = await getDriverByUsername(username);
    if (!driver) {
      return res.status(404).json({ error: "查無此帳號，請確認帳號是否正確" });
    }
    const state = await readMonthlyFeeState(true);
    const driverFleetId = await resolveDriverFleet(driver);
    res.json({
      driver_id: Number(driver.id), username: driver.username,
      driver_name: driver.name, fleet: driverFleetId,
      fleet_brand: fleetBrand(driverFleetId),
      plate: driver.plate || null,
      is_active: Boolean(driver.is_active),
      config: state.config,
      monthly_fee: evaluateMonthlyFee(
        state.records[String(driver.id)], state.config)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 認帳號改月費狀態：須帶查詢確認過的 confirm_username 與
// expected_driver_id，不一致拒絕，防輸錯帳號開通/鎖錯人。
app.post("/api/admin/monthly-fee/set-by-account", adminAuth,
  async (req, res) => {
    try {
      const username = String(req.body.username || "").trim();
      const confirmUsername =
        String(req.body.confirm_username || "").trim();
      const expectedDriverId = Number(req.body.expected_driver_id) || 0;
      if (!username || confirmUsername !== username || !expectedDriverId) {
        return res.status(400).json({
          error: "請先查帳號確認暱稱/車隊/月費狀態後再變更" });
      }
      const driver = await getDriverByUsername(username);
      if (!driver) {
        return res.status(404).json({ error: "查無此帳號，請確認帳號是否正確" });
      }
      if (Number(driver.id) !== expectedDriverId) {
        return res.status(409).json({
          error: "帳號與確認的司機不一致，請重新查詢確認" });
      }
      const result = await applyMonthlyFeeAction(
        driver, String(req.body.action || ""), {
          paidUntilDate: req.body.paid_until_date,
          note: req.body.note
        });
      res.json(result);
    } catch (error) {
      monthlyFeeActionError(res, error);
    }
  });

// 後台清單快速開通/鎖定（依司機 id）。
app.post("/api/admin/drivers/:id/monthly-fee", adminAuth,
  async (req, res) => {
    try {
      const driver = await getDriverById(Number(req.params.id));
      const result = await applyMonthlyFeeAction(
        driver, String(req.body.action || ""), {
          paidUntilDate: req.body.paid_until_date,
          note: req.body.note
        });
      res.json(result);
    } catch (error) {
      if (error.message === "DRIVER_NOT_FOUND") {
        return res.status(404).json({ error: "找不到司機" });
      }
      monthlyFeeActionError(res, error);
    }
  });

// 月費設定（總開關/週期月數/寬限天數/提醒天數；無金額）。
app.put("/api/admin/monthly-fee/config", adminAuth, async (req, res) => {
  try {
    let saved;
    await withSettingsWriteLock(async () => {
      const settings = await loadSettings();
      const normalized = normalizeMonthlyFeeConfigInput(
        req.body || {}, settings[MONTHLY_FEE_CONFIG_SETTING]);
      if (normalized.error) {
        const error = new Error(normalized.error);
        error.code = "INVALID_MONTHLY_FEE_CONFIG";
        throw error;
      }
      saved = normalized.value;
      await updateSetting(MONTHLY_FEE_CONFIG_SETTING, saved);
      cachedSettings = { ...cachedSettings,
        [MONTHLY_FEE_CONFIG_SETTING]: saved };
      monthlyFeeCacheAt = Date.now();
    });
    await createAuditLog({
      actor_type: "admin", action: "monthly_fee.config_update",
      entity_type: "settings", entity_id: MONTHLY_FEE_CONFIG_SETTING,
      details: saved
    }).catch(() => {});
    res.json({ config: saved });
  } catch (error) {
    if (error.code === "INVALID_MONTHLY_FEE_CONFIG") {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: error.message });
  }
});

// 月費到期提醒（監控掃描呼叫）：即將到期/已逾期進後台即時處置，
// 同司機同類型同到期時間 24 小時只提醒一次；鎖定中仍在線者
// 強制下線＋釋放派單（到期當下不必等司機下次驗證才停派）。
const monthlyFeeAlertAt = new Map();
async function checkMonthlyFeeReminders(drivers) {
  const state = await readMonthlyFeeState();
  if (!state.config.enabled) return [];
  const overview = buildMonthlyFeeOverview(
    drivers, state.records, state.config);
  const now = Date.now();
  const emitted = [];
  for (const row of overview.drivers) {
    if (row.locked && row.is_active && row.driver_status !== "offline") {
      const driver = (drivers || []).find(
        item => Number(item.id) === row.driver_id);
      if (driver) await lockDriverForMonthlyFee(driver);
    }
    const kind = row.status === "expired" ? "monthly_fee_expired"
      : row.status === "expiring_soon" || row.status === "grace"
        ? "monthly_fee_expiring" : null;
    if (!kind || !row.is_active) continue;
    const key = `${kind}:${row.driver_id}:${row.paid_until || ""}`;
    if (now - (monthlyFeeAlertAt.get(key) || 0) < 24 * 60 * 60 * 1000) {
      continue;
    }
    monthlyFeeAlertAt.set(key, now);
    const message = kind === "monthly_fee_expired"
      ? `${row.driver_name || "司機"}（${row.username || ""}）月費已逾期` +
        `（到期 ${row.paid_until}），已鎖定禁止登入，請聯絡續繳開通`
      : `${row.driver_name || "司機"}（${row.username || ""}）月費` +
        (row.status === "grace"
          ? `已到期（${row.paid_until}），寬限期內請盡快續繳`
          : `將於 ${row.paid_until} 到期（剩 ${row.days_left} 天），請提醒續繳`);
    emitAdminEvent(kind, {
      driver_id: row.driver_id, driver_name: row.driver_name,
      title: kind === "monthly_fee_expired"
        ? "🚨 司機月費已逾期鎖定" : "⚠️ 司機月費即將到期",
      message,
      extra: { status: row.status, paid_until: row.paid_until,
        days_left: row.days_left }
    });
    recordMonitorAction({ type: kind, driver_id: row.driver_id,
      result: "alerted", message });
    emitted.push({ type: kind, driver_id: row.driver_id });
  }
  return emitted;
}

// ---- v5.7.6 監控機器人（查錯/自動派單檢查/自動修復）----
// 每 30 秒掃描：卡單自動重派（單人遞補）、offer 卡住修復、
// 派完無人接重試、無司機在線/預約到期/待確認逾時/錢包異常警示
// 進後台即時處置（同警示 5 分鐘節流）；處置紀錄記憶體保留 100 筆
// ＋ audit_logs（action=monitor.*）。OTZ_MONITOR=off 可停用。
const monitorActions = [];
const monitorAlertAt = new Map();
let lastMonitorResult = null;
let monitorRunning = false;

function recordMonitorAction(action) {
  const record = { at: new Date().toISOString(), ...action };
  monitorActions.unshift(record);
  monitorActions.splice(100);
  createAuditLog({ actor_type: "system", actor_id: "monitor",
    action: `monitor.${action.type}`,
    entity_type: action.order_id ? "order" : "system",
    entity_id: String(action.order_id || "monitor"),
    details: record }).catch(() => {});
  return record;
}

function emitMonitorAlert(finding, order) {
  const key = `${finding.type}:${finding.order_id || "global"}`;
  const now = Date.now();
  if (!shouldEmitAlert(monitorAlertAt.get(key), now)) return false;
  monitorAlertAt.set(key, now);
  emitAdminEvent("monitor_alert", {
    order_id: finding.order_id,
    order_no: order ? orderNo(order) : null,
    driver_id: finding.driver_id || null,
    title: finding.severity === "critical" ? "🚨 監控警示" : "⚠️ 監控提醒",
    message: (order ? `${orderNo(order)} ` : "") + finding.message,
    extra: { type: finding.type, severity: finding.severity }
  });
  return true;
}

async function runMonitorScan() {
  if (monitorRunning || process.env.OTZ_MONITOR === "off") {
    return lastMonitorResult;
  }
  monitorRunning = true;
  try {
    const [orders, drivers, offers, v570State] = await Promise.all([
      listOrders(), listDrivers(), readDispatchOffers(), readV570State()
    ]);
    const result = evaluateMonitor({
      orders, offers, drivers, wallets: v570State.wallets || {}
    });
    lastMonitorResult = result;
    const ordersById = new Map(orders.map(o => [Number(o.id), o]));
    // 每掃描處置上限（v5.7.7）：findings 可達數百，逐一 await 重派會
    // 讓單次掃描跑數分鐘並堵住後續掃描；critical/最舊優先，其餘下輪。
    const actionable = [...result.findings].sort((a, b) =>
      (a.severity === "critical" ? 0 : 1) - (b.severity === "critical" ? 0 : 1) ||
      (b.age_ms || 0) - (a.age_ms || 0)).slice(0, 50);
    if (monitorAlertAt.size > 5000) {
      const cutoff = Date.now() - MONITOR_THRESHOLDS.alert_throttle_ms;
      for (const [key, at] of monitorAlertAt) {
        if (at < cutoff) monitorAlertAt.delete(key);
      }
    }
    for (const finding of actionable) {
      const order = finding.order_id
        ? ordersById.get(finding.order_id) : null;
      try {
        if (finding.action === "redispatch" && order) {
          const offer = await ensureDispatchOffer(order, { force: true });
          recordMonitorAction({ type: finding.type,
            order_id: finding.order_id, order_no: orderNo(order),
            result: offer?.status || "none",
            driver_id: offer?.current_driver_id || null,
            message: finding.message });
          emitMonitorAlert(finding, order);
        } else if (finding.action === "repair_offer") {
          if (finding.type === "stale_offer") {
            await clearDispatchOffer(finding.order_id);
          } else if (order) {
            await ensureDispatchOffer(order, { force: true });
          }
          recordMonitorAction({ type: finding.type,
            order_id: finding.order_id,
            order_no: order ? orderNo(order) : null,
            result: "repaired", message: finding.message });
        } else if (finding.action === "alert") {
          if (emitMonitorAlert(finding, order)) {
            recordMonitorAction({ type: finding.type,
              order_id: finding.order_id,
              order_no: order ? orderNo(order) : null,
              result: "alerted", message: finding.message });
          }
        }
      } catch (error) {
        console.error("Monitor action failed:", finding.type,
          error?.message || error);
      }
    }
    // 月費到期提醒＋逾期鎖定強制下線（24 小時節流，失敗不擋監控）。
    await checkMonthlyFeeReminders(drivers).catch(error =>
      console.error("Monthly fee reminder check failed:",
        error?.message || error));
    return result;
  } catch (error) {
    console.error("Monitor scan failed:", error?.message || error);
    emitAdminEvent("monitor_alert", {
      title: "🚨 監控掃描失敗",
      message: `監控機器人掃描失敗：${error?.message || error}`,
      extra: { type: "monitor_scan_failed", severity: "critical" }
    });
    return lastMonitorResult;
  } finally {
    monitorRunning = false;
  }
}

const monitorIntervalMs = Math.max(
  Number(process.env.OTZ_MONITOR_INTERVAL_MS) ||
    MONITOR_THRESHOLDS.scan_interval_ms, 5000);
setTimeout(() => { runMonitorScan().catch(() => {}); }, 10000).unref?.();
setInterval(() => { runMonitorScan().catch(() => {}); },
  monitorIntervalMs).unref?.();

// 後台監控狀態：健康檢查＋最近掃描摘要＋自動處置紀錄。
app.get("/api/admin/monitor", adminAuth, async (_req, res) => {
  const { checks } = await collectHealthChecks({ deep: true });
  const health = summarizeHealth(checks);
  res.json({
    ok: true,
    version: "5.11.81",
    health,
    thresholds: MONITOR_THRESHOLDS,
    last_scan: lastMonitorResult ? {
      summary: lastMonitorResult.summary,
      findings: lastMonitorResult.findings
    } : null,
    recent_actions: monitorActions.slice(0, 50),
    server_time: new Date().toISOString()
  });
});

// 後台手動立即掃描（不等 30 秒）。
app.post("/api/admin/monitor/run", adminAuth, async (_req, res) => {
  const result = await runMonitorScan();
  res.json({ ok: true, summary: result?.summary || null,
    findings: result?.findings || [],
    recent_actions: monitorActions.slice(0, 50) });
});

// ---- v5.7.0 後台即時事件（輪詢備援；即時走 SSE admin_event）----
app.get("/api/admin/events", adminAuth, async (req, res) => {
  const since = req.query.since ? Date.parse(String(req.query.since)) : null;
  if (req.query.since && !Number.isFinite(since)) {
    return res.status(400).json({ error: "since 須為 ISO 時間" });
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const events = adminEventBuffer
    .filter(event => !since || Date.parse(event.at) > since)
    .slice(0, limit);
  res.json({ events, server_time: new Date().toISOString() });
});

// ---- v5.7.0 訂單路線圖（後台）----
// 軌跡保存 3 天，逾期由每日清理刪除；無軌跡回 404。
app.get("/api/admin/orders/:id/track", adminAuth, async (req, res) => {
  try {
    const order = await getOrder(Number(req.params.id));
    const rows = await listAuditByEntity("order.track", "order", order.id, 1, true);
    const latest = rows[0];
    if (!latest) {
      return res.status(404).json({
        error: "此訂單無保存的路線軌跡（未上傳或已超過 3 天刪除）" });
    }
    const trackExpiresAt = latest.details?.expires_at || null;
    const trackSavedAtMs = Date.parse(latest.created_at || "");
    if ((trackExpiresAt &&
          Date.parse(latest.details.expires_at) <= Date.now()) ||
        (!trackExpiresAt && Number.isFinite(trackSavedAtMs) &&
          Date.now() - trackSavedAtMs > TRACK_RETENTION_MS)) {
      return res.status(404).json({
        error: "此訂單無保存的路線軌跡（未上傳或已超過 3 天刪除）" });
    }
    res.json({
      order_id: Number(order.id), order_no: orderNo(order),
      pickup: order.pickup, destination: order.destination,
      final_fare: order.final_fare ?? null,
      saved_at: latest.created_at,
      expires_at: latest.details?.expires_at || null,
      points: latest.details?.points || [],
      meter: latest.details?.meter || null,
      waiting: latest.details?.waiting || null
    });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到訂單" });
    }
    res.status(500).json({ error: error.message });
  }
});

// ---- v5.7.0 司機後台聊天（每訂單一串，文字＋照片）----
// 訊息存 audit_logs（action=order.chat，照片 base64 在 details）；
// 後台即時收 SSE admin_event、App 收 SSE chat_message，皆可輪詢 GET。
const chatPostWindows = new Map(); // key -> [timestamps]
function chatRateLimited(key) {
  const now = Date.now();
  const hits = (chatPostWindows.get(key) || []).filter(t => now - t < 60000);
  if (hits.length >= 30) return true;
  hits.push(now);
  chatPostWindows.set(key, hits);
  return false;
}

function chatMessageView(row) {
  const details = row.details || {};
  return {
    id: row.id,
    order_id: Number(row.entity_id),
    sender: details.sender || row.actor_type,
    driver_id: details.driver_id ?? null,
    text: details.text || "",
    image: details.image
      ? { mime: details.image.mime, size: details.image.size,
          data_base64: details.image.data_base64 }
      : null,
    created_at: row.created_at
  };
}

async function listOrderChat(orderId, limit = 50) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const rows = await listAuditByEntity(
    "order.chat", "order", orderId, capped, true);
  return rows.reverse().map(chatMessageView);
}

async function postOrderChat({ order, sender, driverId, body }) {
  const validated = validateChatInput(body);
  if (validated.error) return { status: 400, error: validated.error };
  const row = await createAuditRecord({
    actor_type: sender, actor_id: driverId ? String(driverId) : "admin",
    action: "order.chat", entity_type: "order",
    entity_id: String(order.id),
    details: {
      sender, driver_id: driverId ?? null,
      text: validated.text, image: validated.image
    }
  });
  const message = chatMessageView(row);
  // 未讀計數：司機訊息加後台未讀，後台訊息加司機未讀。
  await withV570State(async state => {
    const extras = orderExtrasEntry(state, order.id);
    if (sender === "driver") {
      extras.chat_unread_admin = (Number(extras.chat_unread_admin) || 0) + 1;
    } else {
      extras.chat_unread_driver = (Number(extras.chat_unread_driver) || 0) + 1;
    }
    extras.updated_at = new Date().toISOString();
  }).catch(() => {});
  if (sender === "driver") {
    emitAdminEvent("chat_message", {
      order_id: Number(order.id), order_no: orderNo(order),
      driver_id: driverId, driver_name: order.driver_name || null,
      title: "司機聊天訊息",
      message: `${orderNo(order)} ${order.driver_name || "司機"}：` +
        (validated.text || "（照片）"),
      extra: { chat_message_id: message.id,
        has_image: Boolean(validated.image) }
    });
  } else if (order.assigned_driver_id) {
    sendDriverEvent(order.assigned_driver_id, {
      type: "chat_message", order_id: Number(order.id),
      order_no: orderNo(order),
      message: { ...message,
        image: message.image
          ? { mime: message.image.mime, size: message.image.size } : null }
    });
  }
  return { status: 201, message };
}

app.get("/api/driver/orders/:id/chat", driverJwtAuth, async (req, res) => {
  try {
    const order = await getOrder(Number(req.params.id));
    if (Number(order.assigned_driver_id) !== Number(req.driver.driverId)) {
      return res.status(403).json({ error: "這不是您的訂單" });
    }
    const messages = await listOrderChat(order.id, req.query.limit);
    await withV570State(async state => {
      const extras = orderExtrasEntry(state, order.id);
      extras.chat_unread_driver = 0;
      extras.updated_at = new Date().toISOString();
    }).catch(() => {});
    res.json({ order_id: Number(order.id), order_no: orderNo(order),
      messages, unread_count: 0 });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到訂單" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/driver/orders/:id/chat", driverJwtAuth, async (req, res) => {
  try {
    if (chatRateLimited(`driver:${req.driver.driverId}`)) {
      return res.status(429).json({ error: "訊息太頻繁，請稍後再試" });
    }
    const order = await getOrder(Number(req.params.id));
    if (Number(order.assigned_driver_id) !== Number(req.driver.driverId)) {
      return res.status(403).json({ error: "這不是您的訂單" });
    }
    if (!["accepted", "completed"].includes(order.status)) {
      return res.status(409).json({ error: "此訂單狀態不可聊天" });
    }
    const result = await postOrderChat({
      order, sender: "driver", driverId: req.driver.driverId, body: req.body
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ message: result.message });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到訂單" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/admin/orders/:id/chat", adminAuth, async (req, res) => {
  try {
    const order = await getOrder(Number(req.params.id));
    const messages = await listOrderChat(order.id, req.query.limit);
    await withV570State(async state => {
      const extras = orderExtrasEntry(state, order.id);
      extras.chat_unread_admin = 0;
      extras.updated_at = new Date().toISOString();
    }).catch(() => {});
    res.json({ order_id: Number(order.id), order_no: orderNo(order),
      driver_id: order.assigned_driver_id ?? null,
      driver_name: order.driver_name || null,
      messages, unread_count: 0 });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到訂單" });
    }
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/admin/orders/:id/chat", adminAuth, async (req, res) => {
  try {
    if (chatRateLimited("admin")) {
      return res.status(429).json({ error: "訊息太頻繁，請稍後再試" });
    }
    const order = await getOrder(Number(req.params.id));
    const result = await postOrderChat({
      order, sender: "admin",
      driverId: order.assigned_driver_id ?? null, body: req.body
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    // v5.11.61：未指派司機時訊息先存訂單聊天串，司機接單後才看得到，
    // 明確回報避免後台以為司機已收到。
    res.status(201).json({ message: result.message,
      driver_assigned: Boolean(order.assigned_driver_id),
      driver_notified: Boolean(order.assigned_driver_id) });
  } catch (error) {
    if (error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ error: "找不到訂單" });
    }
    res.status(500).json({ error: error.message });
  }
});

async function filterNearbyPickupOrders(driver, orders, { bypassCache = false } = {}) {
  // A10：無座標先判 null（Number(null)=0 會誤判在幾內亞灣）。
  if (driver.current_latitude == null || driver.current_longitude == null) return [];
  const latitude = Number(driver.current_latitude);
  const longitude = Number(driver.current_longitude);
  // 定位不設過期門檻：有最後位置就判斷 20 分鐘車程（後台顯示更新時間）。
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];

  const results = await Promise.all(orders.slice(0, 100).map(async order => {
    if (order.pickup_latitude == null || order.pickup_longitude == null) return null;
    const pickupLatitude = Number(order.pickup_latitude);
    const pickupLongitude = Number(order.pickup_longitude);

    // 無上車座標的訂單不派給 App 司機（無法驗證 20 分鐘車程；
    // LINE 群組仍照常派單接單）。不額外打 Geocoding API。
    if (!Number.isFinite(pickupLatitude) || !Number.isFinite(pickupLongitude)) {
      return null;
    }
    // 經緯度 bbox 預篩（v5.7.0 壓力測試優化）：40km 約緯度 0.36 度、
    // 經度 0.40 度，先用便宜的差值排除多數超距單，再算 haversine。
    if (Math.abs(pickupLatitude - latitude) > 0.36 ||
        Math.abs(pickupLongitude - longitude) > 0.40) {
      return null;
    }
    // 直線距離預篩：明顯超距先排除，不打 Maps API 省額度。
    if (typeof haversineKm === "function" &&
        haversineKm(latitude, longitude, pickupLatitude, pickupLongitude) >
          PICKUP_STRAIGHT_LINE_LIMIT_KM) {
      return null;
    }

    // About 1.1 km buckets prevent a moving phone from creating a fresh API
    // request every few metres.
    const roundedLat = latitude.toFixed(2);
    const roundedLng = longitude.toFixed(2);
    const cacheKey = `${order.id}:${roundedLat}:${roundedLng}`;
    const cached = pickupEtaCache.get(cacheKey);
    let eta;

    if (!bypassCache && cached && Date.now() - cached.createdAt < ETA_CACHE_MS) {
      // 快取命中（含失敗快取）不重打 Maps API。
      if (!cached.value) return null;
      eta = cached.value;
    } else {
      try {
        const pickup = {
          latitude: pickupLatitude,
          longitude: pickupLongitude
        };
        eta = await getPickupEtaMinutes(
          latitude,
          longitude,
          pickup,
          process.env.GOOGLE_MAPS_API_KEY
        );
        pickupEtaCache.set(cacheKey, { value: eta, createdAt: Date.now() });
      } catch (error) {
        console.error(`Pickup ETA failed for order ${order.id}:`, error.message);
        // v5.11.55：Routes API 失敗不再整單不派。直線距離估算
        // （30km/h 保守）<=20 分鐘就派，司機在附近卻不跳單
        // 比估算誤差更傷；超距仍不派。失敗短快取 60 秒。
        const straightKm = typeof haversineKm === "function"
          ? haversineKm(latitude, longitude, pickupLatitude, pickupLongitude)
          : null;
        const estimatedMin = straightKm == null ? null : straightKm / 0.5;
        if (estimatedMin != null && estimatedMin <= PICKUP_ETA_LIMIT_MINUTES) {
          eta = { durationMin: Math.max(1, estimatedMin), distanceKm: straightKm, estimated: true };
          pickupEtaCache.set(cacheKey, { value: eta, createdAt: Date.now() - ETA_CACHE_MS + 60000 });
        } else {
          pickupEtaCache.set(cacheKey, { value: null, createdAt: Date.now() - ETA_CACHE_MS + 60000 });
          return null;
        }
      }
    }

    if (eta.durationMin > PICKUP_ETA_LIMIT_MINUTES) return null;
    return {
      ...order,
      pickup_eta_minutes: Math.ceil(eta.durationMin),
      pickup_distance_km: Number(eta.distanceKm.toFixed(1))
    };
  }));

  // Prevent an unbounded in-memory cache on long-running Railway instances.
  if (pickupEtaCache.size > 2000) {
    for (const [key, item] of pickupEtaCache) {
      if (Date.now() - item.createdAt > ETA_CACHE_MS) pickupEtaCache.delete(key);
    }
    // 硬上限（v5.7.7）：全為新鮮項目時舊版不清，爆發期無界成長。
    while (pickupEtaCache.size > 5000) {
      pickupEtaCache.delete(pickupEtaCache.keys().next().value);
    }
  }
  return results.filter(Boolean);
}

async function notifyCustomer(order, action, options = {}) {
  if (action === "complete" && options.dispatchCompletion && formatIntakeDispatch(order)) {
    const source = await getIntakeSource(order.id);
    if (!source || !isIntakeGroup({ source })) {
      throw new Error("Intake order source group missing or no longer allowed");
    }
    const completion = options.dispatchCompletion;
    return pushLineMessage(source.groupId, [{ type: "text", text:
        `提供司機車訊\n訂單：01-${String(order.id).padStart(5, "0")}\n` +
        `車牌/顏色/抵達時間：${completion.fourDigits}/${completion.color}/${completion.twoDigits}\n` +
        "感謝使用 OTZ 車隊。" }], { orderId: order.id, fleet: "otz" });
  }
  if (!order.customer_line_id) {
    if (options.requireDelivery) throw new Error("Customer notification recipient missing");
    return;
  }

  let text = "";

  if (action === "accept") {
    const driverClaim = options.driverClaim;
    const cleanClaim = v => String(v || "").replace(/[\r\n]+/gu, " ").trim();
    const claimLine = driverClaim &&
      (driverClaim.plate || driverClaim.color || driverClaim.vehicle || driverClaim.eta_minutes)
      ? [
          driverClaim.vehicle ? `車型：${cleanClaim(driverClaim.vehicle)}` : null,
          driverClaim.color ? `車輛顏色：${cleanClaim(driverClaim.color)}` : null,
          `車牌/顏色/抵達時間：${driverClaim.plate || "-"}/${driverClaim.color || "-"}/${driverClaim.eta_minutes ?? "-"}`
        ].filter(Boolean).join("\n") + "\n"
      : "";
    text =
      `✅ 司機已接單\n訂單：${orderNo(order)}\n` +
      `司機：${order.driver_name || "OTZ車隊"}\n` +
      `${order.driver_phone ? `電話：${order.driver_phone}\n` : ""}` +
      (claimLine || `${order.driver_plate ? `車牌：${order.driver_plate}\n` : ""}`) +
      `${order.destination === "尚未提供"
        ? "車資：待確認"
        : `確認車資：${order.final_fare || order.estimated_fare} 元`}`;
  } else if (action === "start") {
    text =
      `🚖 行程已開始\n訂單：${orderNo(order)}\n` +
      `祝您一路平安。`;
  } else if (action === "complete") {
    const dispatchCompletion = options.dispatchCompletion;
    const completionText = dispatchCompletion?.fourDigits && dispatchCompletion?.color && dispatchCompletion?.twoDigits
      ? `車牌/顏色/抵達時間：${dispatchCompletion.fourDigits}/${dispatchCompletion.color}/${dispatchCompletion.twoDigits}\n`
      : "";
    text =
      `提供司機車訊\n訂單：${orderNo(order)}\n` +
      completionText +
      `感謝使用 OTZ 車隊。`;
  } else if (action === "cancel") {
    text = `訂單 ${orderNo(order)} 已取消。`;
  } else if (action === "dispatch_search_delay") {
    text = [
      "不好意思目前沒有尋到",
      "正在盡力替您尋車",
      "如需繼續尋車請打\"1\"",
      "如需取消此次行程請打\"2\""
    ].join("\n");
  }

  if (text) {
    try {
      await pushLineMessage(order.customer_line_id,
        [{ type: "text", text: normalizeLineText(text) }],
        { orderId: order.id, fleet: typeof orderFleet === "function" ? orderFleet(order) : (order.fleet || "otz") });
    } catch (error) {
      const details = getLinePushErrorDetails(error);
      if (details.status === 429) {
        if (options.requireDelivery) throw error;
        console.warn("Customer LINE push skipped because OTZ monthly quota is full.", {
          order: orderNo(order),
          customer_line_id: order.customer_line_id,
          error: details.message
        });
        return;
      }
      throw error;
    }
  }
}


function getEventSourceInfo(event) {
  const source = event?.source || {};
  if (source.type === "group") return { source_type: "group", source_id: source.groupId || null, line_user_id: source.userId || null };
  if (source.type === "room") return { source_type: "room", source_id: source.roomId || null, line_user_id: source.userId || null };
  return { source_type: "user", source_id: source.userId || null, line_user_id: source.userId || null };
}

function extractMessageContent(message) {
  if (!message) return null;
  if (message.type === "text") return message.text || "";
  if (message.type === "textV2") {
    return String(message.text || "")
      .replace(/\{user\}/gu, message.substitution?.user?.altText || "@客人")
      .replace(/\{all\}/gu, "@All");
  }
  if (message.type === "flex") return message.altText || "[flex 訊息]";
  return `[${message.type || "unknown"} 訊息]`;
}

function logIncomingMessage(event) {
  if (event?.type !== "message" || event.message?.type !== "text") return;
  // 紀錄失敗絕不擋訊息處理（v5.5.4 曾因裸 fleet 變數 ReferenceError 全面沉默）。
  try {
  void Promise.resolve(logMessage({
    fleet: (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
    ...getEventSourceInfo(event),
    direction: "in",
    sender_type: isManualChatMessageEvent(event) ? "human" : "customer",
    message_type: "text",
    content: event.message.text || "",
    meta: {
      message_id: event.message.id || null,
      quoted_message_id: event.message.quotedMessageId || null
    }
  })).catch(error => console.error("logIncomingMessage failed:", error?.message || error));
  } catch (error) {
    console.error("logIncomingMessage failed:", error?.message || error);
  }
}

async function logOutgoingMessages({ to = null, event = null, messages = [], senderType = "bot", orderId = null, meta = {}, fleet = null } = {}) {
  const contextEvent = event || lineEventContext.getStore() || null;
  // v5.11.64 每日檢討：push 有明確收件者 to 時，紀錄歸屬必須依 to，
  // 不可依觸發事件 context——派單群組訊息曾被記到客人私訊對話，
  // 每日檢討誤判派單內容推給客人（實際 push 收件者是群組）。
  const info = to
    ? {
        source_type: String(to).startsWith("C") ? "group"
          : String(to).startsWith("R") ? "room" : "user",
        source_id: to,
        line_user_id: String(to).startsWith("U") ? to : null
      }
    : contextEvent
      ? getEventSourceInfo(contextEvent)
      : { source_type: "user", source_id: null, line_user_id: null };
  for (const message of messages) {
    try {
    await logMessage({
      fleet: fleet || (contextEvent ? (typeof currentFleet === "function" ? currentFleet : () => "otz")(contextEvent) : "otz"),
      ...info,
      direction: "out",
      sender_type: senderType,
      message_type: message?.type || "text",
      content: extractMessageContent(message),
      order_id: orderId ?? null,
      meta
    });
    } catch (error) {
      console.error("logOutgoingMessages failed:", error?.message || error);
    }
  }
}

function brandMessages(messages, fleet) {
  if (typeof applyFleetBrand !== "function") return messages;
  return messages.map(message => {
    if (message?.type === "text" && typeof message.text === "string") {
      return { ...message, text: applyFleetBrand(message.text, fleet) };
    }
    if (message?.type === "flex" && typeof message.altText === "string") {
      return { ...message, altText: applyFleetBrand(message.altText, fleet) };
    }
    return message;
  });
}

// v5.11.45 使用者定案保險：機器人只要說出轉接真人客服就自動停。
// 任何回覆（reply/push）含轉真人/轉接客服/已轉真人/真人客服/
// 人工客服/人工處理等字眼，送出成功後立即靜音該客人（5 分鐘，
// 滑動延長上限 2 小時，明確叫車/恢復關鍵字可解除），不依賴
// 各路徑有沒有正確呼叫 startHumanHandoff。只靜音私訊客人，
// 群組/房間訊息不靜音任何人。
function replyTextMentionsHumanHandoff(messages) {
  const pattern = /轉(?:接)?(?:真人|人工)(?:客服)?|轉接客服|真人客服|人工客服|人工處理/u;
  return (Array.isArray(messages) ? messages : []).some(message =>
    (typeof message?.text === "string" && pattern.test(message.text)) ||
    (typeof message?.altText === "string" && pattern.test(message.altText)));
}

async function muteCustomerAfterHandoffReply(sourceKey) {
  if (!sourceKey || typeof startHumanHandoff !== "function") return;
  try {
    await startHumanHandoff(sourceKey, "handoff-reply-insurance");
    console.log(`Handoff reply insurance muted customer: ${sourceKey}`);
  } catch (error) {
    // 保險靜音失敗不可讓已送出的回覆變成失敗。
    console.error("Handoff reply insurance mute failed:", error?.message || error);
  }
}

async function pushLineMessage(to, messages, options = {}) {
  // 舊單 customer_line_id 可能帶車隊前綴（ntr:Uxxx），LINE API 只認原始 id。
  to = String(to || "").replace(/^(?:otz|ntr|syd)[:：](?=U)/iu, "");
  const fleet = options.fleet || (typeof currentFleet === "function" ? currentFleet : () => "otz")(options.event);
  const client = typeof getFleetLineClient === "function"
    ? getFleetLineClient(fleet) : line;
  if (!client) throw new Error(`${fleet} LINE channel not configured`);
  const branded = brandMessages(messages, fleet);
  const result = await (typeof withLineTimeout === "function"
    ? withLineTimeout(client.pushMessage({ to, messages: branded }))
    : client.pushMessage({ to, messages: branded }));
  await logOutgoingMessages({ to, messages: branded, ...options, fleet });
  // 保險：push 給客人且含轉真人字眼，送出後立即靜音該客人
  // （群組 C 開頭、後台測試推播不靜音）。
  if (/^U/u.test(to) && !options.meta?.admin_test &&
      typeof replyTextMentionsHumanHandoff === "function" &&
      replyTextMentionsHumanHandoff(branded) &&
      typeof muteCustomerAfterHandoffReply === "function") {
    const base = `user:${to}`;
    await muteCustomerAfterHandoffReply(
      typeof fleetScopedKey === "function" ? fleetScopedKey(fleet, base) : base);
  }
  return result;
}

async function reply(replyToken, text, options = {}) {
  const messages = [{ type: "text", text: normalizeLineText(text) }];
  return replyMessages(replyToken, messages, options);
}

async function replyMentionUser(replyToken, userId, label, body) {
  const cleanLabel = String(label || "回覆者").replace(/[\r\n]+/gu, " ").trim() || "回覆者";
  if (!userId) return reply(replyToken, `@${cleanLabel} ${body}`);

  try {
    return await replyMessages(replyToken, [createUserMentionMessage(userId, cleanLabel, body)]);
  } catch (error) {
    if (isLineBadRequest(error)) {
      console.warn("LINE textV2 mention reply failed; falling back to legacy mention.");
      return replyMessages(replyToken, [createLegacyUserMentionMessage(userId, cleanLabel, body)]);
    }
    throw error;
  }
}

function createUserMentionMessage(userId, label, body) {
  return {
    type: "textV2",
    text: "{user} " + normalizeLineText(body),
    substitution: {
      user: {
        type: "mention",
        mentionee: {
          type: "user",
          userId
        },
        altText: `@${label}`
      }
    }
  };
}

function createLegacyUserMentionMessage(userId, label, body) {
  const mentionLabel = `@${label}`;
  const text = normalizeLineText(`${mentionLabel} ${body}`);
  return {
    type: "text",
    text,
    mention: {
      mentionees: [{
        index: 0,
        length: mentionLabel.length,
        type: "user",
        userId
      }]
    }
  };
}

async function replyMessages(replyToken, messages, options = {}) {
  const errors = [];
  // 真人接手期間機器人代回（叫車/FAQ）統一尾註，讓客人知道真人也會確認；
  // 已含轉真人字樣的回覆不重複加。flex 報價卡後補一則文字。
  const noteEvent = options.event ||
    (typeof lineEventContext !== "undefined" ? lineEventContext.getStore() : null);
  if (noteEvent && typeof handoffNoteEvents !== "undefined" &&
      handoffNoteEvents.has(noteEvent)) {
    const note = "真人客服也會確認。";
    const texts = messages.filter(message => message?.type === "text");
    if (!texts.some(message => /真人客服也會一併確認|已轉真人客服/u.test(message.text || ""))) {
      messages = texts.length
        ? messages.map(message => message === texts[texts.length - 1]
            ? { ...message, text: `${message.text}\n${note}` } : message)
        : [...messages, { type: "text", text: note }];
    }
  }

  const fleet = options.fleet || (typeof currentFleet === "function" ? currentFleet : () => "otz")(noteEvent);
  messages = typeof brandMessages === "function" ? brandMessages(messages, fleet) : messages;
  for (const account of getReplyLineAccounts(fleet)) {
    try {
      await (typeof withLineTimeout === "function"
        ? withLineTimeout(account.client.replyMessage({ replyToken, messages }))
        : account.client.replyMessage({ replyToken, messages }));
      await logOutgoingMessages({ messages, ...options, fleet });
      // 保險：回覆含轉真人字眼，送出後立即靜音該客人
      // （只限私訊客人；群組/房間不靜音）。
      if (noteEvent?.source?.type === "user" &&
          typeof replyTextMentionsHumanHandoff === "function" &&
          replyTextMentionsHumanHandoff(messages) &&
          typeof muteCustomerAfterHandoffReply === "function" &&
          typeof getLineSourceKey === "function") {
        await muteCustomerAfterHandoffReply(getLineSourceKey(noteEvent));
      }
      return;
    } catch (error) {
      const details = getLinePushErrorDetails(error);
      errors.push({ account: account.name, ...details });
      console.error(`LINE reply failed by ${account.name}:`, details);
    }
  }

  const error = new Error("All LINE reply accounts failed");
  error.dispatchErrors = errors;
  throw error;
}

function isLineBadRequest(error) {
  if (error?.status === 400 || error?.statusCode === 400) return true;
  return Boolean(error?.dispatchErrors?.some(item => item.status === 400));
}

function replyLineSourceId(event) {
  if (event.source?.type === "group" && event.source?.groupId) {
    return reply(event.replyToken, `此群組 ID：\n${event.source.groupId}`);
  }
  if (event.source?.type === "room" && event.source?.roomId) {
    return reply(event.replyToken, `此聊天室 ID：\n${event.source.roomId}`);
  }
  return reply(event.replyToken, "這裡不是群組，請到「司機接單群」輸入：查群組ID");
}

async function getLineNickname(event) {
  const userId = event.source?.userId;
  if (!userId) return "";

  for (const account of getReplyLineAccounts((typeof currentFleet === "function" ? currentFleet : () => "otz")(event))) {
    try {
      let profile;
      if (event.source?.type === "group" && event.source?.groupId) {
        profile = await account.client.getGroupMemberProfile(event.source.groupId, userId);
      } else if (event.source?.type === "room" && event.source?.roomId) {
        profile = await account.client.getRoomMemberProfile(event.source.roomId, userId);
      } else {
        profile = await account.client.getProfile(userId);
      }
      if (profile?.displayName) return `${profile.displayName}`;
    } catch (error) {
      console.warn(`LINE profile lookup failed by ${account.name}:`, error.message);
    }
  }

  return "";
}

async function forwardAllowedWindowMessage(event) {
  // 訊息擷取轉發是 OTZ 主帳號專屬流程，NTR/SYD 不套用。
  if ((typeof currentFleet === "function" ? currentFleet : () => "otz")(event) !== "otz") return;
  const captureBody = event.message?.type === "text" ? String(event.message.text || "") : "";
  const groupId = (typeof stripTestOrderPrefix === "function" ? stripTestOrderPrefix : (text => ({ isTest: false, text: String(text || "") })) )(captureBody).isTest
    ? (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")
    : String(process.env.LINE_CAPTURE_FORWARD_GROUP_ID || "Cddc86808ba9af00baf20e85a8029b379").trim();
  if (!groupId || event?.type !== "message") return;
  if (event.source?.type !== "user") return;

  try {
    // D9：擷取轉發白名單改 userId env（CAPTURE_USER_IDS，逗號分隔）；
    // 未設定時維持暱稱比對避免突然停用既有流程，但 log 警告提醒設定。
    const captureUserIds = typeof envIdSet === "function"
      ? envIdSet("CAPTURE_USER_IDS") : new Set();
    const nickname = await getLineNickname(event);
    if (captureUserIds.size) {
      if (!captureUserIds.has(event.source?.userId || "")) {
        console.log(`Skipped LINE capture from window: ${nickname || "unknown"}`);
        return;
      }
    } else {
      console.warn("CAPTURE_USER_IDS not set; capture forwarding falls back to nickname allowlist. Set CAPTURE_USER_IDS to userIds.");
      const allowedNames = getLineCaptureAllowedNames();
      if (!allowedNames.has(nickname)) {
        console.log(`Skipped LINE capture from window: ${nickname || "unknown"}`);
        return;
      }
    }

    const body = getLineMessageBody(event);
    const capturedRoute = await getValidatedCapturedRoute(event, body);
    if (!capturedRoute) {
      console.log(`Skipped LINE capture without valid address: ${body}`);
      return;
    }

    await pushLineMessage(groupId, [{
        type: "text",
        text: normalizeLineText(formatCapturedLineMessage({
          nickname,
          sourceType: event.source?.type || "unknown",
          messageType: event.message?.type || event.type,
          body,
          pickup: capturedRoute.pickup,
          destination: capturedRoute.destination,
          passengers: capturedRoute.passengers,
          luggage: capturedRoute.luggage,
          specialNeeds: capturedRoute.specialNeeds,
          time: new Date().toLocaleString("zh-TW", { timeZone: "Asia/Taipei" })
        }))
      }], { event, meta: { forwarded_capture: true } });
    console.log(`Captured LINE pickup forwarded to group ${groupId}: ${capturedRoute.pickup}`);
  } catch (error) {
    logLinePushError("LINE pickup capture forward failed", error);
  }
}

function getLineMessageBody(event) {
  const message = event?.message || {};
  if (message.type === "text") return message.text || "";
  if (message.type === "sticker") return `貼圖 package=${message.packageId || ""} sticker=${message.stickerId || ""}`;
  if (message.type === "image") return "圖片";
  if (message.type === "video") return "影片";
  if (message.type === "audio") return "語音";
  if (message.type === "file") return `檔案 ${message.fileName || ""}`.trim();
  if (message.type === "location") return `位置 ${message.title || ""} ${message.address || ""}`.trim();
  return message.type || "未知訊息";
}

function getLineCaptureAllowedNames() {
  const configured = String(process.env.LINE_CAPTURE_ALLOWED_NAME || "").trim();
  const names = configured
    ? configured.split(/[,，\n]/u).map(name => name.trim()).filter(Boolean)
    : DEFAULT_LINE_TEST_ALLOWED_NAMES;
  return new Set(names);
}

async function getValidatedCapturedRoute(event, body) {
  const route = extractCapturedRoute(event, body);
  return getVerifiedRideInput(route);
}

function extractCapturedRoute(event, body) {
  const message = event?.message || {};
  if (message.type === "location") {
    return { pickup: String(message.address || message.title || "").trim(), destination: "" };
  }
  if (message.type !== "text") return { pickup: "", destination: "" };
  return {
    ...parseRideRequest(body),
    rideDetails: parseRideFormSubmission(body).rideDetails
  };
}

function formatCapturedLineMessage(values) {
  return formatRideRequestTemplate(values);
}

async function pushOrderToDispatchGroup(order) {
  // v5.11.69：測試單只派測試單群組，其餘群組不派（所有入口共用）。
  const groupIds = (typeof getDispatchGroupIdsForOrder === "function" ? getDispatchGroupIdsForOrder : ((order, ids) => ids))(order, getDispatchGroupIds());
  if (!groupIds.length || !order) return false;

  const text = formatDispatchOrderText(order);
  let results;
  try {
    results = await pushDispatchLineMessages(groupIds, text, { order });
  } catch (error) {
    await recordOrderDispatch(order, groupIds, error.results || [], error);
    throw error;
  }
  await recordOrderDispatch(order, groupIds, results);
  console.log(`Order ${orderNo(order)} pushed to dispatch groups ${groupIds.join(",")} by ${results.map(item => item.account).join(",")}`);
  scheduleDispatchSearchNotice(order);
  return true;
}

async function recordOrderDispatch(order, groupIds, results, error = null) {
  try {
    await createAuditLog({ actor_type: "system", entity_type: "order", entity_id: String(order.id),
      action: error ? "order.dispatch_failed" : "order.dispatch_sent",
      details: { groupIds, deliveries: results, error: error ? getLinePushErrorDetails(error) : null }
    });
  } catch (auditError) {
    console.error("Unable to save order dispatch result:", auditError.message);
  }
}

function dispatchFleetHeader(order, options = {}) {
  const brand = typeof fleetBrand === "function"
    ? fleetBrand(typeof orderFleet === "function" ? orderFleet(order) : order?.fleet) : "OTZ車隊";
  const isTest = options.isTest || (typeof isTestDispatchOrder === "function" ? isTestDispatchOrder(order) : Boolean(order?.is_test || order?.ride_details === "測試單"));
  return `【${brand}】${isTest ? "測試單" : ""}`;
}

// 派單參數行是司機端參數，與客人報價費率不同（SYD 客人起跳90、派單50/20/2）。
function dispatchSettings(order) {
  return typeof fleetDispatchSettings === "function"
    ? fleetDispatchSettings(typeof cachedSettings !== "undefined" ? cachedSettings : {},
        typeof orderFleet === "function" ? orderFleet(order) : (order?.fleet || "otz"))
    : { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 };
}

function dispatchRateLine(order, dedicatedGroup = false) {
  const cfg = dispatchSettings(order);
  return dedicatedGroup ? cfg.group_rate : cfg.rate;
}

// D1：客人自填單行欄位（上下車地點/時間）進派單訊息前清理：
// 先把字面 \n/\r\n 轉空白再處理（normalizeLineText 會把字面 \n 變真換行，
// 是偽造派單行的主向量），去除 {}（textV2 {all}/{user} 偽造），NFKC 全形轉半形。
function sanitizeDispatchField(value) {
  return String(value ?? "")
    .replace(/\\+r\\+n|\\+n|\\+r/gu, " ")
    .replace(/[\r\n]+/gu, " ")
    .replace(/[{}]/gu, "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

// 客人自填文字（特殊要求/備註等）進派單訊息前清理：限行數/長度，
// 偽造訂單格式的行加「備註：」前綴，避免司機誤認成另一張單。
// D1：字面 \n 先轉空白再切行檢查、去除 {}、偽造 regex 補 @All/百回+30、
// 全形先 NFKC（全形訂單號/斜線參數行也攔）。
function sanitizeRideDetailsForDispatch(details) {
  const forged = /^(?:【|訂單\s*[：:]|(?:OTZ|SYD|NTR)\s*-\s*\d+|01-\d+|\d+\s*\/\s*\d+\s*\/\s*\d+|上車地點|下車地點|預約時間|\+?\d+\s*回|百回\s*\+\s*30|@\s*all\b|@派單|@OTZ)/iu;
  const lines = String(details || "")
    .replace(/\\+r\\+n|\\+n|\\+r/gu, " ")
    .replace(/[{}]/gu, "")
    .split(/\r?\n/u)
    .map(line => line.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, " ").replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .filter(line => !/^來源車隊[：:]/u.test(line) && !/^客人網頁冪等[：:]/u.test(line) && !/^(?:備註[：:])?上車地點由客人提供(?:地址)?$/u.test(line))
    // v5.10.0：派單群組不顯示客人資訊（來源/聯絡姓名/電話等整行刪除，
    // 後台與訂單資料仍保留）；特殊需求/備註內含姓名電話另外遮罩。
    .filter(line => !/^(?:來源|聯絡姓名|聯絡電話|客人姓名|客人電話|姓名|電話|手機|聯絡方式|LINE\s*ID)[：:]/iu.test(line))
    .map(line => line
      .replace(/(?:聯絡姓名|客人姓名|姓名)[：:]\s*[^\s，,、；;]+/gu, "姓名：***")
      .replace(/(?:我叫|我是|客人是|聯絡人)[：:]?\s*[\u4e00-\u9fff]{2,4}(?=\s|，|,|、|；|;|$)/gu, "客人***")
      .replace(/(?:\+?886[- ]?|0)9\d{2}[- ]?\d{3}[- ]?\d{3}/gu, "09**-***-***")
      .replace(/(?:電話|手機|聯絡方式)[：:]\s*[\d+\- ]{6,}/gu, "電話：***")
      .replace(/\b0\d{1,3}[- ]\d{3,4}[- ]?\d{4}\b/gu, "***-***-****"))
    .filter((line, index, lines) => lines.indexOf(line) === index)
    .slice(0, 8)
    .map(line => line.slice(0, 120))
    .map(line => {
      const stripped = line.replace(/^備註[：:]\s*/u, "");
      // 全形偽造（ＯＴＺ-１２３、５０／２０／２）以 NFKC 副本偵測，輸出保留原文。
      const detection = stripped.normalize("NFKC");
      if (forged.test(detection) || /@\s*all\b/iu.test(line.normalize("NFKC"))) {
        return stripped === line ? `備註：${line}` : line;
      }
      return line;
    });
  return lines.join("\n").slice(0, 500);
}

// v5.11.38：派單需求合併一行，刪重複標籤（服務/人數/勾選/行李/備註
// 有才顯示）；先經 sanitizeRideDetailsForDispatch 清理防偽造/遮罩客人資訊。
function compactDispatchDetails(details, passengers = null) {
  const cleaned = typeof sanitizeRideDetailsForDispatch === "function"
    ? sanitizeRideDetailsForDispatch(details) : String(details || "");
  const parts = [];
  let hasPassengers = false;
  const push = value => {
    const text = String(value || "").trim();
    if (text && !parts.includes(text)) parts.push(text);
  };
  for (const line of cleaned.split(/\r?\n/u).map(x => x.trim()).filter(Boolean)) {
    let m;
    if (/^時間[：:]/u.test(line)) continue; // 時間已在標頭行
    if ((m = line.match(/^服務類型[：:]\s*(.+)$/u))) {
      if (!/^(?:叫車|預約叫車)$/u.test(m[1].trim())) push(m[1].trim());
    } else if ((m = line.match(/^跑腿費用[：:]\s*\+?(\d+)\s*元?$/u))) {
      push(`跑腿+${m[1]}`);
    } else if (/^車資[：:]\s*待提供下車地點後試算$/u.test(line)) {
      push("車資待試算");
    } else if ((m = line.match(/^乘車人數[：:]\s*大人\s*(\d+)(?:、小孩\s*(\d+))?$/u))) {
      hasPassengers = true;
      const adults = Number(m[1]), children = Number(m[2] || 0);
      push(children ? `${adults}大${children}小` : `${adults}人`);
    } else if ((m = line.match(/^(?:勾選需求|特殊需求|特殊要求)[：:]\s*(.+)$/u))) {
      m[1].split(/[、,，]/u).forEach(push);
    } else if ((m = line.match(/^行李[：:]\s*(.+)$/u))) {
      push(`行李${m[1].replace(/\s+/gu, "")}`);
    } else if ((m = line.match(/^車型需求[：:]\s*(.+)$/u))) {
      push(m[1].replace(/（加價\s*(\d+)\s*元）/u, "+$1"));
    } else if (/^(?:備註[：:])?(?:上車方式[：:]\s*使用目前位置|上車地點由 LINE 定位提供)$/u.test(line)) {
      continue; // v5.11.50：座標併入上車行，需求不重複來源標記
    } else if ((m = line.match(/^備註[：:]\s*(.+)$/u))) {
      push(m[1].trim());
    } else {
      push(line);
    }
  }
  if (!hasPassengers && passengers) push(`${passengers}人`);
  // 跑腿服務與跑腿費用合併後去重（只留跑腿+100）。
  const filtered = parts.filter((part, i) =>
    !(part === "跑腿" && parts.some(x => /^跑腿\+\d+$/u.test(x))));
  return filtered.length ? `需求:${filtered.join("、")}` : "";
}

// v5.11.50：目前位置/LINE 定位訂單，派單上車行附經緯度，
// 司機可直接複製座標導航；一般地址單不加，避免派單變長。
function dispatchPickupText(order) {
  const pickup = typeof sanitizeDispatchField === "function"
    ? sanitizeDispatchField(order?.pickup) : String(order?.pickup ?? "").trim();
  const details = String(order?.ride_details || "");
  const coordinatePickup =
    /(?:^|\n)\s*(?:上車方式[：:]\s*使用目前位置|上車地點由 LINE 定位提供)\s*(?:\n|$)/u
      .test(details);
  if (!coordinatePickup) return pickup;
  const latitude = Number(order?.pickup_latitude);
  const longitude = Number(order?.pickup_longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < 21.75 || latitude > 25.35 ||
      longitude < 120 || longitude > 122) return pickup;
  const coordinates = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
  // 反查不到地址時 pickup 本身就是座標，只顯示一次。
  if (!pickup || /^-?\d{1,3}(?:\.\d+)?\s*,\s*-?\d{1,3}(?:\.\d+)?$/u.test(pickup)) {
    return coordinates;
  }
  if (pickup.includes(coordinates)) return pickup;
  return `${pickup}（${coordinates}）`;
}

function formatDispatchOrderText(order, options = {}) {
  // v5.11.38 簡潔版：車隊/訂單/時間/費率合併標頭一行，
  // 上/下車短標籤，需求合併一行（@All 由 createDispatchTextMessage 加）。
  const timeText = order.is_reservation && order.scheduled_at
    ? `預約:${formatTaipeiScheduleLabel(order.scheduled_at)}`
    : (order.ride_time ? `${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(order.ride_time) : order.ride_time}` : "");
  const sourceLine = dispatchFleetHeader(order, options);
  const intakeText = formatIntakeDispatch(order);
  if (intakeText) return normalizeLineText(`${sourceLine}\n${intakeText}`);
  const field = value => typeof sanitizeDispatchField === "function"
    ? sanitizeDispatchField(value) : String(value ?? "");
  return normalizeLineText([
    [sourceLine, orderNo(order), timeText, dispatchRateLine(order)].filter(Boolean).join(" "),
    `上車:${(typeof dispatchPickupText === "function" ? dispatchPickupText(order) : field(order.pickup)) || "尚未提供"}`,
    `下車:${field(order.destination) || "尚未提供"}`,
    typeof compactDispatchDetails === "function"
      ? compactDispatchDetails(order.ride_details, order.passengers)
      : (typeof sanitizeRideDetailsForDispatch === "function"
        ? sanitizeRideDetailsForDispatch(order.ride_details) : order.ride_details)
  ].filter(Boolean).join("\n"));
}

function formatDispatchGroupOrderText(order, groupId, defaultText, options = {}) {
  if (groupId !== "C72bb1066c19a12f1655218370fb7f30a") return defaultText;
  const number = /^百回\+30(?:\r?\n|$)/u.test(String(order.ride_details || "")) ? `01-${String(order.id).padStart(5, "0")}` : orderNo(order);
  const field = value => typeof sanitizeDispatchField === "function"
    ? sanitizeDispatchField(value) : String(value ?? "");
  // D2：專用群組格式加預約時間行與人數行（司機接單判斷所需）。
  const timeText = order.is_reservation && order.scheduled_at
    ? `預約:${formatTaipeiScheduleLabel(order.scheduled_at)}`
    : (order.ride_time ? field(order.ride_time) : "");
  return normalizeLineText([
    [dispatchFleetHeader(order, options), number, timeText,
      dispatchRateLine(order, true), `+${dispatchSettings(order).return_bonus}回`]
      .filter(Boolean).join(" "),
    `上車:${(typeof dispatchPickupText === "function" ? dispatchPickupText(order) : field(order.pickup)) || "尚未提供"}`,
    `下車:${field(order.destination) || "尚未提供"}`,
    (() => {
      const details = String(order.ride_details || "").split(/\r?\n/u)
        .filter(line => !["百回+30", "測試單"].includes(line.trim()) && !/^來源車隊[：:]/u.test(line.trim())).join("\n");
      return typeof compactDispatchDetails === "function"
        ? compactDispatchDetails(details, order.passengers)
        : (typeof sanitizeRideDetailsForDispatch === "function"
          ? sanitizeRideDetailsForDispatch(details) : details);
    })()
  ].filter(Boolean).join("\n"));
}

function isDispatchTestCommand(text) {
  return /^測試派單(?=[，,、:：\s]|$)/u.test(String(text || "").trim());
}

function isDispatchTestAllowed(event) {
  // D3：僅限派單/Intake 群組或 TEST_DISPATCH_USER_IDS 白名單；
  // 未設定白名單時私訊客人不可觸發測試派單。
  const whitelist = typeof envIdSet === "function"
    ? envIdSet("TEST_DISPATCH_USER_IDS") : new Set();
  if (event.source?.userId && whitelist.has(event.source.userId)) return true;
  if (event.source?.userId && typeof isTestDispatchListed === "function" &&
      isTestDispatchListed(cachedSettings,
        (typeof currentFleet === "function" ? currentFleet : () => "otz")(event),
        event.source.userId)) return true;
  if (event.source?.type !== "group" || !event.source.groupId) return false;
  const dispatchIds = typeof getDispatchGroupIds === "function" ? getDispatchGroupIds() : [];
  return dispatchIds.includes(event.source.groupId) ||
    event.source.groupId === (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee") ||
    (typeof isIntakeGroup === "function" && isIntakeGroup(event));
}

async function dispatchTestOrder(event, incomingText = "") {
  try {
  await (typeof loadSettings === "function" ? loadSettings : listSettings)().catch(() => null);
  if (typeof isDispatchTestAllowed === "function" && !isDispatchTestAllowed(event)) {
    return reply(event.replyToken, "測試派單僅限派單群組或授權帳號使用。\n本人帳號請到車隊後台「客人」找到自己，按「授權測試派單」後再試。");
  }
  const groupIds = [(typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee")];
  if (!groupIds[0]) return reply(event.replyToken, "測試單尚未建立：未設定測試單群組。");
  const customerLineId = event.source?.userId;
  if (!customerLineId) return reply(event.replyToken, "無法取得測試發起人的 LINE 帳號，請使用個人帳號重新發起測試。");
  const routeText = String(incomingText || "")
    .replace(/^測試派單[，,、:：\s]*/u, "")
    .trim();
  const parsed = await getVerifiedRideInput(parseRideRequest(routeText), event);
  if (!parsed) {
    // v5.11.71：失敗診斷存 meta，每日檢討看得到閘門計數（去識別化）。
    const diagnostics = typeof locationDiagnosticsByEvent !== "undefined"
      ? locationDiagnosticsByEvent.get(event) : null;
    return reply(event.replyToken, "測試單尚未建立：請在「測試派單」後提供可辨識的上車地點，可另附下車地點。",
      diagnostics ? { event, meta: { diagnostics } } : { event });
  }
  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
  const pickup = parsed.pickup;
  const destination = parsed.destination || "尚未提供";
  const fleet = (typeof currentFleet === "function" ? currentFleet : () => "otz")(event);
  const fare = calculateFare(0, 0, 0,
    typeof currentFareSettings === "function" ? currentFareSettings(settings, fleet) : settings);
  const order = await createOrder({
    fleet,
    customer_line_id: customerLineId,
    pickup,
    destination,
    ride_time: parsed.rideTime || null,
    is_reservation: false,
    scheduled_at: null,
    passengers: parsed.passengers,
    ride_details: "測試單",
    pickup_latitude: null,
    pickup_longitude: null,
    distance_km: 0,
    duration_min: 0,
    base_fare: fare.baseFare,
    mileage_fare: 0,
    time_fare: 0,
    toll: 0,
    night_surcharge: 0,
    estimated_fare: fare.estimatedFare,
    in_service_area: true,
    status: "pending"
  });
  const text = normalizeLineText([
    `${dispatchFleetHeader(order, { isTest: true })} ${orderNo(order)} ${dispatchRateLine(order)}`,
    `上車:${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(pickup) : pickup}`,
    `下車:${typeof sanitizeDispatchField === "function" ? sanitizeDispatchField(destination) : destination}`
  ].join("\n"));

  try {
    const results = await pushDispatchLineMessages(groupIds, text, { order, isTest: true });
    if (!results.length) throw new Error("No dispatch message was delivered");
    await recordOrderDispatch(order, groupIds, results);
    console.log(`Test order pushed to ${results.length} groups`);
  } catch (error) {
    logLinePushError("Test order dispatch failed", error);
    await recordOrderDispatch(order, groupIds, error.results || [], error);
    return reply(event.replyToken, `測試單已建立，但派送未完成\n訂單：${orderNo(order)}\n請確認 OTZ 主帳號已加入測試單群組及訊息額度。`);
  }
  return reply(event.replyToken, `測試單已派出\n訂單：${orderNo(order)}`);
  } catch (error) {
    // 設定/驗證/建單失敗不可沉默（群組會重傳）：明確回尚未建立。
    console.error("Dispatch test order failed:", error?.message || error);
    return reply(event.replyToken,
      "測試單尚未建立：系統處理失敗，請稍後再試（未建立訂單）。");
  }
}

// v5.11.69：測試單不 @全部人。測試單群組、options.isTest、
// 測試單訂單（取消/App 接走等後續通知）一律不加 @All，
// 一般訂單派正式群組維持 @All；專用群組原本就不 @All。
function dispatchMentionAllForGroup(groupId, options = {}) {
  if (groupId === "C72bb1066c19a12f1655218370fb7f30a") return false;
  const testGroupId = typeof getTestDispatchGroupId === "function"
    ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee";
  if (groupId && groupId === testGroupId) return false;
  if (options.isTest) return false;
  if (options.order && (typeof isTestDispatchOrder === "function"
    ? isTestDispatchOrder(options.order)
    : Boolean(options.order.is_test ||
      options.order.ride_details === "測試單"))) return false;
  return true;
}

function stripDispatchMentionAll(text) {
  return normalizeLineText(text)
    .replace(/^@All(?:\s|\n|$)/iu, "").trimStart();
}

async function pushDispatchLineMessages(groupIds, text, options = {}) {
  const ids = [...new Set(groupIds.map(groupId => String(groupId || "").trim()).filter(Boolean))];
  if (!ids.length) throw new Error("No LINE dispatch groups configured");
  const results = [];
  const errors = [];

  for (const groupId of ids) {
    try {
      const groupText = options.order ? formatDispatchGroupOrderText(options.order, groupId, text, options) : text;
      const mentionUserId = options.mentionGroupId === groupId ? options.mentionUserId : null;
      const mentionAll = typeof dispatchMentionAllForGroup === "function"
        ? dispatchMentionAllForGroup(groupId, options)
        : groupId !== "C72bb1066c19a12f1655218370fb7f30a";
      const outgoingText = !mentionAll
        ? (typeof stripDispatchMentionAll === "function"
          ? stripDispatchMentionAll(groupText) : groupText)
        : mentionUserId ? groupText : withDispatchMentionAll(groupText);
      const result = await pushDispatchLineMessage(groupId, outgoingText, { ...options, mentionUserId });
      results.push({ groupId, account: result.name, messageIds: result.messageIds || [] });
    } catch (error) {
      const details = getLinePushErrorDetails(error);
      errors.push({ groupId, ...details });
    }
  }

  if (errors.length) {
    const error = new Error("Some LINE dispatch groups failed");
    error.dispatchErrors = errors;
    error.results = results;
    throw error;
  }

  return results;
}

async function pushDispatchLineMessage(groupId, text, options = {}) {
  const mentionAll = typeof dispatchMentionAllForGroup === "function"
    ? dispatchMentionAllForGroup(groupId, options)
    : groupId !== "C72bb1066c19a12f1655218370fb7f30a";
  const outgoingText = mentionAll ? text
    : (typeof stripDispatchMentionAll === "function"
      ? stripDispatchMentionAll(text) : text);
  const accounts = getDispatchLineAccounts();
  const errors = [];
  const forcedIndex = Number.isInteger(options.accountIndex) ? options.accountIndex : null;
  const attempts = forcedIndex === null ? accounts.length : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const index = forcedIndex === null
      ? (dispatchTokenCursor + attempt) % accounts.length
      : forcedIndex;
    const account = accounts[index];
    if (!account) {
      const error = new Error(`Dispatch account ${forcedIndex + 1} is not configured`);
      error.dispatchErrors = errors;
      throw error;
    }

    try {
      const dispatchMessage = options.mentionUserId
        ? createUserMentionMessage(options.mentionUserId, "接單司機", outgoingText)
        : createDispatchTextMessage(outgoingText, mentionAll);
      const response = await (typeof withLineTimeout === "function"
        ? withLineTimeout(account.client.pushMessage({
            to: groupId, messages: [dispatchMessage] }))
        : account.client.pushMessage({ to: groupId, messages: [dispatchMessage] }));
      logOutgoingMessages({ to: groupId, messages: [dispatchMessage],
        orderId: options.order?.id ?? null, meta: { dispatch: true, account: account.name } });
      if (forcedIndex === null) dispatchTokenCursor = (index + 1) % accounts.length;
      return { name: account.name, index, messageIds: (response?.sentMessages || []).filter(message => message.id).map(message => String(message.id)) };
    } catch (error) {
      const details = getLinePushErrorDetails(error);
      if (details.status === 400 && !options.mentionUserId && mentionAll) {
        try {
          const plainMessage = createDispatchPlainTextMessage(text);
          const response = await (typeof withLineTimeout === "function"
            ? withLineTimeout(account.client.pushMessage({
                to: groupId, messages: [plainMessage] }))
            : account.client.pushMessage({ to: groupId, messages: [plainMessage] }));
          logOutgoingMessages({ to: groupId, messages: [plainMessage],
            orderId: options.order?.id ?? null, meta: { dispatch: true, account: `${account.name}:plain` } });
          console.warn(`Dispatch mention-all failed by ${account.name}; sent plain fallback to ${groupId}`);
          if (forcedIndex === null) dispatchTokenCursor = (index + 1) % accounts.length;
          return { name: `${account.name}:plain`, index, messageIds: (response?.sentMessages || []).filter(message => message.id).map(message => String(message.id)) };
        } catch (fallbackError) {
          const fallbackDetails = getLinePushErrorDetails(fallbackError);
          errors.push({ account: `${account.name}:plain`, ...fallbackDetails });
          console.error(`Dispatch plain fallback failed by ${account.name}:`, fallbackDetails);
        }
      }
      errors.push({ account: account.name, ...details });
      console.error(`Dispatch push failed by ${account.name}:`, details);
    }
  }

  const error = new Error("All LINE dispatch accounts failed");
  error.dispatchErrors = errors;
  throw error;
}

function withDispatchMentionAll(text) {
  const normalized = normalizeLineText(text);
  if (/^@All(?:\s|\n|$)/u.test(normalized)) return normalized;
  return `@All\n${normalized}`;
}

function createDispatchTextMessage(text, mentionAll = true) {
  if (!mentionAll) return { type: "text", text: typeof stripDispatchMentionAll === "function" ? stripDispatchMentionAll(text) : normalizeLineText(text).replace(/^@All(?:\s|\n|$)/iu, "").trimStart() };
  const normalized = withDispatchMentionAll(text);
  const body = normalized.replace(/^@All(?:\s|\n|$)/u, "").trimStart();
  return {
    type: "textV2",
    text: "{all}\n" + body,
    substitution: {
      all: {
        type: "mention",
        mentionee: { type: "all" }
      }
    }
  };
}

function createDispatchPlainTextMessage(text) {
  return {
    type: "text",
    text: withDispatchMentionAll(text)
  };
}

function getDispatchLineAccounts() {
  // 共用派單群組由 OTZ 主帳號推送（司機池共用）。
  if (typeof getFleetChannelConfig === "function" &&
      typeof getFleetLineClient === "function") {
    const config = getFleetChannelConfig("otz");
    const client = getFleetLineClient("otz");
    return config.accessToken && client
      ? [{ name: "OTZ", token: config.accessToken, client }] : [];
  }
  const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || "").trim();
  return token ? [{ name: "OTZ", token, client: line }] : [];
}

function getReplyLineAccounts(fleet = "otz") {
  const id = typeof normalizeFleet === "function" ? normalizeFleet(fleet) : "otz";
  if (id === "otz") return getDispatchLineAccounts();
  if (typeof getFleetChannelConfig === "function" &&
      typeof getFleetLineClient === "function") {
    const config = getFleetChannelConfig(id);
    const client = getFleetLineClient(id);
    return config.accessToken && client
      ? [{ name: fleetCode(id), token: config.accessToken, client }] : [];
  }
  return [];
}

function logLinePushError(label, error) {
  console.error(label, getLinePushErrorDetails(error));
}

function getLinePushErrorDetails(error) {
  return {
    message: error?.message,
    status: error?.statusCode || error?.status,
    body: error?.body || error?.response?.data || error?.originalError?.response?.data || null,
    dispatchErrors: error?.dispatchErrors || null
  };
}

function getDispatchGroupIds() {
  const configured = String(
    process.env.LINE_DISPATCH_GROUP_ID ||
      "Cebe9050e93e50d49a29f58cdc28a2fe2"
  )
    .split(/[,\n\r]+/u)
    .map(groupId => groupId.trim())
    .filter(Boolean);
  // 測試單群組不收一般訂單，即使誤填進 LINE_DISPATCH_GROUP_ID 也排除。
  return [...new Set([...configured, "C72bb1066c19a12f1655218370fb7f30a"])]
    .filter(groupId => groupId !== (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee"));
}

function getRideDetectionDisabledSourceIds() {
  return [
    ...getDispatchGroupIds(),
    (typeof getTestDispatchGroupId === "function" ? getTestDispatchGroupId() : "C0a3744b616c726b4dbea17e6378196ee"),
    ...String(process.env.LINE_NO_RIDE_DETECTION_GROUP_IDS || "")
      .split(/[,\n\r]+/u)
      .map(sourceId => sourceId.trim())
      .filter(Boolean)
  ];
}

function isRideDetectionDisabledSource(event) {
  const sourceId = event?.source?.groupId || event?.source?.roomId || "";
  if (!sourceId) return false;
  return getRideDetectionDisabledSourceIds().includes(sourceId);
}

// 客人端叫車摘要：絕不包含 60/20/2 等計費參數（那是派單群組格式）。
function formatCustomerRideSummary(values) {
  const surcharge = values.vehicleSurcharge ||
    (typeof fleetSurcharge === "function" ? fleetSurcharge(values.vehicleRequirement) : computeVehicleSurcharge(values.vehicleRequirement));
  if (typeof applyHolidaySurcharge === "function" &&
      Number.isFinite(values.estimatedFare) && values.estimatedFare > 0) {
    applyHolidaySurcharge(surcharge,
      values.scheduledAt ? new Date(values.scheduledAt) : new Date());
  }
  const hasFare = Number.isFinite(values.estimatedFare) && values.estimatedFare > 0;
  const fareLine = hasFare
    ? `預估車資：約 ${values.estimatedFare + surcharge.total} 元`
    : values.destination
      ? "系統試算中，確認叫車後司機出發前提供金額"
      : "車資待提供下車地點後試算";
  const surchargeLines = hasFare && surcharge.total > 0
    ? [`基本車資：約 ${values.estimatedFare} 元`,
       ...formatSurchargeLines(values.vehicleRequirement, surcharge)]
    : [];
  // 日期時間一律列明（台灣時間）：預約單顯示預約日期時間含星期，
  // 即時單顯示立即出發與當下台灣日期時間，給客人確認。
  const scheduledLabel = values.scheduledAt
    ? formatTaipeiScheduleLabel(values.scheduledAt) : "";
  const timeLine = scheduledLabel
    ? `${values.isReservation === false ? "上車時間" : "預約時間"}:${scheduledLabel}`
    : values.rideTime
      ? `預約時間:${values.rideTime}`
      : `立即出發（${formatTaipeiScheduleLabel(new Date().toISOString())}）`;
  // NTR/SYD 預約確認附取消規則提醒（出發前20分鐘告知/逾時收200）；OTZ 無取消費不顯示。
  const cancelReminder = (values.isReservation || values.scheduledAt) &&
      typeof fleetReservationCancelReminder === "function" &&
      typeof currentFareSettings === "function"
    ? fleetReservationCancelReminder(currentFareSettings(null, values.fleet))
    : "";
  return [
    timeLine,
    `上車地點:${values.pickup || ""}`,
    `下車地點:${values.destination || "尚未提供"}`,
    ...surchargeLines,
    fareLine,
    values.rideDetails || "",
    cancelReminder
  ].filter(Boolean).join("\n");
}

function isPriceQuestion(text) {
  const input = String(text || "").trim();
  if (!input || input.length > 30) return false;
  return /(?:多少錢|幾多錢|幾錢|車資|費用|價格|價錢|收費|要多少|多少元|大概多少|約多少|多少$)/u.test(input);
}

// 直接報價：上下車都確認就必須給預估車資。已有驗證座標（含 Maps 連結
// 上車）時直接以座標算路線，不以名稱/長地址二次驗證（那正是連結上車
// 估價失敗、退回無數字文案的根源）。失敗自動重試一次；真的失敗才回
// estimateDiagnostics 供記錄，呼叫端才允許無數字文案。
async function estimateRideFare(parsed, settings) {
  if (!parsed?.pickup || !parsed?.destination) return null;
  settings = typeof currentFareSettings === "function"
    ? currentFareSettings(settings, parsed.fleet || (typeof currentFleet === "function" ? currentFleet : () => "otz")())
    : settings;
  const pickupLocation = parsed.verifiedLocations?.pickup?.location;
  const destinationLocation = parsed.verifiedLocations?.destination?.location;
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const route = pickupLocation && destinationLocation
        ? await getRouteBetweenLocations(
          pickupLocation, destinationLocation,
          process.env.GOOGLE_MAPS_API_KEY, settings,
          { originAddress: parsed.verifiedLocations.pickup.formattedAddress,
            destinationAddress: parsed.verifiedLocations.destination.formattedAddress })
        : await getRoute(
          parsed.pickup, parsed.destination,
          process.env.GOOGLE_MAPS_API_KEY, settings);
      const toll = Number(settings?.default_toll ?? process.env.DEFAULT_TOLL ?? 0);
      const fareAt = parsed.scheduledAt ? new Date(parsed.scheduledAt)
        : (parsed.rideTime && typeof parseReservationText === "function"
          ? (() => { const r = parseReservationText(parsed.rideTime);
              return r?.scheduledAt ? new Date(r.scheduledAt) : new Date(); })()
          : new Date());
      const fare = settings.donggang_night_fare_enabled !== false &&
          isDonggangTownTrip(parsed.pickup, parsed.destination, route) &&
          isDonggangNightFareTime(fareAt)
        ? calculateDonggangTownFare(settings)
        : calculateFare(route.distanceKm, route.durationMin, toll, settings);
      return {
        estimatedFare: fare.estimatedFare,
        distanceKm: Number(route.distanceKm.toFixed(2)),
        durationMin: Number(route.durationMin.toFixed(2))
      };
    } catch (error) {
      lastError = error;
      console.error(`Estimate ride fare failed (attempt ${attempt}):`, error?.message || error);
    }
  }
  return {
    estimateDiagnostics: {
      reason: "fare_estimate_failed",
      attempts: 2,
      used_coordinates: Boolean(pickupLocation && destinationLocation),
      error_code: lastError?.code || null,
      ...(lastError?.diagnostics || {})
    }
  };
}

async function replyPendingPriceQuestion(event, rideConfirmation) {
  const parsed = rideConfirmation.parsed || {};
  let estimatedFare = Number.isFinite(parsed.estimatedFare) ? parsed.estimatedFare : null;
  if (estimatedFare === null && parsed.destination) {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const estimate = await estimateRideFare(parsed, settings);
    if (estimate?.estimatedFare) {
      estimatedFare = estimate.estimatedFare;
      rideConfirmation.parsed = { ...parsed, ...estimate };
    } else if (estimate?.estimateDiagnostics) {
      rideConfirmation.parsed = { ...parsed, estimateDiagnostics: estimate.estimateDiagnostics };
    }
  }
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(parsed.vehicleRequirement) : computeVehicleSurcharge(parsed.vehicleRequirement));
  if (typeof applyHolidaySurcharge === "function") {
    applyHolidaySurcharge(surcharge,
      typeof rideDateForParsed === "function" ? rideDateForParsed(parsed) : new Date());
  }
  const fareText = estimatedFare !== null
    ? `這趟預估車資約 ${estimatedFare + surcharge.total} 元（依里程試算，實際以跳表為主）。` +
      (surcharge.total > 0
        ? `\n基本車資：約 ${estimatedFare} 元\n${formatSurchargeLines(parsed.vehicleRequirement, surcharge).join("\n")}`
        : "")
    : "系統試算中，確認叫車後司機出發前提供金額。";
  return reply(
    event.replyToken,
    `${fareText}\n` +
      `上車地點:${parsed.pickup || ""}\n` +
      `下車地點:${parsed.destination || "尚未提供"}\n` +
      "要叫車請輸入\"1\"，不要叫車請輸入\"2\"",
    estimatedFare === null && rideConfirmation.parsed.estimateDiagnostics
      ? { event, meta: { diagnostics: rideConfirmation.parsed.estimateDiagnostics } }
      : { event }
  );
}

// 車型/人數需求記憶：客人先問車型、再給路線時自動套用（5 分鐘效期）。
function rememberPendingVehicleRequirement(event, signal) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  const previous = pendingVehicleRequirements.get(key)?.requirement;
  pendingVehicleRequirements.set(key, {
    requirement: mergeVehicleRequirement(previous, signal),
    createdAt: Date.now()
  });
}

function getPendingVehicleRequirement(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  const pending = pendingVehicleRequirements.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingVehicleRequirements.delete(key);
    return null;
  }
  return pending.requirement;
}

// 依序取：parsed 已帶的需求、本則訊息車型訊號、先前記下的需求、人數欄位。
function resolveVehicleRequirement(event, parsed) {
  const fromText = parseVehicleRequirement(event?.message?.text || "");
  let requirement = mergeVehicleRequirement(
    getPendingVehicleRequirement(event), parsed?.vehicleRequirement || null);
  requirement = mergeVehicleRequirement(requirement, fromText);
  if (requirement.passengers === null && Number.isInteger(parsed?.passengers)) {
    requirement = { ...requirement, passengers: parsed.passengers };
  }
  return requirement;
}

function attachVehicleRequirement(event, parsed, incomingText) {
  const requirement = resolveVehicleRequirement(
    { ...event, message: { text: incomingText } }, parsed);
  return {
    ...parsed,
    vehicleRequirement: requirement,
    passengers: requirement.passengers ?? parsed.passengers,
    rideDetails: mergeRideDetailsWithVehicle(
      parsed.rideDetails, requirement, (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement)))
  };
}

function vehicleGuidanceText(signal) {
  const requirement = mergeVehicleRequirement(null, signal);
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
  const label = vehicleRequirementLabel(requirement);
  const lines = [];
  if (requirement.vehicleType === "seven_seater") {
    lines.push(`七人座加價 ${surcharge.items.find(item => item.key === "seven_seater")?.amount ?? 350} 元（已含大車，五人以上不另收）。`);
  } else if (requirement.vehicleType === "suv") {
    lines.push(`指定休旅車加價 ${surcharge.items.find(item => item.key === "suv")?.amount ?? 100} 元。`);
  }
  if (surcharge.items.some(item => item.key === "extra_passengers")) {
    lines.push(`五人以上加價 ${surcharge.items.find(item => item.key === "extra_passengers")?.amount ?? 100} 元（您是 ${requirement.passengers} 人）。`);
  }
  if (!lines.length) {
    const cfg = typeof currentFareSettings === "function" ? currentFareSettings() : {};
    lines.push(`車型加價：七人座 +${cfg.seven_seater_surcharge ?? 350} 元、指定休旅車 +${cfg.suv_surcharge ?? 100} 元、五人以上 +${cfg.extra_passengers_surcharge ?? 100} 元。`);
  }
  return `${lines.join("\n")}\n` +
    `已記下您的需求${label ? `（${label}）` : ""}，請提供上下車地點，例如「東港到左營高鐵」，我幫您試算含加價的總價。`;
}

// 待確認（回 1/2）狀態下變更車型/人數：更新 pending 需求並回更新後總價。
async function replyPendingVehicleChange(event, rideConfirmation, signal) {
  const parsed = rideConfirmation.parsed || {};
  const requirement = mergeVehicleRequirement(parsed.vehicleRequirement, signal);
  let estimatedFare = Number.isFinite(parsed.estimatedFare) ? parsed.estimatedFare : null;
  if (estimatedFare === null && parsed.destination) {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const estimate = await estimateRideFare(parsed, settings);
    if (estimate?.estimatedFare) estimatedFare = estimate.estimatedFare;
    else if (estimate?.estimateDiagnostics) parsed.estimateDiagnostics = estimate.estimateDiagnostics;
  }
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
  if (typeof applyHolidaySurcharge === "function") {
    applyHolidaySurcharge(surcharge,
      typeof rideDateForParsed === "function" ? rideDateForParsed(parsed) : new Date());
  }
  rideConfirmation.parsed = attachRideTime(event, {
    ...parsed,
    ...(estimatedFare !== null ? { estimatedFare } : {}),
    ...(parsed.estimateDiagnostics ? { estimateDiagnostics: parsed.estimateDiagnostics } : {}),
    vehicleRequirement: requirement,
    passengers: requirement.passengers ?? parsed.passengers,
    rideDetails: mergeRideDetailsWithVehicle(parsed.rideDetails, requirement, surcharge)
  }, event.message?.text || "");
  const label = vehicleRequirementLabel(requirement);
  const fareLines = estimatedFare !== null
    ? [`基本車資：約 ${estimatedFare} 元`,
       ...formatSurchargeLines(requirement, surcharge),
       `更新後預估總價：約 ${estimatedFare + surcharge.total} 元（實際以跳表為主）`]
    : [...formatSurchargeLines(requirement, surcharge),
       "系統試算中，確認叫車後司機出發前提供含加價的金額。"];
  return reply(
    event.replyToken,
    `${label ? `已記下車型需求：${label}。` : "已改回一般車型，不收車型加價。"}\n` +
      `${fareLines.join("\n")}\n` +
      `上車地點:${parsed.pickup || ""}\n` +
      `下車地點:${parsed.destination || "尚未提供"}\n` +
      "要叫車請輸入\"1\"，不要叫車請輸入\"2\"",
    estimatedFare === null && rideConfirmation.parsed.estimateDiagnostics
      ? { event, meta: { diagnostics: rideConfirmation.parsed.estimateDiagnostics } }
      : { event }
  );
}

// 預約時間檢查（台灣時間）：沒給時間或時間已過都要回覆請客人確認，不要沉默。
function checkReservationTime(reservation, now = new Date()) {
  if (!reservation?.scheduledAt) {
    return { error: "請問要預約什麼時間？例如「明天早上4:30」或「今天晚上8點」。" };
  }
  const deltaMs = Date.parse(reservation.scheduledAt) - now.getTime();
  if (!Number.isFinite(deltaMs) || deltaMs < -30 * 60 * 1000) {
    return { error: `您提供的時間「${formatTaipeiScheduleLabel(reservation.scheduledAt)}」已經過了，請確認後重新提供預約時間。` };
  }
  return {
    scheduledAt: reservation.scheduledAt,
    rideTime: formatTaipeiScheduleLabel(reservation.scheduledAt),
    isReservation: deltaMs > 30 * 60 * 1000
  };
}

// 預約時間記憶：客人先說時間、再給地點時自動帶入（30 分鐘效期）。
function rememberPendingRideTime(event, checked) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  pendingRideTimes.set(key, { ...checked, createdAt: Date.now() });
}

function getPendingRideTime(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  const pending = pendingRideTimes.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > 30 * 60 * 1000) {
    pendingRideTimes.delete(key);
    return null;
  }
  return pending;
}

function clearPendingRideTime(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingRideTimes.delete(key);
}

// 把本則訊息或先前記下的預約時間帶入 parsed；時間不合理時標 rideTimeError
// 由呼叫端回覆請客人確認（路線 pending 保留，不沉默、不建錯單）。
function attachRideTime(event, parsed, incomingText) {
  const reservation = parseReservationText(incomingText) ||
    (parsed?.rideTime ? parseReservationText(parsed.rideTime) : null);
  if (reservation?.scheduledAt) {
    const checked = checkReservationTime(reservation);
    if (checked.error) {
      return { ...parsed, rideTime: "", scheduledAt: null, rideTimeError: checked.error };
    }
    clearPendingRideTime(event);
    return { ...parsed, rideTime: checked.rideTime, scheduledAt: checked.scheduledAt,
      isReservation: checked.isReservation, rideTimeError: null };
  }
  const remembered = getPendingRideTime(event);
  if (remembered) {
    clearPendingRideTime(event);
    const checked = checkReservationTime(remembered);
    if (checked.error) {
      return { ...parsed, rideTime: "", scheduledAt: null, rideTimeError: checked.error };
    }
    return { ...parsed, rideTime: checked.rideTime, scheduledAt: checked.scheduledAt,
      isReservation: checked.isReservation, rideTimeError: null };
  }
  return { ...parsed, scheduledAt: parsed?.scheduledAt || null, rideTimeError: null };
}

// 待確認（回 1/2）狀態下給/改預約時間：更新 pending 並回完整確認摘要。
async function replyPendingReservationTime(event, rideConfirmation, reservation, vehicleSignal) {
  const parsed = rideConfirmation.parsed || {};
  const checked = checkReservationTime(reservation);
  if (checked.error) {
    return reply(event.replyToken,
      `⚠️ ${checked.error}\n` +
      `${formatCustomerRideSummary(parsed)}\n` +
      "要叫車請輸入\"1\"，不要叫車請輸入\"2\"");
  }
  let requirement = parsed.vehicleRequirement;
  if (vehicleSignal) requirement = mergeVehicleRequirement(requirement, vehicleSignal);
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
  // 改預約時間可能跨東港深夜150時段邊界，車資須依新時間重估。
  let reestimatedFare = parsed.estimatedFare;
  if (parsed.pickup && parsed.destination && typeof estimateRideFare === "function") {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)()
      .catch(() => null);
    const estimate = settings
      ? await estimateRideFare({ ...parsed, scheduledAt: checked.scheduledAt }, settings)
        .catch(() => null)
      : null;
    if (Number.isFinite(estimate?.estimatedFare)) reestimatedFare = estimate.estimatedFare;
  }
  rideConfirmation.parsed = {
    ...parsed,
    estimatedFare: reestimatedFare,
    rideTime: checked.rideTime,
    scheduledAt: checked.scheduledAt,
    isReservation: checked.isReservation,
    vehicleRequirement: requirement,
    passengers: requirement?.passengers ?? parsed.passengers,
    rideDetails: mergeRideDetailsWithVehicle(parsed.rideDetails, requirement, surcharge)
  };
  return reply(event.replyToken,
    `已記下預約時間：${checked.rideTime}。\n` +
    `${formatCustomerRideSummary(rideConfirmation.parsed)}\n` +
    "預約不保證有車，派車後通知。\n" +
    "確認請輸入\"1\"，取消請輸入\"2\"");
}

// 報價卡待確認時給預約時間：更新同一張單的時間欄位並重發報價卡。
async function replyQuoteReservationTime(event, reservation) {
  const checked = checkReservationTime(reservation);
  if (checked.error) return reply(event.replyToken, `⚠️ ${checked.error}`);
  const pending = getPendingQuoteOrder(event);
  let order = null;
  try {
    order = pending ? await getOrder(pending.orderId) : null;
  } catch (error) {
    console.error("Quote order lookup failed:", error?.message || error);
    return reply(event.replyToken, "目前無法確認訂單狀態，請稍後再試。");
  }
  if (!pending || !order || order.status !== "awaiting_customer") {
    clearPendingQuoteOrder(event);
    rememberPendingRideTime(event, checked);
    rememberFareQuoteIntent(event);
    return reply(event.replyToken,
      `已記下預約時間：${checked.rideTime}。\n請傳上下車地點，我試算。`);
  }
  const requirement = pending.requirement;
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
  // 改時間可能跨假日邊界：假日+50 依新搭車日重判。
  if (typeof applyHolidaySurcharge === "function") {
    applyHolidaySurcharge(surcharge,
      checked.scheduledAt ? new Date(checked.scheduledAt) : new Date());
  }
  const syncedDetails = [
    String(order.ride_details || "").split("\n")
      .filter(line => line.trim() !== "假日+50").join("\n").trim(),
    typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge)
      ? "假日+50" : null
  ].filter(Boolean).join("\n") || null;
  // 改預約時間可能跨東港深夜150時段邊界，報價卡金額須依新時間重估，
  // 否則客人確認的是舊時段價格。
  if (order.pickup && order.destination && typeof estimateRideFare === "function") {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)()
      .catch(() => null);
    const estimate = settings
      ? await estimateRideFare(
          { pickup: order.pickup, destination: order.destination,
            scheduledAt: checked.scheduledAt }, settings).catch(() => null)
      : null;
    if (Number.isFinite(estimate?.estimatedFare)) {
      pending.baseEstimatedFare = estimate.estimatedFare;
    }
  }
  // 條件更新：重估期間訂單若已被確認/取消，不可改已派單的時間/車資，
  // 也不可重發報價卡讓客人對已處理訂單按確認。
  let updatedOrder;
  try {
    updatedOrder = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(order.id, "awaiting_customer", {
          ride_time: checked.rideTime,
          is_reservation: checked.isReservation,
          scheduled_at: checked.scheduledAt,
          estimated_fare: pending.baseEstimatedFare + surcharge.total,
          ride_details: syncedDetails
        })
      : await updateOrder(order.id, {
          ride_time: checked.rideTime,
          is_reservation: checked.isReservation,
          scheduled_at: checked.scheduledAt,
          estimated_fare: pending.baseEstimatedFare + surcharge.total,
          ride_details: syncedDetails
        });
  } catch (error) {
    console.error("Quote reservation time update failed:", error?.message || error);
    return reply(event.replyToken, "目前無法更新預約時間，請稍後再試。");
  }
  if (!updatedOrder) {
    clearPendingQuoteOrder(event);
    return reply(event.replyToken, "這筆訂單已處理。");
  }
  pending.createdAt = Date.now();
  return replyMessages(event.replyToken, [
    { type: "text", text:
      `已記下預約時間：${checked.rideTime}。\n` +
      "預約不保證有車，派車後通知。\n" +
      "確認沒問題請按下方「確認叫車」。" },
    quoteFlex({
      ...updatedOrder,
      vehicle_label: vehicleRequirementLabel(requirement) || null,
      vehicle_surcharge: surcharge.total -
        (typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0),
      holiday_surcharge: typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0
    }, typeof cachedSettings !== "undefined" ? cachedSettings : null)
  ], { event, orderId: order.id });
}

// 報價卡待確認訂單追蹤：客人按確認前問車型時更新同一張單，不重複建單/疊加。
function rememberPendingQuoteOrder(event, pending) {
  const key = getRideConfirmationKey(event);
  if (!key) return;
  pendingQuoteOrders.set(key, pending);
}

function getPendingQuoteOrder(event) {
  const key = getRideConfirmationKey(event);
  if (!key) return null;
  const pending = pendingQuoteOrders.get(key);
  if (!pending) return null;
  if (Date.now() - pending.createdAt > RIDE_CONFIRMATION_TTL_MS) {
    pendingQuoteOrders.delete(key);
    return null;
  }
  return pending;
}

function clearPendingQuoteOrder(event) {
  const key = getRideConfirmationKey(event);
  if (key) pendingQuoteOrders.delete(key);
}

async function replyQuoteVehicleChange(event, signal) {
  const pending = getPendingQuoteOrder(event);
  let order = null;
  try {
    order = pending ? await getOrder(pending.orderId) : null;
  } catch (error) {
    console.error("Quote order lookup failed:", error?.message || error);
    return reply(event.replyToken, "目前無法確認訂單狀態，請稍後再試。");
  }
  if (!pending || !order || order.status !== "awaiting_customer") {
    clearPendingQuoteOrder(event);
    rememberPendingVehicleRequirement(event, signal);
    rememberFareQuoteIntent(event);
    return reply(event.replyToken, vehicleGuidanceText(signal));
  }
  const requirement = mergeVehicleRequirement(pending.requirement, signal);
  const surcharge = (typeof fleetSurcharge === "function" ? fleetSurcharge(requirement) : computeVehicleSurcharge(requirement));
  if (typeof applyHolidaySurcharge === "function") {
    applyHolidaySurcharge(surcharge,
      order.scheduled_at ? new Date(order.scheduled_at) : new Date());
  }
  const totalEstimatedFare = pending.baseEstimatedFare + surcharge.total;
  let updatedOrder;
  try {
    updatedOrder = typeof updateOrderIfStatus === "function"
      ? await updateOrderIfStatus(order.id, "awaiting_customer", {
          estimated_fare: totalEstimatedFare,
          passengers: requirement.passengers ?? order.passengers,
          ride_details: mergeRideDetailsWithVehicle(order.ride_details, requirement, surcharge)
        })
      : await updateOrder(order.id, {
          estimated_fare: totalEstimatedFare,
          passengers: requirement.passengers ?? order.passengers,
          ride_details: mergeRideDetailsWithVehicle(order.ride_details, requirement, surcharge)
        });
  } catch (error) {
    console.error("Quote vehicle change update failed:", error?.message || error);
    return reply(event.replyToken, "目前無法更新車型需求，請稍後再試。");
  }
  if (!updatedOrder) {
    clearPendingQuoteOrder(event);
    return reply(event.replyToken, "這筆訂單已處理。");
  }
  pending.requirement = requirement;
  pending.createdAt = Date.now();
  const label = vehicleRequirementLabel(requirement);
  const text = `${label ? `已記下車型需求：${label}。` : "已改回一般車型，不收車型加價。"}\n` +
    `基本車資：約 ${pending.baseEstimatedFare} 元\n` +
    (surcharge.total > 0 ? `${formatSurchargeLines(requirement, surcharge).join("\n")}\n` : "") +
    `更新後預估總價：約 ${totalEstimatedFare} 元（實際以跳表為主）\n` +
    "確認沒問題請按下方「確認叫車」。";
  return replyMessages(event.replyToken, [
    { type: "text", text },
    quoteFlex({
      ...updatedOrder,
      vehicle_label: label || null,
      vehicle_surcharge: surcharge.total -
        (typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0),
      holiday_surcharge: typeof hasHolidaySurcharge === "function" && hasHolidaySurcharge(surcharge) ? 50 : 0
    }, typeof cachedSettings !== "undefined" ? cachedSettings : null)
  ], { event, orderId: order.id });
}

function formatRideRequestTemplate(values) {
  const cfg = values.fareSettings || {};
  const field = value => typeof sanitizeDispatchField === "function"
    ? sanitizeDispatchField(value) : String(value ?? "");
  return [
    values.rateLine || `${cfg.base_fare ?? 60}/${cfg.per_km ?? 20}/${cfg.per_minute ?? 2}`,
    `上車:${field(values.pickup)}`,
    `下車:${field(values.destination)}`,
    typeof compactDispatchDetails === "function"
      ? compactDispatchDetails(values.rideDetails, values.passengers)
      : (typeof sanitizeRideDetailsForDispatch === "function"
        ? sanitizeRideDetailsForDispatch(values.rideDetails) : (values.rideDetails || ""))
  ].filter(Boolean).join("\n");
}

function getLineSourceKey(event) {
  if (!event?.source?.type) return "";
  const base = event.source.type === "group" ? `group:${event.source.groupId || ""}`
    : event.source.type === "room" ? `room:${event.source.roomId || ""}`
    : `user:${event.source.userId || ""}`;
  // 同一人加三個車隊狀態互不干擾（pending/真人接手/問價意圖皆以此 key 區分）。
  return typeof fleetScopedKey === "function"
    ? fleetScopedKey((typeof currentFleet === "function" ? currentFleet : () => "otz")(event), base) : base;
}

function isManualChatMessageEvent(event) {
  if (event?.type !== "message") return false;
  if (event.replyToken) return false;
  return ["text", "sticker"].includes(event.message?.type);
}

// v5.11.2 緊急修復：靜音名單改存 {key, until} 到期時間。
// 舊版只存 key 字串、靠記憶體 timer 3 分鐘後解除；重新部署 timer
// 消失後客人被永久靜音（2026-12-22 三車隊私訊全滅第二根因）。
// 無 until 的舊格式一律視為已過期忽略，部署即恢復。
function parseMutedLineSources(value, nowMs = Date.now()) {
  const map = new Map();
  const entries = Array.isArray(value) ? value
    : (value && typeof value === "object"
      ? Object.entries(value).map(([key, v]) => ({ key, until: v?.until || v }))
      : []);
  // v5.11.69 根因修復：v5.11.68 只把「新」靜音改 5 分鐘，部署前
  // 已寫進 settings 的舊到期時間仍是觸發+60 分鐘（2026-12-30
  // 07:00 轉真人、07:11 部署 5 分鐘版，舊到期約 08:00，客人
  // 07:14/07:24/07:33 傳訊全被擋）。新版靜音到期永遠在寫入後
  // 5 分鐘內，故剩餘 >5 分鐘（+30 秒容差）必為舊版 60 分鐘
  // 到期：回推起始＝until-60 分鐘，改套起始+5 分鐘＝until-55
  // 分鐘，已過就直接恢復；剛觸發未滿 5 分鐘的只縮短剩餘。
  // setLineSourceMuted 寫回時會把換算後到期持久化。
  const resumeMs = typeof HUMAN_HANDOFF_AUTO_RESUME_MS === "number"
    ? HUMAN_HANDOFF_AUTO_RESUME_MS : 5 * 60 * 1000;
  const legacyMs = 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const key = String(entry.key || "").trim();
    let untilMs = Date.parse(entry.until || "");
    if (Number.isFinite(untilMs) && untilMs - nowMs > resumeMs + 30 * 1000) {
      untilMs -= legacyMs - resumeMs;
    }
    if (key && Number.isFinite(untilMs) && untilMs > nowMs) map.set(key, untilMs);
  }
  return map;
}
async function getMutedLineSources() {
  const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
  return new Set(parseMutedLineSources(settings[LINE_MUTED_SOURCES_SETTING]).keys());
}

async function isLineSourceMuted(sourceKey) {
  if (!sourceKey) return false;
  const mutedSources = await getMutedLineSources();
  return mutedSources.has(sourceKey);
}

async function startHumanHandoff(sourceKey, reason) {
  if (!sourceKey) return;
  if (typeof recentHumanHandoffAt !== "undefined") {
    recentHumanHandoffAt.set(sourceKey, Date.now());
  }
  if (typeof humanHandoffReasons !== "undefined") humanHandoffReasons.set(sourceKey, String(reason || ""));
  // 到期 = 現在+5 分鐘（v5.11.69），但同一靜音期總長不超過
  // 2 小時上限（重複觸發 standby/再次轉真人不重置上限錨點）。
  const nowMs = Date.now();
  const maxSilenceMs = typeof HUMAN_HANDOFF_MAX_SILENCE_MS === "number"
    ? HUMAN_HANDOFF_MAX_SILENCE_MS : HUMAN_HANDOFF_AUTO_RESUME_MS * 2;
  let startedAtMs = nowMs;
  if (typeof humanHandoffStartedAt !== "undefined") {
    const existing = humanHandoffStartedAt.get(sourceKey);
    startedAtMs = Number.isFinite(existing) && nowMs - existing < maxSilenceMs
      ? existing : nowMs;
    humanHandoffStartedAt.set(sourceKey, startedAtMs);
  }
  const expiryMs = Math.min(
    nowMs + HUMAN_HANDOFF_AUTO_RESUME_MS, startedAtMs + maxSilenceMs);
  if (typeof humanHandoffExpiryAt !== "undefined") {
    humanHandoffExpiryAt.set(sourceKey, expiryMs);
  }
  await setLineSourceMuted(sourceKey, true, expiryMs);
  humanHandoffUnanswered.set(sourceKey, { count: 0, reminded: false });

  if (humanHandoffTimers.has(sourceKey)) {
    clearTimeout(humanHandoffTimers.get(sourceKey));
  }

  // 到期只解除靜音並記 log，絕不主動發訊息給客人（不插話）；
  // 客人下一則訊息才由機器人正常回覆。
  const timer = setTimeout(async () => {
    try {
      await setLineSourceMuted(sourceKey, false);
      console.log(`Human handoff auto-resumed: ${sourceKey}`);
    } catch (error) {
      console.error(`Human handoff auto-resume failed for ${sourceKey}:`, error);
    } finally {
      humanHandoffTimers.delete(sourceKey);
      humanHandoffUnanswered.delete(sourceKey);
      if (typeof humanHandoffReasons !== "undefined") humanHandoffReasons.delete(sourceKey);
      if (typeof humanHandoffStartedAt !== "undefined") humanHandoffStartedAt.delete(sourceKey);
      if (typeof humanHandoffExpiryAt !== "undefined") humanHandoffExpiryAt.delete(sourceKey);
    }
  }, Math.max(0, expiryMs - Date.now()));
  if (typeof timer.unref === "function") timer.unref();

  humanHandoffTimers.set(sourceKey, timer);
  console.log(`Human handoff muted ${sourceKey}: ${reason}`);
}

// v5.11.45 滑動延長：靜音期間客人繼續傳訊（對話還在進行，
// 真人可能還在手動聊天）時延長到期，避免聊到一半靜音到期
// 機器人插話。總長上限 2 小時；重啟後錨點遺失的殘留靜音
// 不延長（settings 到期時間把關，最多擋到原到期）。
async function refreshHumanHandoffSilence(sourceKey) {
  if (!sourceKey) return false;
  if (typeof humanHandoffStartedAt === "undefined") return false;
  const startedAtMs = humanHandoffStartedAt.get(sourceKey);
  if (!Number.isFinite(startedAtMs)) return false;
  const nowMs = Date.now();
  const maxSilenceMs = typeof HUMAN_HANDOFF_MAX_SILENCE_MS === "number"
    ? HUMAN_HANDOFF_MAX_SILENCE_MS : HUMAN_HANDOFF_AUTO_RESUME_MS * 2;
  const expiryMs = Math.min(
    nowMs + HUMAN_HANDOFF_AUTO_RESUME_MS, startedAtMs + maxSilenceMs);
  if (expiryMs <= nowMs) return false;
  // 節流：延長不足 5 分鐘不寫 settings、不重置 timer；但已知
  // 到期已迫近（5 分鐘內）時不節流，避免對話中靜音先到期。
  const knownExpiryMs = typeof humanHandoffExpiryAt !== "undefined"
    ? humanHandoffExpiryAt.get(sourceKey) : null;
  if (Number.isFinite(knownExpiryMs) &&
      knownExpiryMs > nowMs + 5 * 60 * 1000 &&
      expiryMs - knownExpiryMs < 5 * 60 * 1000) {
    return false;
  }
  if (typeof humanHandoffExpiryAt !== "undefined") {
    humanHandoffExpiryAt.set(sourceKey, expiryMs);
  }
  await setLineSourceMuted(sourceKey, true, expiryMs);
  if (humanHandoffTimers.has(sourceKey)) {
    clearTimeout(humanHandoffTimers.get(sourceKey));
  }
  const timer = setTimeout(async () => {
    try {
      await setLineSourceMuted(sourceKey, false);
      console.log(`Human handoff auto-resumed: ${sourceKey}`);
    } catch (error) {
      console.error(`Human handoff auto-resume failed for ${sourceKey}:`, error);
    } finally {
      humanHandoffTimers.delete(sourceKey);
      humanHandoffUnanswered.delete(sourceKey);
      if (typeof humanHandoffReasons !== "undefined") humanHandoffReasons.delete(sourceKey);
      if (typeof humanHandoffStartedAt !== "undefined") humanHandoffStartedAt.delete(sourceKey);
      if (typeof humanHandoffExpiryAt !== "undefined") humanHandoffExpiryAt.delete(sourceKey);
    }
  }, Math.max(0, expiryMs - Date.now()));
  if (typeof timer.unref === "function") timer.unref();
  humanHandoffTimers.set(sourceKey, timer);
  console.log(`Human handoff silence refreshed ${sourceKey} until ${new Date(expiryMs).toISOString()}`);
  return true;
}

async function stopHumanHandoff(sourceKey) {
  if (!sourceKey) return;
  if (humanHandoffTimers.has(sourceKey)) {
    clearTimeout(humanHandoffTimers.get(sourceKey));
    humanHandoffTimers.delete(sourceKey);
  }
  humanHandoffUnanswered.delete(sourceKey);
  if (typeof humanHandoffReasons !== "undefined") humanHandoffReasons.delete(sourceKey);
  if (typeof humanHandoffStartedAt !== "undefined") humanHandoffStartedAt.delete(sourceKey);
  if (typeof humanHandoffExpiryAt !== "undefined") humanHandoffExpiryAt.delete(sourceKey);
  // 明確恢復/叫車解除：近期轉真人追蹤一併清除，不再自動重新靜音。
  if (typeof recentHumanHandoffAt !== "undefined") recentHumanHandoffAt.delete(sourceKey);
  await setLineSourceMuted(sourceKey, false);
}

async function setLineSourceMuted(sourceKey, muted, untilMs) {
  if (!sourceKey) return;
  const task = async () => {
    const settings = await (typeof loadSettings === "function" ? loadSettings : listSettings)();
    const mutedMap = parseMutedLineSources(settings[LINE_MUTED_SOURCES_SETTING]);
    if (muted) {
      mutedMap.set(sourceKey, Number.isFinite(untilMs)
        ? untilMs : Date.now() + HUMAN_HANDOFF_AUTO_RESUME_MS);
    } else {
      mutedMap.delete(sourceKey);
    }
    await updateSetting(LINE_MUTED_SOURCES_SETTING,
      [...mutedMap.entries()].map(([key, untilMs]) =>
        ({ key, until: new Date(untilMs).toISOString() })));
  };
  // 讀-改-寫序列化：兩位客人同時轉真人/恢復不可互相覆寫靜音名單。
  return typeof withSettingsWriteLock === "function"
    ? withSettingsWriteLock(task) : task();
}

function normalizeLineText(value) {
  return String(value ?? "")
    .replace(/\\+r\\+n/g, "\n")
    .replace(/\\+n/g, "\n");
}

function sendClaimError(res, error) {
  const message = String(error?.message || "");
  if (message.includes("DRIVER_HAS_ACTIVE_ORDER")) {
    res.status(409).json({ error: "同一時間只能進行一張一般訂單；請先完成目前訂單" });
    return true;
  }
  if (message.includes("DRIVER_HAS_IMMINENT_RESERVATION")) {
    res.status(409).json({ error: "已有預約單即將開始，上車時間前 30 分鐘禁止再接單" });
    return true;
  }
  if (message.includes("ORDER_NOT_PENDING")) {
    res.status(409).json({ error: "訂單已被其他司機接走" });
    return true;
  }
  if (message.includes("DRIVER_NOT_AVAILABLE")) {
    res.status(409).json({ error: "司機目前無法接單" });
    return true;
  }
  return false;
}

function adminAuth(req, res, next) {
  // 後台 token 失敗限流：同 IP 10 分鐘 60 次失敗後 429（防 token 爆破；
  // 正常 refresh 一次 6 個請求，額度足夠誤填重試）。
  const rateKey = typeof clientIpKey === "function"
    ? clientIpKey(req, "admin-auth") : null;
  if (rateKey && typeof authRateLimited === "function" &&
      authRateLimited(rateKey, 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: "嘗試次數過多，請稍後再試" });
  }
  if (!isAdminToken(req.get("x-admin-token"))) {
    if (rateKey && typeof recordAuthFailure === "function") {
      recordAuthFailure(rateKey);
    }
    return res.status(401).json({ error: "未授權" });
  }
  next();
}

function isAdminToken(token) {
  const value = String(token || "");
  const configured = String(process.env.ADMIN_TOKEN || "");
  if (!value || !configured) return false;
  const valueBuffer = Buffer.from(value);
  const configuredBuffer = Buffer.from(configured);
  return valueBuffer.length === configuredBuffer.length &&
    crypto.timingSafeEqual(valueBuffer, configuredBuffer);
}

async function driverJwtAuth(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";

  if (!token) {
    return res.status(401).json({ error: "請重新登入" });
  }

  try {
    req.driver = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
  } catch {
    return res.status(401).json({ error: "登入已過期，請重新登入" });
  }
  // A3：查 DB is_active，停用即失效（舊 JWT 不能繼續用）。
  try {
    const driver = await getDriverById(req.driver.driverId);
    if (!driver?.is_active) {
      return res.status(401).json({ error: "司機帳號已停用，請聯絡管理員" });
    }
    // 月費鎖定：已登入者下次驗證即踢出（403 MONTHLY_FEE_UNPAID，
    // App 顯示月費未開通聯絡車隊並清除登入狀態）。
    if (typeof monthlyFeeForDriver === "function") {
      const monthlyFee = await monthlyFeeForDriver(driver.id);
      if (monthlyFee.locked) {
        return monthlyFeeLockedResponse(res, monthlyFee);
      }
      req.monthlyFee = monthlyFee;
    }
    req.driverRecord = driver;
    next();
  } catch {
    return res.status(401).json({ error: "請重新登入" });
  }
}

// v5.6.9：已完成/已取消超過三天自動刪除——啟動時跑一次，之後每日定時。
async function runOrderCleanup() {
  try {
    const result = await cleanupExpiredOrders();
    // v5.7.0：路線軌跡保存 3 天逾期刪除＋訂單附加狀態清理。
    const trackCutoff = new Date(Date.now() - TRACK_RETENTION_MS)
      .toISOString();
    result.deleted_tracks = await deleteExpiredAuditRecords(
      "order.track", trackCutoff).catch(error => {
        console.error("Track cleanup failed:", error?.message || error);
        return 0;
      });
    result.pruned_extras = await withV570State(async state => {
      const { state: kept, pruned } = pruneOrderExtras(state.extras);
      state.extras = kept;
      return pruned;
    }).catch(() => 0);
    if (result.deleted_orders > 0 || result.deleted_tracks > 0) {
      await createAuditLog({
        actor_type: "system",
        action: "order.auto_cleanup",
        entity_type: "order",
        entity_id: "expired",
        details: result
      }).catch(() => {});
    }
    return result;
  } catch (error) {
    console.error("Order auto cleanup failed:", error?.message || error);
    return null;
  }
}
runOrderCleanup();
setInterval(runOrderCleanup, 24 * 60 * 60 * 1000).unref?.();

app.listen(port, "0.0.0.0", () => {
  console.log(`OTZ/NTR/SYD V5.7.7 listening on ${port}`);
});
