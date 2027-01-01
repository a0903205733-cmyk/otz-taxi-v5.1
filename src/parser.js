const CHINESE_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// v5.11.79 不限時訓練模擬：客人簡繁混打（我要叫车/谢谢/联络客服/
// 东港到左营高铁多少钱）舊版判定全漏網、被當上車地點。判定前先把
// 常見簡體字轉繁體（只轉無歧義字；里/台/干/发等歧義字不轉），
// 地點顯示亦為繁體，與既有顯示規則一致。
const SIMPLIFIED_TO_TRADITIONAL = {
  车: "車", 东: "東", 营: "營", 铁: "鐵", 场: "場", 码: "碼", 头: "頭",
  湾: "灣", 县: "縣", 乡: "鄉", 镇: "鎮", 请: "請", 谢: "謝", 吗: "嗎",
  钱: "錢", 个: "個", 这: "這", 达: "達", 运: "運", 输: "輸", 邮: "郵",
  银: "銀", 医: "醫", 国: "國", 际: "際", 线: "線", 飞: "飛", 机: "機",
  时: "時", 间: "間", 点: "點", 钟: "鐘", 预: "預", 约: "約", 联: "聯",
  络: "絡", 务: "務", 业: "業", 开: "開", 关: "關", 门: "門", 楼: "樓",
  号: "號", 义: "義", 凤: "鳳", 冈: "岡", 桥: "橋", 盐: "鹽", 庙: "廟",
  宫: "宮", 观: "觀", 乐: "樂", 园: "園", 区: "區", 阳: "陽", 阴: "陰",
  云: "雲", 龙: "龍", 马: "馬", 鸟: "鳥", 鱼: "魚", 饭: "飯", 馆: "館",
  厅: "廳", 买: "買", 卖: "賣", 价: "價", 费: "費", 账: "賬", 户: "戶",
  转: "轉", 汇: "匯", 现: "現", 话: "話", 给: "給", 听: "聽", 说: "說",
  语: "語", 谁: "誰", 么: "麼", 为: "為", 还: "還", 没: "沒", 来: "來",
  过: "過", 进: "進", 远: "遠", 迟: "遲", 赶: "趕", 紧: "緊", 劳: "勞",
  动: "動", 认: "認", 识: "識", 觉: "覺", 愿: "願", 欢: "歡", 临: "臨",
  兴: "興", 庆: "慶", 节: "節", 岁: "歲", 万: "萬", 亿: "億", 两: "兩",
  辆: "輛", 弯: "彎", 峡: "峽", 岛: "島", 屿: "嶼", 渔: "漁", 厦: "廈",
  滨: "濱", 滩: "灘", 湿: "濕", 灯: "燈", 迹: "跡", 纪: "紀", 态: "態",
  农: "農", 庄: "莊", 产: "產", 厂: "廠", 库: "庫", 铺: "鋪", 摊: "攤",
  贸: "貿", 员: "員", 职: "職", 导: "導", 游: "遊", 览: "覽", 订: "訂",
  购: "購", 换: "換", 变: "變", 静: "靜", 势: "勢", 婴: "嬰", 儿: "兒",
  轮: "輪", 宠: "寵", 带: "帶", 猫: "貓", 统: "統", 编: "編", 扫: "掃",
  误: "誤", 办: "辦", 帮: "幫", 须: "須", 应: "應", 该: "該", 让: "讓",
  从: "從", 载: "載", 刚: "剛", 经: "經", 问: "問", 样: "樣", 规: "規",
  则: "則", 选: "選", 择: "擇", 类: "類", 详: "詳", 细: "細", 资: "資",
  讯: "訊", 记: "記", 录: "錄", 历: "歷", 询: "詢", 题: "題", 复: "復",
  备: "備", 讲: "講", 诉: "訴", 赔: "賠", 偿: "償", 损: "損", 遗: "遺",
  轻: "輕", 贵: "貴", 优: "優", 赠: "贈", 礼: "禮", 货: "貨", 递: "遞",
  镜: "鏡", 伞: "傘", 钥: "鑰", 锁: "鎖", 墙: "牆", 顶: "頂", 层: "層",
  厨: "廚", 厕: "廁", 纸: "紙", 壶: "壺", 饮: "飲", 虾: "蝦", 鸡: "雞",
  鸭: "鴨", 猪: "豬", 酱: "醬", 汤: "湯", 饼: "餅", 叶: "葉", 茎: "莖",
  树: "樹", 边: "邊", 称: "稱", 电: "電", 袜: "襪"
};
export function normalizeSimplifiedText(value) {
  return String(value || "").replace(/[\u4e00-\u9fff]/gu,
    char => SIMPLIFIED_TO_TRADITIONAL[char] || char);
}

export function stripRouteFareQuestion(value) {
  let text = normalizeSimplifiedText(String(value || "")).trim();
  // 禮貌詞先剝除，避免「請問東港到左營高鐵多少錢」把「請問東港」當上車地點、
  // 「你好」被當成地點。只剝句首招呼/請問與句尾謝謝，不動地名中間的字。
  // 多行表單不剝禮貌詞：避免「下車地點：謝謝」被剝成空值而誤判為有效表單。
  if (!/\n/u.test(text)) {
    let previous;
    do {
      previous = text;
      text = text
        // v5.11.77：「沒事，東港到左營高鐵」沒事是口頭禪不是地名，
        // 只在帶分隔符且後面是路線時剝除，不吞真地點。
        .replace(/^(?:沒事|沒關係)[，,、:：\s]+(?=.+(?:到|至|前往|往))/u, "")
        .replace(/^(?:你好|您好|哈囉|哈嘍|早安|午安|晚安|請問|不好意思|麻煩(?:你|您)?)[，,、:：\s]*/u, "")
        .replace(/[，,\s]*(?:謝謝(?:你|您)?|感謝(?:你|您)?|拜託了?)[。!！~～\s]*$/u, "")
        .trim();
    } while (text !== previous);
  }
  if (!/(?:到|至|前往|往|→|➡|->|下車地點)/u.test(text)) return text;
  // 價格詢問詞尾：多少錢/幾多錢/車資/費用/價格/價錢/收費/怎麼算等，
  // 只剝句尾，避免誤傷「多少錢餐廳」這類地名。
  return text
    .replace(/[，,\s]*(?:(?:車資|費用|價格|價錢|收費)(?:大約|大概)?(?:是|要|會)?(?:多少(?:錢|元)?|幾多錢|幾錢|怎麼算|如何算|怎麼計費|如何計費)?|(?:大約|大概)?(?:要|收)?(?:多少錢|多少元|幾多錢|幾錢|要多少|收多少|怎麼算|如何算|怎麼計費|如何計費|多少))[呢嗎啊]?\s*[?？。!！]*$/u, "")
    .trim();
}

// 裸 X往Y 路線（無「從」）：只認兩邊都是短地點名、無敘事/方向詞
// 者（義大世界往油廠國小、東港往左營高鐵）。往前走（無上車邊）、
// 一直往前走、客人往左營去了、車子往左營開、方向往左都不拆。
function matchBareWangRoute(routeText) {
  const match = String(routeText || "").match(/^(.{2,15}?)\s*往\s*(.{2,15})$/u);
  if (!match) return null;
  const pickup = match[1].trim();
  const destination = match[2].trim();
  if (/[，。；;！!？?]/u.test(pickup) || /[，。；;！!？?]/u.test(destination)) {
    return null;
  }
  const narrative = /(?:我們|客人|乘客|司機|一直|繼續|正在|已經|剛剛|現在|等等|稍等|請|謝謝|沒事|哈哈|車子|方向|前面|後面)/u;
  if (narrative.test(pickup) || narrative.test(destination)) return null;
  if (/^(?:我|你|您|他|她)/u.test(pickup)) return null;
  if (/^(?:前|後|左|右|上|下)(?:走|轉|開|去|邊|面|方)/u.test(destination)) {
    return null;
  }
  if (/(?:走|去了|去|了|開|轉)$/u.test(destination)) return null;
  return match;
}

// v5.11.79 訓練模擬：X去Y 路線（東港去左營高鐵）。敘事句（我去左營、
// 客人去左營了、朋友去機場）不拆，避免把敘事當訂單；下車邊以
// 了/嗎/吧結尾或含敘事詞不認。
function matchGoRoute(routeText) {
  const match = String(routeText || "").match(/^(.{2,15}?)\s*去\s*(.{2,15})$/u);
  if (!match) return null;
  const pickup = match[1].trim();
  const destination = match[2].trim();
  if (/^(?:我|你|您|他|她|我們|客人|乘客|司機|朋友|大家)/u.test(pickup)) return null;
  if (/[，。；;！!？?]/u.test(pickup) || /[，。；;！!？?]/u.test(destination)) return null;
  if (/(?:了|嗎|吧|玩|看|買|吃|接人|送人)$/u.test(destination)) return null;
  if (/(?:已經|剛剛|正在|等等|謝謝|請|哈哈)/u.test(pickup) ||
      /(?:已經|剛剛|正在|謝謝|請|哈哈)/u.test(destination)) return null;
  return match;
}

// v5.11.79 訓練模擬：雙地點分隔寫法（東港，左營高鐵／東港 左營高鐵／
// 東港-左營高鐵／東港～左營高鐵／東港/左營高鐵）舊版整串當上車點
// 驗證失敗。恰兩段、兩邊都是可信地點、無數字門牌才拆，避免誤拆地址。
function matchTwoPlaceRoute(routeText) {
  const text = String(routeText || "").trim();
  if (!text || text.length > 40 || /\d/u.test(text)) return null;
  const parts = text.split(/\s*[,、\-～~\/]\s*|\s+/u).filter(Boolean);
  if (parts.length !== 2) return null;
  const [pickup, destination] = parts.map(part => part.trim());
  if (pickup.length < 2 || destination.length < 2 ||
      pickup.length > 15 || destination.length > 15) return null;
  if (isPlaceholderPlace(pickup) || isPlaceholderPlace(destination)) return null;
  if (!isLikelyLocation(pickup) || !isLikelyLocation(destination)) return null;
  return [text, pickup, destination];
}

export function parseRideRequest(text) {
  text = stripRouteFareQuestion(text);
  const formRoute = extractLabeledRideForm(text);
  const normalized = String(text || "")
    // v5.11.80 萬則隨機測試：路線尾綴客套/標點（X去Y！/X往Y 麻煩了）
    // 舊版去/往拆分錨定句尾而漏拆，整串被當上車地點。先剝尾綴。
    .replace(/(?:[，,、\s]*(?:麻煩了|謝謝(?:你|您)?|感謝|拜託了?))?[。!！?？~～\s\u{1F64F}\u{1F44D}]*$/u, "")
    .replace(/[，、；]/g, ",")
    .replace(/[→➡➜]/g, "到")
    .replace(/--?>/g, "到")
    .replace(/\s+/g, " ")
    .trim();

  const rideTime = extractRideTime(normalized);
  const passengers = extractPassengerCount(normalized);
  if (formRoute.pickup || formRoute.destination) {
    return {
      pickup: formRoute.pickup,
      destination: formRoute.destination,
      passengers,
      rideTime
    };
  }

  let routeText = normalized;
  if (rideTime) routeText = routeText.replace(rideTime, " ");
  // v5.11.64：「1800預約一台」時間已抽走，原文 HHMM 與「一台」
  // 不是地點，一併剝除（只剝緊貼預約的 HHMM 與台/輛量詞）。
  routeText = routeText
    .replace(/(?:^|[\s，,、])\d{4}\s*(?=預約)/u, " ")
    .replace(/(?<=預約)\s*\d{4}(?!\d)/u, " ")
    .replace(/(?:要|需要|預約)?\s*[一二兩三四五六七八九十\d]{1,3}\s*(?:台|輛)(?:車)?(?=[\s，,、]|$)/gu, " ");
  // 「想預約明天早上4:30 東港到左營」：預約意圖詞不是地點，剝除避免黏上車地點。
  routeText = routeText.replace(/(?:我想|我想要|想要|想|我要|要)?預約/gu, " ")
    .replace(/(?:^|[\s，,])左右(?=$|[\s，,])/gu, " ");
  // 車型詞不是地點也不是人數（七人座≠7位乘客），解析路線前先剝除，
  // 否則 removePassengerText 會把「七人座」剝成「座」黏在下車地點。
  // 8 人座以上同理剝除（該需求另由 escalate 規則轉真人，不在此承諾車型）；
  // 多行訊息的行李細節（例：「五個大咖28吋行李箱及3個登機箱」）與
  // 議價出價（例：「直1000」，另由 escalate 轉真人）也不是地點，
  // 不剝除會黏在下車地點後面讓地點驗證失敗。
  routeText = removePassengerText(
    routeText
      .replace(/(?:要|需要|指定)?\s*(?:七人座|7人座|七座|7座|休旅車|休旅|SUV)/giu, " ")
      .replace(/(?:要|需要|指定)?\s*(?:[89]|八|九|十)\s*(?:[-~～至]\s*(?:[89]|九|十)\s*)?(?:人)?座/gu, " ")
      .replace(/(?:及|和)?\s*(?:(?<![零〇一二兩三四五六七八九十\d])[零〇一二兩三四五六七八九十\d]{1,4}(?![零〇一二兩三四五六七八九十\d])\s*(?:個|件)\s*)?(?:大咖|大|小)?\s*\d{0,4}(?!\d)\s*(?:吋|寸)?\s*(?:行李箱|登機箱|行李)/gu, " ")
      .replace(/直\s*(?:\d{2,}(?!\d)|[一二兩三四五六七八九十百千]{2,10})/gu, " "))
    .replace(/(?:我要|我想要|想要|需要|指定)\s*(?=[,，、\s]|$)/gu, " ")
    .replace(/(?:要\s*)?(?<![一二兩三四五六七八九十\d])[一二兩三四五六七八九十\d]{1,4}(?![一二兩三四五六七八九十\d])\s*台車/gu, " ")
    .replace(/^我要叫車\s*[,：:]*/u, "")
    .replace(/^叫車\s*[,：:]*/u, "")
    // v5.11.78 每日訓練模擬：「明天早上七點半要車/半夜三點要車/
    // 八個人要車」時間/人數抽走後剩「要車」被當上車地點。整段
    // 獨立的要車是叫車動詞不是地點，剝除；地名含要車字串不受影響
    // （須為獨立段落或句尾）。
    .replace(/(?:^|[\s，,])要車(?=$|[\s，,])/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[,\/;:：\s]+|[,\/;:：\s]+$/g, "")
    .trim();

  let pickup = "";
  let destination = "";
  // v5.11.77 每日檢討：「從義大世界往油廠國小」舊版只抓成單一
  // 上車點。從X往Y 與安全的 X往Y 都拆上下車；一般句子含「往」
  // （往前走/一直往前走/客人往左營去了）由 matchBareWangRoute
  // 的敘事/方向詞防呆擋下，不誤拆。
  const labeled = routeText.match(/(?:從|上車(?:地點|點)?)[：:\s]*(.+?)\s*(?:到|至|前往|往|回|下車(?:地點|點)?)[：:\s]*(.+)$/u);
  // v5.11.79 訓練模擬：標籤反序（下車左營高鐵上車東港）舊版把整串
  // 當下車點；我在X要去Y、X去Y（東港去左營高鐵）舊版整句當上車點。
  const reversed = !labeled && routeText.match(
    /^(?:下車(?:地點|點)?)[：:\s]*(.+?)\s*(?:上車(?:地點|點)?)[：:\s]*(.+)$/u);
  const atWantGo = !labeled && !reversed && routeText.match(
    /^我(?:現在)?在(.+?)[，,\s]*(?:要|想|想要)?(?:去|到|前往)\s*(.+)$/u);
  const goRoute = !labeled && !reversed && !atWantGo &&
    matchGoRoute(routeText);
  const route = labeled ||
    (reversed ? [reversed[0], reversed[2], reversed[1]] : null) ||
    atWantGo || goRoute ||
    routeText.match(/^(.+?)\s*(?:到|至|前往)\s*(.+)$/u) ||
    matchBareWangRoute(routeText) ||
    matchTwoPlaceRoute(routeText);
  if (route) {
    // v5.11.78 每日訓練模擬：「從東港出發到潮州火車站」上車點黏
    // 「出發」尾綴（東港出發）影響地點驗證。剝除出發尾綴，
    // 地名本身以出發結尾者極罕見且長度防呆保留短名。
    pickup = cleanPlace(route[1]).replace(/(?<=.{2})(?:出發|載)$/u, "");
    // v5.11.79：「東港到小港機場接機」下車黏接機尾綴影響驗證，剝除。
    destination = cleanPlace(route[2]).replace(/(?<=機場)(?:接機|送機)$/u, "");
  } else if (routeText) {
    // 「我要叫車＋單一地點」視為只有上車地點，仍可派單。
    pickup = cleanPlace(routeText.replace(/^(?:從|上車(?:地點)?)[：:\s]*/u, ""));
  }

  return { pickup, destination, passengers, rideTime };
}

// 表單回覆只解析上下車地址；其餘指定欄位以原文附在叫車單，不另作判讀。
export function parseRideFormSubmission(text) {
  text = stripRouteFareQuestion(text);
  const timeValue = extractRideFormField(text, "(?:時間|出發時間|搭車時間)");
  const immediate = /^(?:現在|立即|馬上|即刻)(?:出發)?$/u.test(timeValue);
  return {
    ...extractLabeledRideForm(text),
    passengers: extractPassengerCount(text),
    rideTime: immediate ? "" : extractRideTime(timeValue || text),
    immediate,
    rideDetails: extractRideFormDetails(text)
  };
}

function extractRideFormField(value, labelPattern) {
  const line = String(value || "").split(/\r?\n/u)
    .map(item => item.trim())
    .find(item => new RegExp(
      `^(?:🔴\\s*➡️\\s*)?${labelPattern}(?:（[^）]*）|\\([^)]*\\))?\\s*[：:]\\s*(.+)$`, "u").test(item));
  return line?.match(new RegExp(
    `^(?:🔴\\s*➡️\\s*)?${labelPattern}(?:（[^）]*）|\\([^)]*\\))?\\s*[：:]\\s*(.+)$`, "u"))?.[1]?.trim() || "";
}

export function parseScheduledAt(rideTime, now = new Date()) {
  const text = String(rideTime || "").trim();
  if (!text) return null;
  const taipeiNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  let year = taipeiNow.getUTCFullYear();
  let month = taipeiNow.getUTCMonth() + 1;
  let day = taipeiNow.getUTCDate();
  let explicitDate = false;
  let explicitYear = false;

  let dateMatch = text.match(/(?:(\d{4})[\/-])?(\d{1,2})[\/-](\d{1,2})/);
  if (!dateMatch) dateMatch = text.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日?/);
  if (dateMatch) {
    if (dateMatch[1]) { year = Number(dateMatch[1]); explicitYear = true; }
    month = Number(dateMatch[2]);
    day = Number(dateMatch[3]);
    if (!explicitYear && text.includes("去年")) year -= 1;
    explicitDate = true;
    // 不存在日期（2/30、13/1、12/32、非閏年 2/29）不得被 Date 溢位
    // 默默改成別天建預約單；回 null 讓呼叫端請客人重新確認。
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (month < 1 || month > 12 || day < 1 ||
        probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 ||
        probe.getUTCDate() !== day) return null;
  }

  const base = new Date(Date.UTC(year, month - 1, day));
  if (!explicitDate) {
    if (text.includes("大後天")) base.setUTCDate(base.getUTCDate() + 3);
    else if (text.includes("前天")) base.setUTCDate(base.getUTCDate() - 2);
    else if (text.includes("昨天")) base.setUTCDate(base.getUTCDate() - 1);
    else if (text.includes("後天")) base.setUTCDate(base.getUTCDate() + 2);
    else if (text.includes("明天") || text.includes("明早")) base.setUTCDate(base.getUTCDate() + 1);
    else {
      // 下週X 以「下週一」為週起點（今天週日→下週一是明天；今天週一→下週一是 +7）。
      // 這週/本週/週X/星期X 取本週該日（同日即今天，時間已過由 classify 擋下請客人確認）。
      const weekday = text.match(/(上週|上星期|上禮拜|下週|下星期|下禮拜|這週|本週|週|星期|禮拜)([一二三四五六日天])/u);
      if (weekday) {
        const target = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[weekday[2]];
        const today = base.getUTCDay() === 0 ? 7 : base.getUTCDay();
        const offset = weekday[1].startsWith("下")
          ? (8 - today) + (target - 1)
          : weekday[1].startsWith("上")
            ? ((target - today + 7) % 7) - 7
            : (target - today + 7) % 7;
        base.setUTCDate(base.getUTCDate() + offset);
      }
    }
  }

  const clock = parseClock(text);
  if (!clock) return null;
  let { hour, minute } = clock;
  if (/(晚上|晚間|今晚)/.test(text) && hour === 12) hour = 24; // 晚上12點＝當日結束的午夜
  else if (/(下午|晚上|傍晚|晚間|今晚)/.test(text) && hour < 12) hour += 12;
  if (/(凌晨|半夜|午夜)/.test(text) && hour === 12) hour = 0;
  if (/中午/.test(text) && hour < 11) hour += 12;

  let scheduled = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour - 8, minute));
  if (Number.isNaN(scheduled.getTime())) return null;
  if (explicitDate && !explicitYear && !text.includes("去年") &&
      scheduled.getTime() < now.getTime() - 30 * 60 * 1000) {
    scheduled = new Date(Date.UTC(base.getUTCFullYear() + 1, base.getUTCMonth(), base.getUTCDate(), hour - 8, minute));
  }
  if (!explicitDate && !/(昨天|前天|今天|明天|後天|大後天|明早|今晚|週|星期|禮拜)/.test(text) && scheduled.getTime() < now.getTime() - 30 * 60 * 1000) {
    scheduled = new Date(scheduled.getTime() + 24 * 60 * 60 * 1000);
  }
  return scheduled.toISOString();
}

export function classifyRideSchedule(rideTime, now = new Date(), scheduledAtOverride = null) {
  if (!String(rideTime || "").trim() && !scheduledAtOverride) {
    return { scheduledAt: null, isReservation: false };
  }
  // 已換算好的絕對時間優先：相對時間（明天早上4:30）跨午夜後重算會錯一天。
  const scheduledAt = scheduledAtOverride || parseScheduledAt(rideTime, now);
  if (!scheduledAt) throw rideTimeError("INVALID_RIDE_TIME", "無法辨識上車時間，請重新輸入日期與時間。");
  const deltaMs = Date.parse(scheduledAt) - now.getTime();
  if (deltaMs < -30 * 60 * 1000) throw rideTimeError("RIDE_TIME_EXPIRED", "上車時間已超過現在 30 分鐘，請重新輸入。");
  return { scheduledAt, isReservation: deltaMs > 30 * 60 * 1000 };
}

// 客人訊息中的預約時間：有時間表達回 { rideTime, scheduledAt }；
// 只說「想預約」沒給時間回 { rideTime: "", scheduledAt: null, intent: true }；
// 完全無關回 null。Asia/Taipei 換算由 parseScheduledAt 處理。
export function parseReservationText(text, now = new Date()) {
  const input = normalizeSimplifiedText(String(text || "")).trim();
  if (!input) return null;
  const rideTime = extractRideTime(input);
  if (rideTime) {
    return { rideTime, scheduledAt: parseScheduledAt(rideTime, now), intent: /預約/u.test(input) };
  }
  if (/預約/u.test(input)) return { rideTime: "", scheduledAt: null, intent: true };
  return null;
}

export function formatTaipeiScheduleLabel(scheduledAt) {
  const ms = Date.parse(scheduledAt || "");
  if (!Number.isFinite(ms)) return "";
  const taipei = new Date(ms + 8 * 60 * 60 * 1000);
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][taipei.getUTCDay()];
  const hh = String(taipei.getUTCHours()).padStart(2, "0");
  const mm = String(taipei.getUTCMinutes()).padStart(2, "0");
  return `${taipei.getUTCMonth() + 1}月${taipei.getUTCDate()}日（週${weekday}）${hh}:${mm}`;
}

export function isGroupRideRequest(text, parsed) {
  if (!parsed?.pickup) return false;
  const compact = String(text || "").replace(/\s+/g, "").trim();
  if (!compact || compact.length > 160) return false;
  const explicitIntent = hasRideIntent(compact);
  if (!parsed.destination) {
    return !containsUnsupportedArea(parsed.pickup) && isLikelyLocation(parsed.pickup);
  }
  if (!/(?:到|至|前往|往|→|➡|->)/.test(compact)) return false;
  if (isPlaceholderPlace(parsed.pickup) || isPlaceholderPlace(parsed.destination)) return false;
  if (containsUnsupportedArea(`${parsed.pickup} ${parsed.destination}`)) return false;
  return explicitIntent || isLikelyLocation(parsed.pickup) || isLikelyLocation(parsed.destination);
}

export function hasRideIntent(text) {
  return /我要叫車|幫我叫車|叫車|要\s*(?<![一二兩三四五六七八九十\d])[一二兩三四五六七八九十\d]{1,4}(?![一二兩三四五六七八九十\d])\s*台車|需要\s*(?<![一二兩三四五六七八九十\d])[一二兩三四五六七八九十\d]{0,4}(?![一二兩三四五六七八九十\d])\s*台車/u.test(String(text || ""));
}

export function isPlaceholderPlace(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text) return true;
  if (/^(?:我家|你家|他家|她家|自己家|朋友家|客人家|乘客家|某某家)$/u.test(text)) return true;
  // v5.11.64 每日檢討：「東港碼頭全家」是全家便利商店地標，不是
  // 「某某家」佔位地點；舊版只豁免整句恰為「全家」，地標＋全家被
  // 判 not a location fragment、連地圖驗證都沒進就報上車地點錯誤。
  if (/全家$/u.test(text)) return false;
  return /^[\p{Script=Han}A-Za-z0-9]{1,12}家$/u.test(text);
}

export function containsUnsupportedArea(value) {
  const text = String(value || "").replace(/\s+/g, "");
  return /東京|大阪|京都|北海道|沖繩|日本|韓國|首爾|釜山|中國|香港|澳門|新加坡|馬來西亞|泰國|越南|菲律賓|美國|加拿大|歐洲|迪士尼|金門|澎湖|馬祖|綠島|蘭嶼|小琉球/u.test(text);
}

export function isLikelyLocation(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text || isPlaceholderPlace(text)) return false;
  const known = /東港|林邊|潮州|佳冬|枋寮|屏東|高雄|左營|三民|小港|鳳山|苓雅|前鎮|楠梓|鼓山|鹽埕|旗津|岡山|高醫|長庚|榮總|夢時代|東山|星光|大東港|慈惠/u;
  const address = /(?:縣|市|區|鄉|鎮|村|里|路|街|大道|巷|弄|號)/u;
  const poi = /(?:醫院|診所|車站|高鐵|機場|碼頭|漁港|港口|KTV|ktv|釣蝦場|學校|大學|宮|廟|市場|夜市|飯店|旅館|民宿|餐廳|超商|便利商店|全家|銀行|郵局|分局|分駐所|派出所|公園|館|店|中心)/u;
  const scenic = /(?:風景區|遊憩區|遊樂區|遊樂園|觀景台|觀景臺|海灘|沙灘|海水浴場|濕地|步道|吊橋|瀑布|燈塔|古蹟|紀念碑|露營區|遊客中心|生態園區|自然保護區)$/u;
  const organization = /(?:協會|公會|工會|基金會|商會|學會|聯合會|促進會|發展會)$/u;
  const religious = /(?:寺|寺院|庵|祠|教堂|教會|清真寺|佛堂|道院|精舍|宗祠)$/u;
  return known.test(text) || address.test(text) || poi.test(text) || scenic.test(text) || organization.test(text) || religious.test(text);
}

// v5.11.73 每日檢討：全形冒號時間（16：00）舊版不認，
// 日期時間整串黏進上車/下車地點，測試派單與一般預約都失敗。
const PERIOD_WORD = "(?:凌晨|半夜|午夜|清晨|早上|上午|中午|下午|傍晚|晚上|晚間)";
const CLOCK_WORD = "(?:\\d{1,2}(?:[:.：]\\d{1,2}|點(?:半|\\d{1,2}分(?!鐘)|\\d{1,2}(?![\\d個人位])|整|鐘)?)|[零〇一二兩三四五六七八九十]{1,3}點(?:半|[零〇一二兩三四五六七八九十]{1,3}分(?!鐘)|[零〇一二兩三四五六七八九十]{1,3}(?![個人位])|整|鐘)?)";

function extractRideTime(text) {
  // v5.11.64 每日檢討：「地址 1800預約一台」的四位數 HHMM 舊版
  // 不認時間、整串黏進上車地點後掉進 AI，AI 還宣稱已記錄預約。
  // 只認緊貼「預約」的 HHMM（1800預約／預約1800）且時分合法，
  // 裸四位數（門牌、金額）不當時間。
  const hhmm = String(text).match(
    /(?:^|[\s，,、])(\d{2})(\d{2})\s*預約|預約\s*(\d{2})(\d{2})(?!\d)/u);
  if (hhmm) {
    const hour = Number(hhmm[1] || hhmm[3]);
    const minute = Number(hhmm[2] || hhmm[4]);
    if (validClock(hour, minute)) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  const patterns = [
    new RegExp(`(?:去年|今年)?\\s*(?:\\d{4}[\\/-])?\\d{1,2}[\\/-]\\d{1,2}\\s*${PERIOD_WORD}?\\s*${CLOCK_WORD}`),
    new RegExp(`(?:去年|今年)?\\s*(?:\\d{4}年)?\\d{1,2}月\\d{1,2}日?\\s*${PERIOD_WORD}?\\s*${CLOCK_WORD}`),
    new RegExp(`(?:前天|昨天|今天|明天|後天|大後天)\\s*${PERIOD_WORD}?\\s*${CLOCK_WORD}`),
    new RegExp(`(?:上週|上星期|上禮拜|下週|下星期|下禮拜|這週|本週|週|星期|禮拜)[一二三四五六日天]\\s*${PERIOD_WORD}?\\s*${CLOCK_WORD}`),
    new RegExp(`(?:明早|今晚)\\s*${CLOCK_WORD}`),
    new RegExp(`${PERIOD_WORD}\\s*${CLOCK_WORD}`),
    /\d{1,2}[:：]\d{2}(?!\d)/,
    // 裸時鐘（四點半、4點30分）：待確認時客人常只回時間。
    /(?:\d{1,2}|[零〇一二兩三四五六七八九十]{1,3})點(?:半|\d{1,2}分|[零〇一二兩三四五六七八九十]{1,3}分)/,
    // v5.11.79 訓練模擬：整句裸時鐘（八點/3點/15點/19點/七點鐘/
    // 八點整）與等一下八點/大概八點舊版不認時間、被當上車地點。
    // 整句錨定才認裸點，避免路名/門牌誤判；24/25點由 parseClock
    // 擋下回無法辨識時間，不建錯單。
    /^\s*(?:等一下|等等|大概|大約)?\s*(?:\d{1,2}|[零〇一二兩三四五六七八九十]{1,3})點(?:半|整|鐘|\d{1,2}分?|[零〇一二兩三四五六七八九十]{1,3}分?)?\s*(?:左右)?\s*$/,
    new RegExp(`(?:等一下|等等|大概|大約)\\s*${CLOCK_WORD}`)
  ];
  for (const pattern of patterns) {
    const match = String(text).match(pattern);
    if (match) return match[0].trim();
  }
  return "";
}

function parseClock(text) {
  let match = String(text).match(/(\d{1,2})[:.：](\d{2})(?!\d)/);
  if (match) return validClock(Number(match[1]), Number(match[2]));
  match = String(text).match(/(\d{1,2})點(?:\s*(半|\d{1,2})(?:分(?!鐘))?)?(?!\s*[個人位])/);
  if (match) return validClock(Number(match[1]), match[2] === "半" ? 30 : Number(match[2] || 0));
  match = String(text).match(/([零〇一二兩三四五六七八九十]{1,3})點(?:\s*(半|[零〇一二兩三四五六七八九十]{1,3})(?:分(?!鐘))?)?(?!\s*[個人位])/);
  if (match) return validClock(chineseNumber(match[1]), match[2] === "半" ? 30 : match[2] ? chineseNumber(match[2]) : 0);
  return null;
}

function validClock(hour, minute) {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? { hour, minute } : null;
}

function chineseNumber(value) {
  const text = String(value || "");
  if (text === "十") return 10;
  if (text.includes("十")) {
    const [tens, ones] = text.split("十");
    return (tens ? CHINESE_DIGITS[tens] : 1) * 10 + (ones ? CHINESE_DIGITS[ones] : 0);
  }
  return Number([...text].map(char => CHINESE_DIGITS[char]).join(""));
}

export function stripAddressPostalCode(value) {
  let text = String(value || "").trim();
  text = text.replace(/^\d{3}(?:\d{2,3})?\s*(?=(?:台灣|臺灣)?[\p{Script=Han}]{2,3}[縣市])/u, "")
    .replace(/\s*郵遞區號\s*[：:]?\s*\d{3}(?:\d{2,3})?\s*$/u, "");
  // This exact malformed address was corroborated by Google's postal component.
  text = text.replace(/^(屏東縣崁頂鄉園寮村南州路1-2號)\s*924號?$/u, "$1");
  return text.trim();
}

// v5.11.17 歷史地址驗證（492 筆）：缺後綴寫法是可安全修復的大宗之一
// （縣市簡稱＋鄉鎮簡稱、鄉鎮簡稱＋路名門牌共 22 筆失敗）。只認南高屏
// 服務範圍內簡稱唯一對應的鄉鎮市區，且後面必須接完整路名＋門牌才補
// 後綴；只有路名門牌、只有縣市簡稱（無鄉鎮）不補，避免同名路派錯鄉鎮。
// 東山（台南東山區／宜蘭東山鄉）簡稱不唯一，單獨出現不補，須有台南前綴。
export const SERVICE_DISTRICTS = [
  ...["潮州鎮", "東港鎮", "恆春鎮", "萬丹鄉", "長治鄉", "麟洛鄉", "九如鄉",
    "里港鄉", "鹽埔鄉", "高樹鄉", "萬巒鄉", "內埔鄉", "竹田鄉", "新埤鄉",
    "枋寮鄉", "新園鄉", "崁頂鄉", "林邊鄉", "南州鄉", "佳冬鄉", "車城鄉",
    "滿州鄉", "枋山鄉", "三地門鄉", "霧台鄉", "瑪家鄉", "泰武鄉", "來義鄉",
    "春日鄉", "獅子鄉", "牡丹鄉"].map(district => ({ county: "屏東縣", district })),
  ...["新興", "前金", "苓雅", "鹽埕", "鼓山", "旗津", "前鎮", "三民", "楠梓",
    "小港", "左營", "仁武", "大社", "岡山", "路竹", "阿蓮", "田寮", "燕巢",
    "橋頭", "梓官", "彌陀", "永安", "湖內", "鳳山", "大寮", "林園", "鳥松",
    "大樹", "旗山", "美濃", "六龜", "內門", "杉林", "甲仙", "桃源", "那瑪夏",
    "茂林", "茄萣"].map(name => ({ county: "高雄市", district: `${name}區` })),
  ...["中西", "安平", "安南", "永康", "歸仁", "新化", "左鎮", "玉井", "楠西",
    "南化", "仁德", "關廟", "龍崎", "官田", "麻豆", "佳里", "西港", "七股",
    "將軍", "學甲", "北門", "新營", "後壁", "白河", "東山", "六甲", "下營",
    "柳營", "鹽水", "善化", "大內", "山上", "新市", "安定"]
    .map(name => ({ county: "台南市", district: `${name}區` }))
].map(item => ({ ...item, short: item.district.replace(/[區鄉鎮市]$/u, "") }))
  .sort((a, b) => b.short.length - a.short.length);

const COUNTY_SHORT = { 屏東: "屏東縣", 高雄: "高雄市", 台南: "台南市", 臺南: "台南市" };
// 路名＋門牌尾段：路名不得夾縣市區鄉字（避免把行政區誤吃進路名）；
// 鎮/市只允許在路名首字（鎮海路、市府路）。可含村里前綴。
function isRoadHouseTail(text) {
  const match = String(text).match(
    /^(?:[\p{Script=Han}]{1,6}[村里])?([\p{Script=Han}]{1,8}?)(?:路|街|大道)(?:[一二三四五六七八九十\d]+段)?(?:\d+巷)?(?:\d+弄)?\d+(?:[-之]\d+)?號(?:\d{1,3}樓(?:之\d+)?|\d{1,4}室)?$/u);
  if (!match) return false;
  const roadCore = match[1];
  return !/[縣區鄉]/u.test(roadCore) && !/[鎮市]/u.test(roadCore.slice(1));
}

export function expandMissingAreaSuffix(value) {
  const text = String(value || "").trim();
  const countyFull = text.match(/^(屏東縣|高雄市|台南市|臺南市)(.+)$/u);
  if (countyFull) {
    const county = countyFull[1].replace("臺", "台");
    const rest = countyFull[2];
    const hit = SERVICE_DISTRICTS.find(item => item.county === county &&
      rest.startsWith(item.short) && !rest.startsWith(item.district) &&
      isRoadHouseTail(rest.slice(item.short.length)));
    return hit ? `${county}${hit.district}${rest.slice(hit.short.length)}` : text;
  }
  const countyShort = text.match(/^(屏東|高雄|台南|臺南)(.+)$/u);
  if (countyShort) {
    const county = COUNTY_SHORT[countyShort[1]];
    const rest = countyShort[2];
    const fullHit = SERVICE_DISTRICTS.find(item => item.county === county &&
      rest.startsWith(item.district) && isRoadHouseTail(rest.slice(item.district.length)));
    if (fullHit) return `${county}${rest}`;
    const shortHit = SERVICE_DISTRICTS.find(item => item.county === county &&
      rest.startsWith(item.short) && isRoadHouseTail(rest.slice(item.short.length)));
    return shortHit
      ? `${county}${shortHit.district}${rest.slice(shortHit.short.length)}` : text;
  }
  // 鄉鎮簡稱單獨開頭只補後綴、不補縣市（與既有東港→東港鎮一致）；
  // 路名本身以鄉鎮名開頭者（岡山路123號）尾段無路名，不會誤補。
  const hit = SERVICE_DISTRICTS.find(item => item.short !== "東山" &&
    text.startsWith(item.short) && !text.startsWith(item.district) &&
    isRoadHouseTail(text.slice(item.short.length)));
  return hit ? `${hit.district}${text.slice(hit.short.length)}` : text;
}

export function normalizeAddressInput(value) {
  return expandMissingAreaSuffix(stripAddressPostalCode(value)
    // v5.11.14 歷史地址測試：樓層/室/括號建築名尾綴、號之N、中文數字巷弄
    // 是客人常見寫法，驗證前正規化（座標以門牌為準）。
    .replace(/(\d{1,6}(?:[-之]\d{1,4})?號(?:\s*\d{1,3}\s*(?:樓|F|f)(?:之\d+)?|\s*\d{1,4}\s*室)?)\s*(?:[（(][^）)]{1,30}[）)])\s*$/u, "$1")
    .replace(/(\d{1,6})號之(\d{1,4})/gu, "$1-$2號")
    .replace(/([一二兩三四五六七八九])(?=[巷弄])/gu, (m, c) =>
      ({ 一: "1", 二: "2", 兩: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" })[c])
    .replace(/([村里])(?<!\d)\d{1,4}(?!\d)鄰/u, "$1")
    .replace(/(?<!\d)(\d{1,6})(?!\d)之(?<!\d)(\d{1,6})(?!\d)(?=\s*(?:上車|$))/u, "$1-$2號")
    .replace(
    /^((?:(?:台灣|臺灣)?屏東縣)?東港)(?!鎮)(?=\s*[\p{Script=Han}]+(?:路|街|大道)(?:[一二三四五六七八九十\d]+段)?(?:\d|$))/u,
    "$1鎮"
  ));
}

function cleanPlace(value) {
  return normalizeAddressInput(String(value || "")
    .replace(/^(?:從|上車(?:地點)?)[：:\s]*/u, "")
    .replace(/^(?:到|至|前往|下車(?:地點)?)[：:\s]*/u, "")
    // v5.11.64：「東港到左營高鐵下車」尾綴下車不是地名的一部分。
    .replace(/(?:上車|下車)[。!！~～\s]*$/u, "")
    .replace(/^[,\/;:：\s]+|[,\/;:：\s]+$/g, "")
    .trim());
}

const PICKUP_LABEL = "(?:上車(?:地點|地址|點)?|起點|出發(?:地點|地)?)";
const DESTINATION_LABEL = "(?:下車(?:地點|地址|點)?|目的地|終點|到達(?:地點|地)?)";
// 標籤後必須有冒號或空白才算表單，避免「上車地點由 Google Maps 連結提供」
// 這類摘要文字被誤判成表單值。
const LABEL_SEPARATOR = "(?:\\s*[：:;；是]\\s*|\\s+)";

function labeledLineValue(line, labelPattern, shortLabel) {
  return line.match(new RegExp(
    `^(?:🔴\\s*➡️\\s*)?${labelPattern}(?:（[^）]*）|\\([^)]*\\))?${LABEL_SEPARATOR}(.+)$`, "u"))?.[1] ??
    line.match(new RegExp(`^${shortLabel}${LABEL_SEPARATOR}(.+)$`, "u"))?.[1];
}

// 無標籤多行表單的細節行（日期/時間/人數/行李/車型/問價），不是地點。
function isFormDetailLine(line) {
  const text = String(line || "").trim();
  if (!text) return true;
  if (/^(?:🔴\s*➡️\s*)?(?:時間|出發時間|搭車時間|人數|行李|特殊需求|特殊要求|備註)(?:（[^）]*）|\([^)]*\))?\s*[：:]/u.test(text)) return true;
  // 純相對日期行（明天／下週一）
  if (/^(?:今天|明天|後天|大後天|明早|今晚|(?:上週|下週|這週|本週|週|星期|禮拜)[一二三四五六日天])$/u.test(text)) return true;
  // 日期（可帶時間）或純時間行
  if (/^(?:\d{4}[/-])?\d{1,2}[/-]\d{1,2}(?:\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:\d{1,2}(?::\d{2}|點(?:半|\d{1,2}分?)?))?)?$/u.test(text)) return true;
  if (/^(?:\d{4}年)?\d{1,2}月\d{1,2}日?(?:\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:\d{1,2}(?::\d{2}|點(?:半|\d{1,2}分?)?))?)?$/u.test(text)) return true;
  if (/^(?:今天|明天|後天|大後天|明早|今晚)?\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:\d{1,2}(?::\d{2}|點(?:半|\d{1,2}分?)?)|[一二兩三四五六七八九十]{1,3}點(?:半|[一二兩三四五六七八九十]{1,3}分?)?)$/u.test(text)) return true;
  // 人數行（2大2小／6人／總共六位）
  if (/^(?:總共|共|一共)?\s*(?:[一二兩三四五六七八九十\d]+大[一二兩三四五六七八九十\d]+小|[一二兩三四五六七八九十\d]+\s*(?:個人|人|位))$/u.test(text)) return true;
  // 行李行（4件行李箱／28吋行李箱／行李4件）
  if (/^(?:[一二兩三四五六七八九十\d]+\s*(?:件|個)\s*)?(?:\d+\s*(?:吋|寸)\s*)?(?:行李箱|行李|登機箱)(?:\s*[（(]\d+\s*(?:吋|寸)[）)])?$/u.test(text)) return true;
  if (/^行李\s*[一二兩三四五六七八九十\d]+\s*件$/u.test(text)) return true;
  // 車型行
  if (/^(?:要|需要|指定)?\s*(?:七人座|7人座|七座|7座|休旅車|休旅|SUV|[一二兩三四五六七八九十\d]+\s*人座)$/iu.test(text)) return true;
  // 純問價行
  if (/^(?:費用|車資|價格|價錢|多少錢|多少)[?？]?$/u.test(text)) return true;
  return false;
}

function extractLabeledRideForm(value) {
  const text = String(value || "");
  const lines = text.split(/\r?\n/u).map(line => line.replace(/\\\s*$/u, "").trim());
  let pickup = lines
    .map(line => labeledLineValue(line, PICKUP_LABEL, "上"))
    .find(item => String(item || "").trim());
  let destination = lines
    .map(line => labeledLineValue(line, DESTINATION_LABEL, "下"))
    .find(item => String(item || "").trim());

  // 同一行寫完（「上車：X 下車：Y」）：行首標籤只抓到一邊時，再掃全文補另一邊。
  if (!pickup || !destination) {
    const inlinePickup = text.match(new RegExp(
      `${PICKUP_LABEL}(?:（[^）]*）|\\([^)]*\\))?${LABEL_SEPARATOR}([^\\n]+)`, "u"))?.[1];
    const inlineDestination = text.match(new RegExp(
      `${DESTINATION_LABEL}(?:（[^）]*）|\\([^)]*\\))?${LABEL_SEPARATOR}([^\\n]+)`, "u"))?.[1];
    pickup = pickup || inlinePickup;
    destination = destination || inlineDestination;
  }

  // 「下車林邊火車站」「下車是枋寮新海岸」：標籤後無分隔符也認（排除下車地點/下車了）。
  if (!destination) {
    destination = lines.map(line =>
      line.match(/^下車(?!地點|地址|點|了|通知)(?:是)?(.{2,})$/u)?.[1]).find(Boolean);
  }
  if (!pickup) {
    pickup = lines.map(line =>
      line.match(/^上車(?!地點|地址|點|了)(?:是)?(.{2,})$/u)?.[1]).find(Boolean);
  }

  // v5.11.64 每日檢討：補下車地點的兩種口語寫法舊版都當上車地點
  // 驗證、還計入上車驗證失敗次數——(a)「地址/地標＋下車」後綴；
  // (b)「下＋鄉鎮/地標」簡稱（下大寮、下東港鎮海宮）。只認單行、
  // 無路線分隔（A到B下車仍走路線解析）、非下車了/下車通知；
  // 「下」簡稱須接服務範圍鄉鎮簡稱/全名或明確地標，避免誤傷
  // 下雨/下午/下週等非地點詞（下營本身是鄉鎮名，整句下營不剝）。
  let destinationOnlySingleLine = false;
  if (!destination && !pickup && lines.filter(Boolean).length === 1) {
    const line = lines.find(Boolean) || "";
    if (!/(?:到|至|前往|→|➡|->)/u.test(line)) {
      const suffix = line.match(/^(.{2,}?)下車[。!！~～\s]*$/u)?.[1];
      if (suffix && !/通知$/u.test(suffix) &&
          !/^(?:客人|我|我們|你|他|她|大家|乘客)$/u.test(suffix.trim())) {
        destination = suffix;
        destinationOnlySingleLine = true;
      } else {
        const shorthand = line.match(/^下(.{2,20})[。!！~～\s]*$/u)?.[1]?.trim();
        if (shorthand &&
            !/^(?:雨|午|週|星期|禮拜|次|來|去|車|單|訂單)/u.test(shorthand) &&
            // 「下厝街91號」是路名本身開頭的地址，不是下車簡稱。
            !/(?:路|街|大道|巷|弄|號)/u.test(shorthand) &&
            (SERVICE_DISTRICTS.some(item =>
              shorthand === item.short || shorthand === item.district) ||
             isLikelyLocation(shorthand))) {
          destination = shorthand;
          destinationOnlySingleLine = true;
        }
      }
    }
  }

  const stopPickup = new RegExp(
    `(?:${DESTINATION_LABEL}|時間|出發時間|搭車時間|人數|行李|特殊需求|特殊要求|備註)(?:（[^）]*）|\\([^)]*\\))?${LABEL_SEPARATOR}`, "u");
  const stopDestination = new RegExp(
    `(?:${PICKUP_LABEL}|時間|出發時間|搭車時間|人數|行李|特殊需求|特殊要求|備註)(?:（[^）]*）|\\([^)]*\\))?${LABEL_SEPARATOR}`, "u");
  pickup = cleanFormPlace(pickup, stopPickup);
  destination = cleanFormPlace(destination, stopDestination);
  // v5.11.79 訓練模擬：標籤反序同行（下車左營高鐵上車東港）舊版把
  // 整串當下車點。一邊黏著另一邊標籤時拆開補齊。
  if (!pickup && destination) {
    const split = String(destination).match(/^(.+?)上車(?:地點|點)?[：:\s]*(.+)$/u);
    if (split) { destination = cleanPlace(split[1]); pickup = cleanPlace(split[2]); }
  }
  if (!destination && pickup) {
    const split = String(pickup).match(/^(.+?)下車(?:地點|點)?[：:\s]*(.+)$/u);
    if (split) { pickup = cleanPlace(split[1]); destination = cleanPlace(split[2]); }
  }

  const nonEmptyLines = lines.filter(Boolean);
  // 無標籤多行表單（v5.8.4）：日期/時間/人數/行李/車型各一行、上下車
  // 地點各一行（例：12/23／小港機場國際線出境／東港碼頭／2大2小／
  // 4件行李箱／8點半）。扣掉表單細節行後恰剩兩個地點行時，依序視為
  // 上車→下車；其餘行必須全是細節行，敘事多行訊息不誤判成路線。
  if (!pickup && !destination && nonEmptyLines.length >= 2) {
    const locationLines = nonEmptyLines.filter(line => !isFormDetailLine(line));
    if (locationLines.length === 2 && locationLines.every(isLikelyLocation)) {
      return { pickup: cleanPlace(locationLines[0]), destination: cleanPlace(locationLines[1]) };
    }
  }

  // 一邊有標籤、另一邊是未標籤的地址/地點行（例：「928屏東縣…36號\n下車 魚鮮生」）：
  // 未標籤行補上缺的那一邊，不再整則解析失敗。
  // v5.11.64：單行只有一邊標籤時，同一行不可再補成另一邊
  // （舊版「下車林邊火車站」變上車＝下車同地點）。
  if (Boolean(pickup) !== Boolean(destination) && !destinationOnlySingleLine &&
      nonEmptyLines.length >= 2) {
    const unlabeled = nonEmptyLines.filter(line =>
      !labeledLineValue(line, PICKUP_LABEL, "上") &&
      !labeledLineValue(line, DESTINATION_LABEL, "下") &&
      !/^(?:🔴\s*➡️\s*)?(?:時間|出發時間|搭車時間|人數|行李|特殊需求|特殊要求|備註)(?:（[^）]*）|\([^)]*\))?\s*[：:]/u.test(line));
    const candidate = unlabeled.find(line => isLikelyLocation(line));
    if (candidate) {
      if (!pickup) pickup = cleanPlace(candidate);
      else destination = cleanPlace(candidate);
    }
  }

  return { pickup, destination };
}

function extractRideFormDetails(value) {
  return String(value || "")
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => /^(?:🔴\s*➡️\s*)?(?:時間|出發時間|搭車時間|人數|行李|特殊需求|特殊要求|備註)(?:（[^）]*）|\([^)]*\))?\s*[：:]\s*\S/u.test(line))
    .join("\n");
}

function cleanFormPlace(value, stopPattern) {
  return cleanPlace(String(value || "").split(stopPattern)[0]);
}

function extractPassengerCount(text) {
  const source = String(text || "").replace(/(?:七人座|7人座|七座|7座)/gu, " ");
  let match = source.match(/(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*大\s*(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*小/u);
  if (match) {
    const big = toCount(match[1]); const small = toCount(match[2]);
    return big === null || small === null ? null : big + small;
  }
  // v5.11.79 訓練模擬：「大人兩個小孩一個」舊版人數解析不到、
  // 整句被當上車地點。大人N個小孩M個合計。
  match = source.match(/大人\s*([零〇一二兩三四五六七八九十\d]{1,3})\s*(?:個|位)?\s*小孩\s*([零〇一二兩三四五六七八九十\d]{1,3})\s*(?:個|位)?/u);
  if (match) {
    const big = toCount(match[1]); const small = toCount(match[2]);
    return big === null || small === null ? null : big + small;
  }
  match = source.match(/(?:人數|乘客)[：:\s]*([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)?/u);
  if (match) return toCount(match[1]);
  match = source.match(/(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)(?:乘客)?/u);
  return match ? toCount(match[1]) : null;
}

function removePassengerText(text) {
  return String(text || "")
    .replace(/大人\s*[零〇一二兩三四五六七八九十\d]{1,3}\s*(?:個|位)?\s*小孩\s*[零〇一二兩三四五六七八九十\d]{1,3}\s*(?:個|位)?/gu, " ")
    .replace(/(?:我們有|總共有|總共|一共)(?=[零〇一二兩三四五六七八九十\d])/gu, " ")
    .replace(/行李很多/gu, " ")
    .replace(/(?<![零〇一二兩三四五六七八九十\d])[零〇一二兩三四五六七八九十\d]{1,4}(?![零〇一二兩三四五六七八九十\d])\s*大\s*(?<![零〇一二兩三四五六七八九十\d])[零〇一二兩三四五六七八九十\d]{1,4}(?![零〇一二兩三四五六七八九十\d])\s*小/gu, " ")
    .replace(/(?:人數|乘客)[：:\s]*[零〇一二兩三四五六七八九十\d]{1,4}(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)?/gu, " ")
    .replace(/(?<![零〇一二兩三四五六七八九十\d])[零〇一二兩三四五六七八九十\d]{1,4}(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)(?:大人|成人|乘客)?/gu, " ");
}

function toCount(value) {
  const count = /^\d+$/.test(String(value)) ? Number(value) : chineseNumber(value);
  return Number.isInteger(count) && count > 0 && count <= 99 ? count : null;
}

function rideTimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// 單一完整地址（縣市/鄉鎮＋路街＋門牌，含郵遞區號/里鄰）視為上車地點。
// 地址前後綴「上車」剝除；含下車標籤或路線分隔時不是單一地址。
export function extractSingleAddressPickup(value) {
  const lines = normalizeSimplifiedText(String(value || "")).split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
    .filter(line => !/^(?:上車地點|上車地址|上車)[：:]?$/u.test(line));
  if (!lines.length || lines.length > 2) return null;
  // v5.11.41 每日檢討：客人傳「完整地址\n店名」（或店名在前）時，
  // 舊版把兩行黏成一串驗證失敗還轉真人。恰一行是完整地址、另一行
  // 是短店名/地標（無下車/路線字眼）時，只取地址行驗證。
  if (lines.length === 2) {
    const [a, b] = lines;
    const aAddr = extractSingleAddressPickup(a);
    const bAddr = extractSingleAddressPickup(b);
    const shortNote = line => line.length <= 20 &&
      !/(?:下車|目的地|終點|到|至|前往|→|➡)/u.test(line);
    if (aAddr && !bAddr && shortNote(b)) return aAddr;
    if (bAddr && !aAddr && shortNote(a)) return bAddr;
  }
  let text = lines.join("").trim()
    .replace(/^(?:上車地點|上車地址|上車|起點)\s*[：:,，]?\s*/u, "")
    .replace(/[，,、\s]*(?:上車地點|上車地址|上車)$/u, "")
    .trim();
  if (/(?:下車|目的地|終點|到|至|前往|→|➡)/u.test(text)) return null;
  text = normalizeAddressInput(text);
  const complete = /^(?:台灣|臺灣)?(?:[\p{Script=Han}]{2,3}[縣市])?[\p{Script=Han}]{1,4}[區鄉鎮市](?:[\p{Script=Han}]{1,6}[村里])?(?:[\p{Script=Han}]{1,8}(?:路|街|大道))(?:[一二三四五六七八九十\d]+段)?(?:\d+巷)?(?:\d+弄)?\d+(?:[-之]\d+)?號?(?:\d{1,3}(?:樓|F|f)(?:之\d+)?|\d{1,4}室)?$/u;
  return complete.test(text) ? text : null;
}


// 只表達叫車意圖、尚未提供任何地點：規則層直接回表單範本，
// 不要交給 AI 自由發揮（AI 無法建單，更不可宣稱已安排尋車）。
export function isRideRequestOnlyText(value) {
  const text = normalizeSimplifiedText(String(value || "")).trim()
    .replace(/[\s\p{Extended_Pictographic}\uFE0F]+$/u, "")
    // v5.11.80 萬則隨機測試：「叫計程車，謝謝/來載我 麻煩了」尾綴客套
    // 帶逗號/空白舊版不命中叫車意圖。先剝尾綴再判定。
    .replace(/[，,、\s]+(?:麻煩了|謝謝(?:你|您)?|感謝|拜託了?)[。!！~～\s]*$/u, "");
  return /^(?:哈嘍|哈囉|你好|您好|早安|午安|晚安)?[，,\s]*(?:請問|請|麻煩(?:你|您)?)?\s*(?:幫我|替我)?\s*(?:我想|我想要|想要|想|我要|要|需要|我需要|我想要)?\s*(?:叫車|預約叫車|訂車|約車|派車|用車)(?:喔|哦|啊|呀|啦|了|謝謝(?:你|您)?|麻煩了)?[。!！~～\s]*$/u.test(text) ||
    /^(?:請問)?(?:可以|能)叫車嗎[?？。!！~～\s]*$/u.test(text) ||
    // v5.11.78 每日訓練模擬：叫車意圖變體（我要搭車/幫我叫一台車/
    // 派一台車來/我想搭計程車/需要一台車/你好我需要叫車）舊版不觸發
    // 叫車 Flex，表單狀態甚至被當上車地點（「我要搭車」）報地點錯誤；
    // 2027-01-01 檢討亦觀察「你好我需要叫車」未觸發。整句錨定歸叫車
    // 意圖；「有空車嗎/現在有車嗎」可用性詢問維持交 AI（未定案）。
    /^(?:哈嘍|哈囉|你好|您好|早安|午安|晚安)?[，,\s]*(?:請問|請|麻煩(?:你|您)?)?\s*(?:幫我|替我)?\s*(?:我想|我想要|想要|想|我要|要|需要|我需要)?\s*(?:搭車|坐車|搭計程車|坐計程車|叫一台車|叫台車|派一台車來|派台車來|一台車)(?:喔|哦|啊|呀|啦|了|謝謝(?:你|您)?|麻煩了)?[。!！~～\s]*$/u.test(text) ||
    /^(?:請問)?(?:現在)?(?:叫得到車嗎|有車可以載嗎|可以載我嗎|能載我嗎)[?？。!！~～\s]*$/u.test(text) ||
    // v5.11.79 訓練模擬：叫一輛車/訂一台車/約一台車/來一台車/叫計程車/
    // 派車來/車來接我/來載我/接我一下/我需要車/現在可以叫車嗎/還能叫車嗎/
    // 我要預約/可以預約嗎/安安叫車/偶要叫車/好叫車/英文 taxi 舊版不觸發
    // 叫車 Flex，部分在表單狀態被當上車地點。整句錨定歸叫車意圖；
    // 帶地點句（我要去左營/東港到左營）不命中。
    /^(?:安安|哈嘍|哈囉|你好|您好|早安|午安|晚安|歹勢|不好意思|好|嗯|OK|ok|hello|hi)?[，,\s]*(?:請問|請|麻煩(?:你|您)?|拜託)?\s*(?:幫我|替我)?\s*(?:偶|我)?(?:想|想要|要|需要)?\s*(?:叫|訂|約|派)(?:一台|一輛|台|輛)?(?:計程車|車)(?:來|喔|哦|啊|呀|啦|了|謝謝(?:你|您)?|麻煩了|拜託)?[。!！~～\s]*$/iu.test(text) ||
    /^(?:請問)?(?:現在)?(?:還)?(?:可以|能)叫車嗎[?？。!！~～\s]*$/u.test(text) ||
    // 裸「預約/我要預約/可以預約嗎」走既有預約流程問時間（v5.4.9
    // 定案），不進叫車表單，故不在此列。
    /^(?:來一台車|來一輛車|車來接我|來載我|來接我|接我一下|載我一下|緊來載我)(?:喔|哦|啊|啦|謝謝)?[。!！~～\s]*$/u.test(text) ||
    /^(?:請問)?(?:可以|能)來(?:接|載)我嗎[?？。!！~～\s]*$/u.test(text) ||
    /^(?:我)?需要車(?:喔|哦|啊|啦|謝謝)?[。!！~～\s]*$/u.test(text) ||
    /^(?:taxi(?:\s*please)?|i\s*need\s*a\s*taxi)(?:喔|哦)?[.!！~～\s]*$/iu.test(text);
}

// 單一上車地點候選：表單狀態下客人只回一個地點（地標/地址/鄉鎮）時，
// 視為上車地點逐步補齊；一般狀態只接受明確地標/鄉鎮/地址，避免把
// 閒聊名詞誤當上車地點。explicit 供 server 判斷一般狀態是否攔截，
// 已知別名（裸鄉鎮、常用地標）由 locations.isKnownSinglePickupLocation 補判。
export function extractSinglePickupCandidate(value, options = {}) {
  const input = normalizeSimplifiedText(String(value || "")).trim();
  if (!input || input.length > 80 || isRideRequestOnlyText(input)) return null;
  // v5.11.3：抱怨短語（我已經提供完整的了）不是地點，表單進行中
  // 也不得當上車地點解析；由 server 轉真人處理。
  // v5.11.75：非地點短語一律不是上車候選（「上車了喔」舊版被剝
  // 「上車」標籤後剩「了喔」當地點）。
  if (classifyNonLocationPhrase(input)) return null;
  // v5.11.41：完整地址＋店名兩行，取地址行當上車地點（表單中亦同）。
  const addressLine = extractSingleAddressPickup(input);
  if (addressLine) {
    const parsedAddr = parseRideRequest(input);
    return { pickup: addressLine, explicit: true,
      passengers: parsedAddr.passengers, rideTime: parsedAddr.rideTime };
  }
  if (/[?？]/u.test(input) || /(?:下車|目的地|終點)/u.test(input)) return null;
  if (/^(?:到|去|前往)/u.test(input)) return null;
  if (/(?:人數|乘客|行李|特殊需求)\s*[：:]/u.test(input)) return null;

  const withoutPrice = input
    .replace(/[，,、\s]*(?:多少錢|多少元|幾多錢|幾錢|車資多少|費用多少|價格多少|要多少|收多少)[呢嗎啊]?[?？。!！~～\s]*$/u, "")
    .trim();
  const parsed = parseRideRequest(withoutPrice);
  if (parsed.destination) return null;
  let pickup = String(parsed.pickup || "").trim()
    .replace(/^(?:請問|麻煩(?:你|您)?|請)?\s*(?:幫我叫車|我想叫車|我要叫車|叫車|我現在在|我在|位置在|地址是|地址重新給你一次|上車地點|上車地址|上車|起點|我要從|我想從|從)\s*[：:,，]?\s*/u, "")
    .replace(/[，,、\s]*(?:上車地點|上車地址|上車)$/u, "")
    .trim();
  if (!pickup || pickup.length < 2 || pickup.length > 60) return null;
  if (/^(?:好|好的|收到|謝謝|感謝|嗯|喔|ok|OK|立即|現在|馬上|立刻|即時|一般車|不用|跳過|都可以|隨便)$/iu.test(pickup)) return null;
  // v5.11.76 每日訓練模擬：「今晚8點要車」時間抽走後剩「要車」被當
  // 上車地點候選。叫車動詞整句不是地點；地名含「要車」字串不受影響。
  if (/^(?:要車|訂車|約車|用車|派車)$/u.test(pickup)) return null;
  // v5.11.78 每日訓練模擬：表單狀態客人問「營業時間/幾點開始營業」
  // 或改單「改時間/延後半小時/人數改三個/換上車地點」、「這樣多少錢」
  // 剩「這樣」，舊版被當上車地點報錯誤。這些是 FAQ/改單主題不是
  // 地點，擋下候選交 FAQ/AI（改單是否轉真人仍待使用者定案，不在此
  // 改政策）；真地點不含這些詞組。
  if (/^(?:這樣|營業時間)$/u.test(pickup)) return null;
  // v5.11.79 訓練模擬：取消/反悔（不要了/不用了/先不用/不用來了/
  // 車不用了/不用派車了/朋友來載我了/我自己過去就好）、改單
  // （改明天/時間改一下/地點改一下/人數變多了）、FAQ 主題
  // （服務範圍/左營高鐵哪裡上車/機場哪裡等/需要嬰兒座椅/老人家
  // 行動不便/飛機晚到/大概多少錢）、時間-only（八點/明天早上/下週）、
  // emoji-only、英文 taxi 舊版在表單狀態被當上車地點。整句/主題
  // 錨定擋下候選，交取消/FAQ/AI/真人流程（改單轉真人仍待定案）。
  if (!/[\p{Script=Han}A-Za-z0-9]/u.test(pickup)) return null;
  if (/^(?:先)?(?:不用|不要)(?:了|啦|喔|哦)?$|^(?:不用來了|車不用了|不用派車了|不用車了|不要車了)$/u.test(pickup)) return null;
  if (/^(?:朋友來載我了|我自己過去就好|自己過去就好|我自己去就好)$/u.test(pickup)) return null;
  if (/^改(?:明天|後天|時間|地點|成|一下)|(?:改一下|變多了|變少了)$/u.test(pickup)) return null;
  if (/^(?:服務範圍|大概|這樣|很多|我們有|總共)$/u.test(pickup)) return null;
  if (/(?:哪裡上車|哪邊上車|哪裡等|哪邊等|嬰兒座椅|行動不便|航班|飛機|接機|送機|統編)/u.test(pickup) || /(?:哪裡|哪邊)$/u.test(pickup)) return null;
  if (/^(?:今天|明天|後天|大後天)?(?:早上|上午|中午|下午|傍晚|晚上|凌晨|半夜)?$|^(?:下週|這週|本週|上週)$/u.test(pickup)) return null;
  if (/^(?:\d{1,2}|[零〇一二兩三四五六七八九十]{1,3})點(?:半|整|鐘)?(?:左右|前|後)?$/u.test(pickup)) return null;
  if (/^(?:taxi|airport)(?:\s*please)?$/iu.test(pickup)) return null;
  // v5.11.79：去向句（我要去左營/回東港）是下車候選不是上車候選；
  // 改單（改東港碼頭）、找真人（聯絡客服）也不是上車地點。
  if (extractDestinationOnlyText(input)) return null;
  if (/^改/u.test(pickup) || /(?:客服|真人|人工)/u.test(pickup)) return null;
  if (/^(?:回家|回我家|我家|公司|學校)$/u.test(pickup)) return null;
  if (/(?:叫車|有車|多少|幾錢|車資|費用|價格|價錢|收費|怎麼|如何|可以|請問|嗎|呢|謝謝|預約|取消|付款|支付|行李|寵物|輪椅|兒童座椅|特殊需求|營業|改時間|延後|提早|人數改|換上車|換下車|打電話|回電)/u.test(pickup)) return null;
  if (/[。；;]/u.test(pickup)) return null;

  const explicit = Boolean(extractSingleAddressPickup(pickup)) ||
    /(?:火車站|車站|高鐵站|機場|碼頭|港口|漁港|醫院|診所|學校|大學|高中|國中|國小|宮|廟|寺|教堂|市場|夜市|飯店|旅館|民宿|公園|圖書館|體育館|文化中心|活動中心|服務中心|轉運站|便利商店|門市|全家|萊爾富|KTV|ktv)$/iu.test(pickup) ||
    /^[\p{Script=Han}]{2,4}(?:區|鄉|鎮|市)$/u.test(pickup);
  if (!options.formPending && !explicit) {
    return { pickup, explicit: false, passengers: parsed.passengers, rideTime: parsed.rideTime };
  }
  return { pickup, explicit, passengers: parsed.passengers, rideTime: parsed.rideTime };
}


// 付款完成/收款確認訊息：含「至/到」也絕不是路線（例：已轉帳至街口帳戶）。
// 只問付款方式（可以轉帳嗎/收街口嗎）不算付款通知，仍走 FAQ。
// 短確認詞單獨出現（好/謝謝/收到/OK…）：多半是回真人客服的話，
// 機器人不插話（待確認 1/2 等明確叫車上下文由呼叫端例外處理）。
export function isShortAckText(value) {
  // v5.11.79：👍/🙏 單獨傳送是確認/致謝（下方句尾 emoji 剝除會剝空）。
  if (/^[👍🙏]+$/u.test(String(value || "").trim())) return true;
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim()
    // v5.11.77 每日檢討：句尾 emoji（謝謝😊）也要剝除，否則複合
    // 致謝漏網被當下車地點驗證失敗還轉真人。
    .replace(/[。!！~～、,，\s\p{Extended_Pictographic}\uFE0F]+$/u, "");
  // v5.11.74 真實案例（2026-12-31 03:43）：客人回「好的 謝謝」
  // 是跟真人講的話，舊版只認單一短確認詞，複合致謝漏網被當
  // 上車地點回錯誤訊息插話。確認詞＋致謝（或反序）整句錨定歸 ack。
  return /^(?:好|好的|好喔|好哦|嗯|嗯嗯|喔|哦|謝謝|謝謝你|謝謝妳|謝謝您|感謝|感恩|收到|了解|了解了|瞭解了|知道了|沒問題|可以|OK|ok|Ok|👍)$/u.test(text) ||
    // v5.11.78 每日訓練模擬：謝謝您辛苦了/好的沒問題/OK謝謝是複合
    // 致謝，舊版表單狀態被當地點候選。整句錨定歸 ack。
    /^(?:謝謝|感謝)(?:你|妳|您)?辛苦了$/u.test(text) ||
    /^(?:好|好的|好喔|好哦)[，,、!！\s]*沒問題$/u.test(text) ||
    /^(?:OK|ok|Ok)[，,、!！\s]*(?:謝謝|感謝)(?:你|妳|您)?$/u.test(text) ||
    // v5.11.76 每日訓練模擬：辛苦了/麻煩你了是致謝，舊版漏網被當
    // 上車地點候選。整句錨定歸 ack 靜默，真地點（辛苦路）不誤殺。
    /^(?:辛苦了|辛苦你了|辛苦您了|麻煩你了|麻煩您了|麻煩了|拜託了)$/u.test(text) ||
    /^(?:好|好的|好喔|好哦|收到|了解|知道了|沒問題|可以)[，,、!！\s]*(?:謝謝|感謝)(?:你|妳|您)?$/u.test(text) ||
    /^(?:謝謝|感謝)(?:你|妳|您)?[，,、!！\s]*(?:好|好的|收到|了解|知道了|沒問題)$/u.test(text) ||
    // v5.11.77 每日檢討：「沒事 好 謝謝😊」在等下車點狀態被當
    // 下車地點驗證失敗並轉真人。沒事/沒關係＋好/謝謝等複合致謝
    // 整句錨定歸 ack；「沒事」開頭帶真地點/真路線的句子不整句
    // 吞掉（錨定到句尾，後面接任何地點字都不命中）。
    /^(?:沒事|沒關係|不要緊)[，,、!！\s]*(?:好|好的|好喔|好哦)?[，,、!！\s]*(?:謝謝|感謝)(?:你|妳|您)?$/u.test(text) ||
    /^(?:沒事|沒關係|不要緊)[，,、!！\s]*(?:好|好的|好喔|好哦|收到|了解|知道了|沒問題)$/u.test(text) ||
    // v5.11.79 訓練模擬：太感謝了/非常感謝/謝啦/多謝/3Q/thank you/
    // 嗯好/好的收到/確認/確定/就這樣/沒錯/對的/是的/👍 舊版漏網，
    // 表單狀態被當上車地點。整句錨定歸 ack 靜默。
    /^(?:太|非常|真|好)?(?:謝謝|感謝|感恩)(?:你|妳|您)?(?:了|啦|喔|哦|幫忙)?$/u.test(text) ||
    /^(?:謝啦|多謝|3Q|thank\s*you|thanks|👍|🙏)$/iu.test(text) ||
    /^(?:嗯|嗯嗯)[，,、!！\s]*(?:好|好的|謝謝|收到|了解)?$/u.test(text) ||
    /^(?:好的|好)[，,、!！\s]*(?:收到|了解|知道了)$/u.test(text) ||
    /^(?:收到|了解)[，,、!！\s]*(?:了解|收到|謝謝)$/u.test(text) ||
    /^(?:確認|確定|就這樣|照這樣|沒錯|對的|是的|好了解)$/u.test(text);
}

// v5.11.74 真實案例：客人分次給預約時間與上車地址後補「到南洲
// 火車站」，舊版「到X」不算下車地點（extractSinglePickupCandidate
// 直接拒、表單解析也沒下車），掉進試算引導重問上下車地點插話。
// 整句「到/去/前往＋地點」擷取下車候選；到時候/到期/到家了等
// 非地點與含問句/價格者不認，路線句（東港到左營）不以到開頭不誤傷。
export function extractDestinationOnlyText(value) {
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim()
    .replace(/[。!！~～\s]+$/u, "");
  if (!text || text.length > 40 || /[?？嗎呢]/u.test(text)) return null;
  if (/^(?:到時候|到期|到家|到了|到站了)/u.test(text)) return null;
  // v5.11.79 訓練模擬：我要去左營高鐵/想去機場/送我去左營/載我去左營/
  // 回東港舊版整句被當上車地點。整句錨定的去向句擷取下車候選；
  // 回家/去我家等佔位地點不認（下方 placeholder 防呆）。
  const match = text.match(
    /^(?:(?:我要|我想|想要|想|要)?(?:到|去|前往|回)|(?:送我|載我|帶我)(?:去|到))\s*[：:,，]?\s*(.+)$/u);
  if (!match) return null;
  const destination = match[1].trim()
    .replace(/[，,、\s]*(?:多少錢|多少元|幾多錢|幾錢|謝謝(?:你|您)?)$/u, "")
    .trim();
  if (!destination || destination.length < 2 || destination.length > 30) return null;
  if (/(?:叫車|預約|取消|付款|支付|多少|幾錢|車資|費用|價格)/u.test(destination)) return null;
  if (classifyNonLocationPhrase(destination)) return null;
  if (isPlaceholderPlace(destination) || /^(?:家|公司|學校)$/u.test(destination)) return null;
  return destination;
}

// 裸日期/時間（12/21 12:00、明天4:30）：無預約/叫車字眼，
// 在已轉真人或已有對話上下文時多半是講給真人聽，不觸發預約引導。
export function isBareReservationTimeText(value) {
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim();
  if (!text || text.length > 30) return false;
  if (/預約|叫車|幫我|我要|我想|需要|到|去|上車|下車/u.test(text)) return false;
  return /^(?:\d{1,2}[\/\-]\d{1,2}\s*)?(?:\d{1,2}[:：]\d{2})?\s*$|^(?:今天|明天|後天|大後天)?\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上|夜裡)?\s*\d{1,2}(?:[:：]\d{2}|點(?:半|\d{1,2}分?)?)\s*$/u.test(text) &&
    /\d/u.test(text);
}

export function isPaymentNoticeText(value) {
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim();
  if (!text) return false;
  if (/(?:後五碼|末五碼|帳號後|帳戶後)/u.test(text)) return true;
  if (/(?:已|已經|剛剛?|完成)(?:轉帳|匯款|付款|付清|付好|付了|支付|付)/u.test(text)) return true;
  if (/(?:轉帳|匯款|付款|付錢|支付|付)(?:完成|好了|成功|了|囉|喔)/u.test(text)) return true;
  if (/(?:街口|line\s*pay)\s*(?:付|支付)(?:好了|完成|了|囉)/iu.test(text)) return true;
  // v5.11.80 萬則隨機測試：現金給司機了/我轉過去了漏網。
  if (/(?:現金|錢).{0,4}給(?:司機|他|她)?了/u.test(text)) return true;
  if (/^(?:我)?(?:已經)?轉過去了?(?:喔|哦)?$/u.test(text)) return true;
  if (/(?:轉帳|匯款|款項|錢)(?:已|已經)?(?:轉|匯|付)(?:過去|過去了|好了|完成|出去了?)/u.test(text)) return true;
  if (/(?:街口|line\s*pay|銀行|郵局)?\s*(?:帳戶|帳號).{0,12}(?:收到|入帳|確認)/iu.test(text)) return true;
  // 「請確認收到（預約）」不是付款通知；須帶收款/入帳/轉帳等金錢語境。
  if (/(?:請|麻煩).{0,8}(?:確認|查看|看看|查).{0,8}(?:收款|入帳|轉帳|匯款|收到.{0,4}(?:錢|款))/u.test(text)) return true;
  if (/(?:有沒有|是否|確認|有).{0,6}(?:收到|入帳)/u.test(text) &&
      /(?:轉帳|匯款|付款|街口|line\s*pay|帳戶|帳號|\$\s*\d|\d+\s*元)/iu.test(text)) return true;
  return false;
}

// 明確叫車訊號判定：沒有表單/問價/叫車意圖/可信地點的句子（閒聊、
// 付款、致謝等）不得進地點驗證，更不得回「無法確認上車地點」。
// options: { formPending, fareIntent, labeledForm, knownPickup }
export function hasExplicitRideSignal(value, parsed, options = {}) {
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim();
  if (!text) return false;
  if (isPaymentNoticeText(text)) return false;
  // v5.11.3：抱怨短語即使在表單進行中也不是叫車地點訊號。
  if (["complaint", "confusion", "relay"].includes(
    classifyNonLocationPhrase(text)?.kind)) return false;
  if (options.formPending || options.fareIntent || options.labeledForm) return true;
  if (hasRideIntent(text)) return true;
  if (/(?:上車地點|下車地點|上車地址|下車地址|起點|終點|目的地)\s*[：:]/u.test(text)) return true;
  if (/(?:試算車資|多少錢|多少元|幾多錢|車資|費用|價格|價錢|收費)/u.test(text) &&
      (parsed?.pickup || parsed?.destination)) return true;
  const pickup = String(parsed?.pickup || "").trim();
  const destination = String(parsed?.destination || "").trim();
  // v5.11.76 每日訓練模擬：「服務範圍到哪」「營業到幾點」被拆成
  // 路線進地點驗證回錯誤，FAQ 攔截因 destination 非空被跳過。
  // 下車點是疑問詞、或上車點是服務範圍/營業等一般問題主題時，
  // 不是路線訊號，交 FAQ/AI 回答；真路線（東港到左營高鐵）不受影響。
  if (destination && /^(?:哪|哪裡|哪邊|幾點|什麼時候|何時|多久)$/u.test(destination)) return false;
  if (/^(?:服務範圍|營業時間|營業)$/u.test(pickup)) return false;
  if (pickup && destination) {
    if (isLikelyLocation(pickup) || isLikelyLocation(destination) ||
        extractSingleAddressPickup(pickup) || extractSingleAddressPickup(destination)) return true;
    // 短路線句（葉巡府到魚鮮生）保留；長句/含敘事動詞的是閒聊不是路線。
    const compact = text.replace(/\s+/gu, "");
    if (compact.length <= 30 && pickup.length <= 15 && destination.length <= 15 &&
        !/[，。；;！!？?]/u.test(text) &&
        !/(?:已經|剛剛|請|看看|收到|謝謝|不好意思|哈哈|沒事|轉帳|匯款|帳戶|帳號|付款)/u.test(text)) return true;
    return false;
  }
  if (pickup) {
    if (pickup.length > 20 ||
        /(?:昨天|今天|明天|已經|剛剛|玩|開心|謝謝|不好意思|哈哈|沒事|請|看看|收到)/u.test(pickup)) {
      return Boolean(extractSingleAddressPickup(pickup));
    }
    return Boolean(options.knownPickup || isLikelyLocation(pickup) ||
      extractSingleAddressPickup(pickup));
  }
  return false;
}

// 非地點短語（v5.7.8）：表單進行中客人回「上車通知/有嗎/好的/稍等」
// 多半在跟真人客服對話，絕不可解析為上下車地點或報「無法確認地點」。
// 回傳 {kind: ack|progress|notice|dispatch|complaint|confusion} 或 null（可能是地點）。
export function classifyNonLocationPhrase(value) {
  if (/^[👍🙏]+$/u.test(String(value || "").trim())) return { kind: "ack" };
  const text = normalizeSimplifiedText(String(value || "")).normalize("NFKC").trim()
    // v5.11.50 每日檢討：句尾 emoji（有嗎有嗎🥹）也要剝除，否則短語漏網。
    .replace(/[。!！?？~～、,，\s\p{Extended_Pictographic}\uFE0F]+$/u, "");
  // v5.11.3 抱怨短語：客人已給完整地址卻被反覆要求重傳時的回應
  // （我已經提供完整的了／上面有寫／不是寫了嗎）。整句錨定、不含
  // 路名門牌，絕不可當上下車地點；server 收到即轉真人，不再迴圈。
  if (text.length <= 30 && (
    /^(?:我)?(?:已經|已|都)?(?:提供|給|寫|填|傳)(?:了|過|好)?(?:完整|詳細)?(?:的)?(?:地址|地點|資料)?(?:了|啦|啊|喔|欸)?$/u.test(text) ||
    /^(?:我)?(?:已經|已)?(?:提供|給|寫|填)(?:完整|詳細)(?:的)?(?:地址|地點|資料)?(?:了|啦|啊|喔)?$/u.test(text) ||
    /^完整的(?:地址|地點)?(?:了|啦|啊|喔)?$/u.test(text) ||
    /^(?:上面|前面|剛剛|剛才)(?:都|已經|已)?(?:有)?(?:寫|給|提供|填)(?:了|的|啦|啊|喔)?$/u.test(text) ||
    /^不是(?:已經|已)?(?:寫|給|提供|填)(?:了|好)?(?:嗎|了嗎|的嗎)?$/u.test(text) ||
    /^(?:還要|還需要)(?:我)?(?:再)?(?:提供|給|寫|填|傳)(?:什麼|甚麼|幾次)?$/u.test(text) ||
    /^一直(?:叫我|要我|讓我)(?:再)?(?:提供|重傳|填|寫)(?:地址|地點|資料)?$/u.test(text) ||
    /^為什麼(?:不行|不能|無法確認|一直不行|還是無法確認)$/u.test(text) ||
    // v5.11.41 每日檢討：「叫車系統無法處理喔」被當上車地點報錯。
    // 系統/網頁/連結故障抱怨整句錨定，歸 complaint 轉真人，不當地點。
    /^(?:叫車)?(?:系統|網頁|頁面|連結|表單|按鈕)(?:無法處理|無法|不能用|沒辦法|有問題|壞了|打不開|進不去|點不了|沒反應|怪怪的)(?:喔|哦|啊|啦|欸|了)?$/u.test(text) ||
    /^(?:無法|不能|沒辦法)(?:叫車|下單|填寫|送出|操作)(?:喔|哦|啊|啦|欸|了)?$/u.test(text) ||
    // v5.11.79 訓練模擬：催促（快一點/趕時間/很急/我要遲到了）與
    // 司機抱怨（開太快/車子很髒/司機抽菸/被放鴿子/司機沒來）、
    // 已讀不回舊版漏網，表單狀態被當地點、「我要遲到了」甚至被拆
    // 成路線。整句錨定歸 complaint 轉真人，不靜默吞掉。
    /^(?:拜託)?快一點(?:喔|哦|啊|啦)?$|^(?:趕時間|很急|超急|我要遲到了|快遲到了|飛機要起飛了)$/u.test(text) ||
    /^(?:已讀不回|都不回訊息|沒人回訊息|怎麼都不回)$/u.test(text) ||
    /^司機(?:開太快|開太慢|抽菸|抽煙|講電話|沒來|取消了|態度很差|繞路)$/u.test(text) ||
    /^(?:車子很髒|車很髒|被放鴿子|放我鴿子)$/u.test(text)
  )) {
    return { kind: "complaint" };
  }
  // v5.11.74 真實案例（2026-12-31 03:39–03:44 OTZ 客人）：預約叫車
  // 後客人問「你好這是什麼意思」，舊版把「這是什麼意思」當上車地點
  // 回錯誤訊息；之後每則補充（時間/地址/下車點/好的謝謝）機器人都
  // 回引導或地點錯誤，直到「這樣就可以了嗎」才由 AI 轉真人，使用者
  // 回報「機器人一直插話」。困惑/確認問句整句錨定歸 confusion，
  // server 立即轉真人並靜音（滑動 5 分鐘），不再逐則插話。
  if (/^(?:你好|您好|哈囉|哈嘍)?[，,、\s]*(?:這是什麼意思|什麼意思|看不懂|我看不懂|不懂|搞不懂|這樣就可以了嗎|這樣可以嗎|這樣行嗎|這樣就好了嗎|這樣對嗎|可以了嗎|就這樣嗎)$/u.test(text)) {
    return { kind: "confusion" };
  }
  // v5.11.76 每日訓練模擬：同類困惑/確認問句變體（我不懂/有收到嗎/
  // 有看到嗎/訂好了嗎）舊版漏網，「有看到嗎」甚至被拆成路線進地點
  // 驗證。整句錨定歸 confusion 轉真人，不當地點、不逐則插話。
  if (/^(?:我不懂|不懂啦|不懂欸|所以呢|有收到嗎|有看到嗎|這樣有成功嗎|成功了嗎|訂好了嗎|有訂到嗎|有成功嗎)$/u.test(text)) {
    return { kind: "confusion" };
  }
  // v5.11.78 每日訓練模擬：蛤/你說什麼/點不進去/沒收到訊息舊版
  // 漏網，表單狀態被當地點候選、「沒收到訊息」甚至被拆成路線
  // （沒收→訊息）。整句錨定歸 confusion 轉真人；「怎麼用/按哪裡」
  // 可能只是詢問操作，維持交 AI/FAQ 不在此轉真人。
  if (/^(?:蛤|啥|你說什麼|說什麼|點不進去|按不進去|進不去|沒收到訊息|沒收到回覆|沒收到通知)$/u.test(text)) {
    return { kind: "confusion" };
  }
  // v5.11.79 訓練模擬：表單送不出去/填不進去/沒看到/看不到/打不開/
  // 不會填/我不會用等操作失敗舊版漏網被當地點。整句錨定歸 confusion
  // 轉真人；「怎麼用/怎麼填」維持交 AI/FAQ（既有定案）。
  if (/^(?:表單|連結|網頁|頁面)?(?:送不出去|填不進去|填不了|打不開|點不了|按不了)$/u.test(text) ||
      /^(?:沒看到|看不到|沒看見|看不見|不會填|我不會用|不會用|不會操作|我不會操作|要填什麼|填什麼)$/u.test(text)) {
    return { kind: "confusion" };
  }
  // v5.11.75 每日檢討：客人「麻煩幫我跟司機說等一下喔」是請真人
  // 轉達給已派司機，舊版掉進 AI，AI 宣稱「我已轉達給真人客服」
  // （實際沒轉達）。整句錨定的轉達請求歸 relay，server 直接轉
  // 真人並靜音，不由 AI 代答；一般叫車備註（請司機到門口等）
  // 不在此列，避免打斷訂單流程。
  if (text.length <= 40 &&
      /^(?:麻煩|請)?(?:幫我|幫忙)?(?:跟|向)司機(?:說|講|轉告|告知)/u.test(text) ||
      text.length <= 40 &&
      /^(?:麻煩|請)?(?:幫我|幫忙)?(?:轉告|告知)司機/u.test(text)) {
    return { kind: "relay" };
  }
  // 人數/行李/車型資訊（v5.8.2）：客人回「總共四大兩小」「總共六件行李箱」
  // 多半在回答真人客服提問。長度放寬至 24，kind=ride-info；
  // 是否靜默由 server 依表單狀態判定（機器人表單詢問中照常處理）。
  if (/^(?:明天|後天|今天)?(?:可以|能)?(?:更改|改)?[，,、\s]*(?:總共|共|一共)?\s*(?:[一二兩三四五六七八九十\d]+大[一二兩三四五六七八九十\d]+小|[一二兩三四五六七八九十\d]+\s*(?:個人|人|位|件行李箱|件行李|個行李箱|個行李|行李箱|行李)|行李\s*[一二兩三四五六七八九十\d]+\s*件|七人座|休旅車)$/u.test(text) && text.length <= 24) {
    return { kind: "ride-info" };
  }
  // v5.11.81 真實案例（2027-01-01 20:24-20:34 OTZ 機場接機）：
  // 客人回答真人「國內」「3號」（國內線/3號出口），舊版「國內」
  // 掉進 AI 轉真人、「3號」在靜音到期後被當上車地點查地圖列候選
  // 插話。航廈/出口/樓層/號碼門短回覆整句錨定歸 progress 單則
  // 靜默，絕不進地址候選流程；完整地址（含路名門牌）不誤殺。
  if (/^(?:國內|國際)(?:線|航廈|航站)?$/u.test(text) ||
      /^(?:第)?[一二三四五六七八九十\d]{1,3}號(?:出口|門|櫃檯|櫃台)?$/u.test(text) ||
      /^出口[一二三四五六七八九十\d]{1,3}號?$/u.test(text) ||
      /^[一二三四五六七八九十\d]{1,2}樓$/u.test(text) ||
      /^(?:航廈)?[A-Za-z]?\d{1,2}號門$/u.test(text)) {
    return { kind: "progress" };
  }
  if (!text || text.length > 16) return null;
  if (isShortAckText(text)) return { kind: "ack" };
  // v5.11.64 每日檢討：客人問價被擋後回「謝謝！我再思考一下」，
  // 舊版在試算意圖 pending 中被當上車地點、重複回無法確認地點。
  // 整句錨定的考慮/思考結尾語歸 ack 靜默，不報地點錯誤。
  if (/^(?:謝謝(?:你|您)?[，,、!！\s]*)?(?:我)?(?:先|再)?(?:思考|想想|考慮)(?:一下|看看)?(?:再說|再決定)?$/u.test(text) ||
      /^(?:謝謝(?:你|您)?[，,、!！\s]*)?我再想想$/u.test(text)) {
    return { kind: "ack" };
  }
  if (/^(?:上車通知|下車通知|通知我|通知一下|記得通知|到了通知|通知)$/u.test(text)) {
    return { kind: "notice" };
  }
  // v5.11.64 每日檢討：「有點久」被當上車地點驗證、計第二次失敗
  // 誤報「還是無法確認上車地點」；「有車子嗎」漏網走 AI。整句錨定歸 progress。
  // v5.11.64 每日檢討：「請問有嗎」加了請問就漏網走 AI 泛用回覆＋
  // 轉真人，與單則「有嗎」靜默設計不一致；進度短語允許請問前綴。
  const progressPhrase = /^(?:請問)?(?:有嗎|有車嗎|有車子嗎|有點久|等有點久|好了嗎|派車了嗎|找到車了嗎|找到車嗎|司機呢|車呢|還要多久|等多久|多久|進度|現在呢|然後呢|人呢|還要多久到|多久到|幾分鐘到|幾分到|幾分鐘後到|還要幾分|還要幾分鐘|什麼時候到|到哪了|出發了嗎|司機到了嗎|車到了嗎|已經到了嗎|到了嗎|到了沒|司機到了沒|車到了沒|快到了嗎|到底\d{1,3}(?:分|分鐘)?還是\d{1,3}(?:分|分鐘)?|\d{1,3}(?:分|分鐘)?還是\d{1,3}(?:分|分鐘)?)$/u;
  // v5.11.50 每日檢討：客人連打兩次「有嗎有嗎🥹」漏網走 AI＋轉真人；
  // 整句恰為同一進度短語重複兩次也歸 progress（與單則靜默設計一致）。
  const half = text.length % 2 === 0 ? text.slice(0, text.length / 2) : "";
  if (progressPhrase.test(text) ||
      (half && half + half === text && progressPhrase.test(half))) {
    return { kind: "progress" };
  }
  // v5.11.45 每日檢討：客人「車上了」是跟真人回報已上車，
  // 舊版漏網走 AI 回覆＋轉真人。整句錨定，真地點不誤殺。
  // v5.11.75 每日檢討：「上車了喔」加了尾詞就漏網走 AI 回
  // 「已轉真人客服」插話；上/下車回報允許喔/哦/啦/囉尾詞。
  if (/^(?:車上了|上車了|已上車|我上車了|我們上車了|客上|客人上車了|下車了|已下車|到家了|到了謝謝)(?:喔|哦|啦|囉)?$/u.test(text)) {
    return { kind: "progress" };
  }
  // v5.11.75 每日檢討：客人單傳「等等」舊版漏網走 AI 泛用回覆
  // ＋轉真人，與「稍等/等一下」靜默設計不一致。等等/等一下下
  // 整句錨定歸 progress 單則靜默（不累計、不自動暫停）。
  if (/^(?:等等|等一下下|等我一下下)(?:喔|哦|啦|囉)?$/u.test(text)) {
    return { kind: "progress" };
  }
  // v5.11.77 每日檢討：「稍等我一下喔/等我一下喔/掃等我一下喔」
  // （掃為稍的語音誤字）舊版漏網走 AI＋轉真人。整句錨定＋尾詞/
  // emoji（emoji 已在上方剝除）歸 progress 單則靜默，與稍等/
  // 等一下的靜默設計一致；真地點不誤殺（錨定整句）。
  if (/^(?:稍等|掃等|等)(?:我)?一下(?:下)?(?:喔|哦|啊|啦|囉|好嗎)?$/u.test(text) ||
      /^(?:稍等|掃等)(?:喔|哦|啊|啦|囉)$/u.test(text)) {
    return { kind: "progress" };
  }
  // v5.11.76 每日訓練模擬：等很久了/司機在哪/我到了舊版漏網，
  // 「我到了」被拆成路線（我→了）進地點驗證。整句錨定歸 progress
  // 單則靜默，與既有進度短語一致；真地點不誤殺。
  if (/^(?:等很久了|等超久了|等好久了?|司機在哪|司機在哪裡|我到了|我們到了|我到門口了|我在門口了)(?:喔|哦|啦|囉)?$/u.test(text)) {
    return { kind: "progress" };
  }
  // v5.11.78 每日訓練模擬：車來了嗎/司機來了嗎是進度詢問（與
  // 車到了嗎一致）；我在路口了/我穿紅色衣服/我拿兩個行李箱是
  // 給真人/司機的現場回報，舊版表單狀態被當地點候選。整句錨定
  // 歸 progress 單則靜默，真地點不誤殺。
  // v5.11.79 訓練模擬：車在哪/還沒到/還沒來/司機出發了嗎/在路上了嗎/
  // 來了嗎/還要等多久/大概多久/幾點到/我在路邊等/我拿紅色行李箱
  // 舊版漏網被當地點候選。整句錨定歸 progress 單則靜默。
  if (/^(?:請問)?(?:車在哪|車在哪裡|還沒到|還沒來|司機出發了嗎|出發了沒|司機在路上了嗎|車在路上了嗎|在路上了嗎|快來了嗎|來了嗎|還要等多久|要等多久|大概多久|多久會到|幾點到|什麼時候會到)$/u.test(text) ||
      /^(?:我|我們)(?:在路邊等|在門口等|在路口等|在樓下等)$/u.test(text) ||
      /^我(?:拿|帶|有).{1,6}行李箱$/u.test(text)) {
    return { kind: "progress" };
  }
  if (/^(?:請問)?(?:車來了嗎|司機來了嗎|車來了沒|司機來了沒)$/u.test(text) ||
      /^(?:我|我們)(?:在路口了|到路口了|在門口等|在樓下了|下樓了)$/u.test(text) ||
      /^我穿.{1,8}衣服$/u.test(text) ||
      /^我(?:拿|帶|有)[一二兩三四五六七八九十\d]{1,3}(?:個|件)?(?:大|小)?行李箱$/u.test(text)) {
    return { kind: "progress" };
  }
  if (/^(?:稍等|等一下|等我一下|派車|幫我派車|找車|尋車中|還在找車|幫我找車)$/u.test(text)) {
    return { kind: "dispatch" };
  }
  return null;
}

// v5.11.77 每日檢討：已有 pending 單一上車點（Maps 連結）等補
// 下車點時，客人傳明確新路線（上車地點X／下車Y、從X到Y）舊版
// 只取 destination 當下車點、忽略新上車點，上下車顛倒/驗證失敗；
// 「請問從X到這裡」舊版把「這裡」當下車地點驗證。明確雙邊路線
// 以新路線為準不沿用舊 pending；一邊是「這裡/那裡」等指示詞時，
// pending 地點補該邊、另一邊用客人明寫的地點。非雙邊、疑問詞
// 下車點、佔位地點（我家）、非地點短語、敘事句都不算新路線，
// 回 null 維持原 pending 流程。options.labeledForm 表示標籤式
// 表單（上車地點/下車標籤齊全），小店名也視為明確路線。
export function resolvePendingPickupRoute(parsed, pendingLabel, options = {}) {
  const clean = value => String(value || "").trim()
    .replace(/[。!！~～\s\p{Extended_Pictographic}\uFE0F]+$/u, "").trim();
  const pickup = clean(parsed?.pickup);
  const destination = clean(parsed?.destination);
  const pending = clean(pendingLabel);
  if (!pickup || !destination || !pending) return null;
  const deictic = /^(?:這裡|那裡|這邊|那邊|這兒|那兒|此處)$/u;
  const question = /^(?:哪|哪裡|哪邊|幾點|什麼時候|何時|多久)$/u;
  if (question.test(pickup) || question.test(destination)) return null;
  if (/^(?:服務範圍|營業時間|營業)$/u.test(pickup)) return null;
  if (classifyNonLocationPhrase(pickup) ||
      classifyNonLocationPhrase(destination)) return null;
  const pickupIsPending = deictic.test(pickup);
  const destinationIsPending = deictic.test(destination);
  if (pickupIsPending && destinationIsPending) return null;
  const explicitSide = value =>
    value.length >= 2 && !isPlaceholderPlace(value);
  if (!pickupIsPending && !explicitSide(pickup)) return null;
  if (!destinationIsPending && !explicitSide(destination)) return null;
  const resolvedPickup = pickupIsPending ? pending : pickup;
  const resolvedDestination = destinationIsPending ? pending : destination;
  if (resolvedPickup === resolvedDestination) return null;
  const narrative =
    /(?:已經|剛剛|請|看看|收到|謝謝|不好意思|哈哈|沒事|轉帳|匯款|帳戶|付款|嗎|呢)/u;
  const credible = Boolean(options.labeledForm) ||
    isLikelyLocation(pickup) || isLikelyLocation(destination) ||
    (pickup.length <= 15 && destination.length <= 15 &&
     !/[，。；;！!？?]/u.test(`${pickup}${destination}`) &&
     !narrative.test(pickup) && !narrative.test(destination));
  if (!credible) return null;
  return {
    pickup: resolvedPickup,
    destination: resolvedDestination,
    pickupIsPending,
    destinationIsPending,
    explicitRoute: !pickupIsPending && !destinationIsPending
  };
}
