// 司機 App 跳錶計費（v5.7.0 / App v0.5.0）：客人上車後依實際行駛距離
// （定位軌跡累計）與時間即時跳錶，費率照訂單所屬車隊：
// OTZ 起跳60/20每公里/2每分鐘/低消100；SYD 90/20/2/低消150；
// NTR 100/20/2/低消120（使用者 2026-12-20 確認規則）。
// 車型加價（七人座+350/休旅+100/五人以上+100）併入：訂單建立時已寫入
// ride_details「車型需求：…（加價 X 元）」，跳錶與後端結算都讀該金額，
// 與預估車資算法一致（低消先套基本車資，再加加價）。

export const METER_RATES = {
  otz: { base_fare: 60, per_km: 20, per_minute: 2, min_fare: 100 },
  syd: { base_fare: 90, per_km: 20, per_minute: 2, min_fare: 150 },
  ntr: { base_fare: 100, per_km: 20, per_minute: 2, min_fare: 120 }
};

export function meterRatesForFleet(fleet) {
  const id = String(fleet || "otz").trim().toLowerCase();
  return { ...(METER_RATES[id] || METER_RATES.otz) };
}

// 從 ride_details 解析訂單既有車型加價（建立訂單時寫入）。
export function parseOrderSurcharge(rideDetails) {
  const text = String(rideDetails || "");
  // 假日+50（v5.11.80）：跳錶/結算併入，與預估車資一致。
  const holiday = /^假日\+50$/mu.test(text) ? 50 : 0;
  const match = text.match(/車型需求：[^\n]*（加價\s*(\d+)\s*元）/u);
  if (!match) return holiday;
  const amount = Number(match[1]) + holiday;
  // 合法加價上限遠低於此（七人座350/休旅+五人200，設定自訂亦然）；
  // ride_details 被寫入天價時不採用，防跳錶結算暴增。
  return Number.isFinite(amount) && amount >= 0 && amount <= 10000 ? amount : 0;
}

// 跳錶金額：基本車資 = 起跳 + 里程 + 時間，四捨五入到十元（與報價一致），
// 套低消後再加車型加價。距離/時間髒資料退回 0，不產生 NaN。
export function computeMeterFare({ fleet, distanceKm, durationMin, surcharge } = {}) {
  const rates = meterRatesForFleet(fleet);
  const safeKm = Number.isFinite(Number(distanceKm))
    ? Math.min(Math.max(0, Number(distanceKm)), 500) : 0;
  const safeMin = Number.isFinite(Number(durationMin))
    ? Math.min(Math.max(0, Number(durationMin)), 1440) : 0;
  const safeSurcharge = Number.isFinite(Number(surcharge))
    ? Math.min(Math.max(0, Number(surcharge)), 100000) : 0;
  const mileageFare = Math.round(safeKm * rates.per_km);
  const timeFare = Math.round(safeMin * rates.per_minute);
  const rounded = Math.round(
    (rates.base_fare + mileageFare + timeFare) / 10) * 10;
  const baseFare = Math.max(rounded, rates.min_fare);
  return {
    fleet: String(fleet || "otz").trim().toLowerCase() in METER_RATES
      ? String(fleet).trim().toLowerCase() : "otz",
    rates,
    distance_km: Math.round(safeKm * 1000) / 1000,
    duration_min: Math.round(safeMin * 10) / 10,
    mileage_fare: mileageFare,
    time_fare: timeFare,
    surcharge: safeSurcharge,
    amount: baseFare + safeSurcharge
  };
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// 定位軌跡累計距離（公尺），防漂移/跳點：
// - 精度差（accuracy > 50m）的點不計
// - 與上一個「已接受」點的位移 < 3m 視為原地漂移，不累計也不更新基準
// -  implied 速度 > 55 m/s（約 198 km/h）視為跳點，整點丟棄
// - 時間倒退/相同時間的點丟棄
// points: [{lat, lng, at(ms), accuracy?}]
export function accumulateTrackMeters(points) {
  let total = 0;
  let anchor = null;
  for (const point of points || []) {
    const lat = Number(point?.lat);
    const lng = Number(point?.lng);
    const at = Number(point?.at);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(at)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const accuracy = Number(point?.accuracy);
    if (Number.isFinite(accuracy) && accuracy > 50) continue;
    if (!anchor) {
      anchor = { lat, lng, at };
      continue;
    }
    const dtSec = (at - anchor.at) / 1000;
    if (dtSec <= 0) continue;
    const segment = haversineMeters(anchor.lat, anchor.lng, lat, lng);
    if (segment < 3) continue; // 原地漂移：不累計、基準不動
    if (segment / dtSec > 55) continue; // 跳點：丟棄，基準不動
    total += segment;
    anchor = { lat, lng, at };
  }
  return total;
}
