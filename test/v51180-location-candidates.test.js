import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLocation, searchLocationCandidates } from "../src/locations.js";
import { askAiPickLocationCandidate, parseAiCandidatePick } from "../src/ai.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.81 AI 候選判斷＋回覆精簡（使用者核准）：地點驗證失敗時
// Google 候選交 Gemini 只能挑編號、客人確認才建單；AI 沒把握列
// 候選、AI 掛掉退回原流程。server 端確認/否認/都不對接續流程以
// 原始碼斷言覆蓋（handleText 需 LINE/DB 環境，沿用既有測試模式）。

const PINGTUNG = { latitude: 22.673, longitude: 120.487 };
const TAIPEI = { latitude: 25.033, longitude: 121.565 };

function place(overrides = {}) {
  return {
    id: "place-1",
    displayName: { text: "某某小吃" },
    formattedAddress: "900屏東縣屏東市忠孝路1號",
    location: PINGTUNG,
    primaryType: "restaurant",
    types: ["restaurant", "point_of_interest"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: "屏東市", types: ["administrative_area_level_3"] }
    ],
    ...overrides
  };
}

function mockFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

test("place name mismatch error carries Google candidates for AI pick", async () => {
  const restore = mockFetch(async () => Response.json({
    places: [
      place({ id: "a", displayName: { text: "阿明小吃店" } }),
      place({ id: "b", displayName: { text: "阿明小吃攤" },
        formattedAddress: "928屏東縣東港鎮朝隆路2號",
        location: { latitude: 22.465, longitude: 120.45 } }),
      // 外島候選不進清單（服務範圍把關）
      place({ id: "c", displayName: { text: "澎湖小吃" },
        formattedAddress: "880澎湖縣馬公市中正路1號",
        location: { latitude: 23.57, longitude: 119.58 },
        addressComponents: [
          { longText: "台灣", shortText: "TW", types: ["country"] },
          { longText: "澎湖縣", types: ["administrative_area_level_1"] }
        ] })
    ]
  }));
  try {
    await assert.rejects(validateLocation("阿明小吃", "test-key"), error => {
      assert.equal(error.code, "LOCATION_UNVERIFIED");
      assert.ok(Array.isArray(error.candidates));
      assert.equal(error.candidates.length, 2);
      assert.equal(error.candidates[0].name, "阿明小吃店");
      assert.ok(error.candidates.every(c =>
        !c.formattedAddress.includes("澎湖")));
      return true;
    });
  } finally { restore(); }
});

test("searchLocationCandidates biases to other side / service area", async () => {
  let body;
  const restore = mockFetch(async (url, init) => {
    body = JSON.parse(init.body);
    return Response.json({ places: [place()] });
  });
  try {
    const candidates = await searchLocationCandidates("某某小吃", "test-key",
      { biasLocation: PINGTUNG });
    assert.equal(candidates.length, 1);
    assert.equal(body.locationBias.circle.center.latitude, PINGTUNG.latitude);
    assert.equal(body.locationBias.circle.center.longitude, PINGTUNG.longitude);
    assert.ok(body.locationBias.circle.radius <= 50000);
    // 無另一端座標時偏向南高屏服務範圍中心
    await searchLocationCandidates("某某小吃", "test-key");
    assert.ok(body.locationBias.circle.center.latitude > 22 &&
      body.locationBias.circle.center.latitude < 23.5);
  } finally { restore(); }
});

test("searchLocationCandidates failure returns empty (fallback)", async () => {
  const restore = mockFetch(async () => { throw new Error("network"); });
  try {
    assert.deepEqual(
      await searchLocationCandidates("某某小吃", "test-key"), []);
  } finally { restore(); }
});

test("parseAiCandidatePick rejects out-of-list and garbage", () => {
  assert.deepEqual(parseAiCandidatePick(
    '{"index":1,"confident":true}', 3),
    { index: 1, confident: true, rewrites: [] });
  assert.deepEqual(parseAiCandidatePick(
    '{"index":-1,"confident":false,"rewrites":["屏東市某某小吃"]}', 3),
    { index: -1, confident: false, rewrites: ["屏東市某某小吃"] });
  assert.equal(parseAiCandidatePick('{"index":5,"confident":true}', 3), null);
  assert.equal(parseAiCandidatePick('{"index":-2}', 3), null);
  assert.equal(parseAiCandidatePick("不是 JSON", 3), null);
  assert.equal(parseAiCandidatePick('{"index":"1"}', 3), null);
  // 改寫字串清洗：網址/過長剔除、最多 2 個
  const cleaned = parseAiCandidatePick(JSON.stringify({
    index: -1, rewrites: ["https://evil.example", "屏東某某小吃",
      "東港某某小吃", "第三個"]
  }), 2);
  assert.deepEqual(cleaned.rewrites, ["屏東某某小吃", "東港某某小吃"]);
});

function geminiPick(payload) {
  return {
    ok: true, status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }]
    })
  };
}

const CANDIDATES = [
  { name: "阿明小吃店", formattedAddress: "900屏東縣屏東市忠孝路1號",
    area: "屏東縣屏東市忠孝路", distanceKm: 3.2, types: ["restaurant"] },
  { name: "阿明小吃店", formattedAddress: "110台北市信義區忠孝東路1號",
    area: "台北市信義區忠孝東路", distanceKm: 320, types: ["restaurant"] }
];

test("AI pick prompt includes distance/area and returns index only", async () => {
  let prompt;
  const pick = await askAiPickLocationCandidate(
    { query: "阿明小吃", side: "pickup", otherLocation: "屏東車站",
      candidates: CANDIDATES },
    { env: { GEMINI_API_KEY: "test-key" },
      fetch: async (url, init) => {
        prompt = JSON.parse(init.body).contents[0].parts[0].text;
        return geminiPick({ index: 0, confident: true, rewrites: [] });
      } });
  assert.deepEqual(pick, { index: 0, confident: true, rewrites: [] });
  assert.match(prompt, /距離約 3\.2 公里/);
  assert.match(prompt, /距離約 320 公里/);
  assert.match(prompt, /只能從清單挑編號/);
  assert.match(prompt, /rewrites/);
});

test("AI pick failure / no key returns null (fallback to old flow)", async () => {
  assert.equal(await askAiPickLocationCandidate(
    { query: "阿明小吃", candidates: CANDIDATES }, { env: {} }), null);
  assert.equal(await askAiPickLocationCandidate(
    { query: "阿明小吃", candidates: CANDIDATES },
    { env: { GEMINI_API_KEY: "k" },
      fetch: async () => { throw new Error("down"); } }), null);
  // AI 回清單外編號 → null，不採用
  assert.equal(await askAiPickLocationCandidate(
    { query: "阿明小吃", candidates: CANDIDATES },
    { env: { GEMINI_API_KEY: "k" },
      fetch: async () => geminiPick({ index: 9, confident: true }) }), null);
});

test("server candidate flow wiring (confirm/deny/list/reject-all/learn)", () => {
  const server = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  // offer 與補查上限
  assert.match(server, /tryOfferLocationCandidates/);
  assert.match(server, /LOCATION_CANDIDATE_MAX_SUPPLEMENT_SEARCHES = 2/);
  // 客人確認問句精簡＋區別資訊（鄉鎮/路名在 label、完整地址另行）
  assert.match(server, /是哪個？回編號/);
  assert.match(server, /是回「是」，不是回「不是」/);
  assert.match(server, /candidateDisplayLabel/);
  assert.match(server, /都不對回「都不對」/);
  // 確認後接續、訂單保留原始寫法、去識別化學習記錄
  assert.match(server, /resumeWithConfirmedCandidate/);
  assert.match(server, /location_candidate_confirmed/);
  assert.match(server, /original_query: pending\.query/);
  // 都不對退回失敗計數/轉真人
  assert.match(server, /rejectAllLocationCandidates/);
  // 主要入口都有接 offer
  for (const resumeType of ["single-pickup", "destination-only",
      "reservation-single", "reservation-route", "route"]) {
    assert.ok(server.includes(`type: "${resumeType}"`), resumeType);
  }
});

test("concise replies: no verbose stock phrases in customer copy", () => {
  const server = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  const knowledge = readFileSync(
    new URL("../src/ai-knowledge.js", import.meta.url), "utf8");
  assert.doesNotMatch(server, /不好意思，我還是無法確認/);
  assert.doesNotMatch(server, /請稍等喔/);
  assert.doesNotMatch(server, /我可以幫您試算車資/);
  assert.match(server, /已轉真人客服，不用再重傳/);
  // AI prompt 精簡硬規則
  assert.match(knowledge, /回覆控制在 1-2 句/);
  assert.match(knowledge, /不重複客人說過的話，不加結尾客套/);
  // 必要資訊保留：確認摘要/金額/等待取消費揭露仍在
  assert.match(server, /偵測到叫車地址/);
  assert.match(server, /fleetWaitingPolicyText/);
  assert.match(server, /fleetCancellationPolicyText/);
});
