import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyNonLocationPhrase, extractSinglePickupCandidate,
  isRideRequestOnlyText, isShortAckText, parseRideRequest
} from "../src/parser.js";
import {
  isHumanServiceRequest, isOversizeVehicleOrBargainRequest,
  shouldEscalateByRule
} from "../src/ai.js";

// v5.11.80 每日訓練（2027-01-01，模擬客人訊息 102 則）：
// (1) 叫車意圖變體不觸發叫車 Flex、表單狀態被當地點；
// (2) 時間/人數＋要車剩「要車」當上車點、八個人未轉真人、
//     從X出發到Y 上車黏出發尾綴；
// (3) 困惑變體（蛤/你說什麼/點不進去/沒收到訊息）漏網；
// (4) 複合致謝（謝謝您辛苦了/好的沒問題/感恩）被當地點候選；
// (5) 進度/現場回報（車來了嗎/我在路口了/我穿紅色衣服）漏網；
// (6) 打電話給我未轉真人、找不到司機被拆路線；
// (7) FAQ 主題（營業時間/改時間/這樣多少錢）在表單狀態被當地點，
//     車資怎麼算/起跳/低消/付現/最遠/七人座詢問 FAQ 不命中。
// 反方向：真地點/真路線不誤殺、七個人不轉真人、備註句不誤判。
// 未打 Google、未派單、未改價格與經營規則。

test("v5.11.80 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.80");
});

test("ride intent variants trigger booking, not location parsing", () => {
  for (const text of ["你好我需要叫車", "我要搭車", "幫我叫一台車",
    "派一台車來", "我想搭計程車", "需要一台車", "我要坐車",
    "現在叫得到車嗎", "有車可以載嗎", "我要叫車", "叫車謝謝"]) {
    assert.equal(isRideRequestOnlyText(text), true, text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  // 可用性詢問維持交 AI（未定案），不誤觸發
  assert.equal(isRideRequestOnlyText("現在有車嗎"), false);
  assert.equal(isRideRequestOnlyText("有空車嗎"), false);
  // 帶地點的叫車句不是 ride-only，照常解析路線
  assert.equal(isRideRequestOnlyText("東港到左營高鐵"), false);
  assert.equal(isRideRequestOnlyText("我要搭車去左營高鐵"), false);
});

test("time/passengers plus yaoche leaves no fake pickup", () => {
  for (const text of ["明天早上七點半要車", "半夜三點要車", "八個人要車"]) {
    assert.equal(parseRideRequest(text).pickup, "", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  assert.equal(parseRideRequest("明天早上七點 東港到左營高鐵").pickup, "東港");
});

test("chufa suffix stripped from pickup", () => {
  const parsed = parseRideRequest("從東港出發到潮州火車站");
  assert.equal(parsed.pickup, "東港");
  assert.equal(parsed.destination, "潮州火車站");
  assert.equal(parseRideRequest("東港到左營高鐵").pickup, "東港");
});

test("eight passengers in Chinese numerals escalate, seven do not", () => {
  assert.equal(isOversizeVehicleOrBargainRequest("八個人要車"), true);
  assert.equal(isOversizeVehicleOrBargainRequest("九位乘客"), true);
  assert.equal(isOversizeVehicleOrBargainRequest("七個人要車"), false);
  assert.equal(isOversizeVehicleOrBargainRequest("五個人坐得下嗎"), false);
});

test("confusion variants escalate instead of location errors", () => {
  for (const text of ["蛤", "你說什麼", "點不進去", "沒收到訊息",
    "沒收到回覆"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "confusion", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  // 操作詢問維持交 AI/FAQ，不轉真人
  assert.equal(classifyNonLocationPhrase("怎麼用"), null);
});

test("compound thanks are ack, not pickup candidates", () => {
  for (const text of ["謝謝您辛苦了", "好的沒問題", "感恩", "了解了",
    "OK謝謝"]) {
    assert.equal(isShortAckText(text), true, text);
    assert.equal(classifyNonLocationPhrase(text)?.kind, "ack", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
});

test("progress and on-site reports stay silent", () => {
  for (const text of ["車來了嗎", "司機來了嗎", "我在路口了",
    "我穿紅色衣服", "我拿兩個行李箱"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
});

test("callback request and lost driver go to human", () => {
  for (const text of ["打電話給我", "可以打給我嗎", "請回電給我"]) {
    assert.equal(isHumanServiceRequest(text), true, text);
  }
  // 備註句不誤判真人請求
  assert.equal(isHumanServiceRequest("司機到了打給我"), false);
  assert.equal(shouldEscalateByRule("找不到司機"), true);
  assert.equal(shouldEscalateByRule("找不到車"), true);
});

test("FAQ and change topics are not pickup candidates in form state", () => {
  for (const text of ["營業時間", "幾點開始營業", "改時間", "延後半小時",
    "提早十分鐘", "人數改三個", "換上車地點", "這樣多少錢"]) {
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
});

test("server FAQ covers fare, payment, range and seven-seater asks", () => {
  const server = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /車資怎麼算\|怎麼算錢\|起跳\|低消/u);
  assert.match(server, /付現\|現金\|找零/u);
  assert.match(server, /最遠\|跨縣市/u);
  assert.match(server, /有\?七人座嗎/u);
  assert.match(server, /坐得下嗎/u);
});

test("real places and routes are not swallowed", () => {
  for (const text of ["通知路", "有間餐廳", "鎮海宮", "東港碼頭",
    "左營高鐵站"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
  }
  const route = parseRideRequest("東港到左營高鐵");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
  assert.equal(
    extractSinglePickupCandidate("屏東市中正路123號", {})?.pickup,
    "屏東市中正路123號");
});
