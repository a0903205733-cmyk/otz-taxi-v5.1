import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRideRequest, parseRideFormSubmission } from "../src/parser.js";
import { shouldEscalateByRule } from "../src/ai.js";

// v5.4.16：歷史對話隨機重播第一輪修復（去識別化範例）
test("上車點/下車點標籤與下車是X、下車X無分隔符", () => {
  const form = parseRideFormSubmission("上車點 屏東縣高樹鄉舊莊村大坪路1號\n下車點 東港碼頭");
  assert.equal(form.pickup, "屏東縣高樹鄉舊莊村大坪路1號");
  assert.equal(form.destination, "東港碼頭");
  assert.equal(parseRideFormSubmission("下車是枋寮新海岸").destination, "枋寮新海岸");
  assert.equal(parseRideFormSubmission("下車林邊火車站～").destination, "林邊火車站～");
  assert.equal(parseRideFormSubmission("下車了謝謝").destination, "");
});

test("從A回B路線", () => {
  const parsed = parseRideRequest("從高雄回林邊");
  assert.equal(parsed.pickup, "高雄");
  assert.equal(parsed.destination, "林邊");
});

test("應徵資料與遺落物品轉真人", () => {
  assert.ok(shouldEscalateByRule("地區：高屏\n車輛：豐田RAV4\n晚上可跑"));
  assert.ok(shouldEscalateByRule("我想應徵司機"));
  assert.ok(shouldEscalateByRule("手機遺落在車上"));
  assert.ok(!shouldEscalateByRule("應徵司機"));
});

test("大概多少是問價、深夜加價有 FAQ", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(source, /大概多少/);
  assert.match(source, /東港鎮內 00:00–06:00 單趟 \$\{fareCfg\.donggang_night_fare\} 元/);
});

test("第二輪：你好我要叫車、我要從X、凌晨5.00、等好久了", async () => {
  const { isRideRequestOnlyText, extractSinglePickupCandidate, parseReservationText } =
    await import("../src/parser.js");
  assert.ok(isRideRequestOnlyText("你好我要叫車"));
  assert.equal(extractSinglePickupCandidate("我要從東港鎮富漁路1巷1號")?.pickup,
    "東港鎮富漁路1巷1號");
  assert.ok(parseReservationText("凌晨5.00")?.scheduledAt);
  assert.ok(shouldEscalateByRule("等好久了"));
  assert.ok(shouldEscalateByRule("已讀沒回"));
});
