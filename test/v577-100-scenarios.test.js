// v5.7.7 全功能 100 情境（本機 mock，不碰正式 DB / 不打外部 API）。
// 涵蓋：客服報價14 三車隊12 派單遞補12 跳錶10 催客8 回金儲值10
// 聊天8 路線圖6 監控8 註冊登入6 後台6 = 100。
// 純邏輯直接執行；server-only 流程以原始碼契約檢查（沿用既有測試慣例）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculateFare, calculateDonggangTownFare, isDonggangNightFareTime, isDonggangTownTrip } from "../src/fare.js";
import { parseRideRequest, parseReservationText, classifyRideSchedule, isPaymentNoticeText } from "../src/parser.js";
import { shouldEscalateByRule, sanitizeAiResult, parseAiResponse, extractAiAmounts } from "../src/ai.js";
import { parseVehicleRequirement, computeVehicleSurcharge, mergeVehicleRequirement } from "../src/vehicle-surcharge.js";
import {
  fleetFareSettings, fleetDispatchSettings, orderFleet, applyFleetBrand,
  fleetCustomerLineId, parseFleetSelection, parseFleetFilter, driverFleet,
  driverCanTakeOrderFleet, normalizeFleetRebateInput, parseFleetRebateSettings,
  filterByFleet, summarizeFleetStats, getFleetChannelConfig
} from "../src/fleets.js";
import { quoteFlex, orderNo } from "../src/messages.js";
import { computeMeterFare, meterRatesForFleet, parseOrderSurcharge, accumulateTrackMeters } from "../src/meter.js";
import * as v570 from "../src/v570.js";
import { evaluateMonitor, summarizeHealth, compareVersions, buildVersionInfo, shouldEmitAlert } from "../src/monitor.js";
import { maskLineUserId, customerIdentityKey } from "../src/customer-identity.js";
import { sanitizeDispatchField } from "../src/group-intake.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const T0 = Date.parse("2026-12-21T00:00:00.000Z");
const iso = ms => new Date(ms).toISOString();
const {
  rankDispatchCandidates, makeDispatchOffer, markOfferTried, offerIsActive,
  evaluateUrge, waitingStatus, computeWaitingFee, rebateForFare,
  walletSummary, walletCanAcceptOrder, validateChatInput, sanitizeTrack,
  buildArrivalMessage, shouldNotifyArrival, stripFleetPrefixFromLineId,
  pruneOrderExtras, buildAdminEvent, cancellationFeeForFleet
} = v570;

// ---------- 客服報價 S001–S014 ----------
test("S001 客服報價：請問東港到左營高鐵多少錢→正確解析上下車", () => {
  assert.deepEqual(parseRideRequest("請問東港到左營高鐵多少錢"),
    { pickup: "東港", destination: "左營高鐵", passengers: null, rideTime: "" });
});
test("S002 客服報價：OTZ 10km/20分=300、短程套低消100", () => {
  const s = fleetFareSettings({}, "otz", {});
  assert.equal(calculateFare(10, 20, 0, s).estimatedFare, 300);
  assert.equal(calculateFare(0.5, 2, 0, s).estimatedFare, 100);
});
test("S003 客服報價：髒距離/時間/設定不產生 NaN 車資", () => {
  const f = calculateFare("x", NaN, -5, { base_fare: "abc", per_km: NaN });
  assert.ok(Number.isFinite(f.estimatedFare) && f.estimatedFare >= 100);
});
test("S004 客服報價：異常巨大距離/時間有上限，不報天價", () => {
  const f = calculateFare(1e9, 1e9, 0, {});
  assert.ok(f.estimatedFare <= 60 + 500 * 20 + 1440 * 2 + 10, `got ${f.estimatedFare}`);
});
test("S005 客服報價：東港鎮內深夜00-06固定150、白天不適用", () => {
  assert.equal(isDonggangTownTrip("屏東縣東港鎮中山路", "東港鎮碼頭"), true);
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T21:30:00Z")), true); // 台北05:30
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T22:00:00Z")), false); // 台北06:00
  assert.equal(calculateDonggangTownFare({}).estimatedFare, 150);
});
test("S006 客服報價：七人座+350、五人以上不另收", () => {
  const req = parseVehicleRequirement("七人座 6個人");
  assert.equal(computeVehicleSurcharge(req).total, 350);
});
test("S007 客服報價：休旅+100 與五人以上+100 疊加=200", () => {
  assert.equal(computeVehicleSurcharge(parseVehicleRequirement("休旅車 5個人")).total, 200);
});
test("S008 客服報價：不要七人座改一般車→取消加價", () => {
  const merged = mergeVehicleRequirement(
    parseVehicleRequirement("七人座"), parseVehicleRequirement("不要七人座，改一般車"));
  assert.equal(computeVehicleSurcharge(merged).total, 0);
});
test("S009 客服：AI 自行報總價600被攔、參數說明放行", () => {
  assert.match(sanitizeAiResult({ reply: "這趟600元", intent: "fare_quote", escalate: false }, "多少錢").reply, /試算/);
  assert.equal(sanitizeAiResult({ reply: "起跳60元，每公里20元，低消100元", intent: "fare_quote", escalate: false }, "怎麼計費").reply,
    "起跳60元，每公里20元，低消100元");
});
test("S010 客服：AI 假派車宣稱被攔（已派車/司機在路上）", () => {
  const r = sanitizeAiResult({ reply: "已幫您派車，司機在路上", intent: "booking", escalate: false }, "叫車");
  assert.doesNotMatch(r.reply, /已幫您派車|在路上/);
});
test("S011 客服：來回包車/議價/8人座/聯絡客服轉真人、一般叫車不轉", () => {
  for (const t of ["來回包車多少", "便宜一點", "8人座有嗎", "我要聯絡客服", "免費載我"])
    assert.equal(shouldEscalateByRule(t), true, t);
  assert.equal(shouldEscalateByRule("東港到左營高鐵"), false);
  assert.equal(shouldEscalateByRule("取消免費嗎"), false);
});
test("S012 客服：付款通知不判叫車", () => {
  assert.equal(isPaymentNoticeText("已轉帳500元"), true);
  assert.equal(isPaymentNoticeText("我要叫車 東港到高鐵"), false);
});
test("S013 客服：預約明天早上4:30正確換算台北時間", () => {
  const r = parseReservationText("明天早上4:30", new Date("2026-12-21T00:00:00+08:00"));
  assert.equal(r.scheduledAt, "2026-12-21T20:30:00.000Z");
});
test("S014 客服：昨天/上週/去年預約不默默改成未來日期", () => {
  const now = new Date("2026-12-21T12:00:00+08:00");
  for (const t of ["昨天早上8點", "上星期五晚上8點", "去年12月25日早上8點"]) {
    const r = parseReservationText(t, now);
    assert.ok(!r?.scheduledAt || Date.parse(r.scheduledAt) < now.getTime(),
      `${t} -> ${r?.scheduledAt}`);
    assert.throws(() => classifyRideSchedule(r?.rideTime || t, now, r?.scheduledAt || null));
  }
});

// ---------- 三車隊 S015–S026 ----------
test("S015 三車隊：客人費率 OTZ60/100 SYD90/150 NTR100/120（起跳/低消）", () => {
  const pick = f => { const s = fleetFareSettings({}, f, {}); return [s.base_fare, s.min_fare]; };
  assert.deepEqual(pick("otz"), [60, 100]);
  assert.deepEqual(pick("syd"), [90, 150]);
  assert.deepEqual(pick("ntr"), [100, 120]);
});
test("S016 三車隊：同路線10km/20分報價 OTZ300 SYD330 NTR340", () => {
  assert.equal(calculateFare(10, 20, 0, fleetFareSettings({}, "otz", {})).estimatedFare, 300);
  assert.equal(calculateFare(10, 20, 0, fleetFareSettings({}, "syd", {})).estimatedFare, 330);
  assert.equal(calculateFare(10, 20, 0, fleetFareSettings({}, "ntr", {})).estimatedFare, 340);
});
test("S017 三車隊：派單費率 OTZ60/20/2 SYD50/20/2 NTR50/20/2＋回程加給", () => {
  assert.equal(fleetDispatchSettings({}, "otz", {}).rate, "60/20/2");
  assert.equal(fleetDispatchSettings({}, "syd", {}).rate, "50/20/2");
  assert.equal(fleetDispatchSettings({}, "ntr", {}).rate, "50/20/2");
  assert.deepEqual(["otz", "syd", "ntr"].map(f => fleetDispatchSettings({}, f, {}).return_bonus), [20, 40, 50]);
});
test("S018 三車隊：訂單編號前綴依車隊、髒 id 不產生 NaN 編號", () => {
  assert.equal(orderNo({ id: 7, fleet: "syd" }), "SYD-000007");
  assert.equal(orderNo(7), "OTZ-000007");
  assert.doesNotMatch(orderNo({ id: "x", fleet: "ntr" }), /NaN|x/);
  assert.equal(orderNo({ id: -5 }), "OTZ-000000");
});
test("S019 三車隊：orderFleet 讀欄位/ride_details標記/舊單預設OTZ", () => {
  assert.equal(orderFleet({ fleet: "SYD" }), "syd");
  assert.equal(orderFleet({ ride_details: "來源車隊：NTR" }), "ntr");
  assert.equal(orderFleet({}), "otz");
});
test("S020 三車隊：品牌替換不動訂單編號", () => {
  assert.equal(applyFleetBrand("OTZ車隊訂單 OTZ-000007", "ntr"), "NTR車隊訂單 OTZ-000007");
});
test("S021 三車隊：客人 LINE id 前綴隔離、不重複加前綴", () => {
  assert.equal(fleetCustomerLineId("otz", "U123"), "U123");
  assert.equal(fleetCustomerLineId("syd", "U123"), "syd:U123");
  assert.equal(fleetCustomerLineId("syd", "syd:U123"), "syd:U123");
  assert.equal(fleetCustomerLineId("otz", "syd:U123"), "U123");
});
test("S022 三車隊：webhook 設定讀取支援別名與引號清理、不洩漏值", () => {
  const cfg = getFleetChannelConfig("ntr", {
    LINE_SECRET_NTR: '"s3cr3t"', LINE_ACCESS_TOKEN_NTR: "tok"
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.secret, "s3cr3t");
});
test("S023 三車隊：共用司機池跨車隊可接、歸屬僅顯示", () => {
  assert.equal(driverCanTakeOrderFleet({ id: 1, fleet: "otz" }, { fleet: "syd" }), true);
  assert.equal(driverFleet({ id: 1, fleet: "syd" }, { 1: "ntr" }), "ntr");
  assert.equal(driverFleet({ id: 9 }), "otz");
});
test("S024 三車隊：車隊選擇/篩選驗證（不合法回null不默默改OTZ）", () => {
  assert.equal(parseFleetSelection(""), "otz");
  assert.equal(parseFleetSelection("SYD"), "syd");
  assert.equal(parseFleetSelection("xxx"), null);
  assert.equal(parseFleetFilter("all"), "all");
  assert.equal(parseFleetFilter("xxx"), null);
});
test("S025 三車隊：quoteFlex 顯示該車隊品牌/低消、髒距離不顯示NaN", () => {
  const q = quoteFlex({ id: 7, fleet: "syd", pickup: "A", destination: "B",
    estimated_fare: 330, distance_km: "x", duration_min: null,
    base_fare: 90, mileage_fare: 200, time_fare: 40 });
  const text = JSON.stringify(q);
  assert.match(text, /SYD車隊/);
  assert.doesNotMatch(text, /NaN/);
});
test("S026 三車隊：取消費 SYD/NTR 200、OTZ 0（只記錄）", () => {
  assert.equal(cancellationFeeForFleet("syd"), 200);
  assert.equal(cancellationFeeForFleet("ntr"), 200);
  assert.equal(cancellationFeeForFleet("otz"), 0);
});

// ---------- 派單遞補 S027–S038 ----------
const ORDER = { id: 1, status: "pending", estimated_fare: 300, pickup_latitude: 22.687, pickup_longitude: 120.307 };
const drv = (id, lat, lng, extra = {}) => ({ id, is_active: true, status: "available", current_latitude: lat, current_longitude: lng, ...extra });
const RICH = { 1: 500, 2: 500, 3: 500, 4: 500, 5: 500, 6: 500, 7: 500, 8: 500 };
test("S027 派單：最近司機先派、同時只派一人", () => {
  const ranked = rankDispatchCandidates([drv(1, 22.75, 120.35), drv(2, 22.688, 120.308)], ORDER, { walletBalances: RICH });
  assert.deepEqual(ranked.map(r => r.driver_id), [2, 1]);
  const offer = makeDispatchOffer(null, ranked[0].driver_id, T0);
  assert.equal(offer.current_driver_id, 2);
  assert.equal(Date.parse(offer.deadline_at) - T0, 15000);
});
test("S028 派單：離線/載客/停用/無定位/餘額不足/已試過不派", () => {
  const ranked = rankDispatchCandidates([
    drv(1, 22.688, 120.308, { status: "offline" }), drv(2, 22.688, 120.308, { status: "busy" }),
    drv(3, 22.688, 120.308, { is_active: false }), drv(4, null, null),
    drv(5, 22.688, 120.308), drv(6, 22.688, 120.308), drv(7, 22.70, 120.32)
  ], ORDER, { tried: { 6: "rejected" }, walletBalances: { ...RICH, 5: 10 } });
  assert.deepEqual(ranked.map(r => r.driver_id), [7]);
});
test("S029 派單：髒司機id/重複司機不進候選", () => {
  const ranked = rankDispatchCandidates([
    drv("x", 22.688, 120.308), drv(2, 22.688, 120.308), drv(2, 22.688, 120.308)
  ], ORDER, { walletBalances: { x: 500, 2: 500 } });
  assert.deepEqual(ranked.map(r => r.driver_id), [2]);
});
test("S030 派單：拒絕後立即遞補下一位（不等監控掃描）", () => {
  assert.match(server, /handleDriverRejectOrder[\s\S]*?advanceDispatchOffer\(order, req\.driver\.driverId, "rejected"\)/);
  const first = makeDispatchOffer(null, 7, T0);
  const second = makeDispatchOffer(markOfferTried(first, 7, "rejected", T0 + 3000), 8, T0 + 3000);
  assert.equal(second.current_driver_id, 8);
  assert.equal(second.tried["7"], "rejected");
});
test("S031 派單：15秒逾時到期計時器立即重派下一位（不等30秒監控/5秒掃描）", () => {
  assert.match(server, /scheduleDispatchTimeout/);
  assert.match(server, /dispatchTimers/);
  assert.match(server, /claimedExpired/);
  assert.match(server, /claimedReject/);
  const first = makeDispatchOffer(null, 7, T0);
  assert.equal(offerIsActive(first, T0 + 14999), true);
  assert.equal(offerIsActive(first, T0 + 15000), false);
  const second = makeDispatchOffer(first, 8, T0 + 15000);
  assert.equal(second.tried["7"], "timeout");
});
test("S032 派單：已拒/逾時司機不得被重派同一張（makeDispatchOffer防呆）", () => {
  const first = makeDispatchOffer(null, 7, T0);
  const again = makeDispatchOffer(first, 7, T0 + 15000);
  assert.notEqual(again.current_driver_id, 7);
  const rejected = markOfferTried(first, 7, "rejected", T0 + 1000);
  assert.notEqual(makeDispatchOffer(rejected, 7, T0 + 2000).current_driver_id, 7);
});
test("S033 派單：連續4位沒接不示警、第5位沒接觸發示警判定", () => {
  assert.equal(typeof v570.dispatchMissCount, "function");
  assert.equal(typeof v570.shouldAlertDispatchMissStreak, "function");
  let offer = null;
  for (let id = 1; id <= 5; id += 1) {
    offer = makeDispatchOffer(offer, id, T0 + id * 15000);
    offer = markOfferTried(offer, id, id % 2 ? "rejected" : "timeout", T0 + id * 15000 + 1000);
    if (id === 4) assert.equal(v570.shouldAlertDispatchMissStreak(offer), false);
  }
  assert.equal(v570.dispatchMissCount(offer), 5);
  assert.equal(v570.shouldAlertDispatchMissStreak(offer), true);
});
test("S034 派單：ETA超距未實際派單不計入5連沒接", () => {
  let offer = makeDispatchOffer(null, 1, T0);
  offer = markOfferTried(offer, 1, "eta", T0 + 1000);
  assert.equal(v570.dispatchMissCount(offer), 0);
});
test("S035 派單：5連沒接示警後繼續派第6位、示警只發一次", () => {
  let offer = null;
  for (let id = 1; id <= 5; id += 1) {
    offer = markOfferTried(makeDispatchOffer(offer, id, T0 + id * 15000), id, "timeout", T0 + id * 15000);
  }
  offer = { ...offer, miss_alerted_at: iso(T0 + 90000) };
  const sixth = makeDispatchOffer(offer, 6, T0 + 91000);
  assert.equal(sixth.current_driver_id, 6);
  assert.equal(sixth.attempt, 6);
  assert.equal(v570.shouldAlertDispatchMissStreak(sixth), false);
  assert.match(server, /maybeAlertDispatchMissStreak/);
});
test("S036 派單：5連沒接示警進即時處置＋監控事件只示警後台不發群組（v5.11.2）", () => {
  assert.match(server, /dispatch_miss_streak/);
  assert.match(server, /recordMonitorAction\(\{ type: "dispatch_miss_streak"/);
  assert.match(server, /emitAdminEvent\("monitor_alert"/);
  assert.match(server, /expandDispatchToGroups/);
  assert.doesNotMatch(server, /擴大派單（連續 5 位司機未接）/);
});
test("S037 派單：全部派完exhausted回尋車中、不另發群組訊息（v5.11.2）", () => {
  const done = makeDispatchOffer(markOfferTried(makeDispatchOffer(null, 7, T0), 7, "rejected"), null, T0 + 3000);
  assert.equal(done.status, "exhausted");
  assert.match(server, /onDispatchExhausted/);
  assert.doesNotMatch(server, /擴大派單（App 司機皆未接）/);
});
test("S038 派單：只有目前被派司機可接單、未被派拒絕不計次", () => {
  assert.match(server, /code: "NOT_OFFERED"/);
  assert.match(server, /此訂單目前未派給您，不計次/);
});

// ---------- 跳錶 S039–S048 ----------
test("S039 跳錶：OTZ 10km/20分=300", () => {
  assert.equal(computeMeterFare({ fleet: "otz", distanceKm: 10, durationMin: 20 }).amount, 300);
});
test("S040 跳錶：SYD 10km/20分+七人座350=680", () => {
  assert.equal(computeMeterFare({ fleet: "syd", distanceKm: 10, durationMin: 20, surcharge: 350 }).amount, 680);
});
test("S041 跳錶：NTR短程套低消120", () => {
  assert.equal(computeMeterFare({ fleet: "ntr", distanceKm: 0.5, durationMin: 2 }).amount, 120);
});
test("S042 跳錶：費率依訂單車隊、未知車隊退OTZ", () => {
  assert.deepEqual(meterRatesForFleet("SYD"), { base_fare: 90, per_km: 20, per_minute: 2, min_fare: 150 });
  assert.equal(meterRatesForFleet("xxx").base_fare, 60);
});
test("S043 跳錶：車型加價從ride_details解析、異常天價不採用", () => {
  assert.equal(parseOrderSurcharge("車型需求：七人座、6人（加價 350 元）"), 350);
  assert.equal(parseOrderSurcharge("車型需求：七人座（加價 99999 元）"), 0);
  assert.equal(parseOrderSurcharge(""), 0);
});
test("S044 跳錶：軌跡累計防漂移/跳點/低精度", () => {
  const m = accumulateTrackMeters([
    { lat: 22.6, lng: 120.3, at: 0 }, { lat: 22.601, lng: 120.3, at: 10000 },
    { lat: 22.601, lng: 120.3, at: 20000, accuracy: 80 },
    { lat: 23.6, lng: 120.3, at: 21000 }
  ]);
  assert.ok(m > 100 && m < 120, `got ${m}`);
});
test("S045 跳錶：後端重算不信任App金額", () => {
  assert.doesNotMatch(server, /meterInput\.amount/);
  assert.match(server, /computeMeterFare\(\{/);
});
test("S046 跳錶：空meter物件不把車資壓成低消（無距離/時間資料忽略）", () => {
  assert.match(server, /hasMeterInput|meterHasData/);
});
test("S047 跳錶：等候費併入final_fare、回金依應收扣", () => {
  assert.match(server, /const finalFare = baseFare \+ waiting\.waiting_fee/);
  assert.match(server, /deductRebateForOrder\(updated, finalFare\)/);
});
test("S048 跳錶：距離/時間髒資料退0不產生NaN、超量有上限", () => {
  const m = computeMeterFare({ fleet: "otz", distanceKm: "x", durationMin: NaN, surcharge: -5 });
  assert.equal(m.amount, 100);
  assert.ok(computeMeterFare({ fleet: "otz", distanceKm: 1e9, durationMin: 1e9 }).amount <= 60 + 500 * 20 + 1440 * 2 + 10);
});

// ---------- 催客 S049–S056 ----------
test("S049 催客：未抵達不可催", () => {
  assert.equal(evaluateUrge({}, T0).code, "NOT_ARRIVED");
});
test("S050 催客：抵達5分鐘緩衝內拒絕並給retry_after", () => {
  const v = evaluateUrge({ arrived_at: iso(T0) }, T0 + 4 * 60000);
  assert.equal(v.code, "WAITING_BUFFER");
  assert.equal(v.retry_after_seconds, 60);
});
test("S051 催客：緩衝後可催、第二次間隔至少2分鐘、最多兩次", () => {
  const extras = { arrived_at: iso(T0) };
  assert.equal(evaluateUrge(extras, T0 + 5 * 60000).urge_count, 1);
  const one = { ...extras, urge_count: 1, urge_at: [iso(T0 + 5 * 60000)], first_urge_at: iso(T0 + 5 * 60000) };
  assert.equal(evaluateUrge(one, T0 + 6 * 60000).code, "URGE_TOO_SOON");
  assert.equal(evaluateUrge(one, T0 + 7 * 60000).urge_count, 2);
  assert.equal(evaluateUrge({ ...one, urge_count: 2 }, T0 + 12 * 60000).code, "URGE_LIMIT");
});
test("S052 催客：客人已上車不可催", () => {
  assert.equal(evaluateUrge({ arrived_at: iso(T0), boarded_at: iso(T0 + 600000) }, T0 + 660000).code, "ALREADY_BOARDED");
});
test("S053 催客：抵達時間髒資料/未來時間不可催（防作弊）", () => {
  assert.equal(evaluateUrge({ arrived_at: "garbage" }, T0).ok, false);
  assert.equal(evaluateUrge({ arrived_at: iso(T0 + 3600000) }, T0).ok, false);
});
test("S054 催客：等候費第一次催客後每分鐘2元、不足1分以1分計", () => {
  assert.deepEqual(computeWaitingFee({ firstUrgeAt: iso(T0), endedAt: iso(T0 + 7.5 * 60000) }),
    { waiting_minutes: 8, waiting_fee: 16 });
  assert.deepEqual(computeWaitingFee({}), { waiting_minutes: 0, waiting_fee: 0 });
});
test("S055 催客：總等候逾15分鐘可取消、未逾不可", () => {
  assert.equal(waitingStatus({ arrived_at: iso(T0) }, T0 + 16 * 60000).can_cancel_waiting, true);
  assert.equal(waitingStatus({ arrived_at: iso(T0) }, T0 + 14 * 60000).can_cancel_waiting, false);
});
test("S056 抵達推播：成功只推一次、失敗可重試上限3次、訊息含車牌顏色", () => {
  assert.equal(shouldNotifyArrival({ arrived_notify_status: "sent" }).notify, false);
  assert.equal(shouldNotifyArrival({ arrived_notify_status: "failed", arrived_notify_attempts: 2 }).notify, true);
  assert.equal(shouldNotifyArrival({ arrived_notify_status: "failed", arrived_notify_attempts: 3 }).notify, false);
  assert.match(buildArrivalMessage({ orderNoText: "OTZ-000001", plate: "ABC-1234", color: "白" }), /ABC-1234\/白/);
  assert.doesNotMatch(buildArrivalMessage({ plate: "A\n假訊息", color: "白" }), /\n假訊息/);
});

// ---------- 回金儲值 S057–S066 ----------
test("S057 回金：應收970 OTZ扣90 SYD扣130 NTR扣140", () => {
  assert.equal(rebateForFare(970, 10, 0), 90);
  assert.equal(rebateForFare(970, 10, 40), 130);
  assert.equal(rebateForFare(970, 10, 50), 140);
});
test("S058 回金：應收套低消後計算（SYD低消150→扣50）", () => {
  assert.equal(rebateForFare(Math.max(80, 150), 10, 40), 50);
  assert.equal(rebateForFare(0, 10, 40), 0);
});
test("S059 回金：預設規則與後台部分更新合併", () => {
  assert.deepEqual(parseFleetRebateSettings({}).syd, { multiplier: 10, fixed_add: 40 });
  const r = normalizeFleetRebateInput({ syd: { fixed_add: 60 } }, {});
  assert.deepEqual(r.value.syd, { multiplier: 10, fixed_add: 60 });
  assert.deepEqual(r.value.otz, { multiplier: 10, fixed_add: 0 });
});
test("S060 回金：布林/髒值不被當數字扣款設定", () => {
  assert.ok(normalizeFleetRebateInput({ otz: { multiplier: true } }).error);
  assert.deepEqual(parseFleetRebateSettings({ fleet_rebate: { syd: { multiplier: false, fixed_add: true } } }).syd,
    { multiplier: 10, fixed_add: 40 });
});
test("S061 儲值：餘額0不可接、<100低餘額、100正常", () => {
  assert.deepEqual(walletSummary(0), { balance: 0, low_balance: true, can_accept: false });
  assert.equal(walletSummary(99).low_balance, true);
  assert.equal(walletSummary(100).low_balance, false);
});
test("S062 儲值：餘額須足以扣預估回金（89擋90放行）", () => {
  assert.equal(walletCanAcceptOrder(89, 970, 10, 0, 100).ok, false);
  assert.equal(walletCanAcceptOrder(90, 970, 10, 0, 100).ok, true);
});
test("S063 儲值：認帳號加值須確認帳號與司機id一致", () => {
  assert.match(server, /topup-by-account/);
  assert.match(server, /confirm_username/);
  assert.match(server, /帳號與確認的司機不一致/);
});
test("S064 儲值：加值金額非0整數/上限/負數須備註/布林不算金額", () => {
  assert.match(server, /validTopupAmount/);
  assert.match(server, /typeof req\.body\.amount === "boolean"/);
});
test("S065 回金：完成訂單扣款冪等（同單只扣一次）", () => {
  assert.match(server, /if \(extras\.rebate\) return;/);
});
test("S066 回金：各車隊統計彙總正確", () => {
  const s = summarizeFleetStats({
    orders: [{ id: 1, fleet: "syd", status: "completed", final_fare: 970 }, { id: 2, fleet: "otz", status: "pending" }],
    drivers: [{ id: 1, is_active: true, status: "available" }],
    extrasByOrderId: { 1: { rebate: { amount: 130 } } }
  });
  assert.equal(s.fleets.syd.rebate_total, 130);
  assert.equal(s.totals.orders.total, 2);
  assert.deepEqual(filterByFleet([{ f: "syd" }, { f: "otz" }], "syd", r => r.f), [{ f: "syd" }]);
});

// ---------- 聊天 S067–S074 ----------
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 2)]);
test("S067 聊天：純文字成功、空訊息拒絕", () => {
  assert.equal(validateChatInput({ text: "  我在路口  " }).text, "我在路口");
  assert.ok(validateChatInput({}).error);
});
test("S068 聊天：文字上限1000字", () => {
  assert.ok(validateChatInput({ text: "字".repeat(1001) }).error);
  assert.equal(validateChatInput({ text: "字".repeat(1000) }).text.length, 1000);
});
test("S069 聊天：非字串文字不被轉成[object Object]送出", () => {
  assert.ok(validateChatInput({ text: { x: 1 } }).error);
  assert.ok(validateChatInput({ text: 123 }).error);
});
test("S070 聊天：JPG/PNG照片接受、型別偽造拒絕", () => {
  assert.equal(validateChatInput({ image_mime: "image/jpeg", image_base64: jpeg.toString("base64") }).image.mime, "image/jpeg");
  assert.equal(validateChatInput({ image_mime: "image/png", image_base64: png.toString("base64") }).image.mime, "image/png");
  assert.ok(validateChatInput({ image_mime: "image/png", image_base64: jpeg.toString("base64") }).error);
  assert.ok(validateChatInput({ image_mime: "image/gif", image_base64: jpeg.toString("base64") }).error);
});
test("S071 聊天：照片超過1MB拒絕", () => {
  const big = Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(1024 * 1024, 1)]);
  assert.ok(validateChatInput({ image_mime: "image/jpeg", image_base64: big.toString("base64") }).error);
});
test("S072 聊天：司機只能聊自己的訂單、後台需adminAuth", () => {
  assert.match(server, /app\.post\("\/api\/driver\/orders\/:id\/chat", driverJwtAuth/);
  assert.match(server, /app\.post\("\/api\/admin\/orders\/:id\/chat", adminAuth/);
  assert.match(server, /這不是您的訂單/);
});
test("S073 聊天：未讀計數雙向累加、讀取清零", () => {
  assert.match(server, /chat_unread_admin = \(Number\(extras\.chat_unread_admin\) \|\| 0\) \+ 1/);
  assert.match(server, /chat_unread_driver = \(Number\(extras\.chat_unread_driver\) \|\| 0\) \+ 1/);
  assert.match(server, /extras\.chat_unread_driver = 0/);
});
test("S074 聊天：發訊限流30則/分鐘", () => {
  assert.match(server, /chatRateLimited/);
  assert.match(server, /hits\.length >= 30/);
});

// ---------- 路線圖 S075–S080 ----------
test("S075 路線圖：軌跡清理只留合法座標", () => {
  const r = sanitizeTrack([
    { lat: 22.6, lng: 120.3, at: T0 }, { lat: 999, lng: 120.3, at: T0 },
    { lat: 22.61, lng: 120.31, at: "x" }, null
  ]);
  assert.equal(r.points.length, 1);
  assert.equal(r.rejected, 3);
});
test("S076 路線圖：軌跡依時間排序、重複點去重", () => {
  const r = sanitizeTrack([
    { lat: 22.61, lng: 120.31, at: T0 + 20000 },
    { lat: 22.6, lng: 120.3, at: T0 },
    { lat: 22.6, lng: 120.3, at: T0 }
  ]);
  assert.deepEqual(r.points.map(p => p.at), [T0, T0 + 20000]);
});
test("S077 路線圖：超量軌跡等距抽稀保留起訖、上限2000", () => {
  const points = Array.from({ length: 3000 }, (_, i) => ({ lat: 22.6 + i * 0.00001, lng: 120.3, at: T0 + i * 1000 }));
  const r = sanitizeTrack(points);
  assert.equal(r.points.length, 2000);
  assert.equal(r.points[0].at, T0);
  assert.equal(r.points.at(-1).at, T0 + 2999000);
});
test("S078 路線圖：完成訂單保存軌跡3天供爭議驗證", () => {
  assert.match(server, /action: "order\.track"/);
  assert.match(server, /TRACK_RETENTION_MS/);
});
test("S079 路線圖：後台讀取逾期軌跡回404（不只靠每日清理）", () => {
  assert.match(server, /expires_at[\s\S]{0,200}Date\.parse\(latest\.details\.expires_at\) <= Date\.now\(\)/);
});
test("S080 路線圖：上傳筆數硬上限5000", () => {
  assert.match(server, /TRACK_MAX_INPUT_POINTS/);
  assert.match(server, /軌跡筆數上限/);
});

// ---------- 監控機器人 S081–S088 ----------
const monOrder = (extra = {}) => ({ id: 1, status: "pending", created_at: iso(T0 - 360000), ...extra });
test("S081 監控：卡單2分鐘自動重派、5分鐘升級critical", () => {
  const r = evaluateMonitor({ now: T0, orders: [monOrder()], offers: {}, drivers: [{ id: 2, is_active: true, status: "available" }], wallets: { 2: { balance: 500 } } });
  const f = r.findings.find(x => x.type === "stuck_pending");
  assert.equal(f.action, "redispatch");
  assert.equal(f.severity, "critical");
});
test("S082 監控：exhausted缺updated_at仍會重試（不永遠只警示）", () => {
  const r = evaluateMonitor({ now: T0, orders: [monOrder()], offers: { 1: { status: "exhausted", tried: {} } },
    drivers: [{ id: 2, is_active: true, status: "available" }], wallets: { 2: { balance: 500 } } });
  assert.equal(r.findings.find(x => x.order_id === 1)?.action, "redispatch");
});
test("S083 監控：offer逾時30秒未遞補修復、被派司機離線遞補", () => {
  const stuck = evaluateMonitor({ now: T0, orders: [monOrder({ created_at: iso(T0 - 60000) })],
    offers: { 1: { status: "offering", current_driver_id: 2, deadline_at: iso(T0 - 40000) } },
    drivers: [{ id: 2, is_active: true, status: "available" }], wallets: {} });
  assert.equal(stuck.findings[0].type, "offer_stuck");
  const offline = evaluateMonitor({ now: T0, orders: [monOrder({ created_at: iso(T0 - 60000) })],
    offers: { 1: { status: "offering", current_driver_id: 2, deadline_at: iso(T0 + 10000) } },
    drivers: [{ id: 2, is_active: true, status: "offline" }], wallets: {} });
  assert.equal(offline.findings[0].type, "offer_driver_offline");
});
test("S084 監控：5連沒接未示警者由監控補示警（備援）", () => {
  const tried = { 1: "rejected", 2: "timeout", 3: "rejected", 4: "timeout", 5: "rejected" };
  const r = evaluateMonitor({ now: T0, orders: [monOrder({ created_at: iso(T0 - 60000) })],
    offers: { 1: { status: "offering", current_driver_id: 6, deadline_at: iso(T0 + 10000), tried, miss_streak: 5 } },
    drivers: [{ id: 6, is_active: true, status: "available" }], wallets: { 6: { balance: 500 } } });
  assert.ok(r.findings.some(f => f.type === "dispatch_miss_streak" && f.severity === "critical"));
});
test("S085 監控：無司機在線＋即時單警示、預約到期分級", () => {
  const r = evaluateMonitor({ now: T0, orders: [monOrder({ created_at: iso(T0 - 120000) })], offers: {}, drivers: [], wallets: {} });
  assert.ok(r.findings.some(f => f.type === "no_driver_online"));
  const res = evaluateMonitor({ now: T0, orders: [{ id: 2, status: "pending", is_reservation: true,
    scheduled_at: iso(T0 + 5 * 60000), created_at: iso(T0 - 3600000) }], offers: {}, drivers: [], wallets: {} });
  assert.ok(res.findings.some(f => f.type === "reservation_due_urgent"));
});
test("S086 監控：待客人確認逾時警示＋殘留offer清理", () => {
  const r = evaluateMonitor({ now: T0, orders: [{ id: 1, status: "awaiting_customer", created_at: iso(T0 - 3600000) }],
    offers: { 1: { status: "offering", current_driver_id: 2, deadline_at: iso(T0 - 1000) } }, drivers: [], wallets: {} });
  assert.ok(r.findings.some(f => f.type === "awaiting_customer_stuck"));
  assert.ok(r.findings.some(f => f.type === "stale_offer" && f.action === "repair_offer"));
});
test("S087 監控：錢包負餘額/在線餘額不足警示", () => {
  const r = evaluateMonitor({ now: T0, orders: [monOrder({ created_at: iso(T0 - 30000) })], offers: {},
    drivers: [{ id: 2, is_active: true, status: "available" }], wallets: { 2: { balance: -50 } } });
  assert.ok(r.findings.some(f => f.type === "wallet_negative"));
  assert.ok(r.findings.some(f => f.type === "online_driver_no_balance"));
});
test("S088 監控：健康彙總/版本更新/警示節流", () => {
  assert.equal(summarizeHealth({ db: { ok: true } }).status, "ok");
  assert.equal(summarizeHealth({ db: { ok: false } }).status, "degraded");
  assert.equal(summarizeHealth({}).status, "degraded");
  assert.equal(compareVersions("0.6.10", "0.6.9"), 1);
  const v = buildVersionInfo({ backendVersion: "5.8.3", latestAppVersion: "0.6.5", latestAppVersionCode: 12, minAppVersionCode: 20, appVersionCode: 13 });
  assert.equal(v.force_update, true);
  assert.equal(v.update_available, true);
  assert.equal(shouldEmitAlert(T0, T0 + 60000), false);
  assert.equal(shouldEmitAlert(T0, T0 + 5 * 60000), true);
});

// ---------- 註冊登入 S089–S094 ----------
test("S089 註冊：暱稱/車牌/車型必填、密碼至少8字", () => {
  assert.match(server, /暱稱、手機、帳號、車牌、車型、車輛顏色必填，密碼至少 8 個字元/);
});
test("S090 註冊：自助註冊直接啟用、選車隊驗證", () => {
  assert.match(server, /自助註冊直接啟用[\s\S]*?is_active: true/);
  assert.match(server, /註冊完成，已啟用，請直接登入/);
  assert.doesNotMatch(server, /待管理員審核啟用後即可登入/);
  assert.match(server, /parseFleetSelection\(req\.body\.fleet\)/);
});
test("S091 註冊：帳號/車牌重複409、註冊限流", () => {
  assert.match(server, /司機帳號已存在，請直接登入/);
  assert.match(server, /車牌已存在，請聯絡管理員確認/);
  assert.match(server, /driver-register/);
});
test("S092 登入：失敗限流429、錯誤訊息不枚舉帳號、dummy compare", () => {
  assert.match(server, /登入失敗次數過多，請稍後再試/);
  assert.match(server, /帳號或密碼錯誤/);
  assert.match(server, /dummy compare/);
});
test("S093 登入：offline司機登入轉available且回應狀態同步", () => {
  assert.match(server, /const loginStatus = driver\.status === "offline" \? "available" : driver\.status/);
  assert.match(server, /status: loginStatus/);
});
test("S094 登入：JWT 7天HS256、回歸屬車隊與共用池資訊", () => {
  assert.match(server, /expiresIn: "7d", algorithm: "HS256"/);
  assert.match(server, /shared_pool: true/);
  assert.match(server, /can_take_fleets: \["otz", "syd", "ntr"\]/);
});

// ---------- 後台 S095–S100 ----------
test("S095 後台：重要區塊齊全（儲值/監控/即時處置/聊天/路線圖/訂單/司機）", () => {
  for (const id of ["walletPanel", "monitorPanel", "eventsPanel", "chatPanel", "trackPanel", "ordersPanel", "driversPanel"])
    assert.ok(adminHtml.includes(`id="${id}"`), id);
});
test("S096 後台：admin API 皆需 adminAuth（訂單/司機/監控/錢包/路線圖）", () => {
  for (const route of ["/api/admin/orders", "/api/admin/drivers", "/api/admin/monitor", "/api/admin/orders/:id/track"])
    assert.ok(server.includes(`"${route}", adminAuth`), route);
});
test("S097 後台：刪除全部司機/未處理單需二次確認契約", () => {
  assert.match(server, /app\.delete\("\/api\/admin\/drivers\/all", adminAuth/);
  assert.match(server, /app\.delete\("\/api\/admin\/orders\/pending", adminAuth/);
});
test("S098 後台：客人LINE id遮罩、派單欄位防偽造清理", () => {
  assert.equal(maskLineUserId("syd:U1234567890abcd"), "…abcd");
  assert.equal(customerIdentityKey("syd", "U123"), "syd:U123");
  assert.equal(sanitizeDispatchField("A\nB{C}"), "A BC");
  assert.equal(stripFleetPrefixFromLineId("syd:syd:U123"), "U123");
});
test("S099 後台：即時事件組裝與訂單附加狀態清理（3天/7天）", () => {
  const e = buildAdminEvent("urge", { order_id: 1, title: "催客" });
  assert.equal(e.type, "urge");
  const pruned = pruneOrderExtras({
    1: { finished_at: iso(T0 - 4 * 86400000) }, 2: { updated_at: iso(T0) }
  }, T0);
  assert.deepEqual(Object.keys(pruned.state), ["2"]);
});
test("S100 後台：健康檢查與版本端點契約", () => {
  assert.match(server, /app\.get\("\/health"/);
  assert.match(server, /app\.get\("\/api\/version"/);
  assert.match(server, /app\.post\("\/api\/admin\/monitor\/run", adminAuth/);
  assert.equal(parseAiResponse('{"reply":"好","intent":"other","escalate":"true"}').escalate, true);
  assert.ok(extractAiAmounts("車資六百元").includes(600));
});
