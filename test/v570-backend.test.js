import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  cancellationFeeForFleet, rebateForFare, walletSummary, walletCanAcceptOrder,
  stripFleetPrefixFromLineId, buildArrivalMessage, shouldNotifyArrival,
  computeWaitingFee, evaluateUrge, waitingStatus, sanitizeTrack,
  validateChatInput, pruneOrderExtras, buildAdminEvent,
  TRACK_RETENTION_MS
} from "../src/v570.js";
import { meterRatesForFleet, computeMeterFare } from "../src/meter.js";

// v5.7.0 後端大改版情境測試（編號 S01–S72）：跳錶/抵達推播/催客等候費/
// 路線圖 3 天/聊天照片/儲值回金/後台事件/API 契約與既有流程不退化。
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async\s+)?function |^app\.|^const [A-Z_]+ =/m);
    vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}
const T0 = Date.parse("2026-12-21T00:00:00.000Z");
const iso = ms => new Date(ms).toISOString();

// ---- 跳錶 S01–S08 ----
for (const [i, fleet, rates] of [
  [1, "otz", { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 }],
  [2, "syd", { base_fare: 90, per_km: 20, per_minute: 2, min_fare: 150 }],
  [3, "ntr", { base_fare: 100, per_km: 20, per_minute: 2, min_fare: 120 }]
]) {
  test(`S0${i} 跳錶費率 ${fleet}`, () =>
    assert.deepEqual(meterRatesForFleet(fleet), rates));
}
test("S04 跳錶公式+進位十元+低消", () => {
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 10, durationMin: 20 }).amount, 300);
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 0.4, durationMin: 1 }).amount, 100);
  assert.equal(computeMeterFare({ fleet: "syd", distanceKm: 0.4, durationMin: 1 }).amount, 150);
});
test("S05 車型加價低消後加", () => {
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 0.4, durationMin: 1, surcharge: 350 }).amount, 450);
});
test("S06 跳錶髒資料不 NaN", () => {
  const r = computeMeterFare({ fleet: "otz", distanceKm: "x", durationMin: NaN, surcharge: -1 });
  assert.equal(r.amount, 100);
});
test("S07 complete 有軌跡以軌跡距離重算、不信任 App 金額", () => {
  assert.match(serverSource, /accumulateTrackMeters\(track\.points\) \/ 1000/);
  assert.match(serverSource, /distance_source: trackKm !== null \? "track" : "app"/);
  assert.doesNotMatch(serverSource, /meterInput\.amount/);
});
test("S08 complete 有上車時間以伺服器分鐘重算、等候費併入 final_fare", () => {
  assert.match(serverSource, /duration_source: boardedMinutes !== null \? "server" : "app"/);
  assert.match(serverSource, /const finalFare = baseFare \+ waiting\.waiting_fee/);
});

// ---- 抵達推播 S09–S16 ----
for (const [i, raw, expected] of [
  [9, "ntr:Uabc123", "Uabc123"], [10, "syd:Uxyz", "Uxyz"],
  [11, "Uplain", "Uplain"], [12, "OTZ：Ufull", "Ufull"]
]) {
  test(`S${i} 客人 id 剝除車隊前綴 ${raw}`, () =>
    assert.equal(stripFleetPrefixFromLineId(raw), expected));
}
test("S13 抵達訊息含車輛已抵達+車牌顏色+訂單號", () => {
  const text = buildArrivalMessage({ orderNoText: "SYD-000123", plate: "ABC-1234", color: "白色" });
  assert.match(text, /車輛已抵達/);
  assert.match(text, /ABC-1234\/白色/);
  assert.match(text, /SYD-000123/);
});
test("S14 抵達推播防重複：已送出/無客人不再推", () => {
  assert.equal(shouldNotifyArrival({ arrived_notify_status: "sent" }).notify, false);
  assert.equal(shouldNotifyArrival({ arrived_notify_status: "skipped_no_customer" }).notify, false);
});
test("S15 抵達推播失敗可重試、上限 3 次", () => {
  assert.equal(shouldNotifyArrival(
    { arrived_notify_status: "failed", arrived_notify_attempts: 1 }).notify, true);
  assert.equal(shouldNotifyArrival(
    { arrived_notify_status: "failed", arrived_notify_attempts: 3 }).notify, false);
  assert.equal(shouldNotifyArrival({}).notify, true);
});
test("S16 arrived 用訂單車隊 token 推播、失敗不擋流程", () => {
  assert.match(serverSource, /action === "arrived"/);
  assert.match(serverSource, /stripFleetPrefixFromLineId\(order\.customer_line_id\)/);
  assert.match(serverSource, /\{ orderId: order\.id, fleet \}\)/);
  assert.match(serverSource, /arrived_notify_status = notifyStatus/);
});

// ---- 催客等候 S17–S28 ----
const arrivedExtras = { arrived_at: iso(T0), urge_count: 0, urge_at: [] };
test("S17 抵達 5 分鐘緩衝內催客拒絕並給 retry_after", () => {
  const v = evaluateUrge(arrivedExtras, T0 + 4 * 60000);
  assert.equal(v.ok, false);
  assert.equal(v.code, "WAITING_BUFFER");
  assert.equal(v.retry_after_seconds, 60);
});
test("S18 緩衝後第一次催客成功", () => {
  assert.deepEqual(evaluateUrge(arrivedExtras, T0 + 5 * 60000),
    { ok: true, urge_count: 1 });
});
test("S19 第二次催客間隔未滿 2 分鐘拒絕", () => {
  const extras = { ...arrivedExtras, urge_count: 1, urge_at: [iso(T0 + 5 * 60000)] };
  const v = evaluateUrge(extras, T0 + 6 * 60000);
  assert.equal(v.ok, false);
  assert.equal(v.code, "URGE_TOO_SOON");
});
test("S20 第二次催客間隔足夠成功、第三次達上限拒絕", () => {
  const one = { ...arrivedExtras, urge_count: 1, urge_at: [iso(T0 + 5 * 60000)] };
  assert.equal(evaluateUrge(one, T0 + 7 * 60000).urge_count, 2);
  const two = { ...arrivedExtras, urge_count: 2,
    urge_at: [iso(T0 + 5 * 60000), iso(T0 + 8 * 60000)] };
  assert.equal(evaluateUrge(two, T0 + 12 * 60000).code, "URGE_LIMIT");
});
test("S21 未抵達/已上車不可催客", () => {
  assert.equal(evaluateUrge({}, T0).code, "NOT_ARRIVED");
  assert.equal(evaluateUrge(
    { ...arrivedExtras, boarded_at: iso(T0 + 60000) }, T0 + 600000).code,
    "ALREADY_BOARDED");
});
test("S22 等候費第一次催客後起算、每分鐘 2 元、不足一分鐘以一分鐘計", () => {
  assert.deepEqual(computeWaitingFee(
    { firstUrgeAt: iso(T0), endedAt: iso(T0 + 7 * 60000) }),
    { waiting_minutes: 7, waiting_fee: 14 });
  assert.deepEqual(computeWaitingFee(
    { firstUrgeAt: iso(T0), endedAt: iso(T0 + 30000) }),
    { waiting_minutes: 1, waiting_fee: 2 });
});
test("S23 未催客等候費為 0、上限 120 分鐘", () => {
  assert.equal(computeWaitingFee({ endedAt: iso(T0) }).waiting_fee, 0);
  assert.equal(computeWaitingFee(
    { firstUrgeAt: iso(T0), endedAt: iso(T0 + 999 * 60000) }).waiting_fee, 240);
});
test("S24 總等候逾 15 分鐘才可取消（邊界）", () => {
  assert.equal(waitingStatus(arrivedExtras, T0 + 15 * 60000).can_cancel_waiting, false);
  assert.equal(waitingStatus(arrivedExtras, T0 + 15 * 60000 + 1000).can_cancel_waiting, true);
  assert.equal(waitingStatus(
    { ...arrivedExtras, boarded_at: iso(T0 + 60000) },
    T0 + 20 * 60000).can_cancel_waiting, false);
});
for (const [i, fleet, fee] of [[25, "syd", 200], [26, "ntr", 200], [27, "otz", 0]]) {
  test(`S${i} 等候取消費 ${fleet}=${fee}（只記錄）`, () =>
    assert.equal(cancellationFeeForFleet(fleet), fee));
}
test("S28 urge/cancel 流程接線：後台事件+取消費記錄不自動收費", () => {
  assert.match(serverSource, /action === "urge"/);
  assert.match(serverSource, /emitAdminEvent\("urge"/);
  assert.match(serverSource, /cancellation_reason = "waiting_timeout"/);
  assert.match(serverSource, /只記錄，未自動收費/);
  assert.match(serverSource, /emitAdminEvent\("waiting_cancelled"/);
});

// ---- 路線圖 S29–S35 ----
test("S29 軌跡清理保留合法點、丟棄非法座標", () => {
  const r = sanitizeTrack([
    { lat: 22.46, lng: 120.45, at: T0 },
    { lat: 999, lng: 120.45, at: T0 + 3000 },
    { lat: 22.47, lng: 120.45, at: "bad" },
    { latitude: 22.48, longitude: 120.46, timestamp: iso(T0 + 6000), accuracy: 8 }
  ]);
  assert.equal(r.points.length, 2);
  assert.equal(r.rejected, 2);
  assert.equal(r.points[1].accuracy, 8);
});
test("S30 軌跡超量等距抽稀至 2000 點保留起訖", () => {
  const points = Array.from({ length: 5000 }, (_, i) => ({
    lat: 22.46 + i * 0.00001, lng: 120.45, at: T0 + i * 1000 }));
  const r = sanitizeTrack(points);
  assert.equal(r.points.length, 2000);
  assert.equal(r.points[0].at, T0);
  assert.equal(r.points[1999].at, T0 + 4999000);
});
test("S31 軌跡上傳筆數硬上限與保存接線", () => {
  assert.match(serverSource, /rawPoints\.length > TRACK_MAX_INPUT_POINTS/);
  assert.match(serverSource, /action: "order\.track"/);
  assert.match(serverSource, /expires_at: new Date\(Date\.parse\(nowIso\) \+ TRACK_RETENTION_MS\)/);
});
test("S32 訂單附加狀態完成逾 3 天清理、未完成保留", () => {
  const { state, pruned } = pruneOrderExtras({
    1: { finished_at: iso(T0), updated_at: iso(T0) },
    2: { finished_at: iso(T0 + TRACK_RETENTION_MS), updated_at: iso(T0) },
    3: { arrived_at: iso(T0), updated_at: iso(T0 + TRACK_RETENTION_MS) }
  }, T0 + TRACK_RETENTION_MS + 1000);
  assert.equal(pruned, 1);
  assert.deepEqual(Object.keys(state).sort(), ["2", "3"]);
});
test("S33 每日清理擴充刪除逾期軌跡", () => {
  assert.match(serverSource, /deleteExpiredAuditRecords\(\s*"order\.track", trackCutoff\)/);
  assert.match(dbSource, /export async function deleteExpiredAuditRecords/);
  assert.match(serverSource, /setInterval\(runOrderCleanup, 24 \* 60 \* 60 \* 1000\)/);
});
test("S34 後台路線圖 API 與 canvas 繪圖", () => {
  assert.match(serverSource, /app\.get\("\/api\/admin\/orders\/:id\/track", adminAuth/);
  assert.match(adminHtml, /trackCanvas/);
  assert.match(adminHtml, /function drawTrack/);
  assert.match(adminHtml, /viewTrack/);
});
test("S35 無軌跡回 404 說明 3 天刪除", () => {
  assert.match(serverSource, /無保存的路線軌跡（未上傳或已超過 3 天刪除）/);
});

// ---- 聊天照片 S36–S45 ----
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 2)]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(50, 3)]);
test("S36 聊天純文字成功、空訊息拒絕", () => {
  assert.equal(validateChatInput({ text: "  我在路口  " }).text, "我在路口");
  assert.ok(validateChatInput({}).error);
  assert.ok(validateChatInput({ text: "   " }).error);
});
test("S37 聊天文字上限 1000 字", () => {
  assert.ok(validateChatInput({ text: "字".repeat(1001) }).error);
  assert.equal(validateChatInput({ text: "字".repeat(1000) }).text.length, 1000);
});
for (const [i, mime, bytes] of [
  [38, "image/jpeg", jpeg], [39, "image/png", png], [40, "image/webp", webp]
]) {
  test(`S${i} 聊天照片 ${mime} 接受`, () => {
    const r = validateChatInput({ image_mime: mime, image_base64: bytes.toString("base64") });
    assert.equal(r.image.mime, mime);
    assert.equal(r.image.size, bytes.length);
  });
}
test("S41 聊天照片拒絕 gif 與偽造型別（magic bytes 不符）", () => {
  assert.ok(validateChatInput(
    { image_mime: "image/gif", image_base64: jpeg.toString("base64") }).error);
  assert.ok(validateChatInput(
    { image_mime: "image/png", image_base64: jpeg.toString("base64") }).error);
  assert.ok(validateChatInput(
    { image_mime: "image/jpeg", image_base64: "!!!not-base64!!!" }).error);
});
test("S42 聊天照片超過 1MB 拒絕、剛好 1MB 接受", () => {
  const big = Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(1024 * 1024, 1)]);
  assert.ok(validateChatInput(
    { image_mime: "image/jpeg", image_base64: big.toString("base64") }).error);
  const exact = Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(1024 * 1024 - 4, 1)]);
  assert.equal(validateChatInput(
    { image_mime: "image/jpeg", image_base64: exact.toString("base64") }).image.size,
    1024 * 1024);
});
test("S43 聊天照片 data_url 形式接受", () => {
  const r = validateChatInput({
    image_data_url: `data:image/png;base64,${png.toString("base64")}` });
  assert.equal(r.image.mime, "image/png");
});
test("S44 聊天 API 契約：司機/後台 GET+POST 與權限", () => {
  assert.match(serverSource, /app\.get\("\/api\/driver\/orders\/:id\/chat", driverJwtAuth/);
  assert.match(serverSource, /app\.post\("\/api\/driver\/orders\/:id\/chat", driverJwtAuth/);
  assert.match(serverSource, /app\.get\("\/api\/admin\/orders\/:id\/chat", adminAuth/);
  assert.match(serverSource, /app\.post\("\/api\/admin\/orders\/:id\/chat", adminAuth/);
  assert.match(serverSource, /這不是您的訂單/);
});
test("S45 聊天未讀計數與即時推播接線", () => {
  assert.match(serverSource, /extras\.chat_unread_admin = \(Number\(extras\.chat_unread_admin\) \|\| 0\) \+ 1/);
  assert.match(serverSource, /extras\.chat_unread_driver = \(Number\(extras\.chat_unread_driver\) \|\| 0\) \+ 1/);
  assert.match(serverSource, /emitAdminEvent\("chat_message"/);
  assert.match(serverSource, /type: "chat_message", order_id/);
  assert.match(serverSource, /chatRateLimited/);
});

// ---- 儲值回金 S46–S60 ----
for (const [i, fare, rebate] of [
  [46, 0, 0], [47, 99, 0], [48, 100, 10], [49, 199, 10],
  [50, 200, 20], [51, 1050, 100], [52, "x", 0]
]) {
  test(`S${i} 回金計算 fare=${fare} → ${rebate}`, () =>
    assert.equal(rebateForFare(fare), rebate));
}
test("S53 錢包摘要低餘額與可接單門檻", () => {
  assert.deepEqual(walletSummary(0), { balance: 0, low_balance: true, can_accept: false });
  assert.deepEqual(walletSummary(99), { balance: 99, low_balance: true, can_accept: true });
  assert.deepEqual(walletSummary(100), { balance: 100, low_balance: false, can_accept: true });
  assert.equal(walletSummary(-50).can_accept, false);
});
test("S54 餘額不足扣預估回金不可接、剛好足夠可接", () => {
  assert.equal(walletCanAcceptOrder(10, 500).ok, false); // 預估回金 50
  assert.equal(walletCanAcceptOrder(50, 500).ok, true);
  assert.equal(walletCanAcceptOrder(0, 50).ok, false); // 餘額 0 一律擋
  assert.equal(walletCanAcceptOrder(5, null).ok, true); // 無預估只看 >0
});
test("S55 錢包異動：加值/扣回金/跨低餘額門檻/明細", () => {
  const ctx = loadFunctions(vm.createContext({
    console, walletSummary
  }), ["walletEntry", "applyWalletTransaction"]);
  const state = { wallets: {}, extras: {} };
  const topup = ctx.applyWalletTransaction(state, 7,
    { type: "topup", amount: 120, actor: "admin", note: "現金" });
  assert.equal(topup.balance, 120);
  assert.equal(topup.crossed_low_balance, false);
  const rebate = ctx.applyWalletTransaction(state, 7,
    { type: "rebate", amount: -30, order_id: 99, fare: 350 });
  assert.equal(rebate.balance, 90);
  assert.equal(rebate.low_balance, true);
  assert.equal(rebate.crossed_low_balance, true);
  assert.equal(state.wallets["7"].transactions.length, 2);
  assert.equal(state.wallets["7"].transactions[1].order_id, 99);
});
test("S56 錢包明細上限 100 筆", () => {
  const ctx = loadFunctions(vm.createContext({ console, walletSummary }),
    ["walletEntry", "applyWalletTransaction"]);
  const state = { wallets: {}, extras: {} };
  for (let i = 0; i < 105; i += 1) {
    ctx.applyWalletTransaction(state, 1, { type: "topup", amount: 1 });
  }
  assert.equal(state.wallets["1"].balance, 105);
  assert.equal(state.wallets["1"].transactions.length, 100);
});
test("S57 接單餘額不足擋下（403 WALLET_INSUFFICIENT）", () => {
  assert.match(serverSource, /code: "WALLET_INSUFFICIENT", wallet,/);
  assert.match(serverSource, /儲值餘額不足，無法接單，請聯絡車隊後台加值/);
});
test("S58 派單過濾：20 分鐘推播/列表/預約專區都過濾餘額不足", () => {
  // v5.7.4：列表/預約逐單依訂單車隊規則，推播/接單走 walletCheckForOrder
  const filters = serverSource.match(/walletCanAcceptOrder\(wallet\.balance, order\.estimated_fare,/g) || [];
  const checks = serverSource.match(/walletCheckForOrder\(wallet\.balance, order\)/g) || [];
  assert.ok(filters.length + checks.length >= 3,
    `filters=${filters.length} checks=${checks.length}`);
});
test("S59 錢包 API 契約：App 查餘額/後台加值/後台明細", () => {
  assert.match(serverSource, /app\.get\("\/api\/driver\/wallet", driverJwtAuth/);
  assert.match(serverSource, /app\.get\("\/api\/admin\/drivers\/:id\/wallet", adminAuth/);
  assert.match(serverSource, /app\.post\("\/api\/admin\/drivers\/:id\/wallet\/topup", adminAuth/);
  assert.match(serverSource, /low_balance/);
  assert.match(serverSource, /action: "wallet\.topup"/);
  assert.match(serverSource, /action: "wallet\.rebate"/);
});
test("S60 回金扣款冪等（同訂單只扣一次）+後台完成同扣", () => {
  assert.match(serverSource, /if \(extras\.rebate\) return;/);
  assert.match(serverSource, /deductRebateForOrder\(updated, finalFare\)/);
  assert.match(serverSource, /deductRebateForOrder\(updated,\s*\n?\s*Number\(updated\.final_fare/);
});

// ---- 後台事件 S61–S66 ----
test("S61 後台事件形狀", () => {
  const e = buildAdminEvent("urge", { order_id: 5, driver_id: 7,
    title: "司機催客", message: "第 1 次", extra: { urge_count: 1 } });
  assert.equal(e.type, "urge");
  assert.equal(e.order_id, 5);
  assert.equal(e.urge_count, 1);
  assert.ok(Date.parse(e.at));
});
test("S62 後台事件 SSE 只推 admin、緩衝最新在前上限 200", () => {
  const sent = [];
  const ctx = loadFunctions(vm.createContext({
    console, buildAdminEvent,
    adminEventBuffer: [],
    realtimeClients: new Map([
      [{ write: m => sent.push(["admin", m]) }, { isAdmin: true }],
      [{ write: m => sent.push(["driver", m]) }, { isAdmin: false, driverId: 7 }]
    ])
  }), ["broadcastAdminEvent", "emitAdminEvent"]);
  for (let i = 0; i < 205; i += 1) {
    ctx.emitAdminEvent("urge", { order_id: i, title: "t", message: "m" });
  }
  assert.equal(sent.length, 205);
  assert.ok(sent.every(([who]) => who === "admin"));
  assert.match(sent[0][1], /"type":"admin_event"/);
});
test("S63 低餘額提醒節流（10 分鐘一次、force 立即）", () => {
  const events = [];
  const ctx = loadFunctions(vm.createContext({
    console, lowBalanceAlertAt: new Map(),
    emitAdminEvent: (type, fields) => events.push({ type, ...fields }),
    orderNo: () => "OTZ-000001"
  }), ["maybeEmitLowBalance"]);
  const driver = { id: 7, name: "阿明" };
  const wallet = { balance: 50, low_balance: true };
  ctx.maybeEmitLowBalance(driver, wallet);
  ctx.maybeEmitLowBalance(driver, wallet);
  assert.equal(events.length, 1);
  ctx.maybeEmitLowBalance(driver, wallet, null, true);
  assert.equal(events.length, 2);
  ctx.maybeEmitLowBalance(driver, { balance: 500, low_balance: false }, null, true);
  assert.equal(events.length, 2);
});
test("S64 後台事件來源齊全：聊天/催客/低餘額/抵達/完成/取消/加值", () => {
  for (const type of ["chat_message", "urge", "low_balance", "arrived",
    "arrived_notify_failed", "order_completed", "waiting_cancelled",
    "wallet_topup"]) {
    assert.ok(serverSource.includes(`"${type}"`), type);
  }
  assert.match(serverSource, /app\.get\("\/api\/admin\/events", adminAuth/);
});
test("S65 後台 UI：事件區/聊天回覆/加值/查看訂單", () => {
  assert.match(adminHtml, /id="eventsPanel"/);
  assert.match(adminHtml, /function renderAdminEvents/);
  assert.match(adminHtml, /回覆聊天/);
  assert.match(adminHtml, /立即加值/);
  assert.match(adminHtml, /function openChat/);
  assert.match(adminHtml, /function sendChat/);
  assert.match(adminHtml, /function topupWallet/);
  assert.match(adminHtml, /function showWallet/);
});
test("S66 後台司機卡顯示餘額、訂單卡顯示催客/未讀/路線圖", () => {
  assert.match(adminHtml, /儲值餘額/);
  assert.match(adminHtml, /wallet_low_balance/);
  assert.match(adminHtml, /chat_unread_count/);
  assert.match(adminHtml, /has_track/);
  assert.match(adminHtml, /cancellation_fee/);
});

// ---- API 契約/不退化 S67–S72 ----
test("S67 司機訂單摘要含 meter/wallet/arrived/urge/waiting/未讀", () => {
  const ctx = loadFunctions(vm.createContext({
    console,
    orderFleet: o => o.fleet || "otz",
    fleetBrand: () => "OTZ車隊",
    orderNo: o => `OTZ-${String(o.id).padStart(6, "0")}`,
    dispatchSettings: () => ({ rate: "60/20/2", group_rate: "50/20/2", return_bonus: 20 }),
    sanitizeRideDetailsForDispatch: d => d || "",
    meterRatesForFleet, parseOrderSurcharge: () => 100, waitingStatus
  }), ["driverOrderSummary"]);
  const summary = ctx.driverOrderSummary(
    { id: 9, fleet: "otz", status: "accepted", pickup: "A", destination: "B",
      ride_details: "", estimated_fare: 300 },
    { arrived_at: iso(T0), urge_count: 1, first_urge_at: iso(T0 + 300000),
      chat_unread_driver: 2 },
    { balance: 80, low_balance: true, can_accept: true });
  assert.equal(summary.meter.base_fare, 60);
  assert.equal(summary.meter.surcharge, 100);
  assert.equal(summary.arrived_at, iso(T0));
  assert.equal(summary.urge_count, 1);
  assert.equal(summary.chat_unread_count, 2);
  assert.equal(summary.wallet.balance, 80);
  assert.ok(summary.waiting);
  assert.equal(summary.customer_phone, undefined);
  assert.equal(summary.customer_line_id, undefined);
});
test("S68 訂單路徑 body 上限 3MB（照片/軌跡）、其餘 100kb", () => {
  assert.match(serverSource,
    /app\.use\(\["\/api\/driver\/orders", "\/api\/admin\/orders"\],\s*\n?\s*express\.json\(\{ limit: "3mb" \}\)\)/);
  assert.match(serverSource, /express\.json\(\{ limit: "100kb" \}\)/);
});
test("S69 錢包/附加狀態 settings 不外洩到後台設定 API", () => {
  assert.match(serverSource, /DRIVER_WALLETS_SETTING, ORDER_EXTRAS_SETTING/);
  assert.match(serverSource, /INTERNAL_SETTINGS_KEYS/);
});
test("S70 刪除全部司機一併清空錢包", () => {
  assert.match(serverSource, /updateSetting\(DRIVER_WALLETS_SETTING, \{\}\)/);
});
test("S71 既有流程不退化：claim/start/boarded/complete/reject 路由保留", () => {
  for (const route of ["/api/driver/orders/:id/claim",
    "/api/driver/orders/:id/action", "/api/driver/orders/:id/reject",
    "/api/driver/reservations", "/api/driver/income", "/api/driver/me"]) {
    assert.ok(serverSource.includes(route), route);
  }
  assert.match(serverSource, /action === "start"/);
  assert.match(serverSource, /action === "boarded"/);
  assert.match(serverSource, /action === "complete"/);
});
test("S72 v570 狀態解析髒資料退回空物件", () => {
  const ctx = loadFunctions(vm.createContext({ console,
    DRIVER_WALLETS_SETTING: "driver_wallets_v570",
    ORDER_EXTRAS_SETTING: "order_extras_v570" }),
    ["parseV570State", "walletEntry", "orderExtrasEntry"]);
  assert.equal(JSON.stringify(ctx.parseV570State(null)),
    JSON.stringify({ wallets: {}, extras: {} }));
  assert.equal(JSON.stringify(ctx.parseV570State(
    { driver_wallets_v570: "not-json", order_extras_v570: [1] })),
    JSON.stringify({ wallets: {}, extras: {} }));
  const state = ctx.parseV570State({
    driver_wallets_v570: JSON.stringify({ 7: { balance: 50 } }) });
  assert.equal(ctx.walletEntry(state, 7).balance, 50);
  assert.equal(ctx.walletEntry(state, 8).balance, 0);
});

// ---- 單人遞補派單 S73–S88 ----
import {
  rankDispatchCandidates, offerIsActive, makeDispatchOffer, markOfferTried
} from "../src/v570.js";
const ORDER_NEAR = { id: 1, status: "pending", estimated_fare: 300,
  pickup_latitude: 22.687, pickup_longitude: 120.307 };
const mkDriver = (id, lat, lng, extra = {}) => ({
  id, is_active: true, status: "available",
  current_latitude: lat, current_longitude: lng, ...extra });
const RICH = { 1: 500, 2: 500, 3: 500, 4: 500, 5: 500 };

test("S73 遞補排序：最近的先派", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.75, 120.35), mkDriver(2, 22.688, 120.308),
    mkDriver(3, 22.71, 120.32)], ORDER_NEAR, { walletBalances: RICH });
  assert.deepEqual(ranked.map(r => r.driver_id), [2, 3, 1]);
});
test("S74 餘額不足司機跳過不派（即使最近）", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308), mkDriver(2, 22.71, 120.32)],
    ORDER_NEAR, { walletBalances: { 1: 10, 2: 500 } }); // 回金預估 30
  assert.deepEqual(ranked.map(r => r.driver_id), [2]);
});
test("S75 已拒絕/逾時者不再派同一張", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308), mkDriver(2, 22.71, 120.32)],
    ORDER_NEAR, { tried: { 1: "rejected" }, walletBalances: RICH });
  assert.deepEqual(ranked.map(r => r.driver_id), [2]);
});
test("S76 離線/載客/停用/無定位不派", () => {
  const ranked = rankDispatchCandidates([
    mkDriver(1, 22.688, 120.308, { status: "offline" }),
    mkDriver(2, 22.688, 120.308, { status: "busy" }),
    mkDriver(3, 22.688, 120.308, { is_active: false }),
    mkDriver(4, null, null),
    mkDriver(5, 22.70, 120.32)], ORDER_NEAR, { walletBalances: RICH });
  assert.deepEqual(ranked.map(r => r.driver_id), [5]);
});
test("S77 超距（bbox/40km 外）不派、無上車座標不派", () => {
  assert.deepEqual(rankDispatchCandidates(
    [mkDriver(1, 25.047, 121.517)], ORDER_NEAR,
    { walletBalances: RICH }), []);
  assert.deepEqual(rankDispatchCandidates(
    [mkDriver(1, 22.688, 120.308)],
    { ...ORDER_NEAR, pickup_latitude: null },
    { walletBalances: RICH }), []);
});
test("S78 派單狀態：15 秒倒計時、逾時失效", () => {
  const offer = makeDispatchOffer(null, 7, T0);
  assert.equal(offer.current_driver_id, 7);
  assert.equal(offer.attempt, 1);
  assert.equal(Date.parse(offer.deadline_at) - T0, 15000);
  assert.equal(offerIsActive(offer, T0 + 14999), true);
  assert.equal(offerIsActive(offer, T0 + 15000), false);
});
test("S79 遞補順序：第 1 位逾時→第 2 位、attempt 遞增、tried 記錄", () => {
  const first = makeDispatchOffer(null, 7, T0);
  const second = makeDispatchOffer(first, 8, T0 + 15000);
  assert.equal(second.current_driver_id, 8);
  assert.equal(second.attempt, 2);
  assert.equal(second.tried["7"], "timeout");
});
test("S80 拒絕標記後遞補、不覆寫拒絕原因", () => {
  const first = makeDispatchOffer(null, 7, T0);
  const rejected = markOfferTried(first, 7, "rejected", T0 + 3000);
  assert.equal(rejected.current_driver_id, null);
  const second = makeDispatchOffer(rejected, 8, T0 + 3000);
  assert.equal(second.tried["7"], "rejected");
  assert.equal(second.attempt, 2);
});
test("S81 全部派完 → exhausted 回尋車中", () => {
  const first = makeDispatchOffer(null, 7, T0);
  const done = makeDispatchOffer(
    markOfferTried(first, 7, "rejected"), null, T0 + 3000);
  assert.equal(done.status, "exhausted");
  assert.equal(done.current_driver_id, null);
  assert.equal(offerIsActive(done, T0 + 4000), false);
});
test("S82 競態：同時只派一人（提交時驗證狀態未被推進）", () => {
  assert.match(serverSource, /狀態已被其他流程推進/);
  assert.match(serverSource, /offerIsActive\(current, Date\.now\(\)\)/);
  assert.match(serverSource, /withDispatchOffers\(async fresh => \{/);
});
test("S83 接單硬規則：只有目前被派司機可接（NOT_OFFERED）", () => {
  assert.match(serverSource, /code: "NOT_OFFERED"/);
  assert.match(serverSource, /此訂單目前未派給您（單人遞補派單中）/);
});
test("S84 拒絕立即遞補、未被派者拒絕不計次", () => {
  assert.match(serverSource, /advanceDispatchOffer\(order, req\.driver\.driverId, "rejected"\)/);
  assert.match(serverSource, /此訂單目前未派給您，不計次/);
});
test("S85 逾時掃描遞補＋連續未接計次", () => {
  assert.match(serverSource, /sweepDispatchOffers\(\)\.catch/);
  assert.match(serverSource, /recordDriverMiss\(state, expiredDriverId, order\.id, "timeout"\)/);
  assert.match(serverSource, /notifyOfferRemoved\(order\.id, expiredDriverId, "timeout"\)/);
});
test("S86 派完擴大通知 LINE 群組＋後台事件（10 分鐘防重複）", () => {
  assert.match(serverSource, /emitAdminEvent\("dispatch_exhausted"/);
  assert.match(serverSource, /擴大派單（App 司機皆未接）/);
  assert.match(serverSource, /pushDispatchLineMessages\(groupIds, text/);
  assert.match(serverSource, /10 \* 60 \* 1000/);
});
test("S87 後台顯示派給誰/第幾位/倒計時", () => {
  assert.match(serverSource, /dispatch_offer: offer \? \{/);
  assert.match(serverSource, /current_driver_name/);
  assert.match(serverSource, /countdown_seconds/);
  assert.match(adminHtml, /data-deadline/);
  assert.match(adminHtml, /倒計時/);
});
test("S88 司機列表只顯示派給我的＋離線釋放遞補＋上線補派", () => {
  assert.match(serverSource,
    /Number\(offer\.current_driver_id\) === Number\(driver\.id\)/);
  assert.match(serverSource, /releaseDriverOffers\(req\.driver\.driverId, status\)/);
  assert.match(serverSource, /dispatch_attempt: offer\.attempt/);
  assert.match(serverSource, /type: "order_removed"/);
});
