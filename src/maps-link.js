// Google Maps 連結解析：客人常傳 maps.app.goo.gl 短連結＋「這裡上車」，
// 也可能經 Instagram/Facebook 轉址包裝（l.instagram.com/?u=...）。
// 安全邊界：只跟隨白名單 Google host 的轉址（防 SSRF），逾時 5 秒、最多 5 跳。

const MAPS_HOSTS = new Set([
  "maps.app.goo.gl",
  "goo.gl",
  "maps.google.com",
  "maps.google.com.tw",
  "www.google.com",
  "google.com",
  "www.google.com.tw",
  "google.com.tw"
]);
const WRAPPER_HOSTS = new Set(["l.instagram.com", "l.facebook.com", "lm.facebook.com"]);
const LINE_CHAT_HOSTS = new Set(["chat.line.biz", "line.me", "liff.line.me"]);
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 5000;

function isAllowedMapsUrl(url) {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (!MAPS_HOSTS.has(url.hostname)) return false;
  // google.com 本體只接受 /maps 路徑，避免被拿去打其他 Google 服務。
  if (/(^|\.)google\.com(\.tw)?$/u.test(url.hostname) && !url.hostname.startsWith("maps.")) {
    return url.pathname === "/maps" || url.pathname.startsWith("/maps/");
  }
  if (url.hostname === "goo.gl") return url.pathname.startsWith("/maps");
  return true;
}

// 從訊息文字找第一個相關連結。回傳 { kind: "maps"|"line-chat", url } 或 null。
export function extractMapsLink(text) {
  const urls = String(text || "").match(/https?:\/\/[^\s<>"'）)]+/gu) || [];
  for (const raw of urls) {
    let url;
    try {
      url = new URL(raw.replace(/[，。!！?？]+$/u, ""));
    } catch {
      continue;
    }
    if (WRAPPER_HOSTS.has(url.hostname)) {
      const inner = url.searchParams.get("u");
      if (!inner) continue;
      try {
        url = new URL(inner);
      } catch {
        continue;
      }
    }
    if (LINE_CHAT_HOSTS.has(url.hostname)) return { kind: "line-chat", url: url.toString() };
    if (isAllowedMapsUrl(url)) return { kind: "maps", url: url.toString() };
  }
  return null;
}

function parseCoordinatePair(latText, lngText) {
  const latitude = Number(latText);
  const longitude = Number(lngText);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { latitude, longitude };
}

function decodePlaceName(value) {
  try {
    return decodeURIComponent(String(value || "").replace(/\+/gu, " ")).trim();
  } catch {
    return String(value || "").replace(/\+/gu, " ").trim();
  }
}

// 從最終 Google Maps URL 抽座標或地點名稱。
// 座標優先序：!3d!4d（地點本身）> q/query/ll/center/destination 座標 > @lat,lng（地圖中心）。
export function parseMapsUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const href = url.toString();
  let location = null;
  const dataCoords = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/u);
  if (dataCoords) location = parseCoordinatePair(dataCoords[1], dataCoords[2]);
  if (!location) {
    for (const key of ["origin", "q", "query", "ll", "center", "destination", "daddr"]) {
      const value = url.searchParams.get(key);
      const match = value?.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u);
      if (match) {
        location = parseCoordinatePair(match[1], match[2]);
        if (location) break;
      }
    }
  }
  if (!location) {
    const searchCoords = url.pathname.match(/\/maps\/search\/(-?\d+(?:\.\d+)?)[,+](-?\d+(?:\.\d+)?)/u);
    if (searchCoords) location = parseCoordinatePair(searchCoords[1], searchCoords[2]);
  }
  if (!location) {
    const atCoords = href.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/u);
    if (atCoords) location = parseCoordinatePair(atCoords[1], atCoords[2]);
  }

  let placeName = "";
  const placeMatch = url.pathname.match(/\/maps\/place\/([^/]+)/u);
  if (placeMatch) placeName = decodePlaceName(placeMatch[1]);
  // 路線連結（/maps/dir/起點/終點/@地圖中心）：起點才是上車地點，
  // @ 座標只是地圖中心，不可當上車座標。
  const dirSegments = url.pathname.split("/maps/dir/")[1]?.split("/") || null;
  if (dirSegments) {
    const origin = decodePlaceName(dirSegments[0] || "");
    const originCoords = origin.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/u);
    // dir 連結的 @/!3d!4d 多為地圖中心或終點座標，一律不當上車座標。
    location = originCoords ? parseCoordinatePair(originCoords[1], originCoords[2]) : null;
    if (!originCoords && origin && !origin.startsWith("data=")) placeName = origin;
  }
  if (!placeName) {
    for (const key of ["origin", "q", "query", "destination", "daddr"]) {
      const value = url.searchParams.get(key);
      if (value && !/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/u.test(value)) {
        placeName = decodePlaceName(value);
        break;
      }
    }
  }
  // 座標字串不是地點名稱。
  if (/^-?\d+(?:\.\d+)?[,\s]+-?\d+(?:\.\d+)?$/u.test(placeName)) placeName = "";
  if (!location && !placeName) return null;
  return { location, placeName: placeName || null };
}

// 跟隨短連結轉址到最終 URL；每一跳都驗白名單。回傳 parseMapsUrl 結果或 null。
export async function resolveMapsLink(rawUrl, fetchImpl = fetch) {
  let current;
  try {
    current = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!isAllowedMapsUrl(current)) return null;
  // 已是完整 Maps URL 且抽得到座標/名稱就不必再打網路。
  const direct = parseMapsUrl(current.toString());
  const isShortLink = current.hostname === "maps.app.goo.gl" || current.hostname === "goo.gl";
  if (direct && !isShortLink) return direct;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response;
    try {
      response = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch {
      return null;
    }
    const locationHeader = response.headers?.get?.("location");
    // 不讀 body，避免下載整頁地圖 HTML。
    try { await response.body?.cancel?.(); } catch { /* ignore */ }
    if (!locationHeader) {
      // 無轉址：用目前 URL 解析（可能已是最終頁）。
      return parseMapsUrl(current.toString());
    }
    let next;
    try {
      next = new URL(locationHeader, current);
    } catch {
      return null;
    }
    if (!isAllowedMapsUrl(next)) return null;
    current = next;
    const parsed = parseMapsUrl(current.toString());
    if (parsed && current.hostname !== "maps.app.goo.gl" && current.hostname !== "goo.gl") {
      return parsed;
    }
  }
  return parseMapsUrl(current.toString());
}
