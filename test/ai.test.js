import test from "node:test";
import assert from "node:assert/strict";
import { askAiCustomerService, parseAiResponse, sanitizeAiResult, shouldEscalateByRule } from "../src/ai.js";
import { calculateFare, calculateDonggangTownFare, isDonggangNightFareTime } from "../src/fare.js";

function geminiResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }]
    })
  };
}

test("parseAiResponse parses structured JSON and rejects garbage", () => {
  assert.deepEqual(
    parseAiResponse('{"reply":"好的喔","intent":"greeting","escalate":false}'),
    { reply: "好的喔", intent: "greeting", escalate: false }
  );
  assert.deepEqual(
    parseAiResponse('```json\n{"reply":"稍等","intent":"other","escalate":true}\n```'),
    { reply: "稍等", intent: "other", escalate: true }
  );
  assert.equal(parseAiResponse("不是 JSON"), null);
  assert.equal(parseAiResponse('{"reply":"","intent":"other","escalate":false}'), null);
  assert.equal(parseAiResponse(""), null);
  assert.equal(parseAiResponse(null), null);
});

test("rule-based escalation covers charter, complaint, bargaining, invoice, recruitment terms", () => {
  for (const text of ["來回有優惠嗎", "想包車一天", "太久了老闆", "車子還沒來", "便宜一點啦",
    "你們有發票嗎", "抽成怎麼算", "長期固定合作可以談嗎"]) {
    assert.equal(shouldEscalateByRule(text), true, text);
  }
  for (const text of ["東港有車嗎", "可以 LINE Pay 嗎", "半夜也叫得到車嗎"]) {
    assert.equal(shouldEscalateByRule(text), false, text);
  }
});

test("sanitize forces escalate and blocks invented prices and guarantees", () => {
  const charter = sanitizeAiResult(
    { reply: "包車一天 5000 元", intent: "charter", escalate: false }, "想包車一天");
  assert.equal(charter.escalate, true);
  assert.doesNotMatch(charter.reply, /5000/);

  const invented = sanitizeAiResult(
    { reply: "東港到機場大概 600 元左右", intent: "fare_quote", escalate: false },
    "東港到小港機場多少錢");
  assert.match(invented.reply, /上下車地點/);
  assert.doesNotMatch(invented.reply, /600/);

  const rules = sanitizeAiResult(
    { reply: "起跳 60 元、每公里 20 元、低消 100 元喔", intent: "fare_quote", escalate: false },
    "你們怎麼收費");
  assert.match(rules.reply, /60 元/);

  const guarantee = sanitizeAiResult(
    { reply: "放心，明天保證有車", intent: "booking", escalate: false }, "確定明天會有車嗎");
  assert.equal(guarantee.escalate, true);
  assert.match(guarantee.reply, /不保證/);
});

test("no API key returns null without calling fetch", async () => {
  let called = false;
  const result = await askAiCustomerService({ text: "東港有車嗎" }, {
    env: {},
    fetch: async () => { called = true; throw new Error("should not be called"); }
  });
  assert.equal(result, null);
  assert.equal(called, false);
});

test("successful Gemini call returns sanitized structured result", async () => {
  let request;
  const result = await askAiCustomerService(
    { text: "可以 LINE Pay 嗎", history: [{ direction: "in", content: "你好" }] },
    {
      env: { GEMINI_API_KEY: "test-key" },
      fetch: async (url, options) => {
        request = { url, options };
        return geminiResponse({ reply: "可以喔，LINE Pay、街口、現金都可以", intent: "payment", escalate: false });
      }
    }
  );
  assert.deepEqual(result, { reply: "可以喔，LINE Pay、街口、現金都可以", intent: "payment", escalate: false });
  assert.match(request.url, /gemini-3\.1-flash-lite:generateContent/);
  assert.equal(request.options.headers["x-goog-api-key"], "test-key");
  const body = JSON.parse(request.options.body);
  assert.match(body.systemInstruction.parts[0].text, /OTZ 車隊/);
  assert.equal(body.contents.at(-1).parts[0].text, "可以 LINE Pay 嗎");
});

test("Gemini HTTP error, malformed JSON and timeout all return null", async () => {
  const env = { GEMINI_API_KEY: "test-key" };
  assert.equal(await askAiCustomerService({ text: "你好" }, {
    env, fetch: async () => ({ ok: false, status: 500, json: async () => ({}) })
  }), null);
  assert.equal(await askAiCustomerService({ text: "你好" }, {
    env,
    fetch: async () => ({
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "自由發揮的文字" }] } }] })
    })
  }), null);
  assert.equal(await askAiCustomerService({ text: "你好" }, {
    env,
    timeoutMs: 10,
    fetch: (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })
  }), null);
});

test("Donggang 150 fare only applies 00:00-06:00 Taipei time", () => {
  // 台北時間 = UTC+8
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T15:59:00Z")), false); // 23:59 台北
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T16:00:00Z")), true);  // 00:00 台北
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T21:59:00Z")), true);  // 05:59 台北
  assert.equal(isDonggangNightFareTime(new Date("2026-12-20T22:00:00Z")), false); // 06:00 台北
  assert.equal(calculateDonggangTownFare().estimatedFare, 150);
});

test("calculateFare enforces the 100 minimum fare", () => {
  assert.equal(calculateFare(0, 0, 0, {}).estimatedFare, 100);
  assert.equal(calculateFare(0.5, 2, 0, {}).estimatedFare, 100);
  assert.equal(calculateFare(10, 20, 0, {}).estimatedFare, 300);
  assert.equal(calculateFare(10, 20, 50, {}).estimatedFare, 350);
});
