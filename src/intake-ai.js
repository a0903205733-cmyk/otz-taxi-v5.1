// 接單群組 AI 補位判定（v5.8.1）：規則先行，規則抓不到上下車或
// 信心低時才呼叫 Gemini。AI 只做文字切分，不得編造地址/價格：
// 回傳的地址/加價/付款/代碼必須能在原文找到，否則整筆判定作廢。
// AI 結果仍須經地圖驗證（server 層）通過才派單。
const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MS = 6000;
const PAYMENTS = ["街口", "街口支付", "LINE Pay", "現金", "轉帳", "刷卡"];
const ALLOWED_KEYS = new Set([
  "pickup", "destination", "surcharge", "payment", "code", "notes", "confidence"
]);

function normalizeForMatch(value) {
  return String(value || "").normalize("NFKC")
    .replace(/[\s\p{P}]/gu, "").toLowerCase();
}

function appearsInSource(value, source) {
  const needle = normalizeForMatch(value);
  if (!needle) return false;
  return normalizeForMatch(source).includes(needle);
}

// 嚴格 schema：多餘欄位、型別錯誤、地址不在原文（編造）一律 null。
export function parseAiIntakeResponse(rawText, sourceText) {
  if (!rawText || typeof rawText !== "string") return null;
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  let parsed;
  try { parsed = JSON.parse(cleaned); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (Object.keys(parsed).some(key => !ALLOWED_KEYS.has(key))) return null;

  const pickup = typeof parsed.pickup === "string" ? parsed.pickup.trim() : "";
  const destination = typeof parsed.destination === "string" ? parsed.destination.trim() : "";
  if (!pickup || pickup.length > 120 || destination.length > 120) return null;
  if (!appearsInSource(pickup, sourceText)) return null;
  if (destination && !appearsInSource(destination, sourceText)) return null;

  let surcharge = null;
  if (parsed.surcharge !== null && parsed.surcharge !== undefined) {
    if (!Number.isInteger(parsed.surcharge) || parsed.surcharge < 0 || parsed.surcharge > 5000) return null;
    if (!appearsInSource(String(parsed.surcharge), sourceText)) return null;
    surcharge = parsed.surcharge;
  }
  let payment = "";
  if (parsed.payment) {
    if (typeof parsed.payment !== "string" || !PAYMENTS.includes(parsed.payment.trim())) return null;
    payment = parsed.payment.trim();
    if (!appearsInSource(payment.replace(/\s+/gu, ""), sourceText) &&
        !appearsInSource(payment, sourceText)) return null;
  }
  let code = "";
  if (parsed.code) {
    if (typeof parsed.code !== "string" || !/^\d{4,}$/u.test(parsed.code.trim())) return null;
    code = parsed.code.trim();
    if (!appearsInSource(code, sourceText)) return null;
  }
  const notes = typeof parsed.notes === "string" ? parsed.notes.trim().slice(0, 120) : "";
  if (parsed.notes !== undefined && parsed.notes !== null && typeof parsed.notes !== "string") return null;
  const confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;

  return { pickup, destination, surcharge, payment, code, notes, confidence };
}

export async function askAiIntakeParse(text, deps = {}) {
  const env = deps.env || process.env;
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const sourceText = String(text || "").trim().slice(0, 1000);
  if (!apiKey || !sourceText) return null;
  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs || TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text:
            "你是台灣車隊接單群組訊息的切分器。只輸出 JSON，不要解釋。" +
            "欄位：pickup（上車地點）、destination（下車地點，沒有就空字串）、" +
            "surcharge（加價金額整數，沒有就 null）、payment（街口/LINE Pay/現金/轉帳/刷卡，沒有就空字串）、" +
            "code（代碼數字串，沒有就空字串）、notes（其他備註）、confidence（0到1）。" +
            "嚴禁編造：每個欄位內容必須逐字來自原文；原文沒有的不要猜。" +
            "首行常見「+30 街口<代碼>」是加價/付款/代碼，不是地址。" +
            "不要輸出車資或價格估計。"
          }] },
          contents: [{ role: "user", parts: [{ text: sourceText }] }],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 300,
            responseMimeType: "application/json"
          }
        }),
        signal: controller.signal
      }
    );
    if (!response?.ok) {
      console.error(`Gemini intake parse failed: HTTP ${response?.status || "unknown"}`);
      return null;
    }
    const data = await response.json();
    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map(part => part?.text || "").join("");
    return parseAiIntakeResponse(rawText, sourceText);
  } catch (error) {
    console.error("Gemini intake parse error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
