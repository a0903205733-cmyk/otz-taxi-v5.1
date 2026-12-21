export function calculateFare(distanceKm, durationMin, toll = 0, settings = {}) {
  // 設定值非數值（settings 表髒資料/env 誤填）時退回預設，不可讓 NaN 車資顯示給客人。
  const num = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  const baseFare = num(settings.base_fare ?? process.env.BASE_FARE, 60);
  const perKm = num(settings.per_km ?? process.env.PER_KM, 20);
  const perMinute = num(settings.per_minute ?? process.env.PER_MINUTE, 2);
  const nightSurcharge = num(settings.night_surcharge ?? process.env.NIGHT_SURCHARGE, 0);
  const minFare = num(settings.min_fare ?? process.env.MIN_FARE, 100);

  // 上限防髒資料天價報價（台灣本島單趟 <500km、<24h，與跳錶一致）。
  const safeDistance = Number.isFinite(Number(distanceKm))
    ? Math.min(Math.max(0, Number(distanceKm)), 500) : 0;
  const safeDuration = Number.isFinite(Number(durationMin))
    ? Math.min(Math.max(0, Number(durationMin)), 1440) : 0;
  const safeToll = Number.isFinite(Number(toll))
    ? Math.min(Math.max(0, Number(toll)), 10000) : 0;
  const mileageFare = Math.round(safeDistance * perKm);
  const timeFare = Math.round(safeDuration * perMinute);
  const roundedFare = Math.round(
    (baseFare + mileageFare + timeFare + safeToll + nightSurcharge) / 10
  ) * 10;
  // 低消 100 元（東港凌晨固定 150 走 calculateDonggangTownFare，不經此函式）。
  const estimatedFare = Math.max(roundedFare, minFare);

  return { baseFare, mileageFare, timeFare, nightSurcharge, estimatedFare };
}

export function isDonggangTownTrip(pickup, destination, route = {}) {
  return isDonggangTownPlace(pickup, route.originAddress) &&
    isDonggangTownPlace(destination, route.destinationAddress);
}

// 東港單趟固定 150 元僅限台北時間 00:00–06:00（使用者 2026-12-20 確認）。
export function isDonggangNightFareTime(date = new Date()) {
  // 無效日期（scheduledAt 髒資料）不得讓 Intl 丟 RangeError 中斷報價；
  // 視為非深夜時段走里程計費。
  if (!date || typeof date.getTime !== "function" || Number.isNaN(date.getTime())) return false;
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    hour: "numeric",
    hourCycle: "h23"
  }).format(date));
  return hour >= 0 && hour < 6;
}

export function calculateDonggangTownFare(settings = {}) {
  const parsed = Number(settings.donggang_night_fare ?? 150);
  const fare = Number.isFinite(parsed) && parsed > 0 ? parsed : 150;
  return {
    baseFare: fare,
    mileageFare: 0,
    timeFare: 0,
    nightSurcharge: 0,
    estimatedFare: fare
  };
}

function isDonggangTownPlace(input, formattedAddress) {
  const text = `${input || ""} ${formattedAddress || ""}`.replace(/\s+/g, "");
  return text.includes("屏東縣東港鎮") || text.includes("東港鎮");
}
