import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";
import { searchLocationCandidates } from "../src/locations.js";

process.env.OTZ_API_CACHE = "off";

// v5.11.81 真實案例（2027-01-01 20:24-20:34 OTZ 機場接機）：
// 轉真人後客人回答真人「國內」「3號」，舊版「國內」掉進 AI、
// 「3號」靜音到期後被當上車地點列地圖候選插話，候選清單還出現
// 空白第 1 筆且文案冗長。

test("airport short answers are non-location phrases", () => {
  for (const text of ["國內", "國際", "國內線", "國際線", "3號",
    "三號出口", "出口3", "4號", "2樓", "1號門"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
  }
});

test("real locations with house numbers are not misclassified", () => {
  for (const text of ["屏東市中正路3號", "東港鎮朝隆路3號",
    "高雄市新興區復興二路181號", "小港機場", "左營高鐵站"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
});

test("blank candidates are filtered from search results", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    places: [
      { id: "blank", displayName: { text: "" },
        formattedAddress: "台灣",
        location: { latitude: 22.62, longitude: 120.35 },
        types: ["point_of_interest"], addressComponents: [] },
      { id: "real", displayName: { text: "某某小吃" },
        formattedAddress: "900屏東縣屏東市忠孝路1號",
        location: { latitude: 22.673, longitude: 120.487 },
        primaryType: "restaurant", types: ["restaurant"],
        addressComponents: [
          { longText: "台灣", shortText: "TW", types: ["country"] },
          { longText: "屏東縣", types: ["administrative_area_level_1"] },
          { longText: "屏東市", types: ["administrative_area_level_3"] }
        ] }
    ]
  });
  try {
    const candidates = await searchLocationCandidates("某某", "test-key");
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].name, "某某小吃");
  } finally {
    globalThis.fetch = original;
  }
});

test("server re-silences recent handoff on short reply and list is concise", () => {
  const server = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /recentHumanHandoffAt/);
  assert.match(server, /RECENT_HANDOFF_SHORT_REPLY_MS = 30 \* 60 \* 1000/);
  assert.match(server, /recent-handoff-short-reply/);
  assert.match(server, /displayableCandidates/);
  assert.match(server, /是哪個？回編號/);
  assert.doesNotMatch(server, /我查了一下地圖/);
  // 靜音時長定案不變：仍 5 分鐘滑動
  assert.match(server, /HUMAN_HANDOFF_AUTO_RESUME_MS = 5 \* 60 \* 1000/);
});
