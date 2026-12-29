// 後台客人辨識（v5.6.5）：LINE 顯示名稱解析/快取、列表排序/搜尋、
// LINE user id 遮罩。customers 表無 display_name 欄位（只有後台手動
// 編輯的 name），顯示名稱快取存 settings.customer_display_names
// （key 為 "fleet:原始userId"）+ 程序記憶體，避免每次載入列表全打
// LINE profile API。若日後 customers 加 display_name 欄位，
// buildAdminCustomers 會優先用該欄位、不打 API。
import { normalizeFleet, fleetBrand, fleetCode, orderFleet } from "./fleets.js";

export const CUSTOMER_DISPLAY_NAMES_SETTING = "customer_display_names";

const FLEET_PREFIX = /^(otz|ntr|syd)[:：](.+)$/iu;

// customers.line_user_id：OTZ 為原始 ID，NTR/SYD 帶 "ntr:"/"syd:" 前綴。
export function parseStoredCustomerLineId(stored) {
  const text = String(stored || "").trim();
  const match = text.match(FLEET_PREFIX);
  if (match) return { fleet: match[1].toLowerCase(), userId: match[2].trim() };
  return { fleet: "otz", userId: text };
}

export function stripFleetPrefix(userId) {
  return String(userId || "").trim().replace(/^(?:otz|ntr|syd)[:：]/iu, "");
}

export function customerIdentityKey(fleet, userId) {
  const id = stripFleetPrefix(userId);
  return id ? `${normalizeFleet(fleet)}:${id}` : null;
}

// 個資最小化：後台只顯示末 4 碼（例 …a1b2），完整 ID 不出後端。
export function maskLineUserId(userId) {
  const id = stripFleetPrefix(userId);
  return id ? `…${id.slice(-4)}` : null;
}

function entryTimeMs(entry) {
  const raw = entry?.fetched_at ?? entry?.failed_at ?? null;
  const ms = typeof raw === "number" ? raw : Date.parse(raw || "");
  return Number.isFinite(ms) ? ms : null;
}

function normalizeCacheEntry(value) {
  if (typeof value === "string") {
    const name = value.trim();
    return name ? { display_name: name, fetched_at: null } : null;
  }
  if (!value || typeof value !== "object") return null;
  const name = String(value.display_name || "").trim();
  if (name) return { display_name: name, fetched_at: value.fetched_at ?? null };
  if (value.failed_at) return { display_name: null, failed_at: value.failed_at };
  return null;
}

// 合併顯示名稱快取並修剪至上限（依抓取/失敗時間新到舊保留），
// 避免 settings 無限膨脹。
export function mergeDisplayNameCache(existing, updates, cap = 1000) {
  const merged = {};
  for (const source of [existing, updates]) {
    if (!source || typeof source !== "object") continue;
    for (const [key, value] of Object.entries(source)) {
      const entry = normalizeCacheEntry(value);
      if (entry) merged[key] = entry;
    }
  }
  const entries = Object.entries(merged)
    .sort((a, b) => (entryTimeMs(b[1]) ?? 0) - (entryTimeMs(a[1]) ?? 0));
  return Object.fromEntries(entries.slice(0, Math.max(cap, 0)));
}

// LINE profile 解析器：快取優先（記憶體 ← settings 種子），未快取者
// 以並發上限 + 單筆逾時 + 整體 deadline 前景抓取；超過單次上限或
// deadline 未抓完者回 pending 並背景補抓，下次載入即命中快取。
// 抓取失敗（含無 token、非好友 404、逾時）回 failed 並負快取，
// 絕不擋列表。onCacheUpdate(updates) 由呼叫端負責持久化到 settings。
export function createLineProfileResolver(options = {}) {
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const getAccessToken = options.getAccessToken || (() => null);
  const timeoutMs = options.timeoutMs ?? 2000;
  const concurrency = Math.max(1, options.concurrency ?? 5);
  const maxFetchesPerCall = Math.max(0, options.maxFetchesPerCall ?? 50);
  const deadlineMs = options.deadlineMs ?? 3000;
  const ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
  const failureTtlMs = options.failureTtlMs ?? 10 * 60 * 1000;
  const now = options.now || (() => Date.now());
  const onCacheUpdate = options.onCacheUpdate || null;
  const logger = options.logger || console;

  const memory = new Map(); // key -> normalized entry
  const inflight = new Map(); // key -> Promise<entry>
  let backgroundChain = Promise.resolve();

  function seed(settingsCache) {
    if (!settingsCache || typeof settingsCache !== "object") return;
    for (const [key, value] of Object.entries(settingsCache)) {
      const entry = normalizeCacheEntry(value);
      if (!entry) continue;
      const current = memory.get(key);
      if (!current || (entryTimeMs(entry) ?? 0) >= (entryTimeMs(current) ?? 0)) {
        memory.set(key, entry);
      }
    }
  }

  function freshEntry(key) {
    const entry = memory.get(key);
    if (!entry) return null;
    const at = entryTimeMs(entry);
    if (at === null) return entry; // 無時間戳的種子視為有效快取
    const age = now() - at;
    if (entry.display_name) return age < ttlMs ? entry : null;
    return age < failureTtlMs ? entry : null;
  }

  function notifyCacheUpdate(updates) {
    if (!onCacheUpdate || !Object.keys(updates).length) return;
    try {
      const result = onCacheUpdate(updates);
      if (result?.catch) {
        result.catch(error => logger.error?.(
          "customer display name cache persist failed:", error?.message || error));
      }
    } catch (error) {
      logger.error?.("customer display name cache persist failed:",
        error?.message || error);
    }
  }

  async function fetchProfile(entry) {
    const token = getAccessToken(entry.fleet);
    if (!token || !entry.userId) {
      return { display_name: null, failed_at: new Date(now()).toISOString() };
    }
    let timer;
    try {
      const response = await Promise.race([
        fetchImpl(
          `https://api.line.me/v2/bot/profile/${encodeURIComponent(entry.userId)}`,
          { headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(timeoutMs) }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("LINE profile timeout")),
            timeoutMs);
        })
      ]);
      if (!response?.ok) throw new Error(`LINE profile HTTP ${response?.status}`);
      const data = await response.json();
      const name = String(data?.displayName || "").trim();
      if (!name) throw new Error("LINE profile missing displayName");
      return { display_name: name, fetched_at: new Date(now()).toISOString() };
    } catch {
      return { display_name: null, failed_at: new Date(now()).toISOString() };
    } finally {
      clearTimeout(timer);
    }
  }

  function fetchAndCache(entry) {
    const existing = inflight.get(entry.key);
    if (existing) return existing;
    const task = fetchProfile(entry).then(result => {
      memory.set(entry.key, result);
      return result;
    }).finally(() => inflight.delete(entry.key));
    inflight.set(entry.key, task);
    return task;
  }

  async function runPool(queue, onDone) {
    let index = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, queue.length) },
      async () => {
        while (index < queue.length) {
          const entry = queue[index++];
          const result = await fetchAndCache(entry);
          onDone(entry, result);
        }
      });
    await Promise.all(workers);
  }

  function scheduleBackground(queue) {
    if (!queue.length) return;
    backgroundChain = backgroundChain.catch(() => {}).then(async () => {
      const updates = {};
      // 背景補抓前再檢查快取，避免與前景/其他請求重複打 API。
      const pending = queue.filter(entry => !freshEntry(entry.key));
      await runPool(pending, (entry, result) => { updates[entry.key] = result; });
      notifyCacheUpdate(updates);
    });
  }

  // entries: [{ key, fleet, userId, cachedDisplayName? }]
  // 回傳 Map key -> { display_name, status: "ok"|"failed"|"pending" }
  async function resolveMany(entries, { settingsCache } = {}) {
    seed(settingsCache);
    const results = new Map();
    const queue = [];
    const seen = new Set();
    for (const entry of entries || []) {
      if (!entry?.key || seen.has(entry.key)) continue;
      seen.add(entry.key);
      const storedName = String(entry.cachedDisplayName || "").trim();
      if (storedName) {
        results.set(entry.key, { display_name: storedName, status: "ok" });
        continue;
      }
      if (!entry.userId) {
        results.set(entry.key, { display_name: null, status: "failed" });
        continue;
      }
      const cached = freshEntry(entry.key);
      if (cached) {
        results.set(entry.key, cached.display_name
          ? { display_name: cached.display_name, status: "ok" }
          : { display_name: null, status: "failed" });
        continue;
      }
      queue.push(entry);
    }

    const foreground = queue.slice(0, maxFetchesPerCall);
    const deferred = queue.slice(maxFetchesPerCall);
    if (foreground.length) {
      const updates = {};
      const pool = runPool(foreground, (entry, result) => {
        updates[entry.key] = result;
        results.set(entry.key, result.display_name
          ? { display_name: result.display_name, status: "ok" }
          : { display_name: null, status: "failed" });
      });
      let timer;
      await Promise.race([
        pool,
        new Promise(resolve => { timer = setTimeout(resolve, deadlineMs); })
      ]).finally(() => clearTimeout(timer));
      notifyCacheUpdate(updates);
      // deadline 後仍未完成的抓取繼續在背景跑完並寫快取，
      // 本次列表先回 pending，不被 LINE API 慢拖住。
      const unfinished = foreground.filter(entry => !results.has(entry.key));
      if (unfinished.length) {
        backgroundChain = backgroundChain.catch(() => {}).then(async () => {
          await pool.catch(() => {});
          const late = {};
          for (const entry of unfinished) {
            const cached = memory.get(entry.key);
            if (cached) late[entry.key] = cached;
          }
          notifyCacheUpdate(late);
        });
      }
    }
    for (const entry of queue) {
      if (!results.has(entry.key)) {
        results.set(entry.key, { display_name: null, status: "pending" });
      }
    }
    scheduleBackground(deferred);
    return results;
  }

  async function whenIdle() {
    await backgroundChain.catch(() => {});
    await Promise.allSettled([...inflight.values()]);
    await backgroundChain.catch(() => {});
  }

  return {
    resolveMany,
    whenIdle,
    cacheSnapshot: () => Object.fromEntries(memory)
  };
}

// 每位客人最近一筆訂單：orders.customer_line_id 為原始 ID（舊單可能
// 帶車隊前綴），車隊以 fleet 欄位/ride_details 標記判定（orderFleet），
// 前綴存在時以其為準。只回編號與上下車地點，不回完整 LINE id。
export function latestOrderByCustomer(orders) {
  const latest = new Map();
  for (const order of orders || []) {
    const parsed = parseStoredCustomerLineId(order?.customer_line_id);
    if (!parsed.userId) continue;
    const hasPrefix = FLEET_PREFIX.test(String(order.customer_line_id).trim());
    const fleet = hasPrefix ? parsed.fleet : orderFleet(order);
    const key = customerIdentityKey(fleet, parsed.userId);
    const createdMs = Date.parse(order.created_at || "");
    const current = latest.get(key);
    const currentMs = current ? Date.parse(current.created_at || "") : NaN;
    const newer = !current ||
      (Number.isFinite(createdMs) ? createdMs : 0) >
        (Number.isFinite(currentMs) ? currentMs : 0) ||
      (createdMs === currentMs && Number(order.id) > Number(current.id));
    if (newer) {
      latest.set(key, {
        id: order.id,
        order_no: `${fleetCode(fleet)}-${String(order.id).padStart(6, "0")}`,
        pickup: order.pickup || null,
        destination: order.destination || null,
        status: order.status || null,
        created_at: order.created_at || null
      });
    }
  }
  return latest;
}

function timeMs(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

// 依最近訊息時間排序（最新在上）；無訊息者排後，依更新/建立時間。
export function sortAdminCustomers(customers) {
  return [...(customers || [])].sort((a, b) => {
    const aMsg = timeMs(a.recent_message?.created_at);
    const bMsg = timeMs(b.recent_message?.created_at);
    if (aMsg !== null || bMsg !== null) {
      if (aMsg === null) return 1;
      if (bMsg === null) return -1;
      if (aMsg !== bMsg) return bMsg - aMsg;
    } else {
      const aAt = timeMs(a.updated_at) ?? timeMs(a.created_at) ?? 0;
      const bAt = timeMs(b.updated_at) ?? timeMs(b.created_at) ?? 0;
      if (aAt !== bAt) return bAt - aAt;
    }
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
}

// 後台搜尋：顯示名稱/備註姓名/最近訊息/車隊/ID 末4碼/最近訂單。
export function filterAdminCustomers(customers, query) {
  const keyword = String(query || "").trim().toLowerCase();
  if (!keyword) return [...(customers || [])];
  return (customers || []).filter(customer => [
    customer.display_name,
    customer.name,
    customer.recent_message?.content,
    customer.fleet_brand,
    customer.fleet,
    customer.line_user_id_masked,
    customer.recent_order?.order_no,
    customer.recent_order?.pickup,
    customer.recent_order?.destination
  ].some(value => String(value || "").toLowerCase().includes(keyword)));
}

// 組後台客戶列表：遮罩完整 LINE id、附車隊品牌/真人專屬/暫停狀態/
// 最近訊息/最近訂單/LINE 顯示名稱，依最近訊息排序後才解析名稱
// （單次抓取上限優先給最近互動的客人）。
export async function buildAdminCustomers({
  customers, settings, latestMessages, orders, profileResolver,
  isHumanOnly = () => false, isTestDispatchAllowed = () => false,
  botPausedUntil = () => null, botPausedReason = () => null, query = ""
} = {}) {
  const latestOrders = latestOrderByCustomer(orders);
  const base = (customers || []).map(customer => {
    const { line_user_id: _lineUserId, display_name: storedDisplayName,
      ...rest } = customer || {};
    const { fleet, userId } = parseStoredCustomerLineId(customer?.line_user_id);
    const key = customerIdentityKey(fleet, userId);
    return {
      ...rest,
      fleet,
      fleet_brand: fleetBrand(fleet),
      line_user_id_masked: maskLineUserId(userId),
      human_only: Boolean(key && isHumanOnly(fleet, userId)),
      test_dispatch_allowed: Boolean(key && isTestDispatchAllowed(fleet, userId)),
      bot_paused_until: key ? botPausedUntil(fleet, userId) : null,
      bot_paused_reason: key ? botPausedReason(fleet, userId) : null,
      recent_message: (key && latestMessages?.[key]) || null,
      recent_order: (key && latestOrders.get(key)) || null,
      display_name: null,
      display_name_status: "pending",
      _identityKey: key,
      _userId: userId,
      _storedDisplayName: storedDisplayName || null
    };
  });
  const sorted = sortAdminCustomers(base);
  const entries = sorted
    .filter(customer => customer._identityKey)
    .map(customer => ({
      key: customer._identityKey,
      fleet: customer.fleet,
      userId: customer._userId,
      cachedDisplayName: customer._storedDisplayName
    }));
  const resolved = profileResolver
    ? await profileResolver.resolveMany(entries, {
        settingsCache: settings?.[CUSTOMER_DISPLAY_NAMES_SETTING]
      }).catch(() => new Map())
    : new Map();
  for (const customer of sorted) {
    const result = customer._identityKey
      ? resolved.get(customer._identityKey) : null;
    customer.display_name = result?.display_name || null;
    customer.display_name_status = result?.status || "failed";
    delete customer._identityKey;
    delete customer._userId;
    delete customer._storedDisplayName;
  }
  return filterAdminCustomers(sorted, query);
}
