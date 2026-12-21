// v5.7.6 監控機器人純邏輯（無 DB / 無網路，方便單元測試）：
// 查錯（健康檢查彙總）、自動派單檢查（卡單/無司機/預約到期/
// offer 卡住/錢包異常判定）、版本比較（app 更新提示）。
// 實際處置（重派、擴大群組、警示推播）由 server.js 執行，
// 本模組只回傳 findings，server 依 action 欄位行動並記錄。
import { dispatchMissCount, shouldAlertDispatchMissStreak } from "./v570.js";

export const MONITOR_THRESHOLDS = {
  scan_interval_ms: 30 * 1000, // 監控掃描間隔
  stuck_pending_ms: 2 * 60 * 1000, // pending 超過 2 分鐘無有效派單 → 自動重派
  stuck_alert_ms: 5 * 60 * 1000, // pending 超過 5 分鐘未接 → 警示後台
  exhausted_retry_ms: 2 * 60 * 1000, // 派完無人接超過 2 分鐘 → 強制重試（新司機上線）
  offer_stuck_ms: 30 * 1000, // offer 逾 deadline 30 秒未遞補 → 卡住修復
  no_driver_alert_ms: 60 * 1000, // 有即時單且無司機在線超過 1 分鐘 → 警示
  reservation_due_ms: 30 * 60 * 1000, // 預約單 30 分鐘內到期未接 → 警示
  reservation_urgent_ms: 10 * 60 * 1000, // 預約單 10 分鐘內到期未接 → 升級警示
  awaiting_customer_ms: 10 * 60 * 1000, // 待客人確認超過 10 分鐘 → 警示
  alert_throttle_ms: 5 * 60 * 1000 // 同一警示 5 分鐘內不重複
};

function parseMs(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

export function isFutureReservationAt(order, now) {
  if (!order?.is_reservation) return false;
  const scheduled = parseMs(order.scheduled_at);
  return scheduled !== null && scheduled - now > MONITOR_THRESHOLDS.reservation_due_ms;
}

// 掃描訂單/派單/司機/錢包，回傳 findings：
// { type, severity: info|warn|critical, order_id, driver_id,
//   action: redispatch|repair_offer|alert|null, message, age_ms }
export function evaluateMonitor({
  orders = [], offers = {}, drivers = [], wallets = {},
  now = Date.now(), thresholds = MONITOR_THRESHOLDS
} = {}) {
  const findings = [];
  const driversById = new Map(drivers.map(d => [Number(d.id), d]));
  const onlineDrivers = drivers.filter(d =>
    d.is_active && d.status === "available");
  const pending = orders.filter(o => o.status === "pending");
  const immediate = pending.filter(o => !isFutureReservationAt(o, now));

  for (const order of orders) {
    const created = parseMs(order.created_at);
    const age = created === null ? null : now - created;
    const offer = offers[String(order.id)] || null;

    if (order.status === "awaiting_customer" && age !== null &&
        age > thresholds.awaiting_customer_ms) {
      findings.push({ type: "awaiting_customer_stuck", severity: "warn",
        order_id: Number(order.id), action: "alert", age_ms: age,
        message: `待客人確認超過 ${Math.round(age / 60000)} 分鐘` });
      if (offer) {
        findings.push({ type: "stale_offer", severity: "info",
          order_id: Number(order.id), action: "repair_offer", age_ms: age,
          message: `訂單已 ${order.status} 但派單狀態殘留，自動清理` });
      }
      continue;
    }
    if (order.status !== "pending") {
      if (offer) {
        findings.push({ type: "stale_offer", severity: "info",
          order_id: Number(order.id), action: "repair_offer", age_ms: age,
          message: `訂單已 ${order.status} 但派單狀態殘留，自動清理` });
      }
      continue;
    }

    // 連續 5 位司機沒接未示警（即時示警的備援；已示警不重複）
    if (shouldAlertDispatchMissStreak(offer) &&
        !isFutureReservationAt(order, now)) {
      findings.push({ type: "dispatch_miss_streak", severity: "critical",
        order_id: Number(order.id), action: "alert", age_ms: age,
        message: `連續 ${dispatchMissCount(offer)} 位司機未接單，請後台關注並擴大派單` });
    }

    // 預約單到期檢查（未來預約單只看到期時間，不進即時卡單判定）
    if (order.is_reservation) {
      const scheduled = parseMs(order.scheduled_at);
      if (scheduled !== null && !order.assigned_driver_id) {
        const until = scheduled - now;
        if (until <= 0) {
          findings.push({ type: "reservation_overdue", severity: "critical",
            order_id: Number(order.id), action: "alert", age_ms: age,
            message: `預約時間已到仍無司機接單（逾 ${Math.round(-until / 60000)} 分鐘）` });
        } else if (until <= thresholds.reservation_urgent_ms) {
          findings.push({ type: "reservation_due_urgent", severity: "critical",
            order_id: Number(order.id), action: "alert", age_ms: age,
            message: `預約單 ${Math.round(until / 60000)} 分鐘後到期仍無司機接單` });
        } else if (until <= thresholds.reservation_due_ms) {
          findings.push({ type: "reservation_due", severity: "warn",
            order_id: Number(order.id), action: "alert", age_ms: age,
            message: `預約單 ${Math.round(until / 60000)} 分鐘後到期仍無司機接單` });
        }
      }
      if (isFutureReservationAt(order, now)) continue;
    }

    // 即時單派單狀態檢查
    const deadline = parseMs(offer?.deadline_at);
    const offerActive = offer?.status === "offering" &&
      deadline !== null && deadline > now;
    if (offer?.status === "offering" && deadline !== null &&
        now - deadline > thresholds.offer_stuck_ms) {
      findings.push({ type: "offer_stuck", severity: "warn",
        order_id: Number(order.id),
        driver_id: Number(offer.current_driver_id) || null,
        action: "repair_offer", age_ms: age,
        message: `派單逾時 ${Math.round((now - deadline) / 1000)} 秒未遞補，自動修復遞補下一位` });
    } else if (offerActive) {
      const driver = driversById.get(Number(offer.current_driver_id));
      if (!driver || !driver.is_active || driver.status !== "available") {
        findings.push({ type: "offer_driver_offline", severity: "warn",
          order_id: Number(order.id),
          driver_id: Number(offer.current_driver_id) || null,
          action: "repair_offer", age_ms: age,
          message: "被派司機已離線/停用，自動遞補下一位" });
      }
    } else if (age !== null && age > thresholds.stuck_pending_ms) {
      const exhausted = offer?.status === "exhausted";
      const offerUpdated = parseMs(offer?.updated_at);
      if (!exhausted || offerUpdated === null ||
          now - offerUpdated > thresholds.exhausted_retry_ms) {
        findings.push({ type: exhausted ? "exhausted_retry" : "stuck_pending",
          severity: age > thresholds.stuck_alert_ms ? "critical" : "warn",
          order_id: Number(order.id), action: "redispatch", age_ms: age,
          message: exhausted
            ? `派完無人接已 ${Math.round(age / 60000)} 分鐘，自動重試派單`
            : `訂單等待 ${Math.round(age / 60000)} 分鐘無有效派單，自動重派` });
      } else if (age > thresholds.stuck_alert_ms) {
        findings.push({ type: "stuck_pending_alert", severity: "critical",
          order_id: Number(order.id), action: "alert", age_ms: age,
          message: `訂單等待 ${Math.round(age / 60000)} 分鐘仍無司機接單` });
      }
    }
  }

  // 無司機在線但有即時單
  const oldestImmediate = immediate
    .map(o => parseMs(o.created_at)).filter(v => v !== null)
    .sort((a, b) => a - b)[0];
  if (immediate.length && onlineDrivers.length === 0 &&
      oldestImmediate !== undefined &&
      now - oldestImmediate > thresholds.no_driver_alert_ms) {
    findings.push({ type: "no_driver_online", severity: "critical",
      order_id: null, action: "alert",
      age_ms: now - oldestImmediate,
      message: `有 ${immediate.length} 張即時單等待，但目前無司機在線` });
  }

  // 錢包異常：負餘額、在線司機餘額不足不可接單
  const negative = Object.entries(wallets)
    .filter(([, entry]) => Number(entry?.balance) < 0);
  if (negative.length) {
    findings.push({ type: "wallet_negative", severity: "warn",
      order_id: null, action: "alert", age_ms: null,
      message: `${negative.length} 位司機錢包負餘額，需加值` });
  }
  const onlineBroke = onlineDrivers.filter(d =>
    Number(wallets[String(d.id)]?.balance ?? 0) <= 0);
  if (onlineBroke.length && immediate.length) {
    findings.push({ type: "online_driver_no_balance", severity: "warn",
      order_id: null, action: "alert", age_ms: null,
      message: `${onlineBroke.length} 位在線司機餘額不足不可接單` });
  }

  return {
    findings,
    summary: {
      pending: pending.length,
      immediate_pending: immediate.length,
      future_reservations: pending.length - immediate.length,
      online_drivers: onlineDrivers.length,
      total_drivers: drivers.length,
      negative_wallets: negative.length,
      checked_at: new Date(now).toISOString()
    }
  };
}

// 健康檢查彙總：checks 為 { key: {ok, detail} }，回傳 overall 與異常清單。
export function summarizeHealth(checks = {}) {
  const entries = Object.entries(checks || {});
  const failed = entries.filter(([, v]) => !v?.ok).map(([k]) => k);
  if (!entries.length) failed.push("no_checks");
  return {
    status: failed.length ? "degraded" : "ok",
    failed,
    checks
  };
}

// 版本比較：回傳 -1/0/1（a<b / a=b / a>b），支援 "0.6.5" 與數字 code。
export function compareVersions(a, b) {
  const parse = v => String(v ?? "").trim().split(".")
    .map(part => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) < (right[i] || 0) ? -1 : 1;
    }
  }
  return 0;
}

export function buildVersionInfo({
  backendVersion, latestAppVersion, latestAppVersionCode,
  minAppVersionCode, appVersion, appVersionCode
} = {}) {
  const code = Number(appVersionCode);
  const hasCode = Number.isFinite(code) && code > 0;
  const updateAvailable = hasCode
    ? code < Number(latestAppVersionCode)
    : (appVersion
      ? compareVersions(appVersion, latestAppVersion) < 0 : false);
  const forceUpdate = hasCode && Number(minAppVersionCode) > 0 &&
    code < Number(minAppVersionCode);
  return {
    backend_version: backendVersion,
    driver_app: {
      latest_version: latestAppVersion,
      latest_version_code: Number(latestAppVersionCode) || null,
      min_supported_version_code: Number(minAppVersionCode) || null
    },
    update_available: Boolean(updateAvailable || forceUpdate),
    force_update: Boolean(forceUpdate)
  };
}

// 警示節流判定：同一 key 在 throttle 內不重複發。
export function shouldEmitAlert(lastEmittedAt, now,
    throttleMs = MONITOR_THRESHOLDS.alert_throttle_ms) {
  if (!lastEmittedAt) return true;
  return now - lastEmittedAt >= throttleMs;
}
