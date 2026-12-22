// v5.11.17：LINE 叫車頁連結簽名 token。
// 客人傳「我要叫車」→ 回覆帶 token 的客人叫車頁連結；
// 客人頁下單帶回 token，伺服器驗簽後把訂單摘要 push 回該客人 LINE。
// token = base64url(payload).base64url(HMAC-SHA256)，payload 含
// fleet / line_user_id / exp。簽名金鑰用該車隊 LINE channel secret
// （或 BOOKING_LINK_SECRET 覆寫），不可偽造、過期失效。
import crypto from "node:crypto";
import { getFleetChannelConfig, normalizeFleet, fleetBrand } from "./fleets.js";

export const BOOKING_LINK_TTL_MS = 2 * 60 * 60 * 1000; // 2 小時

function signingSecret(fleet, env = process.env) {
  const override = String(env.BOOKING_LINK_SECRET || "").trim();
  if (override) return override;
  return getFleetChannelConfig(fleet, env).secret || "";
}

function sign(payloadB64, secret) {
  return crypto.createHmac("sha256", secret).update(payloadB64)
    .digest("base64url");
}

export function createBookingLinkToken({ fleet, lineUserId, now = Date.now(),
  ttlMs = BOOKING_LINK_TTL_MS, env = process.env } = {}) {
  const id = normalizeFleet(fleet);
  const userId = String(lineUserId || "").trim();
  const secret = signingSecret(id, env);
  if (!userId || !secret) return null;
  const payload = { f: id, u: userId, exp: now + ttlMs };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64url");
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

export function verifyBookingLinkToken(token, { now = Date.now(),
  env = process.env } = {}) {
  const raw = String(token || "").trim();
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const fleet = normalizeFleet(payload?.f);
  const lineUserId = String(payload?.u || "").trim();
  const exp = Number(payload?.exp || 0);
  if (!lineUserId || !exp || exp < now) return null;
  const secret = signingSecret(fleet, env);
  if (!secret) return null;
  const expected = sign(payloadB64, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { fleet, lineUserId, exp };
}

export function bookingPageUrl({ fleet, token, env = process.env } = {}) {
  const id = normalizeFleet(fleet);
  const base = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/u, "") ||
    (env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${String(env.RAILWAY_PUBLIC_DOMAIN).trim()}`
      : "https://otz-line-bot-production.up.railway.app");
  const params = new URLSearchParams();
  if (id !== "otz") params.set("fleet", id);
  if (token) params.set("lt", token);
  const query = params.toString();
  return `${base}/guest/${query ? `?${query}` : ""}`;
}

// v5.11.21：叫車頁 Flex 按鈕，網址藏在按鈕 action，不露長網址。
export function bookingButtonFlex({ fleet, url } = {}) {
  return {
    type: "flex",
    altText: "點「叫車」填地點試算車資並下單",
    contents: {
      type: "bubble",
      header: {
        type: "box", layout: "vertical",
        contents: [
          { type: "text", text: `🚕 ${fleetBrand(normalizeFleet(fleet))}`,
            weight: "bold", size: "xl" }
        ]
      },
      body: {
        type: "box", layout: "vertical", spacing: "md",
        contents: [
          { type: "text", wrap: true,
            text: "點下方「叫車」填好地點，就能試算車資並下單。下單完成後訂單會出現在這個聊天室。" },
          { type: "text", wrap: true, size: "sm", color: "#777777",
            text: "也可以直接在這裡傳上車與下車地點給我。" }
        ]
      },
      footer: {
        type: "box", layout: "vertical",
        contents: [
          { type: "button", style: "primary", height: "md",
            action: { type: "uri", label: "叫車", uri: String(url || "") } }
        ]
      }
    }
  };
}
