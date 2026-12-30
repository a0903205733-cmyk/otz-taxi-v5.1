import { parseRideRequest, stripAddressPostalCode } from "./parser.js";
import { getFleetChannelConfig } from "./fleets.js";

const DEFAULT_GROUPS = [
  "C0b0d5b3bce8b7d9cfe8eb2e133afeafa"
];

// 客人/群組自填地點進派單訊息前清理（D1）：去除 {}（textV2 substitution
// 偽造）、字面 \n/\r\n 與實際換行轉空白，避免偽造另一行派單格式。
export function sanitizeDispatchField(value) {
  return String(value ?? "")
    .replace(/\\+r\\+n|\\+n|\\+r/gu, " ")
    .replace(/[\r\n]+/gu, " ")
    .replace(/[{}]/gu, "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

// v5.11.69：測試單專用群組（使用者 2026-12-30 指定）。
// 開頭是「測試單」的訂單只派這個群組，其餘派單群組不派；
// 一般訂單也不派進測試群組，避免測試/正式互相干擾。
export const TEST_DISPATCH_GROUP_ID = "C0a3744b616c726b4dbea17e6378196ee";

export function getTestDispatchGroupId() {
  return String(process.env.LINE_TEST_DISPATCH_GROUP_ID ||
    TEST_DISPATCH_GROUP_ID).trim() || TEST_DISPATCH_GROUP_ID;
}

// 開頭「測試單」標記：須接分隔符/換行/結尾，避免「測試單獨…」誤判。
export function stripTestOrderPrefix(text) {
  const raw = String(text || "");
  const match = raw.match(/^\s*測試單(?=$|[，,、:：\s])/u);
  if (!match) return { isTest: false, text: raw };
  return {
    isTest: true,
    text: raw.slice(match[0].length).replace(/^[，,、:：]\s*/u, "").trim()
  };
}

export function isTestDispatchOrder(order) {
  if (!order) return false;
  if (order.is_test === true || order.isTestOrder === true ||
      order.is_test_order === true) return true;
  const marker = /(?:^|\n)\s*(?:備註[：:]\s*)?測試單(?=$|[，,、:：\s])/u;
  return marker.test(String(order.ride_details || "")) ||
    /^\s*測試單(?=$|[，,、:：\s])/u.test(String(order.pickup || ""));
}

export function getDispatchGroupIdsForOrder(order, normalGroupIds = []) {
  if (isTestDispatchOrder(order)) return [getTestDispatchGroupId()];
  const testId = getTestDispatchGroupId();
  return [...new Set((normalGroupIds || [])
    .map(id => String(id || "").trim()).filter(id => id && id !== testId))];
}

export function isIntakeOrder(order) {
  return /^百回\+30(?:\r?\n|$)/u.test(String(order?.ride_details || ""));
}

export function formatIntakeDispatch(order) {
  if (!isIntakeOrder(order)) return null;
  const notes = String(order.ride_details).split(/\r?\n/u).slice(1)
    .map(line => sanitizeDispatchField(line)).filter(Boolean)
    // v5.10.0：派單群組不顯示客人資訊，姓名/電話遮罩。
    .filter(line => !/^(?:來源|聯絡姓名|聯絡電話|客人姓名|客人電話|姓名|電話|手機|聯絡方式|LINE\s*ID)[：:]/iu.test(line))
    .map(line => line
      .replace(/(?:聯絡姓名|客人姓名|姓名)[：:]\s*[^\s，,、；;]+/gu, "姓名：***")
      .replace(/(?:\+?886[- ]?|0)9\d{2}[- ]?\d{3}[- ]?\d{3}/gu, "09**-***-***")
      .replace(/(?:電話|手機|聯絡方式)[：:]\s*[\d+\- ]{6,}/gu, "電話：***"));
  return [
    `01-${String(order.id).padStart(5, "0")} 60/20/2`,
    `上車:${sanitizeDispatchField(order.pickup)}`,
    order.destination && order.destination !== "尚未提供" ? `下車:${sanitizeDispatchField(order.destination)}` : "",
    notes.length ? `需求:${notes.join("、")}` : "",
    "百回+30"
  ].filter(Boolean).join("\n");
}
let botCache = { token: "", id: "", expiresAt: 0 };

export function isIntakeGroup(event) {
  return event.source?.type === "group" && getIntakeGroupIds().includes(event.source.groupId);
}

export function getIntakeGroupIds() {
  return String(process.env.LINE_INTAKE_GROUP_IDS || DEFAULT_GROUPS.join(",")).split(/[,\r\n]+/u)
    .map(value => value.trim()).filter(Boolean);
}

// D10：token 改走 getFleetChannelConfig("otz")（支援新舊變數名與引號清理），
// bot info 查詢失敗降級回 "" 不拋錯，客人流程不被擋（Intake 暫停、
// destination 路由檢查跳過）；失敗結果短暫快取避免每則訊息重打 API。
export async function getMainBotId() {
  const token = getFleetChannelConfig("otz").accessToken;
  if (!token) return "";
  if (botCache.token === token && botCache.expiresAt > Date.now()) return botCache.id;
  try {
    const response = await fetch("https://api.line.me/v2/bot/info", {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`Main bot identity lookup failed: ${response.status}`);
    const info = await response.json();
    if (!info.userId) throw new Error("Main bot identity missing");
    botCache = { token, id: info.userId, expiresAt: Date.now() + 3600000 };
    return info.userId;
  } catch (error) {
    console.error("Main bot identity lookup failed; degrading without intake routing:", error?.message || error);
    botCache = { token, id: "", expiresAt: Date.now() + 60000 };
    return "";
  }
}

// 取出標記機器人的接單群組文字（去除 mention）；不符合回 null。
// v5.11.25：@All 不收單保持靜默；mention metadata
// 缺失時接受文字 @OTZ車隊 等車隊標記；bot id 查詢失敗
// 時不因 destination 無法比對而整批靜默（群組白名單仍把關）。
export function extractIntakeText(event, mainBotId) {
  if (!isIntakeGroup(event) || event.message?.type !== "text") return null;
  if (mainBotId && event.destination && event.destination !== mainBotId) return null;
  const mentions = event.message.mention?.mentionees || [];
  let text = String(event.message.text || "");
  const tagged = mentions.some(item =>
    item.type === "user" && mainBotId && item.userId === mainBotId);
  if (!tagged) {
    // 文字標記 fallback：@OTZ車隊/@SYD車隊/@NTR車隊（@All 不觸發）。
    if (!/(?:^|\s)@(?:OTZ車隊|SYD車隊|NTR車隊)(?:\s|$)/iu.test(text)) return null;
    text = text.replace(/@(?:All|OTZ車隊|SYD車隊|NTR車隊)/giu, " ");
    return text.trim() ? text : null;
  }
  const ranges = mentions.filter(item => Number.isInteger(item.index) && Number.isInteger(item.length) &&
    item.index >= 0 && item.length > 0 && item.index + item.length <= text.length).sort((a, b) => b.index - a.index);
  if (ranges.length !== mentions.length) return null;
  for (const item of ranges) text = text.slice(0, item.index) + " " + text.slice(item.index + item.length);
  text = text.replace(/@(?:All|OTZ車隊|SYD車隊|NTR車隊)/giu, " ");
  return text.trim() ? text : null;
}

export function parseIntakeMention(event, mainBotId) {
  const text = extractIntakeText(event, mainBotId);
  if (text === null) return null;
  if (text.includes("取消")) {
    const orderIds = [...text.matchAll(/01-(\d{5,})(?!\d)/gu)].map(match => Number(match[1]));
    const command = text.replace(/(?:訂單\s*[：:]?\s*)?01-\d+/gu, "").replace(/[\s：:，,。!！]/gu, "");
    return { intakeCommand: "cancel", orderId: orderIds.length === 1 ? orderIds[0] : null,
      invalid: command !== "取消" || orderIds.length > 1 };
  }
  if (isIntakeFollowUp(text)) return null;
  // v5.11.69：@車隊 測試單 … 只派測試單群組；標記剝除後再解析路線。
  const testPrefix = stripTestOrderPrefix(text.trim());
  const orderText = testPrefix.isTest ? testPrefix.text : text.trim();
  if (!orderText) return null;
  const intake = parseIntakeOrderText(orderText);
  const parsed = intake || parseRideRequest(orderText);
  if (!parsed.pickup || isIntakeFollowUp(parsed.pickup) ||
      (parsed.destination && isIntakeFollowUp(parsed.destination))) return null;
  const notes = intake?.notes?.length ? `\n備註：${intake.notes.join("、")}` : "";
  return { ...parsed, source: "rule", isTestOrder: testPrefix.isTest,
    rideDetails: `百回+30${testPrefix.isTest ? "\n測試單" : ""}${notes}` };
}

// 規則判定信心（v5.8.1）：上下車齊全且像地址才算高信心；
// 缺下車、地址太短或不像地址（無路名/鄉鎮/地標字）→ 低信心，
// 由 server 觸發 AI 補位判定。
const ADDRESS_LIKE = /(?:路|街|巷|弄|號|鄉|鎮|市|區|村|里|站|場|港|宮|廟|醫院|學校|大學|飯店|酒店|碼頭|機場|高鐵|火車|捷運|公園|市場|夜市|大樓|社區|國小|國中|高中|小吃|餐廳|店|攤|館|中心|超商|便利商店)/u;
// 地名+店名型上車點（如「屏東 花漾年華小吃部」）：縣市/鄉鎮開頭
// 加地標/店名字尾，只有上車點也直接派單（下車可選），不送 AI
// 地圖驗證卡關靜默。
export function isPlaceLikePickup(pickup) {
  const text = String(pickup || "").trim();
  return text.length >= 4 &&
    /^(?:屏東|高雄|台南|臺南|東港|潮州|林邊|佳冬|枋寮|新園|萬丹|內埔|恆春|小港|左營|鳳山|岡山|旗山|美濃|里港|鹽埔|九如|長治|麟洛|竹田|萬巒|崁頂|南州|新埤|枋山|獅子|車城|滿州|琉球|[\u4e00-\u9fff]{2,3}(?:縣|市|鄉|鎮|區))/u.test(text) &&
    ADDRESS_LIKE.test(text);
}
export function assessIntakeConfidence(parsed) {
  if (!parsed?.pickup) return "none";
  const pickup = String(parsed.pickup).trim();
  const destination = String(parsed.destination || "").trim();
  if (!destination) return isPlaceLikePickup(pickup) ? "high" : "low";
  if (pickup.length < 3 || destination.length < 3) return "low";
  if (!ADDRESS_LIKE.test(pickup) || !ADDRESS_LIKE.test(destination)) return "low";
  if (/^\+\s*\d|街口|LINE\s*Pay/iu.test(pickup)) return "low";
  return "high";
}

export function isIntakeFollowUpText(text) {
  return isIntakeFollowUp(text);
}

const PAYMENT_PATTERN = "(?:街口(?:支付)?|LINE\\s*Pay|現金|轉帳|刷卡)";

// 群組代叫格式（v5.8.0）：首行常是「+30 街口<代碼>」加價/付款/代碼，
// 不是地址；上車取地址行、下車取「下車：」標籤行。加價/付款/代碼進備註。
export function parseIntakeOrderText(text) {
  const notes = [];
  let rest = String(text || "").trim();
  // 同一行前綴：「+30 街口<代碼> <地址>…」
  const inlineHeader = rest.match(new RegExp(
    `^\\+\\s*(\\d{1,4})\\s*(${PAYMENT_PATTERN})?\\s*(\\d{5,})?\\s+(?=\\S)`, "iu"));
  if (inlineHeader && /\n|下車/u.test(rest)) {
    notes.push(`加價+${inlineHeader[1]}`);
    if (inlineHeader[2]) notes.push(`付款${inlineHeader[2].replace(/\s+/gu, " ")}`);
    if (inlineHeader[3]) notes.push(`代碼${inlineHeader[3]}`);
    rest = rest.slice(inlineHeader[0].length).trim();
  }
  const lines = rest.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const addressLines = [];
  let pickup = "";
  let destination = "";
  for (const line of lines) {
    const header = line.match(new RegExp(
      `^\\+\\s*(\\d{1,4})\\s*(${PAYMENT_PATTERN})?\\s*(\\d{5,})?$`, "iu"));
    if (header) {
      notes.push(`加價+${header[1]}`);
      if (header[2]) notes.push(`付款${header[2].replace(/\s+/gu, " ")}`);
      if (header[3]) notes.push(`代碼${header[3]}`);
      continue;
    }
    // v5.11.72：付款行常帶裝飾符號（⊹ 🗒️街口<代碼>），
    // 舊版不認、黏進下車地點。只剝行首非文字裝飾。
    const paymentOnly = line.match(new RegExp(
      `^[^\\p{L}\\p{N}]*(${PAYMENT_PATTERN})\\s*(\\d{5,})?$`, "iu"));
    if (paymentOnly && lines.length > 1) {
      notes.push(`付款${paymentOnly[1].replace(/\s+/gu, " ")}`);
      if (paymentOnly[2]) notes.push(`代碼${paymentOnly[2]}`);
      continue;
    }
    const dest = line.match(/^(?:下車(?:地點|點)?|目的地)\s*[：:]\s*(.+)$/u);
    if (dest) { destination = dest[1].trim(); continue; }
    const pick = line.match(/^(?:上車(?:地點|點)?)\s*[：:]\s*(.+)$/u);
    if (pick) { pickup = pick[1].trim(); continue; }
    // v5.11.72 每日檢討：無冒號標籤（上車<地址>／下車<地址>緊貼）
    // 舊版整行當地址，派單顯示「上車:上車…」。只在餘下像地址且
    // 不以站/點/處/口/時/間/地開頭（上車站等真詞）時剝標籤。
    const bareLabel = line.match(/^(上車|下車)(?![站點處口時間地])\s*(.+)$/u);
    if (bareLabel && bareLabel[2].trim().length >= 4 &&
        ADDRESS_LIKE.test(bareLabel[2])) {
      if (bareLabel[1] === "上車") pickup = bareLabel[2].trim();
      else destination = bareLabel[2].trim();
      continue;
    }
    addressLines.push(line);
  }
  if (!notes.length && !destination && !pickup) return null;
  if (!pickup && addressLines.length) {
    // 無下車標籤但有兩行地址：第一行上車、第二行下車。
    if (!destination && addressLines.length >= 2) {
      pickup = addressLines[0];
      destination = addressLines.slice(1).join(" ");
    } else {
      pickup = addressLines.join(" ");
    }
  } else if (!destination && addressLines.length) {
    destination = addressLines.join(" ");
  }
  // 地址同行含「下車：」：拆開。
  if (pickup && !destination) {
    const split = pickup.match(/^(.+?)\s*(?:下車(?:地點|點)?|目的地)(?![站點處口])\s*[：:]?\s*(.+)$/u);
    if (split) { pickup = split[1].trim(); destination = split[2].trim(); }
  }
  if (!pickup) return null;
  const base = parseRideRequest(`${pickup} ${destination}`);
  return { pickup: stripAddressPostalCode(pickup), destination: stripAddressPostalCode(destination), passengers: base.passengers, rideTime: base.rideTime, notes };
}

function isIntakeFollowUp(value) {
  const text = String(value || "").normalize("NFKC").replace(/[\s\p{P}]/gu, "");
  return /^(?:(?:請問|不好意思|麻煩問一下))?(?:(?:還|現在|目前)?有(?:車|司機|人接單|人接)?(?:了)?(?:嗎|沒|沒有)|有人接(?:單)?(?:嗎|了嗎)|(?:車|司機)?(?:找到了嗎|找到了沒|還沒到嗎|到了嗎|多久到)|還在找(?:車)?嗎|還沒(?:嗎|好嗎)|可以嗎|好了嗎|好|好的|收到|了解|謝謝|謝謝你|感謝|沒關係|不用了)$/u.test(text);
}
