import { AI_KNOWLEDGE } from "./ai-knowledge.js";
import { applyFleetBrand, normalizeFleet, fleetCancellationPolicyText, fleetWaitingPolicyText } from "./fleets.js";

const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MS = 8000;
const MAX_REPLY_LENGTH = 500;
// AI 說明計費規則時允許出現的金額；其他金額視為自行編造報價，攔下改引導提供地點。
const ALLOWED_AMOUNTS = new Set([2, 20, 60, 90, 100, 120, 150, 200, 350]); // 含 NTR 起跳100/低消120、SYD 起跳90/低消150、取消費200
const ESCALATE_PATTERNS = [
  /來回|包車|長期(?:合作|固定)|月結|簽約/u,
  /客訴|投訴|抱怨|太久了|等好久|已讀沒回|沒人回|老板沒回|老闆沒回|還沒來|沒看到車|司機未到|繞路|多收|態度(?:很)?差|騷擾|私加|遺失|遺落|忘在車上|掉在車上/u,
  /地區[：:][\s\S]*車輛[：:]|應徵(?:司機|白牌).{2,}|我想應徵/u,
  /便宜一點|算便宜|折扣|優惠價|殺價|議價/u,
  /發票|收據|報帳/u,
  /抽成|靠行|薪水|收入多少/u,
  /記者|媒體|警察|法院|律師|消保|公家機關/u
];

export function shouldEscalateByRule(text) {
  const input = String(text || "");
  return ESCALATE_PATTERNS.some(pattern => pattern.test(input));
}

export function parseAiResponse(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  const reply = String(parsed?.reply || "").trim();
  if (!reply || reply.length > MAX_REPLY_LENGTH) return null;
  return {
    reply,
    intent: String(parsed?.intent || "other").trim() || "other",
    escalate: parsed?.escalate === true
  };
}

// AI 沒有建單/派車能力：完成式派車宣稱（已安排尋車、已派車、
// 司機已出發、車輛抵達等）一律攔截改寫，避免客人誤以為已叫到車。
const DISPATCH_CLAIM_PATTERNS = [
  /(?:已|已經)(?:為您|幫您|幫你)?(?:安排|開始)?(?:尋車|派車|叫車|媒合(?:司機|車輛)?|安排車輛|安排司機)/u,
  /(?:已|已經)(?:為您|幫您|幫你)?(?:安排|派好|叫好|訂好|媒合好)(?:車輛|司機|車)/u,
  /(?:正在|開始)(?:為您|幫您|幫你)?(?:尋車|派車|媒合司機|安排車輛)/u,
  /(?:馬上|立刻|現在)(?:幫您|為您|幫你)(?:尋車|派車|叫車|安排車輛)/u,
  /司機(?:已|已經|正在)(?:出發|接單|前往|在路上|抵達|到達)/u,
  /(?:車輛|車子|司機)(?:已|已經)?(?:抵達|到達)(?:囉|了|現場)?/u,
  /已(?:有|找到|配到)司機(?:接單)?/u
];

export function sanitizeAiResult(result, customerText, options = {}) {
  if (!result) return null;
  let { reply, intent, escalate } = result;

  if (shouldEscalateByRule(customerText)) escalate = true;

  if (DISPATCH_CLAIM_PATTERNS.some(pattern => pattern.test(reply))) {
    if (escalate) {
      reply = "好的，我轉真人客服跟您確認，請稍等喔";
    } else {
      reply = "好的，請提供上車和下車地點，我幫您確認並試算車資喔";
      intent = "booking";
    }
  }

  // 程式層把關：AI 不准自己編報價金額。
  const allowedAmounts = new Set([
    ...ALLOWED_AMOUNTS,
    ...(options.allowedAmounts || []).map(Number).filter(Number.isFinite)
  ]);
  const amounts = [...reply.matchAll(/(\d[\d,]*)\s*(?:元|塊)/gu)]
    .map(match => Number(match[1].replace(/,/gu, "")));
  if (amounts.some(amount => !allowedAmounts.has(amount))) {
    if (escalate) {
      reply = "好的，我轉真人客服跟您確認，請稍等喔";
    } else {
      reply = "請問上下車地點，我幫您試算車資喔";
      intent = "fare_quote";
    }
  }

  // 車隊政策護欄：有取消費的車隊（NTR/SYD 200元）AI 不可說取消免費。
  const cancellationFee = Number(options.fareSettings?.cancellation_fee || 0);
  if (cancellationFee > 0 && /不收取消費|取消免費|免費取消/u.test(reply)) {
    reply = fleetCancellationPolicyText(options.fareSettings);
    intent = "other";
  }

  // 不可保證有車或保證抵達時間（「不保證」是正確說法，放行）。
  if (/(?:保證|一定)(?:會有車|有車|準時|到)/u.test(reply) && !/不保證|無法保證|不能保證/u.test(reply)) {
    reply = "預約不保證一定有車喔，我們會提早幫您媒合，有司機接單會馬上告知";
    escalate = true;
  }

  return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
}

export async function askAiCustomerService({ text, history = [], fleet = "otz", fareSettings = null } = {}, deps = {}) {
  const env = deps.env || process.env;
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const customerText = String(text || "").trim();
  if (!apiKey || !customerText) return null;

  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const contents = [];
  for (const item of history.slice(-10)) {
    const content = String(item?.content || "").trim();
    if (!content) continue;
    contents.push({
      role: item.direction === "in" ? "user" : "model",
      parts: [{ text: content.slice(0, 500) }]
    });
  }
  contents.push({ role: "user", parts: [{ text: customerText.slice(0, 1000) }] });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs || TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: applyFleetBrand(AI_KNOWLEDGE, normalizeFleet(fleet)) +
              (fareSettings ? `\n本車隊計費參數（僅供說明規則，不可自行計算總價）：起跳 ${fareSettings.base_fare} 元、每公里 ${fareSettings.per_km} 元、每分鐘 ${fareSettings.per_minute} 元、低消 ${fareSettings.min_fare} 元、七人座加價 ${fareSettings.seven_seater_surcharge} 元、指定休旅車加價 ${fareSettings.suv_surcharge} 元、五人以上加價 ${fareSettings.extra_passengers_surcharge} 元${fareSettings.donggang_night_fare_enabled ? `、東港深夜（00:00-06:00）單趟 ${fareSettings.donggang_night_fare} 元` : ""}。本車隊參數優先於上文範例。${Number(fareSettings.cancellation_fee || 0) > 0 ? `本車隊取消/等待規則：${fleetWaitingPolicyText(fareSettings) || ""}${fleetCancellationPolicyText(fareSettings)}不可說取消免費；等待費與取消費由真人客服確認收取，不可宣稱已自動扣款。` : "本車隊取消不收取消費。"}` : "") }] },
          contents,
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 300,
            responseMimeType: "application/json"
          }
        }),
        signal: controller.signal
      }
    );
    if (!response?.ok) {
      console.error(`Gemini API request failed: HTTP ${response?.status || "unknown"}`);
      return null;
    }
    const data = await response.json();
    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map(part => part?.text || "")
      .join("");
    return sanitizeAiResult(parseAiResponse(rawText), customerText, {
      fleet,
      fareSettings,
      allowedAmounts: fareSettings
        ? [fareSettings.base_fare, fareSettings.per_km, fareSettings.per_minute,
           fareSettings.min_fare, fareSettings.seven_seater_surcharge,
           fareSettings.suv_surcharge, fareSettings.extra_passengers_surcharge,
           fareSettings.donggang_night_fare, fareSettings.cancellation_fee,
           fareSettings.waiting_per_minute]
        : []
    });
  } catch (error) {
    console.error("Gemini API request error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
