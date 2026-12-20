import { AI_KNOWLEDGE } from "./ai-knowledge.js";

const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MS = 8000;
const MAX_REPLY_LENGTH = 500;
// AI 說明計費規則時允許出現的金額；其他金額視為自行編造報價，攔下改引導提供地點。
const ALLOWED_AMOUNTS = new Set([2, 20, 60, 100, 150, 350]);
const ESCALATE_PATTERNS = [
  /來回|包車|長期(?:合作|固定)|月結|簽約/u,
  /客訴|投訴|抱怨|太久了|還沒來|沒看到車|司機未到|繞路|多收|態度(?:很)?差|騷擾|私加|遺失|忘在車上|掉在車上/u,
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

export function sanitizeAiResult(result, customerText) {
  if (!result) return null;
  let { reply, intent, escalate } = result;

  if (shouldEscalateByRule(customerText)) escalate = true;

  // 程式層把關：AI 不准自己編報價金額。
  const amounts = [...reply.matchAll(/(\d[\d,]*)\s*(?:元|塊)/gu)]
    .map(match => Number(match[1].replace(/,/gu, "")));
  if (amounts.some(amount => !ALLOWED_AMOUNTS.has(amount))) {
    if (escalate) {
      reply = "好的，我轉真人客服跟您確認，請稍等喔";
    } else {
      reply = "請問上下車地點，我幫您試算車資喔";
      intent = "fare_quote";
    }
  }

  // 不可保證有車或保證抵達時間（「不保證」是正確說法，放行）。
  if (/(?:保證|一定)(?:會有車|有車|準時|到)/u.test(reply) && !/不保證|無法保證|不能保證/u.test(reply)) {
    reply = "預約不保證一定有車喔，我們會提早幫您媒合，有司機接單會馬上告知";
    escalate = true;
  }

  return { reply, intent, escalate };
}

export async function askAiCustomerService({ text, history = [] } = {}, deps = {}) {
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
          systemInstruction: { parts: [{ text: AI_KNOWLEDGE }] },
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
    return sanitizeAiResult(parseAiResponse(rawText), customerText);
  } catch (error) {
    console.error("Gemini API request error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
