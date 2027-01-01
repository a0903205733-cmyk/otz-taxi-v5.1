import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyNonLocationPhrase, extractDestinationOnlyText,
  extractSinglePickupCandidate, isPaymentNoticeText, isRideRequestOnlyText,
  isShortAckText, parseReservationText, parseRideRequest
} from "../src/parser.js";
import {
  isHumanServiceRequest, sanitizeAiResult, shouldEscalateByRule
} from "../src/ai.js";

// v5.11.80 不限時全面訓練（2027-01-01 使用者在場交辦）：
// 模擬客人訊息 721 則（550 項斷言探測＋171 則邊界探測），涵蓋叫車/
// 預約/問價/路線/地點/困惑/致謝/進度/轉真人/取消改單/付款/特殊需求/
// 簡繁混打/錯字口語/emoji/英文/催促抱怨/殺價/群組格式/AI 護欄。
// 未打真 LINE、未派測試單、未燒 Google 額度；不改價格與經營規則。

const cand = t => extractSinglePickupCandidate(t, { formPending: true });
const kind = t => classifyNonLocationPhrase(t)?.kind ?? null;

test("v5.11.80 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.80");
});

test("ride intent variants trigger booking, not location parsing", () => {
  for (const t of ["叫一輛車", "訂一台車", "約一台車", "來一台車",
    "叫計程車", "我要叫計程車", "幫我叫計程車", "派車來", "車來接我",
    "來載我", "接我一下", "可以來接我嗎", "能來載我嗎", "叫車拜託",
    "拜託叫車", "我需要車", "需要車", "現在可以叫車嗎", "還能叫車嗎",
    "還可以叫車嗎", "安安叫車", "叫車🙏", "偶要叫車",
    "taxi please", "I need a taxi", "好叫車"]) {
    assert.equal(isRideRequestOnlyText(t), true, t);
    assert.equal(cand(t), null, t);
  }
  assert.equal(isRideRequestOnlyText("現在有車嗎"), false);
  assert.equal(isRideRequestOnlyText("東港到左營高鐵"), false);
  assert.equal(isRideRequestOnlyText("我要去左營高鐵"), false);
  // 裸預約走預約流程問時間（既有定案），不進叫車表單
  assert.equal(isRideRequestOnlyText("我要預約"), false);
  assert.equal(isRideRequestOnlyText("想預約"), false);
});

test("simplified chinese input is normalized before judging", () => {
  assert.equal(isRideRequestOnlyText("我要叫车"), true);
  assert.equal(isShortAckText("谢谢"), true);
  assert.equal(isHumanServiceRequest("联络客服"), true);
  assert.equal(cand("谢谢"), null);
  const route = parseRideRequest("请问东港到左营高铁多少钱");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
  assert.equal(cand("东港码头")?.pickup, "東港碼頭");
  assert.equal(cand("屏东县东港镇中山路1号")?.pickup, "屏東縣東港鎮中山路1號");
  assert.equal(parseRideRequest("明天早上八点东港到左营").rideTime,
    "明天早上八點");
});

test("compound thanks and confirmations are ack, not pickup", () => {
  for (const t of ["太感謝了", "非常感謝", "謝啦", "謝謝啦", "多謝",
    "3Q", "thank you", "thanks", "嗯好", "嗯嗯好", "👍", "感謝您",
    "謝謝幫忙", "好的收到", "收到了解", "好了解", "嗯謝謝", "確認",
    "確定", "就這樣", "沒錯", "對的", "是的"]) {
    assert.equal(isShortAckText(t), true, t);
    assert.equal(cand(t), null, t);
  }
  assert.equal(isShortAckText("謝謝路"), false);
});

test("progress, confusion and complaint phrases are classified", () => {
  for (const t of ["車在哪", "還沒到", "還沒來", "司機出發了嗎",
    "司機在路上了嗎", "來了嗎", "還要等多久", "大概多久", "幾點到",
    "我在路邊等", "我拿紅色行李箱"]) {
    assert.equal(kind(t), "progress", t);
    assert.equal(cand(t), null, t);
  }
  for (const t of ["表單送不出去", "填不進去", "沒看到", "看不到",
    "打不開", "送不出去", "填不了", "不會填", "我不會用", "要填什麼"]) {
    assert.equal(kind(t), "confusion", t);
    assert.equal(cand(t), null, t);
  }
  assert.equal(kind("怎麼用"), null);
  assert.equal(kind("怎麼填"), null);
  for (const t of ["快一點", "趕時間", "很急", "拜託快一點",
    "我要遲到了", "飛機要起飛了", "已讀不回", "都不回訊息",
    "司機開太快", "車子很髒", "司機抽菸", "被放鴿子", "司機沒來",
    "司機取消了"]) {
    assert.equal(kind(t), "complaint", t);
    assert.equal(cand(t), null, t);
  }
});

test("route variants parse pickup and destination", () => {
  const cases = [
    ["東港去左營高鐵", "東港", "左營高鐵"],
    ["我在東港要去左營高鐵", "東港", "左營高鐵"],
    ["下車左營高鐵上車東港", "東港", "左營高鐵"],
    ["東港，左營高鐵", "東港", "左營高鐵"],
    ["東港 左營高鐵", "東港", "左營高鐵"],
    ["東港-左營高鐵", "東港", "左營高鐵"],
    ["東港～左營高鐵", "東港", "左營高鐵"],
    ["東港載到左營高鐵", "東港", "左營高鐵"],
    ["預約明天八點東港到小港機場接機", "東港", "小港機場"]
  ];
  for (const [t, p, d] of cases) {
    const r = parseRideRequest(t);
    assert.equal(r.pickup, p, t);
    assert.equal(r.destination, d, t);
  }
  // 敘事句不拆路線、地址不誤拆
  assert.equal(parseRideRequest("客人去左營了").destination, "");
  assert.equal(parseRideRequest("屏東市中正路123號").pickup,
    "屏東市中正路123號");
  assert.equal(parseRideRequest("東港鎮中山路1-2號").destination, "");
});

test("destination-only phrases are not pickup candidates", () => {
  for (const [t, d] of [["我要去左營高鐵", "左營高鐵"],
    ["想去左營", "左營"], ["要去機場", "機場"],
    ["送我去左營高鐵", "左營高鐵"], ["載我去左營高鐵", "左營高鐵"],
    ["回東港", "東港"], ["我要回東港", "東港"]]) {
    assert.equal(extractDestinationOnlyText(t), d, t);
    assert.equal(cand(t), null, t);
  }
  assert.equal(extractDestinationOnlyText("回家"), null);
  assert.equal(extractDestinationOnlyText("去我家"), null);
  assert.equal(cand("回家"), null);
});

test("clock parsing does not eat passenger count", () => {
  const r = parseRideRequest("明天早上八點五個人東港到左營高鐵");
  assert.equal(r.rideTime, "明天早上八點");
  assert.equal(r.passengers, 5);
  assert.equal(r.pickup, "東港");
  const now = new Date("2027-01-01T09:00:00+08:00");
  for (const t of ["八點", "3點", "15點", "19點", "七點鐘", "八點整",
    "午夜12點", "等一下八點", "大概八點", "明天八點左右"]) {
    assert.ok(parseReservationText(t, now)?.scheduledAt, t);
    assert.equal(cand(t), null, t);
  }
});

test("cancel, change and FAQ topics are not pickup candidates", () => {
  for (const t of ["不要了", "不用了", "先不用", "不用來了", "車不用了",
    "不用派車了", "朋友來載我了", "我自己過去就好", "改明天",
    "時間改一下", "地點改一下", "人數變多了", "行李變多了",
    "上車地點改東港碼頭", "服務範圍", "左營高鐵哪裡上車", "機場哪裡等",
    "需要嬰兒座椅", "老人家行動不便", "飛機晚到", "大概多少錢",
    "明天早上", "下週", "🚕", "😊", "...", "taxi please"]) {
    assert.equal(cand(t), null, t);
  }
  assert.equal(cand("東港碼頭")?.pickup, "東港碼頭");
});

test("passenger and luggage residue does not become pickup", () => {
  assert.equal(parseRideRequest("大人兩個小孩一個").passengers, 3);
  assert.equal(cand("大人兩個小孩一個"), null);
  assert.equal(parseRideRequest("我們有五個人").passengers, 5);
  assert.equal(cand("我們有五個人"), null);
  assert.equal(cand("行李很多"), null);
});

test("payment notices and escalation additions", () => {
  assert.equal(isPaymentNoticeText("付好了"), true);
  assert.equal(isPaymentNoticeText("有收到匯款嗎"), true);
  assert.equal(isPaymentNoticeText("可以刷卡嗎"), false);
  assert.equal(shouldEscalateByRule("司機沒來"), true);
  assert.equal(shouldEscalateByRule("有統編可以打嗎"), true);
  assert.equal(shouldEscalateByRule("東港到左營高鐵"), false);
  assert.equal(shouldEscalateByRule("七個人"), false);
});

test("ai claim guard covers booked and payment-received claims", () => {
  for (const reply of ["預約好了，明天見", "已收到您的轉帳", "收到轉帳了"]) {
    const r = sanitizeAiResult(
      { reply, intent: "other", escalate: false }, "東港到左營",
      { fleet: "otz" });
    assert.notEqual(r.reply, reply, reply);
  }
});

test("server FAQ and cancel intent additions", () => {
  const server = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /嬰兒座椅\|寶寶座椅/u);
  assert.match(server, /不用派車了\|不用來了\|車不用了\|朋友來載我了/u);
  assert.match(server, /normalizeSimplifiedText\(String\(text \|\| ""\)\)/u);
});

test("real places and routes are not swallowed", () => {
  for (const t of ["通知路", "有間餐廳", "鎮海宮", "東港碼頭",
    "左營高鐵站", "成功路", "中正路"]) {
    assert.equal(kind(t), null, t);
  }
  const route = parseRideRequest("東港到左營高鐵");
  assert.equal(route.pickup, "東港");
  assert.equal(route.destination, "左營高鐵");
});
