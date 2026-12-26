import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// v5.6.6 司機原生 App 後端契約：SSE 欄位最小化、接單競態先接先得、
// LINE 群組與 App 接單同步、車訊驗證、收入統計、API 路由存在。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\./m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

const FLEET_DISPATCH = {
  otz: { rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 },
  syd: { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 40 },
  ntr: { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 50 }
};
function baseContext(extra = {}) {
  return vm.createContext({
    console: { error() {}, warn() {}, log() {} },
    orderFleet: order => order?.fleet || "otz",
    fleetBrand: fleet => ({ otz: "OTZ車隊", syd: "SYD車隊", ntr: "NTR車隊" })[fleet] || "OTZ車隊",
    orderNo: order => `${String(order.fleet || "otz").toUpperCase()}-${String(order.id).padStart(6, "0")}`,
    dispatchSettings: order => FLEET_DISPATCH[order?.fleet || "otz"],
    // 歸屬車隊 helper stub（v5.7.5 共用池，僅顯示/統計語意）
    resolveDriverFleet: async driver => driver?.fleet || "otz",
    readDriverFleetMap: async () => ({}),
    driverMatchesOrderFleet: (driver, order, map = {}) =>
      (map[String(driver?.id)] || driver?.fleet || "otz") ===
        (order?.fleet || "otz"),
    sanitizeRideDetailsForDispatch: details =>
      String(details || "").split(/\r?\n/u)
        .filter(line => !/^來源車隊[：:]/u.test(line.trim())).join("\n"),
    ...extra
  });
}
const HELPERS = ["driverOrderSummary", "buildDriverRealtimeEvent",
  "broadcastDriverEvent", "broadcastOrderTaken", "parseDriverClaimInfo",
  "isFutureReservation",
  "taipeiDateKey", "summarizeDriverIncome"];

const SECRET_ORDER = {
  id: 374, fleet: "ntr", status: "pending",
  pickup: "東港鎮海宮", destination: "左營高鐵", ride_time: "現在",
  passengers: 2, ride_details: "特殊要求：大行李\n來源車隊：NTR",
  estimated_fare: 800, customer_phone: "0912345678",
  customer_line_id: "ntr:U0123456789abcdef", customer_name: "王小明",
  driver_phone: "0987654321", pickup_latitude: 22.46, pickup_longitude: 120.44,
  password_hash: "should-not-leak"
};

test("SSE 新單 payload 白名單最小化：無電話/LINE id/姓名/座標", () => {
  const ctx = loadFunctions(baseContext(), HELPERS);
  const event = ctx.buildDriverRealtimeEvent(
    { table: "orders", eventType: "INSERT", new: SECRET_ORDER, old: {} });
  assert.equal(event.type, "order_available");
  assert.equal(event.order.order_no, "NTR-000374");
  assert.equal(event.order.fleet_brand, "NTR車隊");
  assert.deepEqual({ ...event.order.dispatch },
    { rate: "50/20/2", group_rate: "50/20/2", return_bonus: 50 });
  assert.equal(event.order.ride_details, "特殊要求：大行李");
  const json = JSON.stringify(event);
  for (const secret of ["0912345678", "U0123456789abcdef", "王小明",
    "0987654321", "22.46", "120.44", "should-not-leak",
    "customer_phone", "customer_line_id"]) {
    assert.ok(!json.includes(secret), `payload 不得含 ${secret}`);
  }
});

test("SSE 已接走/完成/取消只推編號狀態；drivers 變更只推 ping", () => {
  const ctx = loadFunctions(baseContext(), HELPERS);
  for (const status of ["accepted", "completed", "cancelled"]) {
    const event = ctx.buildDriverRealtimeEvent({ table: "orders",
      eventType: "UPDATE", new: { ...SECRET_ORDER, status, assigned_driver_id: 7 } });
    assert.equal(event.type, "order_taken", status);
    assert.deepEqual(Object.keys(event.order).sort(),
      ["assigned_driver_id", "fleet", "fleet_brand", "id", "order_no", "status"]);
    assert.ok(!JSON.stringify(event).includes("東港鎮海宮"), status);
  }
  const ping = ctx.buildDriverRealtimeEvent({ table: "drivers",
    eventType: "UPDATE", new: { id: 7, current_latitude: 22.6, phone: "0912" } });
  assert.deepEqual({ ...ping }, { type: "changed", table: "drivers", eventType: "UPDATE" });
});

test("broadcastOrderTaken 只送司機 client、不送 admin", () => {
  const sent = { admin: [], driver: [] };
  const realtimeClients = new Map([
    [{ write: m => sent.admin.push(m) }, { isAdmin: true }],
    [{ write: m => sent.driver.push(m) }, { isAdmin: false, driverId: 7 }]
  ]);
  const ctx = loadFunctions(baseContext({ realtimeClients }), HELPERS);
  ctx.broadcastOrderTaken({ ...SECRET_ORDER, status: "completed" }, "line_group");
  assert.equal(sent.admin.length, 0);
  assert.equal(sent.driver.length, 1);
  const payload = JSON.parse(sent.driver[0].replace(/^data: /u, ""));
  assert.equal(payload.type, "order_taken");
  assert.equal(payload.source, "line_group");
  assert.ok(!sent.driver[0].includes("0912345678"));
});

test("接單車訊：只讀帳號車牌/顏色，ETA 後端自動算（v5.6.9）", () => {
  const ctx = loadFunctions(baseContext(), HELPERS);
  const driver = { plate: "ABC-1234" };
  assert.deepEqual({ ...ctx.parseDriverClaimInfo({}, driver, "白色") },
    { plate: "ABC-1234", color: "白色", vehicle: null, eta_minutes: null });
  // 手填一律忽略
  assert.deepEqual({ ...ctx.parseDriverClaimInfo(
    { plate: "xyz-9876", color: "黑", eta_minutes: 3 }, driver, "白色", 12) },
    { plate: "ABC-1234", color: "白色", vehicle: null, eta_minutes: 12 });
  assert.equal(ctx.parseDriverClaimInfo({}, driver, null, "準時").eta_minutes, "準時");
  assert.ok(ctx.parseDriverClaimInfo({}, { plate: "!!" }, null, 5).error);
  assert.ok(ctx.parseDriverClaimInfo({}, driver, "白2", 5).error);
});

test("收入統計：只計本人已完成、台北日期分桶", () => {
  const ctx = loadFunctions(baseContext(), HELPERS);
  const now = new Date("2026-12-20T04:00:00Z"); // 台北 12:00
  const orders = [
    { id: 1, fleet: "otz", status: "completed", assigned_driver_id: 7,
      final_fare: 500, completed_at: "2026-12-20T01:00:00Z",
      pickup: "A", destination: "B" },
    { id: 2, fleet: "syd", status: "completed", assigned_driver_id: 7,
      estimated_fare: 300, completed_at: "2026-12-15T01:00:00Z",
      pickup: "C", destination: "D" },
    { id: 3, fleet: "otz", status: "completed", assigned_driver_id: 8,
      final_fare: 999, completed_at: "2026-12-20T01:00:00Z" },
    { id: 4, fleet: "otz", status: "accepted", assigned_driver_id: 7,
      final_fare: 999, completed_at: null },
    // LINE 群組結案：無 assigned_driver_id，不計入
    { id: 5, fleet: "ntr", status: "completed", assigned_driver_id: null,
      final_fare: 999, completed_at: "2026-12-20T01:00:00Z" }
  ];
  const income = ctx.summarizeDriverIncome(orders, 7, now);
  assert.deepEqual({ ...income.today }, { count: 1, total: 500 });
  assert.deepEqual({ ...income.last7days }, { count: 2, total: 800 });
  assert.deepEqual({ ...income.month }, { count: 2, total: 800 });
  assert.equal(income.recent.length, 2);
  assert.equal(income.recent[0].order_no, "OTZ-000001");
});

// --- 競態/同步：以條件更新語意模擬 DB（鏡射 db.js claim RPC 與
// completeDispatchOrder 的 status='pending' 條件寫入），驗證 handler 層行為。
function makeRaceWorld() {
  const world = {
    order: { id: 374, fleet: "ntr", status: "pending", estimated_fare: 800,
      pickup: "東港鎮海宮", destination: "左營高鐵",
      customer_line_id: "ntr:Ucustomer", customer_phone: "0912345678" },
    broadcasts: [], groupNotices: [], customerNotices: [], replies: [],
    // v5.11.61：即時單派給司機 7（15 秒期限內），接單先鎖定派單
    offers: { "374": { current_driver_id: 7, status: "offering",
      offered_at: new Date().toISOString(),
      deadline_at: new Date(Date.now() + 15000).toISOString(),
      attempt: 1, tried: {} } }
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  world.claimOrder = async (orderId, driverId) => {
    await tick(); // 製造交錯點：條件檢查與寫入在同一同步段（原子）
    if (world.order.status !== "pending") throw new Error("ORDER_NOT_PENDING");
    world.order = { ...world.order, status: "accepted", assigned_driver_id: driverId };
    return world.order;
  };
  world.completeDispatchOrder = async () => {
    await tick();
    if (world.order.status !== "pending") return null;
    world.order = { ...world.order, status: "completed", completed_at: "now" };
    return world.order;
  };
  return world;
}
function appClaimContext(world) {
  return loadFunctions(baseContext({
    getOrder: async () => world.order,
    getDriverById: async id => ({ id, is_active: true, plate: "ABC-1234", vehicle_id: null, fleet: "ntr" }),
    getVehicleById: async () => null,
    filterNearbyPickupOrders: async (_driver, orders) => orders.map(o => ({ ...o, pickup_eta_minutes: 10 })),
    claimOrder: world.claimOrder,
    createAuditLog: async () => {},
    realtimeClients: new Map([
      [{ write: message => world.broadcasts.push(
        JSON.parse(message.replace(/^data: /u, ""))) },
       { isAdmin: false, driverId: 99 }]
    ]),
    notifyDispatchGroupsOrderTaken: async order => world.groupNotices.push(order.id),
    withDriverMissState: async mutator => mutator({}),
    resetDriverMiss: () => {},
    notifyCustomer: async (order, action, options) =>
      world.customerNotices.push({ action, claim: options?.driverClaim }),
    stripOrderForDriver: order => {
      const { customer_line_id, customer_phone, ...rest } = order;
      return rest;
    },
    sendClaimError: (res, error) => {
      if (String(error.message).includes("ORDER_NOT_PENDING")) {
        res.status(409).json({ error: "訂單已被其他司機接走" });
        return true;
      }
      return false;
    },
    logLinePushError() {},
    withDispatchOffers: async mutator => mutator(world.offers),
    readDispatchOffers: async () => world.offers,
    ensureDispatchOffer: async () => null,
    offerIsActive: offer => Boolean(offer?.current_driver_id &&
      offer.status === "offering" &&
      Date.parse(offer.deadline_at || "") > Date.now()),
    scheduleDispatchTimeout: () => {}
  }), [...HELPERS, "holdDispatchOfferForClaim", "handleDriverClaimOrder"]);
}
function fakeRes() {
  return { statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}
const claimReq = driverId => ({ params: { id: "374" },
  driver: { driverId }, body: { eta_minutes: 10 } });

test("App 接單競態：兩位司機同時接，單一成功、另一位 409", async () => {
  const world = makeRaceWorld();
  const ctx = appClaimContext(world);
  const resA = fakeRes(); const resB = fakeRes();
  await Promise.all([
    ctx.handleDriverClaimOrder(claimReq(7), resA),
    ctx.handleDriverClaimOrder(claimReq(8), resB)
  ]);
  const codes = [resA.statusCode, resB.statusCode].sort();
  assert.deepEqual(codes, [200, 409]);
  assert.equal(world.order.status, "accepted");
  assert.ok([7, 8].includes(world.order.assigned_driver_id));
  // 成功者：廣播 order_taken + LINE 群組標記 + 客人通知帶車訊
  assert.equal(world.broadcasts.length, 1);
  assert.equal(world.broadcasts[0].type, "order_taken");
  assert.equal(world.broadcasts[0].source, "driver_app");
  assert.equal(world.broadcasts[0].order.order_no, "NTR-000374");
  assert.deepEqual(world.groupNotices, [374]);
  assert.equal(world.customerNotices.length, 1);
  assert.equal(world.customerNotices[0].claim.plate, "ABC-1234");
  assert.equal(world.customerNotices[0].claim.eta_minutes, 10);
  const okRes = resA.statusCode === 200 ? resA : resB;
  assert.ok(!JSON.stringify(okRes.body).includes("Ucustomer"));
});

test("LINE 群組先接走後 App 不可再接（409）；反之群組回報被擋", async () => {
  // 情境一：群組先結案 → App claim 409
  let world = makeRaceWorld();
  await world.completeDispatchOrder(374);
  let ctx = appClaimContext(world);
  let res = fakeRes();
  await ctx.handleDriverClaimOrder(claimReq(7), res);
  assert.equal(res.statusCode, 409);
  assert.equal(world.broadcasts.length, 0);

  // 情境二：App 先接走 → 群組 completeDispatchOrder 回 null（handler 回覆狀態已變更）
  world = makeRaceWorld();
  ctx = appClaimContext(world);
  res = fakeRes();
  await ctx.handleDriverClaimOrder(claimReq(7), res);
  assert.equal(res.statusCode, 200);
  assert.equal(await world.completeDispatchOrder(374), null);
  assert.equal(world.order.status, "accepted");
});

test("API 契約與條件更新來源檢查", () => {
  for (const route of ['"/api/driver/login"', '"/api/driver/me"',
    '"/api/driver/status"', '"/api/driver/location"',
    '"/api/driver/orders"', '"/api/driver/orders/:id/claim"',
    '"/api/driver/orders/:id/action"', '"/api/driver/income"',
    '"/api/driver/events-ticket"', '"/api/events"']) {
    assert.ok(serverSource.includes(route), route);
  }
  // App claim 走 claim_order_v2 RPC、群組結案走 pending 條件更新
  assert.ok(dbSource.includes('db.rpc("claim_order_v2"'));
  assert.ok(/completeDispatchOrder[\s\S]{0,400}\.eq\("status", "pending"\)/u.test(dbSource));
  // SSE 司機端走白名單事件，不再只推 ping、也不推完整 payload
  assert.ok(serverSource.includes("buildDriverRealtimeEvent(event)"));
  assert.ok(serverSource.includes('broadcastOrderTaken(updated, "line_group")'));
  assert.ok(serverSource.includes('broadcastOrderTaken(updated, "driver_app")'));
});

// --- 派單規則：20 分鐘車程內才顯示/推播、定位不過期、預篩與快取 ---
function dispatchContext(etaMinutes, extra = {}) {
  const calls = { eta: 0 };
  const ctx = loadFunctions(baseContext({
    console: { error() {}, warn() {}, log() {} },
    PICKUP_ETA_LIMIT_MINUTES: 20,
    PICKUP_STRAIGHT_LINE_LIMIT_KM: 40,
    DRIVER_MISS_WINDOW_MS: 15000,
    readDriverMissState: async () => ({}),
    driverMissEntry: (state, driverId) => {
      state[String(driverId)] ??= { count: 0, offered: {}, dismissed: {}, history: [] };
      return state[String(driverId)];
    },
    ETA_CACHE_MS: 5 * 60 * 1000,
    pickupEtaCache: new Map(),
    process: { env: {} },
    getPickupEtaMinutes: async () => {
      calls.eta += 1;
      if (etaMinutes instanceof Error) throw etaMinutes;
      return { durationMin: etaMinutes, distanceKm: 8.5 };
    },
    ...extra
  }), ["haversineKm", "isFutureReservation", "filterNearbyPickupOrders", "driverCanReceiveOrder"]);
  return { ctx, calls };
}
const NEAR_ORDER = { id: 501, fleet: "otz", status: "pending",
  pickup: "左營高鐵", destination: "東港碼頭",
  pickup_latitude: 22.687, pickup_longitude: 120.307 };
const DRIVER_NEAR = { id: 7, is_active: true, status: "available",
  current_latitude: 22.68, current_longitude: 120.30,
  last_location_at: new Date().toISOString() };

test("派單：20 分鐘內顯示、超過不顯示", async () => {
  let { ctx } = dispatchContext(12);
  let rows = await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [NEAR_ORDER]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pickup_eta_minutes, 12);
  ({ ctx } = dispatchContext(25));
  rows = await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [NEAR_ORDER]);
  assert.equal(rows.length, 0);
});

test("派單：定位過期但有最後位置、20 分鐘內仍顯示/推播", async () => {
  const staleDriver = { ...DRIVER_NEAR,
    last_location_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() };
  const { ctx } = dispatchContext(10, {
    getDriverById: async () => staleDriver
  });
  const rows = await ctx.filterNearbyPickupOrders(staleDriver, [NEAR_ORDER]);
  assert.equal(rows.length, 1);
  const eligible = await ctx.driverCanReceiveOrder(7, NEAR_ORDER);
  assert.ok(eligible);
  assert.equal(eligible.pickup_eta_minutes, 10);
});

test("派單：無上車座標不派且不打 Maps；直線超距預篩不打 Maps", async () => {
  const { ctx, calls } = dispatchContext(5);
  const noCoords = { ...NEAR_ORDER, pickup_latitude: null, pickup_longitude: null };
  assert.equal((await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [noCoords])).length, 0);
  // 台北上車點 vs 高雄司機：直線 >40km 預篩排除
  const taipei = { ...NEAR_ORDER, id: 502,
    pickup_latitude: 25.047, pickup_longitude: 121.517 };
  assert.equal((await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [taipei])).length, 0);
  assert.equal(calls.eta, 0);
});

test("派單：ETA 快取命中不重打 API；失敗短快取", async () => {
  const { ctx, calls } = dispatchContext(15);
  await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [NEAR_ORDER]);
  await ctx.filterNearbyPickupOrders(DRIVER_NEAR, [NEAR_ORDER]);
  await ctx.filterNearbyPickupOrders(
    { ...DRIVER_NEAR, current_latitude: 22.681 }, [NEAR_ORDER]);
  assert.equal(calls.eta, 1);

  const failing = dispatchContext(new Error("Routes API 500"));
  // v5.11.61：ETA API 失敗改直線估算，近距仍派（不再整單不跳）
  assert.equal((await failing.ctx.filterNearbyPickupOrders(
    DRIVER_NEAR, [NEAR_ORDER])).length, 1);
  assert.equal((await failing.ctx.filterNearbyPickupOrders(
    DRIVER_NEAR, [NEAR_ORDER])).length, 1);
  assert.equal(failing.calls.eta, 1);
});

test("SSE 推播資格：離線/載客中/超距不推，線上近距才推", async () => {
  for (const status of ["offline", "busy"]) {
    const { ctx } = dispatchContext(10, {
      getDriverById: async () => ({ ...DRIVER_NEAR, status })
    });
    assert.equal(await ctx.driverCanReceiveOrder(7, NEAR_ORDER), null, status);
  }
  const far = dispatchContext(30, { getDriverById: async () => DRIVER_NEAR });
  assert.equal(await far.ctx.driverCanReceiveOrder(7, NEAR_ORDER), null);
  const near = dispatchContext(18, { getDriverById: async () => DRIVER_NEAR });
  assert.ok(await near.ctx.driverCanReceiveOrder(7, NEAR_ORDER));
  // 單人遞補派單：order_available 只推目前被派司機，不再廣播
  assert.ok(serverSource.includes("ensureDispatchOffer(event.new)"));
  assert.ok(serverSource.includes("notifyOfferedDriver(order, committed, eta)"));
});

// --- 防呆：連續未接自動下線 ---
function missContext() {
  return loadFunctions(baseContext({
    DRIVER_MISS_LIMIT: 5,
    DRIVER_MISS_WINDOW_MS: 15000
  }), ["parseDriverMissState", "driverMissEntry", "recordDriverMiss",
    "resetDriverMiss", "isFutureReservation", "evaluateOfferedTimeouts"]);
}

test("防呆：拒絕連續 5 次觸發自動下線，第 4 次不觸發", () => {
  const ctx = missContext();
  const state = {};
  for (let i = 1; i <= 4; i += 1) {
    const { entry, autoOffline } = ctx.recordDriverMiss(state, 7, 100 + i, "reject", 1000 * i);
    assert.equal(entry.count, i);
    assert.equal(autoOffline, false);
  }
  const fifth = ctx.recordDriverMiss(state, 7, 105, "reject", 5000);
  assert.equal(fifth.entry.count, 5);
  assert.equal(fifth.autoOffline, true);
  assert.ok(fifth.entry.auto_offline_reason.includes("連續 5 次"));
  assert.ok(fifth.entry.dismissed["105"]);
});

test("防呆：接單歸零、重新上線歸零並清拒絕清單", () => {
  const ctx = missContext();
  const state = {};
  for (let i = 1; i <= 5; i += 1) ctx.recordDriverMiss(state, 7, 100 + i, "reject", i);
  // 接單成功歸零（拒絕清單保留）
  let entry = ctx.resetDriverMiss(state, 7);
  assert.equal(entry.count, 0);
  assert.equal(entry.auto_offline_at, null);
  assert.ok(entry.dismissed["101"]);
  // 重新上線歸零並清拒絕清單
  for (let i = 1; i <= 5; i += 1) ctx.recordDriverMiss(state, 7, 200 + i, "timeout", i);
  entry = ctx.resetDriverMiss(state, 7, { clearDismissed: true });
  assert.equal(entry.count, 0);
  assert.deepEqual({ ...entry.dismissed }, {});
  assert.deepEqual({ ...entry.offered }, {});
});

test("防呆：15 秒邊界——14.999 秒不計、15 秒計、被接走/取消不計", () => {
  const ctx = missContext();
  const t0 = 1000000;
  const state = { "7": { count: 0, offered: { "501": t0, "502": t0, "503": t0 },
    dismissed: {}, history: [] } };
  const orders = {
    501: { id: 501, status: "pending" },
    502: { id: 502, status: "completed" }, // LINE 群組接走
    503: { id: 503, status: "cancelled" } // 客人取消
  };
  // 14.999 秒：pending 不計；已結案/取消只清 offered
  let results = ctx.evaluateOfferedTimeouts(state, orders, t0 + 14999);
  assert.equal(results.length, 0);
  assert.equal(state["7"].count, 0);
  assert.deepEqual(Object.keys(state["7"].offered), ["501"]);
  // 恰 15 秒：計一次
  results = ctx.evaluateOfferedTimeouts(state, orders, t0 + 15000);
  assert.equal(results.length, 1);
  assert.equal(results[0].orderId, 501);
  assert.equal(state["7"].count, 1);
  assert.deepEqual({ ...state["7"].offered }, {});
});

test("防呆：逾時連續 5 次自動下線；API 契約存在", () => {
  const ctx = missContext();
  const t0 = 2000000;
  const offered = {}; const orders = {};
  for (let i = 1; i <= 5; i += 1) {
    offered[String(600 + i)] = t0;
    orders[600 + i] = { id: 600 + i, status: "pending" };
  }
  const state = { "8": { count: 0, offered, dismissed: {}, history: [] } };
  const results = ctx.evaluateOfferedTimeouts(state, orders, t0 + 15000);
  assert.equal(results.length, 5);
  assert.equal(state["8"].count, 5);
  assert.equal(results.filter(r => r.autoOffline).length, 1);
  for (const route of ['"/api/driver/orders/:id/reject"',
    "handleDriverRejectOrder", "sweepDriverMissedOrders",
    "applyDriverAutoOffline", "driver_miss_state",
    "auto_offline_reason"]) {
    assert.ok(serverSource.includes(route), route);
  }
});
