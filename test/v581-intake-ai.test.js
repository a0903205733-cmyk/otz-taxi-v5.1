import test from "node:test";
import assert from "node:assert/strict";
import { parseAiIntakeResponse, askAiIntakeParse } from "../src/intake-ai.js";
import { assessIntakeConfidence, extractIntakeText, parseIntakeMention } from "../src/group-intake.js";

const PICKUP = "屏東縣甲鄉乙村丙路100號";
const DEST = "屏東縣丁鄉戊村己路200之7號";
const SOURCE = `麻煩一台 +30 街口123456789 從${PICKUP}載到${DEST} 謝謝`;

function mockGemini(payload) {
  return async () => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] })
  });
}

test("v5.8.3 AI 補位：mock Gemini 結構化切分", async () => {
  const ai = await askAiIntakeParse(SOURCE, {
    env: { GEMINI_API_KEY: "test-key" },
    fetch: mockGemini({
      pickup: PICKUP, destination: DEST, surcharge: 30,
      payment: "街口", code: "123456789", notes: "", confidence: 0.9
    })
  });
  assert.equal(ai.pickup, PICKUP);
  assert.equal(ai.destination, DEST);
  assert.equal(ai.surcharge, 30);
  assert.equal(ai.payment, "街口");
  assert.equal(ai.code, "123456789");
});

test("v5.8.3 AI 不得編造地址/加價：不在原文整筆作廢", () => {
  assert.equal(parseAiIntakeResponse(JSON.stringify({
    pickup: "屏東縣不存在鄉假路999號", destination: DEST,
    surcharge: null, payment: "", code: "", notes: "", confidence: 0.9
  }), SOURCE), null);
  assert.equal(parseAiIntakeResponse(JSON.stringify({
    pickup: PICKUP, destination: DEST, surcharge: 999,
    payment: "", code: "", notes: "", confidence: 0.9
  }), SOURCE), null);
});

test("v5.8.3 AI 嚴格 schema：多餘欄位/型別錯誤作廢", () => {
  assert.equal(parseAiIntakeResponse(JSON.stringify({
    pickup: PICKUP, destination: DEST, fare: 600, confidence: 0.9
  }), SOURCE), null);
  assert.equal(parseAiIntakeResponse(JSON.stringify({
    pickup: PICKUP, destination: DEST, surcharge: "30", confidence: 0.9
  }), SOURCE), null);
  assert.equal(parseAiIntakeResponse("不是 JSON", SOURCE), null);
});

test("v5.8.3 AI 逾時/無 key 降級回 null", async () => {
  assert.equal(await askAiIntakeParse(SOURCE, { env: {} }), null);
  const slow = await askAiIntakeParse(SOURCE, {
    env: { GEMINI_API_KEY: "test-key" },
    timeoutMs: 10,
    fetch: (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })
  });
  assert.equal(slow, null);
});

test("v5.8.3 規則信心：齊全高信心、缺下車低信心、無上車 none", () => {
  assert.equal(assessIntakeConfidence({ pickup: PICKUP, destination: DEST }), "high");
  assert.equal(assessIntakeConfidence({ pickup: PICKUP, destination: "" }), "high"); // v5.11.25 下車可選
  assert.equal(assessIntakeConfidence({ pickup: "街口123", destination: DEST }), "low");
  assert.equal(assessIntakeConfidence(null), "none");
});

test("v5.8.3 規則判定標記來源 rule，extractIntakeText 去 mention", () => {
  const event = {
    destination: "main-bot",
    source: { type: "group", groupId: "C0b0d5b3bce8b7d9cfe8eb2e133afeafa" },
    message: {
      type: "text",
      text: `@OTZ +30 街口123456789\n${PICKUP}\n下車：${DEST}`,
      mention: { mentionees: [{ type: "user", userId: "main-bot", index: 0, length: 4 }] }
    }
  };
  assert.match(extractIntakeText(event, "main-bot"), /\+30 街口/u);
  assert.equal(parseIntakeMention(event, "main-bot").source, "rule");
});
