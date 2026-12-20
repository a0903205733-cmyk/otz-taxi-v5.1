import { AI_KNOWLEDGE } from "./ai-knowledge.js";
import { applyFleetBrand, normalizeFleet, fleetCancellationPolicyText, fleetWaitingPolicyText, fleetFareSettings } from "./fleets.js";

const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MS = 8000;
const MAX_REPLY_LENGTH = 500;
// AI 說明計費規則時允許出現的金額：僅本車隊參數（B9），其他車隊的
// 起跳/低消/取消費不得借用；未在清單內的金額視為自行編造報價，攔下改引導。
const FARE_AMOUNT_KEYS = [
  "base_fare", "per_km", "per_minute", "min_fare", "night_surcharge",
  "seven_seater_surcharge", "suv_surcharge", "extra_passengers_surcharge",
  "cancellation_fee", "waiting_per_minute"
];
function allowedFareAmounts(options = {}) {
  const cfg = options.fareSettings && typeof options.fareSettings === "object"
    ? options.fareSettings
    : fleetFareSettings({}, options.fleet || "otz", {});
  const amounts = new Set();
  for (const key of FARE_AMOUNT_KEYS) {
    const value = Number(cfg[key]);
    if (Number.isFinite(value) && value > 0) amounts.add(value);
  }
  const fleet = normalizeFleet(options.fleet || cfg.fleet || "otz");
  if (fleet === "otz" && cfg.donggang_night_fare_enabled) {
    const donggang = Number(cfg.donggang_night_fare);
    if (Number.isFinite(donggang) && donggang > 0) amounts.add(donggang);
  }
  return amounts;
}

// 中文數字金額（六百元/三百五十元）轉數值，無法解析回 null。
function chineseNumeralValue(text) {
  const digits = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000, 萬: 10000 };
  let total = 0, section = 0, pending = null;
  for (const char of String(text || "")) {
    if (char in digits) { pending = digits[char]; continue; }
    if (!(char in units)) return null;
    const unit = units[char];
    if (unit === 10000) {
      section = (section + (pending ?? 0)) * unit;
      total += section; section = 0;
    } else {
      section += (pending ?? 1) * unit;
    }
    pending = null;
  }
  const value = total + section + (pending ?? 0);
  return value > 0 ? value : null;
}

// 從 AI 回覆擷取所有金額宣稱：全形先 NFKC 轉半形（B4），涵蓋
// 「600元/600塊」「NT$600/$600」「六百元」與無單位車資語境
// （車資約600、這趟是600、600就好）；分鐘/公里/人數等非金額單位排除。
export function extractAiAmounts(reply) {
  const text = String(reply || "").normalize("NFKC");
  const amounts = [];
  for (const match of text.matchAll(/(\d[\d,]*)\s*(?:元|塊|圓)/gu)) {
    amounts.push(Number(match[1].replace(/,/gu, "")));
  }
  for (const match of text.matchAll(/(?:NT\$|NTD|\$)\s*(\d[\d,]*)/giu)) {
    amounts.push(Number(match[1].replace(/,/gu, "")));
  }
  for (const match of text.matchAll(/([零一二兩三四五六七八九十百千萬]+)\s*(?:元|塊|圓)/gu)) {
    const value = chineseNumeralValue(match[1]);
    if (value !== null) amounts.push(value);
  }
  // 無單位車資語境需有連接詞（是/約/大概/只要/冒號）或緊貼數字，
  // 避免「這趟到高鐵4樓」「載您搭3點船班」這類非金額數字誤攔。
  const fareContext = /(?:車資|總價|費用|價格|價錢|收費|合計|總共|這趟)(?:[^0-9零一二兩三四五六七八九]{0,6}?(?:是|為|約|大概|只要|收|：|:|=))?\s*(\d[\d,]*)(?!\s*(?:分鐘|分|公里|人|位|小時|天|趟|號|樓|歲|點))/gu;
  for (const match of text.matchAll(fareContext)) {
    amounts.push(Number(match[1].replace(/,/gu, "")));
  }
  const fareContextZh = /(?:車資|總價|費用|價格|價錢|收費|合計|總共|這趟)(?:[^0-9零一二兩三四五六七八九]{0,6}?(?:是|為|約|大概|只要|收|：|:|=))\s*([零一二兩三四五六七八九十百千萬]+)(?![零一二兩三四五六七八九十百千萬]*(?:分鐘|公里|人|位|小時|樓|點))/gu;
  for (const match of text.matchAll(fareContextZh)) {
    const value = chineseNumeralValue(match[1]);
    if (value !== null) amounts.push(value);
  }
  for (const match of text.matchAll(/(\d[\d,]*)\s*(?:就好|而已)/gu)) {
    if (/車|趟|載|到/u.test(text)) amounts.push(Number(match[1].replace(/,/gu, "")));
  }
  return amounts.filter(value => Number.isFinite(value) && value > 0);
}
// 議價出價（例：「直1000」「直一千」）與超出已知車型規則的
// 8 人座以上需求：不可自行報價或承諾車型，一律轉真人確認，
// 即使訊息同時是標籤式叫車表單也一樣。
const BARGAIN_OFFER_PATTERN = /直\s*(?:\d{2,}|[一二兩三四五六七八九十百千]{2,})/u;
const OVERSIZE_VEHICLE_PATTERN =
  /(?:[89]|八|九|十)\s*(?:[-~～至]\s*(?:[89]|九|十)\s*)?(?:人)?座/u;

export function isOversizeVehicleOrBargainRequest(text) {
  const input = String(text || "").normalize("NFKC");
  return BARGAIN_OFFER_PATTERN.test(input) || OVERSIZE_VEHICLE_PATTERN.test(input);
}

const ESCALATE_PATTERNS = [
  /來回|包車|長期(?:合作|固定)|月結|簽約/u,
  /客訴|投訴|抱怨|太久了|等好久|已讀沒回|沒人回|老板沒回|老闆沒回|還沒來|沒看到車|司機未到|繞路|多收|態度(?:很)?差|騷擾|私加|遺失|遺落|忘在車上|掉在車上/u,
  /地區[：:][\s\S]*車輛[：:]|應徵(?:司機|白牌).{2,}|我想應徵/u,
  /便宜一點|算便宜|折扣|優惠價|殺價|議價/u,
  BARGAIN_OFFER_PATTERN,
  OVERSIZE_VEHICLE_PATTERN,
  /發票|收據|報帳/u,
  /抽成|靠行|薪水|收入多少/u,
  /記者|媒體|警察|法院|律師|消保|公家機關/u
];

// 明確要求真人客服（整句錨定，避免誤傷含地名/路線的句子，
// 例：「東港到左營高鐵」或地點名稱含「客服」二字都不命中）。
// 命中時不可被當上車地點解析，須走真人轉接（escalate/handoff）。
const HUMAN_SERVICE_REQUEST_PATTERN =
  /^(?:請|麻煩(?:你|您)?|幫我|我要|我想|想要|需要)?\s*(?:聯絡|連絡|找|轉|接)?\s*(?:真人|人工)?\s*客服(?:人員)?[。!！~～\s]*$/u;
const HUMAN_SERVICE_REQUEST_PATTERN_ALT =
  /^(?:請|麻煩(?:你|您)?)?\s*(?:幫我)?\s*(?:轉|找|接|聯絡|連絡)\s*(?:真人|人工)(?:客服)?[。!！~～\s]*$/u;

export function isHumanServiceRequest(text) {
  const input = String(text || "").normalize("NFKC").trim();
  if (!input || input.length > 20) return false;
  return HUMAN_SERVICE_REQUEST_PATTERN.test(input) ||
    HUMAN_SERVICE_REQUEST_PATTERN_ALT.test(input);
}

export function shouldEscalateByRule(text) {
  const input = String(text || "").normalize("NFKC");
  return isHumanServiceRequest(input) ||
    ESCALATE_PATTERNS.some(pattern => pattern.test(input));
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
  /已(?:有|找到|配到)司機(?:接單)?/u,
  // B4 補：在路上/快到了/訂好/派車中/尋車中/派得到等完成或進行式宣稱。
  /(?:司機|車子|車輛)?(?:已|已經)?在路上/u,
  /(?:司機|車子|車輛)?快到了|快到囉|即將抵達|馬上(?:就)?到(?:了|囉)?/u,
  /(?:已|已經|幫您|幫你)?訂好(?:車|了|囉)/u,
  /派車中|尋車中|媒合中|安排車輛中/u,
  /派得到|叫得到車|配到車|有車了/u
];

export function sanitizeAiResult(result, customerText, options = {}) {
  if (!result) return null;
  let { reply, intent, escalate } = result;

  if (shouldEscalateByRule(customerText)) escalate = true;

  const normalizedReply = reply.normalize("NFKC");
  if (DISPATCH_CLAIM_PATTERNS.some(pattern => pattern.test(normalizedReply))) {
    if (escalate) {
      reply = "好的，我轉真人客服跟您確認，請稍等喔";
    } else {
      reply = "好的，請提供上車和下車地點，我幫您確認並試算車資喔";
      intent = "booking";
    }
  }

  // 程式層把關：AI 不准自己編報價金額；allowlist 僅本車隊參數（B9），
  // 不再接受呼叫端傳入的任意金額清單（舊 allowedAmounts 忽略）。
  const allowedAmounts = allowedFareAmounts(options);
  const amounts = extractAiAmounts(reply);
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
  if (cancellationFee > 0 && /不收取消費|取消免費|免費取消/u.test(normalizedReply)) {
    reply = fleetCancellationPolicyText(options.fareSettings);
    intent = "other";
  }

  // 不可保證有車或保證抵達時間（「不保證」是正確說法，放行）。
  if (/(?:保證|一定)(?:會有車|有車|準時|到)/u.test(normalizedReply) && !/不保證|無法保證|不能保證/u.test(normalizedReply)) {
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
              (fareSettings ? `\n本車隊計費參數（僅供說明規則，不可自行計算總價）：起跳 ${fareSettings.base_fare} 元、每公里 ${fareSettings.per_km} 元、每分鐘 ${fareSettings.per_minute} 元、低消 ${fareSettings.min_fare} 元、七人座加價 ${fareSettings.seven_seater_surcharge} 元、指定休旅車加價 ${fareSettings.suv_surcharge} 元、五人以上加價 ${fareSettings.extra_passengers_surcharge} 元${normalizeFleet(fleet) === "otz" && fareSettings.donggang_night_fare_enabled ? `、東港深夜（00:00-06:00）單趟 ${fareSettings.donggang_night_fare} 元` : ""}。本車隊參數優先於上文範例。${Number(fareSettings.cancellation_fee || 0) > 0 ? `本車隊取消/等待規則：${fleetWaitingPolicyText(fareSettings) || ""}${fleetCancellationPolicyText(fareSettings)}不可說取消免費；等待費與取消費由真人客服確認收取，不可宣稱已自動扣款。` : "本車隊取消不收取消費。"}` : "") }] },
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
      fareSettings
    });
  } catch (error) {
    console.error("Gemini API request error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
