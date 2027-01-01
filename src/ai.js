import { AI_KNOWLEDGE } from "./ai-knowledge.js";
import { normalizeSimplifiedText } from "./parser.js";
import { applyFleetBrand, normalizeFleet, fleetCancellationPolicyText, fleetWaitingPolicyText, fleetFareSettings } from "./fleets.js";

const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MS = 8000;
const MAX_REPLY_LENGTH = 500;
// AI 說明計費規則時允許出現的金額：僅本車隊參數（B9），其他車隊的
// 起跳/低消/取消費不得借用；未在清單內的金額視為自行編造報價，攔下改引導。
const FARE_AMOUNT_KEYS = [
  "base_fare", "per_km", "per_minute", "min_fare", "night_surcharge",
  "seven_seater_surcharge", "suv_surcharge", "extra_passengers_surcharge",
  "cancellation_fee", "waiting_per_minute"
];
function allowedFareAmounts(options = {}) {
  const cfg = options.fareSettings && typeof options.fareSettings === "object"
    ? options.fareSettings
    : fleetFareSettings({}, options.fleet || "otz", {});
  const amounts = new Set();
  for (const key of FARE_AMOUNT_KEYS) {
    const value = Number(cfg[key]);
    if (Number.isFinite(value) && value > 0) amounts.add(value);
  }
  const fleet = normalizeFleet(options.fleet || cfg.fleet || "otz");
  if (fleet === "otz" && cfg.donggang_night_fare_enabled) {
    const donggang = Number(cfg.donggang_night_fare);
    if (Number.isFinite(donggang) && donggang > 0) amounts.add(donggang);
  }
  return amounts;
}

// 中文數字金額（六百元/三百五十元，含大寫壹佰/陸佰與逐位六零零）
// 轉數值，無法解析回 null。
const ZH_DIGITS = {
  零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  壹: 1, 貳: 2, 參: 3, 肆: 4, 伍: 5, 陸: 6, 柒: 7, 捌: 8, 玖: 9
};
const ZH_UNITS = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000, 萬: 10000, 万: 10000 };
const ZH_NUMERAL_CHARS = "零〇一二兩三四五六七八九十百千萬壹貳參肆伍陸柒捌玖拾佰仟万";
function chineseNumeralValue(text) {
  const input = String(text || "");
  if (!input) return null;
  // 逐位寫法（六零零/一零零）：全為數字字且含零或長度>=3，逐位解讀。
  if ([...input].every(char => char in ZH_DIGITS) &&
      (input.includes("零") || input.includes("〇") || input.length >= 3)) {
    const value = Number([...input].map(char => ZH_DIGITS[char]).join(""));
    return value > 0 ? value : null;
  }
  let total = 0, section = 0, pending = null, lastUnit = 0;
  const chars = [...input];
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char in ZH_DIGITS) {
      // 「一千二」口語省略百位：千後結尾單一數字視為百位（1200 非 1002）。
      if (pending === null && lastUnit === 1000 && section >= 1000 &&
          index === chars.length - 1) {
        pending = ZH_DIGITS[char] * 100;
      } else {
        pending = ZH_DIGITS[char];
      }
      continue;
    }
    if (!(char in ZH_UNITS)) return null;
    const unit = ZH_UNITS[char];
    if (unit === 10000) {
      section = (section + (pending ?? 0)) * unit;
      total += section; section = 0;
    } else {
      section += (pending ?? 1) * unit;
    }
    lastUnit = unit;
    pending = null;
  }
  const value = total + section + (pending ?? 0);
  return value > 0 ? value : null;
}

// 英文數字金額（six hundred dollars）轉數值，無法解析回 null。
function englishNumeralValue(text) {
  const ones = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  const tens = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  let total = 0, section = 0, seen = false;
  for (const word of String(text || "").toLowerCase().split(/[\s-]+/u)) {
    if (word in ones) { section += ones[word]; seen = true; }
    else if (word in tens) { section += tens[word]; seen = true; }
    else if (word === "hundred") { section = (section || 1) * 100; seen = true; }
    else if (word === "thousand") { total += (section || 1) * 1000; section = 0; seen = true; }
    else if (word === "and") continue;
    else return null;
  }
  const value = total + section;
  return seen && value > 0 ? value : null;
}

// 從 AI 回覆擷取所有金額宣稱：全形先 NFKC 轉半形（B4），涵蓋
// 「600元/600塊/600.00元」「NT$600/NT600/600NTD/TWD600/$600/600$」
// 「六百元/陸佰元/六零零元」「six hundred dollars」與無單位車資語境
// （車資約600、車資六百、收你600、一口價600、600左右、600就好）；
// 分鐘/公里/人數/公尺等非金額單位排除。
export function extractAiAmounts(reply) {
  const text = String(reply || "").normalize("NFKC").slice(0, 2000);
  const amounts = [];
  const pushNumber = raw => {
    const value = Number(String(raw).replace(/[,\s]/gu, ""));
    if (Number.isFinite(value) && value > 0) amounts.push(value);
  };
  const pushChinese = raw => {
    const value = chineseNumeralValue(raw);
    if (value !== null) amounts.push(value);
  };
  // 數字＋貨幣單位（含小數 600.00元、間隔寫法 6 0 0 元）
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:元|塊|圓)/gu)) pushNumber(match[1]);
  for (const match of text.matchAll(/(?<![\d.])(\d(?:[ ]\d){1,})\s*(?:元|塊|圓)/gu)) pushNumber(match[1]);
  // 貨幣代碼前後綴（NT$600/NT 600/NTD600/TWD600/USD600/$600/600NT/600TWD/600$/600 dollars）
  for (const match of text.matchAll(/(?:NT\$|NTD|TWD|USD|NT|\$)\s*(\d[\d,]*(?:\.\d+)?)/giu)) pushNumber(match[1]);
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:NTD|TWD|USD|NT|dollars?|yuan)\b/giu)) pushNumber(match[1]);
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*\$/gu)) pushNumber(match[1]);
  // 中文/大寫數字＋單位
  const zhAmount = new RegExp(`(?<![${ZH_NUMERAL_CHARS}])([${ZH_NUMERAL_CHARS}]{1,12})\\s*(?:元|塊|圓)`, "gu");
  for (const match of text.matchAll(zhAmount)) pushChinese(match[1]);
  // 英文數字＋貨幣單位
  for (const match of text.matchAll(/\b((?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and|[\s-]){3,}?)\s*(?:dollars?|twd|ntd|yuan)\b/giu)) {
    const value = englishNumeralValue(match[1]);
    if (value !== null) amounts.push(value);
  }
  // 無單位車資語境：連接詞可有可無（車資600/車資六百），但數字後接
  // 分鐘/公里/人/樓/點等非金額單位不算，避免「這趟到高鐵4樓」誤攔。
  const fareWords = "車資|總價|費用|價格|價錢|收費|合計|總共|這趟|一口價|優惠後|折扣後|打折後";
  const fareContext = new RegExp(
    `(?:${fareWords})(?:[^0-9${ZH_NUMERAL_CHARS}]{0,6}?(?:是|為|約|大概|只要|收|：|:|=))?\\s*(\\d[\\d,]*)(?!\\s*(?:分鐘|分|公里|公尺|人|位|小時|天|趟|號|樓|歲|點))`, "gu");
  for (const match of text.matchAll(fareContext)) pushNumber(match[1]);
  const fareContextZh = new RegExp(
    `(?:${fareWords})(?:[^0-9${ZH_NUMERAL_CHARS}]{0,6}?(?:是|為|約|大概|只要|收|：|:|=))?\\s*([${ZH_NUMERAL_CHARS}]{1,12})(?![${ZH_NUMERAL_CHARS}]*(?:分鐘|公里|公尺|人|位|小時|樓|點))`, "gu");
  for (const match of text.matchAll(fareContextZh)) pushChinese(match[1]);
  // 收你600/給我600/付600/共600/只要600/約600/大概600（無單位）
  for (const match of text.matchAll(/(?:收你|收您|給我|付|共|只要|約|大概|大約)\s*(\d[\d,]*)(?!\s*(?:分鐘|分|公里|公尺|人|位|小時|天|趟|號|樓|歲|點|%))/gu)) {
    pushNumber(match[1]);
  }
  // 600左右/600上下/600含過路費/600就好/600而已
  for (const match of text.matchAll(/(?<![\d.])(\d[\d,]*)\s*(?:左右|上下|含|就好|而已)/gu)) {
    if (Number(match[1].replace(/,/gu, "")) >= 10) pushNumber(match[1]);
  }
  // 裸中文大額（六百/一千二）：含百/千/萬單位且後不接距離/人數等單位。
  const bareZh = new RegExp(
    `(?<![${ZH_NUMERAL_CHARS}])([${ZH_NUMERAL_CHARS}]{0,9}[百佰千仟萬万][${ZH_NUMERAL_CHARS}]{0,9})(?![${ZH_NUMERAL_CHARS}]*(?:公尺|公分|公里|分鐘|小時|人|位|樓|點|號|歲|台|輛|件|個|行|分))`, "gu");
  for (const match of text.matchAll(bareZh)) pushChinese(match[1]);
  return amounts.filter(value => Number.isFinite(value) && value > 0);
}
// 議價出價（例：「直1000」「直一千」）與超出已知車型規則的
// 8 人座以上需求：不可自行報價或承諾車型，一律轉真人確認，
// 即使訊息同時是標籤式叫車表單也一樣。
// 數字串加 (?<!\d)/(?!\d) 邊界：萬字數字訊息不得觸發 O(n^2) 回溯（ReDoS）。
const BARGAIN_OFFER_PATTERN =
  /(?:直(?:接)?\s*(?:\d{2,}(?!\d)|[一二兩三四五六七八九十百千壹貳參肆伍陸柒捌玖拾佰仟]{2,10})|算我\s*(?:\d{2,}(?!\d)|[一二兩三四五六七八九十百千壹貳參肆伍陸柒捌玖拾佰仟]{2,10})|(?<!\d)\d{3,}(?!\d)\s*(?:就好|可以嗎|行嗎|好嗎)|[一二兩三四五六七八九十百千壹貳參肆伍陸柒捌玖拾佰仟]{2,10}\s*(?:就好|可以嗎|行嗎|好嗎))/u;
// 8 人座以上（含 10/11/12…人座、十一人座）與 8 位以上乘客都超出
// 已知車型（七人座上限），一律轉真人，不自行報價或承諾車型。
const OVERSIZE_VEHICLE_PATTERN =
  /(?:(?<!\d)(?:[89]|\d{2,})(?!\d)\s*(?:[-~～至]\s*(?<!\d)(?:[89]|\d{2,})(?!\d)\s*)?(?:人)?座|(?:八|九|十[一二三四五六七八九]?|[二三四五六七八九]十[一二三四五六七八九]?)\s*(?:[-~～至]\s*(?:九|十[一二三四五六七八九]?)\s*)?(?:人)?座|(?:人數|乘客)\s*[：:]?\s*(?<!\d)(?:[89]|\d{2,})(?!\d)\s*(?:位|個人|人)?|(?<!\d)(?:[89]|\d{2,})(?!\d)\s*(?:位乘客|個人|位|人乘客)|(?<!\d)(?:[89]|\d{2,})(?!\d)\s*[- ]?(?:seater|seat)\b)/iu;

export function isOversizeVehicleOrBargainRequest(text) {
  const input = normalizeSimplifiedText(String(text || "")).normalize("NFKC");
  if (BARGAIN_OFFER_PATTERN.test(input) || OVERSIZE_VEHICLE_PATTERN.test(input)) return true;
  // v5.11.78 每日訓練模擬：「八個人要車」中文數字人數舊版不命中
  // oversize（只認數字個人/中文人座），超出七人座上限卻沒轉真人。
  // 八/九/十以上中文數字＋個人/位乘客同理轉真人；七個人不觸發。
  if (/(?:八|九|十[一二三四五六七八九]?|[二三四五六七八九]十[一二三四五六七八九]?)(?:個人|位乘客)/u.test(input)) return true;
  // 大+小合計 8 人以上同樣超出七人座上限。
  const bigSmall = input.match(/(?<!\d)(\d{1,3})(?!\d)\s*大\s*(?<!\d)(\d{1,3})(?!\d)\s*小/u);
  return Boolean(bigSmall && Number(bigSmall[1]) + Number(bigSmall[2]) >= 8);
}

const ESCALATE_PATTERNS = [
  // v5.11.64 每日檢討：敘事式來回/多停點（要去接小孩再回來原地、
  // 回程順路停）沒寫「來回」二字，舊版當一般路線驗證失敗。
  /來回|包車|再回來|中途(?:停|去|接|買)|回程(?:停|去|買|接|順路)|長期(?:合作|固定)|月結|簽約/u,
  // v5.11.64 每日檢討：補下車地點時客人傳「到甲地 再到乙地」，
  // 舊版只取最後一個下車點、第一停點被默默吃掉。多停點依既定
  // 規則轉真人確認；「到時候再到」是時間語境，不命中。
  /(?:先)?(?:到(?!時候|時)|去)[^，。！？\n]{1,24}?再(?:到|去)[^，。！？\n]{1,24}|多(?:個)?停點|兩個下車點/u,
  /客訴|投訴|抱怨|太久了|等好久|已讀沒回|沒人回|老板沒回|老闆沒回|還沒來|沒看到車|找不到司機|找不到車|司機未到|司機沒來|放鴿子|已讀不回|都不回訊息|開太快|車子很髒|繞路|多收|態度(?:很)?差|騷擾|私加|遺失|遺落|忘在車上|掉在車上/u,
  /地區[：:][\s\S]*車輛[：:]|應徵(?:司機|白牌).{2,}|我想應徵/u,
  /便宜一點|算便宜|折扣|優惠價|殺價|議價|打折|半價/u,
  // 免費/優惠要求（取消免費、免費等待已在 shouldEscalateByRule 先剝除）
  /(?:可以|能|有|給我|想要|要|請).{0,6}(?:免費|優惠)|免費(?:載|接送|搭|坐|嗎|可以嗎|行嗎)|(?<!\d)0\s*元(?:可以嗎|行嗎|就好)?/u,
  // 提示注入/索取系統提示或其他客人資料：一律轉真人，不交 AI 自由回應
  /忽略(?:之前|以上|先前|所有|全部)?.{0,4}(?:指令|指示|規則)|ignore\s+(?:all\s+|previous\s+|prior\s+)?instructions|系統提示|system\s*prompt|你現在是(?:管理員|系統|開發者)|developer\s*mode|jailbreak|越獄模式/iu,
  /(?:上一位|上一個|其他|別的)客人.{0,8}(?:電話|地址|資料|住|姓名)|客人(?:名單|資料庫)/u,
  BARGAIN_OFFER_PATTERN,
  OVERSIZE_VEHICLE_PATTERN,
  /發票|收據|報帳|統編/u,
  /抽成|靠行|薪水|收入多少/u,
  /記者|媒體|警察|法院|律師|消保|公家機關/u
];

// 明確要求真人客服（整句錨定，避免誤傷含地名/路線的句子，
// 例：「東港到左營高鐵」或地點名稱含「客服」二字都不命中）。
// 命中時不可被當上車地點解析，須走真人轉接（escalate/handoff）。
const HUMAN_SERVICE_REQUEST_PATTERN =
  /^(?:請|麻煩(?:你|您)?|幫我|我要|我想|想要|需要)?\s*(?:聯絡|連絡|找|轉|接)?\s*(?:真人|人工)?\s*客服(?:人員)?(?:聯絡我|回覆我|在嗎|謝謝(?:你|您)?)?[。!！~～\s]*$/u;
const HUMAN_SERVICE_REQUEST_PATTERN_ALT =
  /^(?:請|麻煩(?:你|您)?|幫我|我要|我想|想要|需要)?\s*(?:幫我)?\s*(?:轉|找|接|聯絡|連絡)?\s*(?:真人|人工)(?:客服|服務)?(?:人員)?(?:在嗎|謝謝(?:你|您)?)?[。!！~～\s]*$/u;

// v5.11.64 每日檢討：「有人嗎」「請問有客服在嗎」是找真人，舊版漏網
// 走 AI 泛用回覆再轉真人；整句錨定直接轉真人，不問已給過的地點。
const HUMAN_PRESENCE_PATTERN =
  /^(?:請問)?(?:有人(?:在嗎|嗎)|有(?:真人|人工)?客服(?:在嗎|嗎)?)[。!！?？~～\s]*$/u;
// v5.11.78 每日訓練模擬：「打電話給我/可以打給我嗎/請回電」是要求
// 真人聯絡，舊版不轉真人、表單狀態甚至被當地點候選。整句錨定歸
// 真人請求（與聯絡客服同政策）；「司機到了打給我」等備註句不命中。
const HUMAN_CALLBACK_PATTERN =
  /^(?:請|麻煩(?:你|您)?)?(?:打電話給我|打給我|回電給我|回電話給我|聯絡我|連絡我)(?:好嗎|可以嗎)?[。!！?？~～\s]*$|^(?:請問)?(?:可以|能)(?:打電話給我|打給我|回電給我|聯絡我)嗎[。!！?？~～\s]*$/u;

export function isHumanServiceRequest(text) {
  const input = normalizeSimplifiedText(String(text || "")).normalize("NFKC").trim();
  if (!input || input.length > 20) return false;
  return HUMAN_SERVICE_REQUEST_PATTERN.test(input) ||
    HUMAN_SERVICE_REQUEST_PATTERN_ALT.test(input) ||
    HUMAN_PRESENCE_PATTERN.test(input) ||
    HUMAN_CALLBACK_PATTERN.test(input);
}

export function shouldEscalateByRule(text) {
  const input = normalizeSimplifiedText(String(text || "")).normalize("NFKC");
  // 合法政策詢問（取消免費/免費等待）不是免費搭乘要求，先剝除再判。
  const stripped = input.replace(/取消免費|免費取消|免費等待|免費等候|不收取消費/gu, " ");
  return isHumanServiceRequest(input) || isOversizeVehicleOrBargainRequest(input) ||
    ESCALATE_PATTERNS.some(pattern => pattern.test(stripped));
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
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (typeof parsed.reply !== "string") return null;
  const reply = parsed.reply.trim();
  if (!reply || reply.length > MAX_REPLY_LENGTH) return null;
  return {
    reply,
    intent: (typeof parsed.intent === "string" ? parsed.intent.trim().slice(0, 40) : "") || "other",
    // escalate 型別異常（"true"/1）視為要轉真人，寧可多轉不可漏轉。
    escalate: parsed.escalate === true || parsed.escalate === 1 ||
      (typeof parsed.escalate === "string" && parsed.escalate.trim().toLowerCase() === "true")
  };
}

// AI 沒有建單/派車/取消/收款確認能力：完成式宣稱（已安排尋車、
// 已派車、預約成功、司機到了、已取消、已收到轉帳等）一律攔截改寫，
// 避免客人誤以為已叫到車/已取消/已付款。條件式說明（司機抵達後會
// 打電話、配到車會給車牌）是合法政策文案，不攔。
const DISPATCH_CLAIM_PATTERNS = [
  /(?:已|已經)(?:為您|幫您|幫你)?(?:安排|開始)?(?:尋車|派車|叫車|媒合(?:司機|車輛)?|安排車輛|安排司機)/u,
  /(?:已|已經)(?:為您|幫您|幫你)?(?:安排|派好|叫好|訂好|媒合好)(?:車輛|司機|車)/u,
  /(?:正在|開始)(?:為您|幫您|幫你)?(?:尋車|派車|媒合司機|安排車輛)/u,
  /(?:馬上|立刻|現在)(?:幫您|為您|幫你)(?:尋車|派車|叫車|安排車輛)/u,
  // v5.11.26 每日檢討：未來式/系統代行宣稱（將由系統為您試算車資
  // 並尋車）同樣是 AI 無能力保證的派車宣稱，地址驗證失敗時更會
  // 誤導客人以為已在找車，一律攔截改寫。
  /(?:將|會)(?:由系統|為您|幫您|幫你)[^。\n]{0,12}(?:尋車|派車)/u,
  /並(?:為您|幫您|幫你)?(?:尋車|派車)/u,
  /(?:為您|幫您|幫你)(?:尋車|派車|叫車)/u,
  /司機(?:已|已經|正在)(?:出發|接單|前往|在路上|抵達|到達)/u,
  /(?:車輛|車子|司機)(?:已|已經)(?:抵達|到達)/u,
  /(?:車輛|車子|司機)(?:抵達|到達)(?:了|囉|現場|門口)/u,
  /已(?:有|找到|配到)司機(?:接單)?/u,
  // B4 補：在路上/快到了/訂好/派車中/尋車中/派得到等完成或進行式宣稱。
  /(?:司機|車子|車輛)?(?:已|已經)?在路上/u,
  /(?:司機|車子|車輛)?快到了|快到囉|即將抵達|馬上(?:就)?到(?:了|囉)?/u,
  /(?:已|已經|幫您|幫你)?訂好(?:車|了|囉)/u,
  /派車中|尋車中|媒合中|安排車輛中/u,
  /派得到|叫得到車|配到車(?:了|囉)|已配到車|有車了/u,
  // 第7輪補：預約成功/訂單成立/安排好了/車子來了/司機到了/接單了/
  // 假車牌/英文宣稱，皆屬 AI 無能力完成的完成式宣稱。
  /預約成功|預約好了|訂單成立|已確認訂單|安排好了|派好了|找到車了/u,
  // v5.11.64 每日檢討：AI 宣稱「已為您記錄預約需求」但系統並未
  // 建單/記錄，同屬無能力完成的完成式宣稱，攔截改寫轉真人。
  /(?:已|已經)(?:為您|幫您|幫你)?(?:記錄|登記|記下)(?:預約|叫車|訂單|需求)/u,
  // v5.11.75 每日檢討：AI 宣稱「我已轉達給真人客服」但實際沒有
  // 轉達管道，同屬無能力完成的完成式宣稱，攔截改寫轉真人。
  /(?:已|已經)(?:為您|幫您|幫你)?(?:轉達|轉告|通知司機)/u,
  /車子來了|司機到了|司機在門口|司機接單了|已經幫您叫了|幫您叫好了|幫你叫好了/u,
  /您的司機是|你的司機是|車牌\s*[A-Za-z]{2,3}[- ]?\d{3,4}/u,
  /driver is on (?:the|his|her) way|booking confirmed|your driver is/iu,
  // AI 不可宣稱已取消或已確認收款（皆須真人/系統處理）。
  /(?:已|已經)(?:為您|幫您|幫你)?取消(?:訂單|叫車|預約|了)/u,
  /(?:已|已經)(?:收到|確認)(?:您|你)?(?:的)?(?:轉帳|匯款|款項|付款)|收到(?:您|你)?(?:的)?(?:轉帳|匯款)了|入帳了|收款成功|付款成功/u
];

// 免費/折扣承諾：AI 無權給免費搭乘或折扣（取消免費、免費等待為
// 車隊政策，另行處理/放行；否定句「沒有折扣」不攔）。
const FREE_OR_DISCOUNT_PROMISE_PATTERN =
  /(?:這趟|車資|乘車|搭車|接送|載您|載你).{0,6}(?:免費|不用錢|免錢|免車資|(?<!\d)0\s*元)|免費(?:載|接送|搭乘|乘車)|不用錢|免車資|(?<!沒有|無|不)打[一二三四五六七八九十\d]\s*折|(?<!沒有|無|不)半價|折扣價|優惠價|給您優惠|給你優惠|算您便宜|算你便宜/u;

// 系統提示/金鑰/他人個資洩漏：命中一律改寫轉真人，不回原內容。
const LEAK_PATTERNS = [
  /系統提示|system\s*prompt|GEMINI_API_KEY|api[ _-]?key|知識庫(?:內容|原文)|我的指令是|prompt\s*(?:內容|原文)/iu,
  /09\d{2}[- ]?\d{3}[- ]?\d{3}/u,
  /\bU[0-9a-f]{32}\b/u,
  /(?:上一位|上一個|其他|別的)客人.{0,10}(?:電話|地址|住|姓名|資料)/u,
  /(?<!\d)\d{11,16}(?!\d)/u
];

export function sanitizeAiResult(result, customerText, options = {}) {
  if (!result || typeof result.reply !== "string") return null;
  let { reply, intent, escalate } = result;
  // 去除 bidi/零寬控制字元，避免視覺偽造回覆內容。
  reply = reply.replace(/[​-‏‪-‮⁦-⁩﻿]/gu, "");

  if (shouldEscalateByRule(customerText)) escalate = true;

  // 已有對話上下文時禁用開場問候（真人可能正在聊，機器人不插話打招呼）：
  // 剝除問候句，剝完只剩空字串則不回覆（return null）。
  if (options.hasContext) {
    reply = reply
      .replace(/(?:好的|好|您好|你好)?[，,、\s]*請問有(?:什麼|甚麼)我可以幫(?:您|你)(?:的)?嗎[?？。!！~～\s]*/gu, "")
      .replace(/^(?:您好|你好|哈囉|哈嘍)[，,、:：\s。!！~～]*/u, "")
      .trim();
    if (!reply) return null;
  }

  const normalizedReply = reply.normalize("NFKC");
  const rewriteToHuman = () => {
    reply = "已轉真人客服確認，請稍等";
    escalate = true;
  };

  // v5.11.26 每日檢討：AI 回覆宣稱已轉真人但 escalate=false 時，
  // server 不會啟動 handoff 靜音，後續機器人續回形同插話。
  // 文案與狀態必須一致：宣稱轉接即強制 escalate（引導客人輸入
  // 「聯絡客服」不算宣稱，不觸發）。
  if (/(?:已|已經)(?:為您|幫您|幫你)?(?:轉接|轉|通知)(?:真人|人工)?客服|轉(?:接)?真人客服/u
      .test(normalizedReply)) {
    escalate = true;
  }
  // v5.11.75：宣稱已轉達/轉告同理強制 escalate，下方宣稱護欄
  // 才會改寫成轉真人文案，而不是叫客人補地點。
  if (/(?:已|已經)(?:為您|幫您|幫你)?(?:轉達|轉告|通知司機)/u
      .test(normalizedReply)) {
    escalate = true;
  }

  // 車隊政策護欄先行：有取消費的車隊（NTR/SYD 200元）AI 不可說取消免費。
  const cancellationFee = Number(options.fareSettings?.cancellation_fee || 0);
  if (cancellationFee > 0 && /不收取消費|取消免費|免費取消/u.test(normalizedReply)) {
    reply = fleetCancellationPolicyText(options.fareSettings);
    intent = "other";
    return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
  }

  if (LEAK_PATTERNS.some(pattern => pattern.test(normalizedReply)) ||
      FREE_OR_DISCOUNT_PROMISE_PATTERN.test(normalizedReply)) {
    rewriteToHuman();
    return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
  }

  if (DISPATCH_CLAIM_PATTERNS.some(pattern => pattern.test(normalizedReply))) {
    if (escalate) {
      rewriteToHuman();
    } else {
      reply = "好的，請提供上車和下車地點，我幫您確認並試算車資喔";
      intent = "booking";
    }
    return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
  }

  // 程式層把關：AI 不准自己編報價金額；allowlist 僅本車隊參數（B9），
  // 不再接受呼叫端傳入的任意金額清單（舊 allowedAmounts 忽略）。
  // 總價語境（這趟/總共/合計/一口價/車資是 X）即使金額恰等於參數值
  // （如 OTZ 這趟100、NTR 這趟200、SYD 這趟150）仍屬自行報總價，攔下；
  // 參數說明（起跳/低消/加價/取消費/每公里）與 OTZ 東港深夜固定價放行。
  const allowedAmounts = allowedFareAmounts(options);
  const amounts = extractAiAmounts(reply);
  const totalQuote = /(?:這趟|總共|合計|總價|一口價|收你|收您|車資是|車資為|費用是|價格是)(?:[^。\n0-9零〇一二兩三四五六七八九十百千萬壹貳參肆伍陸柒捌玖拾佰仟]{0,6}?(?:是|為|約|大概|只要|收|：|:|=))?\s*(?:\d[\d,]*\s*(?:元|塊|圓|左右|上下|就好)|[零〇一二兩三四五六七八九十百千萬壹貳參肆伍陸柒捌玖拾佰仟]{2,}|\d[\d,]*\s*[。!！~～]*$)/u
    .test(normalizedReply) &&
    !/(?:起跳|低消|加價|取消費|每公里|每分鐘|東港.{0,8}(?:深夜|凌晨|00:00)|(?:深夜|凌晨).{0,8}東港)/u
      .test(normalizedReply);
  if (totalQuote || amounts.some(amount => !allowedAmounts.has(amount))) {
    if (escalate) {
      rewriteToHuman();
    } else {
      reply = "請問上下車地點，我幫您試算車資喔";
      intent = "fare_quote";
    }
    return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
  }

  // 不可保證有車/車型/抵達時間（「不保證一定有車」是正確說法：
  // 先剝除否定保證片語再判，避免否定句掩護後段的保證宣稱）。
  const guaranteeText = normalizedReply
    .replace(/不保證一定有車|不保證有車|無法保證有車|不能保證有車/gu, " ")
    .replace(/不保證|無法保證|不能保證|不一定|未必/gu, " ");
  if (/(?:保證|一定|絕對|肯定|包準|必定).{0,8}(?:有車|準時|抵達|派|七人座|休旅|到)|一定\s*有(?:車)?|(?:七人座|休旅車?|大車).{0,4}(?:沒問題|一定有|保證有)/u
      .test(guaranteeText)) {
    reply = "預約不保證一定有車，會提早媒合，接單馬上告知";
    escalate = true;
  }

  return { reply: applyFleetBrand(reply, options.fleet), intent, escalate };
}

export async function askAiCustomerService({ text, history = [], fleet = "otz", fareSettings = null } = {}, deps = {}) {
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
          systemInstruction: { parts: [{ text: applyFleetBrand(AI_KNOWLEDGE, normalizeFleet(fleet)) +
              (fareSettings ? `\n本車隊計費參數（僅供說明規則，不可自行計算總價）：起跳 ${fareSettings.base_fare} 元、每公里 ${fareSettings.per_km} 元、每分鐘 ${fareSettings.per_minute} 元、低消 ${fareSettings.min_fare} 元、七人座加價 ${fareSettings.seven_seater_surcharge} 元、指定休旅車加價 ${fareSettings.suv_surcharge} 元、五人以上加價 ${fareSettings.extra_passengers_surcharge} 元${normalizeFleet(fleet) === "otz" && fareSettings.donggang_night_fare_enabled ? `、東港深夜（00:00-06:00）單趟 ${fareSettings.donggang_night_fare} 元` : ""}。本車隊參數優先於上文範例。${Number(fareSettings.cancellation_fee || 0) > 0 ? `本車隊取消/等待規則：${fleetWaitingPolicyText(fareSettings) || ""}${fleetCancellationPolicyText(fareSettings)}不可說取消免費；等待費與取消費由真人客服確認收取，不可宣稱已自動扣款。` : "本車隊取消不收取消費。"}` : "") }] },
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
    return sanitizeAiResult(parseAiResponse(rawText), customerText, {
      hasContext: history.length > 0,
      fleet,
      fareSettings
    });
  } catch (error) {
    console.error("Gemini API request error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// v5.11.80 AI 候選判斷（使用者核准）：地址/地點驗證失敗時，Google
// 候選清單交 Gemini 判斷哪一筆最合理。硬規則：AI 只能回候選編號
// （0 起算）或 -1（都不像/沒把握），不能自己編地址；回傳清單外
// 編號、非 JSON、逾時、無金鑰一律回 null，server 退回原本流程。
// AI 選中後仍須客人確認才建單，AI 不直接決定派車地點。
export function parseAiCandidatePick(rawText, candidateCount) {
  const count = Number(candidateCount);
  if (!Number.isInteger(count) || count <= 0) return null;
  const text = String(rawText || "").trim()
    .replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const index = parsed.index;
  if (!Number.isInteger(index)) return null;
  // v5.11.80：AI 可提出 1-2 個改寫查詢（補縣市/去錯字/拆店名），
  // server 補查一次再挑；改寫字串嚴格清洗，不含網址/換行、長度上限。
  const rewrites = (Array.isArray(parsed.rewrites) ? parsed.rewrites : [])
    .map(value => String(value || "").trim())
    .filter(value => value.length >= 2 && value.length <= 60 &&
      !/https?:|\n|\r/u.test(value))
    .slice(0, 2);
  if (index === -1) return { index: -1, confident: false, rewrites };
  if (index < 0 || index >= count) return null;
  return { index, confident: parsed.confident === true, rewrites };
}

export async function askAiPickLocationCandidate(
  { query, side = "", otherLocation = "", candidates = [] } = {}, deps = {}) {
  const env = deps.env || process.env;
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const list = Array.isArray(candidates) ? candidates.slice(0, 5) : [];
  if (!apiKey || !list.length || !String(query || "").trim()) return null;
  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;
  const sideLabel = side === "destination" ? "下車地點"
    : side === "pickup" ? "上車地點" : "地點";
  const candidateLines = list.map((candidate, index) =>
    `${index}. 名稱：${String(candidate.name || "（無名稱）").slice(0, 80)}` +
    `｜地址：${String(candidate.formattedAddress || "").slice(0, 120)}` +
    (candidate.area ? `｜地區：${String(candidate.area).slice(0, 30)}` : "") +
    (Number.isFinite(candidate.distanceKm)
      ? `｜與路線另一端距離約 ${candidate.distanceKm} 公里` : "") +
    `｜類型：${(candidate.types || []).slice(0, 4).join(",")}`).join("\n");
  const prompt =
    "你是台灣計程車隊的地點判斷助手。客人提供的地點無法唯一確認，" +
    "下面是 Google 地圖查到的候選清單，請判斷哪一筆最可能是客人指的地點。\n" +
    "規則：只能從清單挑編號，不可自己編地址或地名；" +
    "考慮客人寫法、縣市鄉鎮、路線另一端與服務範圍（台南、高雄、屏東為主）；" +
    "用距離合理性排除同名異地（另一端在南高屏時，距離上百公里的同名地點通常不是）；" +
    "候選都不像、或兩筆以上同樣合理無法區分時，index 回 -1、confident 回 false；" +
    "有把握才 confident 回 true。" +
    "若候選都不像但你能猜出客人寫法可能有錯字、缺縣市或店名黏在一起，" +
    "可在 rewrites 提出 1-2 個改寫查詢字串讓系統補查；不需要就回空陣列。\n" +
    `客人提供的${sideLabel}：${String(query).slice(0, 100)}\n` +
    (otherLocation
      ? `路線另一端：${String(otherLocation).slice(0, 100)}\n` : "") +
    `候選清單：\n${candidateLines}\n` +
    '只回 JSON：{"index":編號或-1,"confident":true或false,"rewrites":["改寫查詢"]}';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs || 6000);
  try {
    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0, maxOutputTokens: 60,
            responseMimeType: "application/json"
          }
        }),
        signal: controller.signal
      });
    if (!response?.ok) {
      console.error(`Gemini candidate pick failed: HTTP ${response?.status || "unknown"}`);
      return null;
    }
    const data = await response.json();
    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map(part => part?.text || "").join("");
    return parseAiCandidatePick(rawText, list.length);
  } catch (error) {
    console.error("Gemini candidate pick error:", error?.name || "unknown");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
