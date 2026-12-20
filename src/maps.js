import { validateLocation } from "./locations.js";
import { LruTtlCache, apiCacheEnabled, ROUTE_CACHE_MAX, ROUTE_TTL_MS } from "./api-cache.js";

// 路線快取（省 Routes/Directions 額度）：座標四捨五入 3 位（約 100m）
// 組 key，存距離與一般 duration（staticDuration）7 天；即時路況 duration
// 只用在首次查詢的報價，不進快取，命中時報價時間用一般 duration（預估）。
// 只在記憶體，不寫 DB/log。司機 ETA（getPickupEtaMinutes）不快取。
const routeCache = new LruTtlCache({ max: ROUTE_CACHE_MAX });
// Routes API 必須有 timeout：無 timeout 時 Google 端掛住會連帶卡死
// 該客人的同源事件佇列（後續確認/取消全排隊）。與 locations/ai 一致 8 秒。
const TIMEOUT_MS = 8000;
export const __routeCacheForTests = routeCache;

function routeCacheKey(origin, destination) {
  const round = value => Number(value).toFixed(3);
  return `${round(origin.latitude)},${round(origin.longitude)}>` +
    `${round(destination.latitude)},${round(destination.longitude)}`;
}

export async function getRoute(origin, destination, apiKey, fareSettings = {}) {
  const [validatedOrigin, validatedDestination] = await Promise.all([
    validateLocation(origin, apiKey),
    validateLocation(destination, apiKey)
  ]);
  return getRouteBetweenLocations(
    validatedOrigin.location, validatedDestination.location, apiKey, fareSettings,
    { originAddress: validatedOrigin.formattedAddress,
      destinationAddress: validatedDestination.formattedAddress });
}

// 已有驗證座標時直接算路線（Maps 連結上車地點），不以名稱二次驗證。
export async function getRouteBetweenLocations(originLocation, destinationLocation, apiKey, fareSettings = {}, addresses = {}) {
  const validatedOrigin = { location: originLocation, formattedAddress: addresses.originAddress || "" };
  const validatedDestination = { location: destinationLocation, formattedAddress: addresses.destinationAddress || "" };

  const perKm = Number(fareSettings.per_km ?? process.env.PER_KM ?? 20);
  const perMinute = Number(fareSettings.per_minute ?? process.env.PER_MINUTE ?? 2);
  const pickRoute = candidates => {
    const scored = candidates.map(route => ({
      ...route,
      score: route.distanceKm * perKm + route.durationMin * perMinute
    })).filter(route => Number.isFinite(route.distanceKm) && Number.isFinite(route.durationMin));
    scored.sort((a, b) => a.score - b.score || a.durationMin - b.durationMin);
    return { route: scored[0], evaluated: scored.length };
  };
  const toResult = (route, evaluated, cached) => ({
    distanceKm: route.distanceKm,
    durationMin: route.durationMin,
    alternativesEvaluated: evaluated,
    originAddress: validatedOrigin.formattedAddress,
    destinationAddress: validatedDestination.formattedAddress,
    originLocation: validatedOrigin.location,
    destinationLocation: validatedDestination.location,
    ...(cached ? { cached: true } : {})
  });

  const cacheKey = routeCacheKey(originLocation, destinationLocation);
  const hit = apiCacheEnabled() ? routeCache.get(cacheKey) : undefined;
  if (hit) {
    const { route, evaluated } = pickRoute(hit.candidates);
    if (route) return toResult(route, evaluated, true);
  }

  const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.staticDuration"
    },
    body: JSON.stringify({
      origin: { location: { latLng: validatedOrigin.location } },
      destination: { location: { latLng: validatedDestination.location } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      computeAlternativeRoutes: true,
      languageCode: "zh-TW",
      units: "METRIC"
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  const raw = await response.text();
  if (!response.ok) throw new Error(`Routes API ${response.status}: ${raw}`);

  const routes = JSON.parse(raw).routes || [];
  if (!routes.length) throw new Error("找不到路線");

  const parseDuration = value => Number(String(value || "").replace("s", "")) / 60;
  const fresh = routes.map(route => ({
    distanceKm: route.distanceMeters / 1000,
    // 首次查詢用即時路況 duration 報價；快取只存一般 duration。
    durationMin: parseDuration(route.duration),
    staticDurationMin: parseDuration(route.staticDuration ?? route.duration)
  }));
  const { route, evaluated } = pickRoute(fresh);
  if (!route) throw new Error("找不到有效路線");

  if (apiCacheEnabled()) routeCache.set(cacheKey, {
    candidates: fresh
      .filter(item => Number.isFinite(item.distanceKm) && Number.isFinite(item.staticDurationMin))
      .map(item => ({ distanceKm: item.distanceKm, durationMin: item.staticDurationMin }))
  }, ROUTE_TTL_MS);

  return toResult(route, evaluated, false);
}

export async function validatePickupLocation(pickup, apiKey) {
  return validateLocation(pickup, apiKey);
}

export async function getPickupEtaMinutes(latitude, longitude, pickup, apiKey) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error("DRIVER_LOCATION_REQUIRED");
  }

  // Driver GPS must also be on Taiwan's main island.
  if (lat < 21.75 || lat > 25.35 || lng < 120 || lng > 122) {
    throw new Error("DRIVER_LOCATION_OUTSIDE_TAIWAN");
  }

  const destinationLocation = pickup && typeof pickup === "object"
    ? { latitude: Number(pickup.latitude), longitude: Number(pickup.longitude) }
    : (await validateLocation(pickup, apiKey)).location;
  if (!Number.isFinite(destinationLocation.latitude) || !Number.isFinite(destinationLocation.longitude)) {
    throw new Error("PICKUP_LOCATION_REQUIRED");
  }
  const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "routes.duration,routes.distanceMeters"
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: lat, longitude: lng } } },
      destination: { location: { latLng: destinationLocation } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      computeAlternativeRoutes: true,
      languageCode: "zh-TW",
      units: "METRIC"
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  const raw = await response.text();
  if (!response.ok) throw new Error(`Routes API ${response.status}: ${raw}`);
  const routes = JSON.parse(raw).routes || [];
  const candidates = routes.map(route => ({
    durationMin: Number(String(route.duration || "").replace("s", "")) / 60,
    distanceKm: Number(route.distanceMeters || 0) / 1000
  })).filter(route => Number.isFinite(route.durationMin) && route.durationMin >= 0);

  candidates.sort((a, b) => a.durationMin - b.durationMin || a.distanceKm - b.distanceKm);
  if (!candidates.length) throw new Error("NO_PICKUP_ROUTE");
  return candidates[0];
}
