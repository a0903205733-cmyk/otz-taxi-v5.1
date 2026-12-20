export function calculateFare(distanceKm, durationMin, toll = 0, settings = {}) {
  const baseFare = Number(settings.base_fare ?? process.env.BASE_FARE ?? 60);
  const perKm = Number(settings.per_km ?? process.env.PER_KM ?? 20);
  const perMinute = Number(settings.per_minute ?? process.env.PER_MINUTE ?? 2);
  const nightSurcharge = Number(settings.night_surcharge ?? process.env.NIGHT_SURCHARGE ?? 0);
  const minFare = Number(settings.min_fare ?? process.env.MIN_FARE ?? 100);

  const mileageFare = Math.round(distanceKm * perKm);
  const timeFare = Math.round(durationMin * perMinute);
  const roundedFare = Math.round(
    (baseFare + mileageFare + timeFare + Number(toll || 0) + nightSurcharge) / 10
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
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    hour: "numeric",
    hourCycle: "h23"
  }).format(date));
  return hour >= 0 && hour < 6;
}

export function calculateDonggangTownFare(settings = {}) {
  const fare = Number(settings.donggang_night_fare ?? 150);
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
