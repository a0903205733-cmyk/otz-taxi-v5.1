import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

// DB 請求一律 10 秒 timeout：Supabase/PostgREST 掛住時不可無限卡死
// webhook 同源佇列與 API 請求；逾時以錯誤降級（呼叫端回覆失敗/稍後再試，
// 不假裝成功）。呼叫端已帶 signal 時以其為準。
const DB_TIMEOUT_MS = 10000;
function fetchWithTimeout(input, init = {}) {
  return fetch(input, {
    ...init,
    signal: init.signal || AbortSignal.timeout(DB_TIMEOUT_MS)
  });
}

const db = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchWithTimeout } }
);

export async function createOrder(values) {
  const { data, error } = await db.from("orders").insert(values).select("*").single();
  if (!error) return data;
  // v5.5 fleet 欄位 migration 未跑時退回相容寫法（來源另記在 ride_details），
  // 不讓訂單因欄位未建而失敗；migration 跑完後自動寫入 fleet 欄位。
  // 只在「fleet 欄位不存在」類錯誤重試：其他含 fleet 字樣的錯誤
  // （連線/逾時等）重送 insert 可能在第一筆其實已寫入時造成重複訂單。
  if (values?.fleet &&
      /(?:column|schema cache)[^\n]*fleet|fleet[^\n]*(?:column|does not exist)/iu
        .test(error.message || "")) {
    const { fleet, ...rest } = values;
    const retry = await db.from("orders").insert(rest).select("*").single();
    if (retry.error) throw retry.error;
    return { ...retry.data, fleet };
  }
  throw error;
}

export async function listOrders() {
  const { data, error } = await db.from("orders").select("*").order("created_at", { ascending: false }).limit(500);
  if (error) throw error;
  return data;
}

// 最舊 pending 優先（v5.7.7）：派單掃描用。listOrders 只回最新 500 筆，
// pending 爆量時舊單不在清單內、逾時永遠不遞補；本查詢直接撈最舊者。
export async function listPendingOrders(limit = 500) {
  const { data, error } = await db.from("orders").select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(Math.min(Math.max(Number(limit) || 500, 1), 1000));
  if (error) throw error;
  return data;
}

// 司機已接走（accepted）訂單查詢：真人接手判定 4，客人靜音到完成。
export async function listAcceptedOrdersForCustomer(customerLineIds) {
  const ids = [...new Set((customerLineIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const { data, error } = await db.from("orders").select("*")
    .eq("status", "accepted")
    .in("customer_line_id", ids)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw error;
  return data || [];
}

export async function getOrder(id) {
  const { data, error } = await db.from("orders").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("ORDER_NOT_FOUND");
  return data;
}

export async function updateOrder(id, values) {
  const { data, error } = await db.from("orders").update(values).eq("id", id).select("*").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("ORDER_NOT_FOUND");
  return data;
}

// 條件式更新：僅當訂單仍為預期狀態才更新，回 null 代表已被處理
// （防報價卡連點/重送造成重複派單的競態）。
export async function updateOrderIfStatus(id, expectedStatus, values) {
  const { data, error } = await db.from("orders").update(values)
    .eq("id", id).eq("status", expectedStatus).select("*").maybeSingle();
  if (error) throw error;
  return data || null;
}

// 收款原子搶佔：僅已完成且未付款才標記 paid，回 null 代表已被收款
// （防雙擊/併發重複建 payment）。
export async function updateOrderIfUnpaid(id, values) {
  const { data, error } = await db.from("orders").update(values)
    .eq("id", id).eq("status", "completed")
    .or("payment_status.is.null,payment_status.neq.paid")
    .select("*").maybeSingle();
  if (error) throw error;
  return data || null;
}

// 改車資條件更新：僅未收款且未取消才改，避免與收款競態時
// 車資在已收款後被改掉、與收據金額不一致。回 null 代表狀態已變。
export async function updateOrderFareIfUnpaid(id, amount) {
  const { data, error } = await db.from("orders").update({ final_fare: amount })
    .eq("id", id).neq("status", "cancelled")
    .or("payment_status.is.null,payment_status.neq.paid")
    .select("*").maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function claimOrder(orderId, driverId, finalFare = null) {
  const { data, error } = await db.rpc("claim_order_v2", {
    p_order_id: orderId,
    p_driver_id: driverId,
    p_final_fare: finalFare
  });
  if (error) throw error;

  // claim_order_v2 returns JSON directly, avoiding PostgREST single-row
  // coercion and conflicts with older claim_order function signatures.
  const claimed = Array.isArray(data) ? data[0] : data;
  if (!claimed) {
    throw new Error("CLAIM_ORDER_EMPTY_RESULT");
  }
  return claimed;
}

// PostgREST/Supabase 單次回傳有列數上限（預設 1000，可由專案設定調整）：
// 司機數超過上限時 select("*") 會靜默截斷，派單池只剩前 1000 人。
// 一律分頁 range 讀完（v5.7.7 大型壓測修正）。
const PAGE_SIZE = 1000;
async function listAllRows(table, orderColumn, ascending = true) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db.from(table).select("*")
      .order(orderColumn, { ascending })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

export async function listDrivers() {
  return listAllRows("drivers", "name");
}

// v5.7.2 司機歸屬車隊：權威儲存為 settings.driver_fleets_v572
// （免 migration）；drivers.fleet 欄位為選用鏡像
// （database/upgrade_v5_7_2.sql）。欄位未建時比照 orders.fleet
// 退回相容寫法：剝除 fleet 重試並在回傳物件補上 fleet，
// 不讓註冊/新增司機/改車隊因欄位未建而失敗；只在「fleet 欄位
// 不存在」類錯誤重試，避免其他錯誤重送造成重複建立。
function isMissingFleetColumnError(error) {
  return /(?:column|schema cache)[^\n]*fleet|fleet[^\n]*(?:column|does not exist)/iu
    .test(error?.message || "");
}

export async function createDriver(values) {
  const { data, error } = await db.from("drivers").insert(values).select("*").single();
  if (!error) return data;
  if (values?.fleet && isMissingFleetColumnError(error)) {
    const { fleet, ...rest } = values;
    const retry = await db.from("drivers").insert(rest).select("*").single();
    if (retry.error) throw retry.error;
    return { ...retry.data, fleet };
  }
  throw error;
}

export async function updateDriver(id, values) {
  const { data, error } = await db.from("drivers").update(values).eq("id", id).select("*").single();
  if (!error) return data;
  if (values?.fleet && isMissingFleetColumnError(error)) {
    const { fleet, ...rest } = values;
    if (!Object.keys(rest).length) {
      // 只改車隊且欄位未建：歸屬已存 settings 對照表，回現列＋fleet。
      return { ...(await getDriverById(id)), fleet };
    }
    const retry = await db.from("drivers").update(rest).eq("id", id).select("*").single();
    if (retry.error) throw retry.error;
    return { ...retry.data, fleet };
  }
  throw error;
}


// v5.6.8：刪除全部未處理訂單（pending 尋車中＋awaiting_customer 待客人確認）。
// 已接單進行中（accepted）、已完成、已取消保留。
export async function deletePendingOrders() {
  const { data: deleted, error } = await db.from("orders")
    .delete()
    .in("status", ["pending", "awaiting_customer"])
    .select("id");
  if (error) throw error;
  return { deleted_orders: (deleted || []).length };
}

// v5.6.8：自動清理——已完成/已取消超過三天自動刪除，三天內保留。
// 以 completed_at/cancelled_at 為準，缺值時退回 created_at；剛好三天不刪（嚴格小於）。
export async function cleanupExpiredOrders(now = new Date()) {
  const cutoff = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString();
  let deleted = 0;
  for (const [status, stamp] of [["completed", "completed_at"], ["cancelled", "cancelled_at"]]) {
    const { data, error } = await db.from("orders")
      .delete()
      .eq("status", status)
      .or(`${stamp}.lt.${cutoff},and(${stamp}.is.null,created_at.lt.${cutoff})`)
      .select("id");
    if (error) throw error;
    deleted += (data || []).length;
  }
  return { deleted_orders: deleted, cutoff };
}

// v5.6.7：刪除全部司機帳號。訂單紀錄保留：先把 orders.assigned_driver_id
// 設 null（訂單本身、車資、上下車不動），再刪 drivers 全部列。
// vehicles 為車隊資產不刪，drivers.vehicle_id 隨列刪除自動解除關聯。
export async function deleteAllDrivers() {
  const { data: unassigned, error: orderError } = await db.from("orders")
    .update({ assigned_driver_id: null })
    .not("assigned_driver_id", "is", null)
    .select("id");
  if (orderError) throw orderError;
  const { data: deleted, error } = await db.from("drivers")
    .delete()
    .not("id", "is", null)
    .select("id");
  if (error) throw error;
  return {
    deleted_drivers: (deleted || []).length,
    orders_unassigned: (unassigned || []).length
  };
}

// v5.11.57：刪除單一司機帳號。訂單保留（assigned_driver_id 設 null），
// 只刪該司機列；查無此司機回 deleted_drivers:0 由路由回 404。
export async function deleteDriver(id) {
  const { data: unassigned, error: orderError } = await db.from("orders")
    .update({ assigned_driver_id: null })
    .eq("assigned_driver_id", id)
    .select("id");
  if (orderError) throw orderError;
  const { data: deleted, error } = await db.from("drivers")
    .delete()
    .eq("id", id)
    .select("id");
  if (error) throw error;
  return {
    deleted_drivers: (deleted || []).length,
    orders_unassigned: (unassigned || []).length
  };
}

export async function getDriverByUsername(username) {
  // ilike pattern 跳脫：%/_ 不得當萬用字元匹配他人帳號（登入/註冊查重）。
  const pattern = String(username || "").replace(/[\\%_]/gu, "\\$&");
  const { data, error } = await db
    .from("drivers")
    .select("*")
    .ilike("username", pattern)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function getDriverById(id) {
  const { data, error } = await db
    .from("drivers")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error("DRIVER_NOT_FOUND");
  return data;
}

export async function listVehicles() {
  const { data, error } = await db
    .from("vehicles")
    .select("*")
    .order("plate");

  if (error) throw error;
  return data;
}

export async function getVehicleById(id) {
  const { data, error } = await db
    .from("vehicles")
    .select("*")
    .eq("id", id)
    .single();

  if (error) throw error;
  return data;
}

export async function createVehicle(values) {
  const { data, error } = await db
    .from("vehicles")
    .insert(values)
    .select("*")
    .single();

  if (error) throw error;
  return data;
}

export async function updateVehicle(id, values) {
  const { data, error } = await db
    .from("vehicles")
    .update(values)
    .eq("id", id)
    .select("*")
    .single();

  if (error) throw error;
  return data;
}

export function subscribeToFleetChanges(onChange) {
  return db
    .channel("otz-fleet-v5-2")
    .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, payload =>
      onChange({ table: "orders", ...payload })
    )
    .on("postgres_changes", { event: "*", schema: "public", table: "drivers" }, payload =>
      onChange({ table: "drivers", ...payload })
    )
    .on("postgres_changes", { event: "*", schema: "public", table: "vehicles" }, payload =>
      onChange({ table: "vehicles", ...payload })
    )
    .subscribe();
}

export async function listSettings() {
  const { data, error } = await db.from("settings").select("key,value").order("key");
  if (error) throw error;
  return Object.fromEntries(data.map(item => [item.key, item.value]));
}

// 只讀指定 settings key（v5.7.7）：錢包/派單/未接狀態各為 MB 級 JSON
// blob，讀-改-寫時若 loadSettings 全表讀取，每次鎖內操作都要下載+解析
// 全部 blob（10000 司機/100000 單規模下約 38MB），是派單吞吐主瓶頸。
export async function getSettingsByKeys(keys) {
  const wanted = [...new Set((keys || []).filter(Boolean))];
  if (!wanted.length) return {};
  const { data, error } = await db.from("settings")
    .select("key,value").in("key", wanted);
  if (error) throw error;
  return Object.fromEntries((data || []).map(item => [item.key, item.value]));
}

export async function updateSetting(key, value) {
  const { data, error } = await db
    .from("settings")
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" })
    .select("key,value")
    .single();
  if (error) throw error;
  return data;
}

export async function listCustomers() {
  return listAllRows("customers", "updated_at", false);
}

export async function getCustomerByLineId(lineUserId) {
  if (!lineUserId) return null;
  const { data, error } = await db
    .from("customers")
    .select("*")
    .eq("line_user_id", lineUserId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateCustomer(id, values) {
  const { data, error } = await db
    .from("customers")
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function upsertCustomerByLineId(lineUserId, values = {}) {
  if (!lineUserId) return null;
  const { data, error } = await db
    .from("customers")
    .upsert(
      { line_user_id: lineUserId, ...values, updated_at: new Date().toISOString() },
      { onConflict: "line_user_id" }
    )
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function createPayment(values) {
  const { data, error } = await db.from("payments").insert(values).select("*").single();
  if (error) throw error;
  return data;
}

export async function createReceipt(values) {
  const { data, error } = await db.from("receipts").upsert(values, { onConflict: "order_id" }).select("*").single();
  if (error) throw error;
  return data;
}

export async function getReceiptByOrderId(orderId) {
  const { data, error } = await db.from("receipts").select("*").eq("order_id", orderId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function listAuditLogs() {
  const { data, error } = await db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(500);
  if (error) throw error;
  return data;
}

export async function createAuditLog(values) {
  const { error } = await db.from("audit_logs").insert(values);
  if (error) console.error("Audit log error:", error);
}

export async function saveIntakeSource(orderId, source, messageId, dispatchGroupIds = []) {
  const { error } = await db.from("audit_logs").insert({
    actor_type: "line", action: "order.intake_source", entity_type: "order",
    entity_id: String(orderId), details: { source, messageId, dispatchGroupIds }
  });
  if (error) throw error;
}

export async function findIntakeCancellation(groupId, orderId, quotedMessageId) {
  let query = db.from("audit_logs").select("entity_id,details")
    .eq("action", "order.intake_source").eq("entity_type", "order")
    .contains("details", { source: { groupId } });
  if (orderId) query = query.eq("entity_id", String(orderId));
  if (quotedMessageId) query = query.contains("details", { messageId: quotedMessageId });
  if (!orderId && !quotedMessageId) return null;
  const { data, error } = await query.limit(2);
  if (error) throw error;
  if (data?.length !== 1) return null;
  return { orderId: Number(data[0].entity_id), groupIds: data[0].details.dispatchGroupIds || [] };
}

export async function findDispatchQuotedOrder(groupId, messageId) {
  if (!groupId || !messageId) return null;
  const { data, error } = await db.from("audit_logs").select("entity_id")
    .eq("entity_type", "order").in("action", ["order.dispatch_sent", "order.dispatch_failed"])
    .contains("details", { deliveries: [{ groupId, messageIds: [String(messageId)] }] }).limit(2);
  if (error) throw error;
  return data?.length === 1 ? Number(data[0].entity_id) : null;
}

export async function cancelIntakeBeforeArrival(orderId) {
  const { data, error } = await db.rpc("cancel_intake_before_arrival", { p_order_id: orderId });
  if (error) throw error;
  return data;
}

export async function completeDispatchOrder(orderId) {
  // D6：結案限 pending（awaiting_customer 報價未確認不可接單結案），
  // 條件寫入 UPDATE 本身避免競態。
  const { data, error } = await db.from("orders").update({
    status: "completed", completed_at: new Date().toISOString()
  }).eq("id", orderId).eq("status", "pending")
    .is("cancelled_at", null).is("completed_at", null).select("*").maybeSingle();
  if (error) throw error;
  return data;
}

export async function getIntakeSource(orderId) {
  const { data, error } = await db.from("audit_logs").select("details")
    .eq("action", "order.intake_source").eq("entity_type", "order")
    .eq("entity_id", String(orderId)).order("created_at", { ascending: true }).limit(1);
  if (error) throw error;
  return data?.[0]?.details?.source || null;
}

export async function claimDispatchArrival(orderId, source) {
  const { data, error } = await db.rpc("claim_dispatch_arrival", { p_order_id: orderId, p_source: source });
  if (error) throw error;
  return data;
}

export async function finishDispatchArrival(id, source, status) {
  const { error } = await db.from("audit_logs").update({
    details: { source, notification_status: status }
  }).eq("id", id);
  if (error) throw error;
}

// 對話紀錄：失敗只記 log，絕不影響回覆流程（messages 表未建時也只是記不進去）。
export async function logMessage(values) {
  try {
    const fleet = values.fleet || values.meta?.fleet || "otz";
    const row = {
      fleet,
      source_type: values.source_type || "user",
      source_id: values.source_id || null,
      line_user_id: values.line_user_id || null,
      direction: values.direction,
      sender_type: values.sender_type,
      message_type: values.message_type || "text",
      content: values.content ?? null,
      order_id: values.order_id ?? null,
      meta: { ...(values.meta || {}), fleet }
    };
    let { error } = await db.from("messages").insert(row);
    if (error && /fleet/iu.test(error.message || "")) {
      // migration 未跑：fleet 先只存 meta，檢討接口照樣讀得到。
      const { fleet: _fleet, ...rest } = row;
      ({ error } = await db.from("messages").insert(rest));
    }
    if (error) throw error;
  } catch (error) {
    console.error("logMessage failed:", error?.message || error);
  }
}

// AI 客服上下文：取同一來源最近的對話（舊到新）。失敗回空陣列，不影響回覆。
export async function listRecentMessages(sourceId, limit = 10, fleet = "otz") {
  if (!sourceId) return [];
  try {
    const { data, error } = await db.from("messages")
      .select("direction, sender_type, content, created_at, meta")
      .eq("source_id", sourceId)
      .order("created_at", { ascending: false })
      .limit(Math.max(limit * 3, limit));
    if (error) throw error;
    // 同一客人加三個車隊時 AI 上下文只取本車隊對話（舊紀錄無 fleet 視為 OTZ）。
    return (data || [])
      .filter(row => (row.meta?.fleet || "otz") === fleet)
      .slice(0, limit)
      .reverse();
  } catch (error) {
    console.error("listRecentMessages failed:", error?.message || error);
    return [];
  }
}

// 每日檢討用唯讀查詢：去識別化，不回傳 line_user_id / source_id 原始值。
// conversation_key 是 source_id 的 SHA-256 前 8 碼，只能區分不同對話，無法反推是誰。
export function toReviewMessage(row) {
  return {
    id: row.id,
    created_at: row.created_at,
    source_type: row.source_type,
    conversation_key: row.source_id
      ? crypto.createHash("sha256")
        .update((row.fleet || row.meta?.fleet || "otz") === "otz"
          ? String(row.source_id)
          : `${row.fleet || row.meta?.fleet}:${row.source_id}`)
        .digest("hex").slice(0, 8)
      : null,
    direction: row.direction,
    sender_type: row.sender_type,
    message_type: row.message_type,
    content: row.content,
    order_id: row.order_id,
    fleet: row.fleet || row.meta?.fleet || "otz",
    // 只露出診斷資訊（失敗原因代碼/候選統計），不回傳 message_id 等原始 meta。
    ...(row.meta?.diagnostics ? { meta: { diagnostics: row.meta.diagnostics } } : {})
  };
}

export async function listMessagesSince({ since, limit } = {}) {
  const sinceIso = since || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const parsedLimit = Number(limit);
  const cappedLimit = Number.isFinite(parsedLimit) && parsedLimit > 0
    ? Math.min(Math.floor(parsedLimit), 2000)
    : 500;
  const { data, error } = await db.from("messages")
    .select("id, created_at, source_type, source_id, direction, sender_type, message_type, content, order_id, meta")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: true })
    .limit(cappedLimit);
  if (error) throw error;
  return (data || []).map(toReviewMessage);
}

// 後台客戶列表辨識用：每位客人最近一則來訊（fleet+userId -> 訊息）。
// 只供後台顯示，不外流；查詢失敗回空物件不擋列表。
export async function listLatestCustomerMessages(limit = 1000) {
  try {
    const { data, error } = await db.from("messages")
      .select("source_id, line_user_id, content, created_at, meta")
      .eq("direction", "in")
      .order("created_at", { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 2000));
    if (error) throw error;
    const latest = {};
    for (const row of data || []) {
      const userId = String(row.line_user_id || row.source_id || "").trim();
      if (!userId || userId.startsWith("C") || userId.startsWith("R")) continue;
      const fleet = row.meta?.fleet || "otz";
      const key = `${fleet}:${userId.replace(/^(?:otz|ntr|syd)[:：]/iu, "")}`;
      if (!latest[key]) {
        latest[key] = {
          content: String(row.content || "").slice(0, 80),
          created_at: row.created_at
        };
      }
    }
    return latest;
  } catch (error) {
    console.error("listLatestCustomerMessages failed:", error?.message || error);
    return {};
  }
}

// v5.7.0：audit_logs 作為聊天/軌跡的逐訂單儲存（免 migration）。
// 與 createAuditLog 不同：失敗丟錯、回傳整列（聊天/軌跡寫入須確認成功）。
export async function createAuditRecord(values) {
  const { data, error } = await db.from("audit_logs").insert(values)
    .select("*").single();
  if (error) throw error;
  return data;
}

export async function listAuditByEntity(
  action, entityType, entityId, limit = 200, descending = false) {
  const { data, error } = await db.from("audit_logs").select("*")
    .eq("action", action).eq("entity_type", entityType)
    .eq("entity_id", String(entityId))
    .order("created_at", { ascending: !descending })
    .limit(Math.min(Math.max(Number(limit) || 200, 1), 500));
  if (error) throw error;
  return data || [];
}

// v5.7.0：軌跡保存 3 天，逾期刪除（沿用每日清理機制擴充）。
export async function deleteExpiredAuditRecords(action, cutoffIso) {
  const { data, error } = await db.from("audit_logs").delete()
    .eq("action", action).lt("created_at", cutoffIso).select("id");
  if (error) throw error;
  return (data || []).length;
}
