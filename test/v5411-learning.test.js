import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { validateLocation } from "../src/locations.js";
import { AI_KNOWLEDGE } from "../src/ai-knowledge.js";
import { placeResult } from "./fixtures/locations.js";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(context, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(source.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

const context = vm.createContext({ console });
loadFunction(context, "isGeneralQuestionText");
loadFunction(context, "generalFaqReplyText");
const { isGeneralQuestionText, generalFaqReplyText } = context;

test("v5.4.11 歷史學習 FAQ：高頻問法有標準回覆且不編價格", () => {
  const cases = [
    ["機場接機在幾號出口集合", /出口接/],
    ["國內線出口等可以嗎", /國內線或國際線/],
    ["高鐵站哪裡等", /高鐵四樓/],
    ["我要去小琉球怎麼搭", /東港碼頭搭船/],
    ["有司機電話嗎", /不另外提供/],
    ["司機到了會打電話嗎", /車牌和顏色/],
    ["兩個人兩個行李箱可以嗎", /行李可以載/],
    ["可以帶寵物嗎", /提前告知/],
    ["有兒童座椅嗎", /不敢先跟您保證/],
    ["帶輪椅可以嗎", /摺疊/],
    ["飛機改時間了可以改嗎", /新的落地時間/],
    ["還要等多久", /配到車會馬上給您車牌/],
    ["要禁菸車", /排除抽菸的司機/]
  ];
  for (const [question, pattern] of cases) {
    const reply = generalFaqReplyText(question);
    assert.ok(reply, question);
    assert.match(reply, pattern, question);
    assert.equal(isGeneralQuestionText(question), true, question);
    // FAQ 不得出現未確認金額（只允許已確認加價 100/350）。
    for (const amount of reply.matchAll(/(\d[\d,]*)\s*元/gu)) {
      assert.ok(["100", "350"].includes(amount[1]), `${question}: ${amount[1]}`);
    }
  }
  // 既有 FAQ 不退化。
  assert.match(generalFaqReplyText("車隊是24小時的嗎"), /24 小時/);
  assert.match(generalFaqReplyText("可以LINE Pay嗎"), /LINE Pay/);
  assert.match(generalFaqReplyText("取消要收費嗎"), /不收取消費/);
});

function aliasPlace({ id, name, district, primaryType, types }) {
  return placeResult({
    id,
    displayName: { text: name },
    formattedAddress: `屏東縣${district}測試路1號`,
    primaryType,
    types: types || [primaryType, "establishment"],
    addressComponents: [
      { longText: "台灣", shortText: "TW", types: ["country"] },
      { longText: "屏東縣", types: ["administrative_area_level_1"] },
      { longText: district, types: ["administrative_area_level_3"] }
    ]
  });
}

test("v5.4.11 歷史學習別名：公共地標與裸鄉鎮驗證通過", async t => {
  const cases = [
    // [客人輸入, Google 回傳名稱, 鄉鎮, primaryType, 預期查詢含]
    ["南洲火車站", "南州車站", "南州鄉", "train_station", "屏東縣南州鄉南州車站"],
    ["西勢車站", "西勢車站", "竹田鄉", "train_station", "屏東縣竹田鄉西勢車站"],
    ["東港輔英醫院", "輔英科技大學附設醫院", "東港鎮", "hospital", "輔英科技大學附設醫院"],
    ["安泰醫院", "安泰醫療社團法人安泰醫院", "東港鎮", "hospital", "安泰醫療社團法人安泰醫院"],
    ["枋寮醫院", "枋寮醫院", "枋寮鄉", "hospital", "屏東縣枋寮鄉枋寮醫院"],
    ["船頭里福安宮", "福安宮", "東港鎮", "place_of_worship", "屏東縣東港鎮福安宮"],
    ["萬丹竹惠宮", "竹惠宮", "萬丹鄉", "place_of_worship", "屏東縣萬丹鄉竹惠宮"],
    ["東港夜市", "東港夜市", "東港鎮", "tourist_attraction", "屏東縣東港鎮東港夜市"],
    ["東港高中", "國立東港高級中學", "東港鎮", "secondary_school", "國立東港高級中學"],
    ["歸來國小", "歸來國小", "屏東市", "primary_school", "屏東縣屏東市歸來國小"],
    ["藍白航運碼頭", "東港藍白航運碼頭", "東港鎮", "ferry_terminal", "東港藍白航運碼頭"],
    ["大鵬灣", "大鵬灣", "東港鎮", "tourist_attraction", "屏東縣東港鎮大鵬灣"]
  ];
  for (const [input, googleName, district, primaryType, queryPart] of cases) {
    let sentQuery = "";
    t.mock.method(globalThis, "fetch", async (url, init) => {
      sentQuery = JSON.parse(init.body).textQuery;
      return Response.json({ places: [aliasPlace({
        id: input, name: googleName, district, primaryType
      })] });
    });
    const result = await validateLocation(input, "test-key");
    assert.equal(result.placeId, input, input);
    assert.ok(sentQuery.includes(queryPart), `${input} query=${sentQuery}`);
  }
});

test("v5.4.11 裸鄉鎮別名：歷史高頻鄉鎮 locality 驗證通過", async t => {
  for (const [input, district] of [
    ["南洲", "南州鄉"], ["新園", "新園鄉"], ["萬丹", "萬丹鄉"],
    ["內埔", "內埔鄉"], ["竹田", "竹田鄉"], ["恆春", "恆春鎮"]
  ]) {
    t.mock.method(globalThis, "fetch", async () => Response.json({ places: [aliasPlace({
      id: district, name: district, district,
      primaryType: "political", types: ["political", "locality"]
    })] }));
    const result = await validateLocation(input, "test-key");
    assert.equal(result.placeId, district, input);
  }
  // 同名商家冒充鄉鎮仍拒絕（areaOnly 只接受行政/泛型 types）。
  t.mock.method(globalThis, "fetch", async () => Response.json({ places: [aliasPlace({
    id: "shop", name: "萬丹鄉", district: "萬丹鄉",
    primaryType: "restaurant", types: ["restaurant", "establishment"]
  })] }));
  await assert.rejects(validateLocation("萬丹", "test-key"),
    { code: "LOCATION_UNVERIFIED" });
});

test("v5.4.11 AI 知識庫：學習內容齊全且無個資/歷史價格", () => {
  for (const keyword of [
    "出口接機", "不提供司機電話", "東港碼頭搭船", "兒童座椅", "輪椅",
    "遺失物", "轉真人情境判斷指引", "官方語氣範例", "好的，請問上車和下車地點"
  ]) {
    assert.ok(AI_KNOWLEDGE.includes(keyword), keyword);
  }
  // 不得寫入歷史路線價格或個資樣式。
  assert.ok(!/970|980|990|590|600\s*元/u.test(AI_KNOWLEDGE));
  assert.ok(!/09\d{8}/u.test(AI_KNOWLEDGE));
  assert.ok(!/[A-Z]{3}-\d{4}/u.test(AI_KNOWLEDGE));
});
