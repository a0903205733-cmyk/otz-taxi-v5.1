import { extractSingleAddressPickup, isPlaceholderPlace, normalizeAddressInput, SERVICE_DISTRICTS } from "./parser.js";
import {
  LruTtlCache, normalizeCacheKey, apiCacheEnabled, LOCATION_CACHE_MAX,
  LOCATION_SUCCESS_TTL_MS, LOCATION_FAILURE_TTL_MS
} from "./api-cache.js";

// 地點驗證快取（省 Places Text Search / Geocoding 額度）：成功 30 天、
// 失敗 5 分鐘。只在記憶體，key 含客人查詢字串，不寫 log/DB。
const locationCache = new LruTtlCache({ max: LOCATION_CACHE_MAX });
export const __locationCacheForTests = locationCache;

// provider 錯誤（HTTP/額度/金鑰）是暫時性的，不快取，客人重傳能立即重試。
function cacheableFailure(error) {
  return error?.code === "LOCATION_UNVERIFIED" &&
    !/HTTP|provider|API key/u.test(error.message || "");
}

function cachedFailure(entry) {
  const error = new Error(entry.message);
  error.code = "LOCATION_UNVERIFIED";
  error.allowAreaRetry = entry.allowAreaRetry;
  error.diagnostics = { ...entry.diagnostics, cached: true };
  if (entry.confirmationMessage) error.confirmationMessage = entry.confirmationMessage;
  // v5.11.80：失敗快取一併保留 Google 候選，客人重傳同地點時
  // AI 候選判斷不用再打一次 Google（快取只在記憶體、5 分鐘）。
  if (Array.isArray(entry.candidates)) {
    error.candidates = structuredClone(entry.candidates);
  }
  return error;
}

function storeFailure(key, error) {
  if (!apiCacheEnabled() || !cacheableFailure(error)) return;
  locationCache.set(key, {
    failure: true,
    message: error.message,
    allowAreaRetry: Boolean(error.allowAreaRetry),
    diagnostics: { ...(error.diagnostics || {}) },
    confirmationMessage: error.confirmationMessage || null,
    candidates: Array.isArray(error.candidates)
      ? structuredClone(error.candidates) : []
  }, LOCATION_FAILURE_TTL_MS);
}

const PLACE_TYPES = new Set([
  // v5.11.17：補 Google 實際 primaryType（國際機場/市場/國小國中高中），
  // 否則名稱吻合也因類型不在清單被擋；名稱唯一性與地區檢查不變。
  "airport", "international_airport", "market", "primary_school",
  "secondary_school", "educational_institution",
  "bus_station", "bus_stop", "train_station", "subway_station",
  "transportation_service", "transit_depot", "transit_stop", "light_rail_station",
  "transit_station", "ferry_terminal", "taxi_stand", "hospital", "doctor",
  "pharmacy", "school", "university", "library", "museum", "tourist_attraction",
  "park", "national_park", "amusement_park", "zoo", "aquarium", "stadium",
  "beach", "scenic_spot", "observation_deck", "nature_preserve",
  "historical_place", "tourist_information_center", "campground",
  "shopping_mall", "supermarket", "convenience_store", "department_store",
  "restaurant", "cafe", "bakery", "gas_station", "parking", "bank", "post_office",
  "police", "local_government_office", "city_hall", "lodging", "hotel", "motel",
  "hostel", "resort_hotel", "guest_house", "buddhist_temple", "hindu_temple",
  "church", "mosque", "synagogue", "place_of_worship", "cultural_landmark", "historical_landmark",
  "community_center", "convention_center", "sports_complex", "karaoke",
  "association_or_organization",
  "apartment_building", "apartment_complex", "corporate_office",
  "locality", "sublocality", "administrative_area_level_1",
  "administrative_area_level_2", "administrative_area_level_3"
]);
const NAME_THRESHOLD = 0.9;
const NAME_TIE_MARGIN = 0.05;
const TIMEOUT_MS = 8000;
const DISTRICT_TYPES = new Set([
  "locality", "administrative_area_level_2", "administrative_area_level_3",
  "sublocality", "sublocality_level_1"
]);
const LANDMARK_ALIASES = [
  {
    name: "東港東隆宮", city: "屏東縣", district: "東港鎮",
    types: ["place_of_worship", "buddhist_temple", "association_or_organization"],
    streetAddress: "東隆街21-1號",
    names: ["東隆宮", "東港東隆宮", "東港鎮東隆宮"]
  },
  {
    name: "鎮海宮", city: "屏東縣", district: "東港鎮", types: ["association_or_organization", "buddhist_temple", "hindu_temple", "place_of_worship"],
    names: ["東港鎮鎮海宮", "鎮海宮"], resultNames: ["東港鎮海宮"]
  },
  {
    name: "慈惠醫護管理專科學校", city: "屏東縣", district: "南州鄉", types: ["university", "school", "educational_institution"],
    streetAddress: "三民路367號",
    names: ["慈惠", "慈惠醫專", "慈惠醫護管理專科學校", "慈惠醫護專科學校"]
  },
  {
    name: "新左營車站", city: "高雄市", district: "左營區", types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    streetAddress: "站前北路1號", resultNames: ["新左營"],
    names: ["新左營", "新左營火車站", "新左營車站", "新左營站", "台鐵新左營站", "台鐵新左營車站"]
  },
  {
    name: "國立東港高級海事水產職業學校", city: "屏東縣", district: "東港鎮", types: ["secondary_school", "school", "educational_institution"],
    streetAddress: "豐漁街66號",
    names: ["東港海事", "東港海事學校", "東港海事水產", "國立東港海事", "國立東港海事水產職業學校", "國立東港高級海事水產職業學校"]
  },
  {
    // v5.11.70：Google 車站 primaryType 常回 transportation_service
    // （新左營別名已收、高鐵別名漏收），名稱/地區/門牌全符合仍被
    // 類型閘門擋下（2026-12-30 測試派單左營高鐵站實例，診斷
    // name_match 5、area_match 8、qualified 0）。門牌 105/107 同站區
    // （107 為捷運站址），都接受；台鐵新左營站前北路仍靠門牌區隔。
    name: "高鐵左營站", city: "高雄市", district: "左營區",
    types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    resultNames: ["左營", "左營站"],
    streetAddresses: ["高鐵路105號", "高鐵路107號", "高鐵路105", "高鐵路107"],
    names: ["高鐵", "左營高鐵", "左營高鐵站", "左營高鐵車站", "高鐵左營", "高鐵左營站", "高鐵左營車站", "台灣高鐵左營站", "台灣高鐵左營車站"]
  },
  {
    name: "高雄國際機場", city: "高雄市", district: "小港區", types: ["international_airport", "airport"],
    names: ["小港機場", "高雄機場", "高雄小港機場", "小港國際機場", "高雄國際機場", "高雄國際小港機場"]
  },
  {
    name: "東琉線船運服務中心", city: "屏東縣", district: "東港鎮", types: ["ferry_terminal"],
    names: ["東港碼頭", "東港渡船碼頭", "東港渡輪碼頭", "東琉線搭船處", "東琉線碼頭", "東琉線船運服務中心"]
  },
  ...[["枋寮", "枋寮鄉"], ["林邊", "林邊鄉"], ["屏東", "屏東市"], ["潮州", "潮州鎮"]].map(([name, district]) => ({
    name: `${name}車站`, city: "屏東縣", district, types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    names: [`${name}火車站`, `${name}車站`, `${name}站`, `台鐵${name}車站`, `台鐵${name}站`]
  })),
  // 以下別名來自 2026-12-20 歷史對話學習（243 檔去識別化統計）：只加公共
  // 地標（車站/醫院/學校/廟宇/碼頭/景點），附縣市鄉鎮消歧義；客人住家
  // 地址與門牌不進別名表。
  {
    // 客人常寫「南洲」（歷史 7 次），台鐵站名為南州車站，兩種寫法都收。
    name: "南州車站", city: "屏東縣", district: "南州鄉", types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    names: ["南州火車站", "南州車站", "南州站", "南洲火車站", "南洲車站", "南洲站", "台鐵南州站"]
  },
  {
    name: "西勢車站", city: "屏東縣", district: "竹田鄉", types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    names: ["西勢火車站", "西勢車站", "西勢站", "台鐵西勢站"]
  },
  {
    name: "佳冬車站", city: "屏東縣", district: "佳冬鄉", types: ["train_station", "transit_station", "transportation_service", "subway_station", "light_rail_station", "transit_depot", "transit_stop"],
    names: ["佳冬火車站", "佳冬車站", "佳冬站", "台鐵佳冬站"]
  },
  {
    name: "東港藍白航運碼頭", city: "屏東縣", district: "東港鎮", types: ["ferry_terminal"],
    names: ["藍白航運碼頭", "東港藍白航運碼頭", "藍白航運", "東港藍白航運"]
  },
  {
    name: "濱灣碼頭", city: "屏東縣", district: "東港鎮", types: ["ferry_terminal", "tourist_attraction"],
    names: ["濱灣碼頭", "大鵬灣濱灣碼頭"]
  },
  {
    name: "大鵬灣", city: "屏東縣", district: "東港鎮",
    types: ["tourist_attraction", "park", "national_park"],
    names: ["大鵬灣", "大鵬灣國家風景區"]
  },
  {
    name: "東港夜市", city: "屏東縣", district: "東港鎮",
    types: ["tourist_attraction", "market", "point_of_interest"],
    names: ["東港夜市"]
  },
  {
    // v5.11.45 每日檢討：客人寫「屏東菸廠」驗證失敗轉真人，
    // 改寫全名「屏菸1936文化基地」才成功。舊稱收進別名。
    name: "屏菸1936文化基地", city: "屏東縣", district: "屏東市",
    types: ["museum", "tourist_attraction", "point_of_interest", "cultural_landmark", "historical_landmark"],
    names: ["屏東菸廠", "屏菸", "屏菸1936", "屏菸1936文化基地", "屏東菸葉廠"]
  },
  {
    // v5.11.73 NTR 真實案例（2026-12-30）：客人「屏東市自立南路121號
    // 到屏東監理站」下車點驗證失敗（Google 顯示名是機關全稱、名稱
    // 比對全滅），客人改裸「監理站」後被配到外縣市監理站，報出
    // 361 公里 7,820 元。屏東監理站收進別名，查詢帶屏東縣屏東市
    // 消歧義，顯示名全稱收 resultNames。
    name: "屏東監理站", city: "屏東縣", district: "屏東市",
    types: ["local_government_office", "city_hall"],
    names: ["屏東監理站"],
    resultNames: ["交通部公路局高雄區監理所屏東監理站",
      "高雄區監理所屏東監理站", "屏東監理站"]
  },
  {
    name: "輔英科技大學附設醫院", city: "屏東縣", district: "東港鎮", types: ["hospital"],
    names: ["輔英醫院", "東港輔英醫院", "輔英科技大學附設醫院", "東港輔英"]
  },
  {
    name: "安泰醫療社團法人安泰醫院", city: "屏東縣", district: "東港鎮", types: ["hospital"],
    names: ["安泰醫院", "東港安泰醫院"], resultNames: ["安泰醫院"]
  },
  {
    name: "枋寮醫院", city: "屏東縣", district: "枋寮鄉", types: ["hospital"],
    names: ["枋寮醫院"]
  },
  {
    name: "福安宮", city: "屏東縣", district: "東港鎮",
    types: ["place_of_worship", "buddhist_temple", "hindu_temple", "association_or_organization"],
    names: ["船頭里福安宮", "東港福安宮"]
  },
  {
    name: "竹惠宮", city: "屏東縣", district: "萬丹鄉",
    types: ["place_of_worship", "buddhist_temple", "hindu_temple", "association_or_organization"],
    names: ["萬丹竹惠宮"]
  },
  {
    name: "嘉蓮宮", city: "屏東縣", district: "東港鎮",
    types: ["place_of_worship", "buddhist_temple", "hindu_temple", "association_or_organization"],
    names: ["東港嘉蓮宮"]
  },
  {
    name: "國立東港高級中學", city: "屏東縣", district: "東港鎮",
    types: ["secondary_school", "school", "educational_institution"],
    names: ["東港高中", "國立東港高中", "國立東港高級中學"]
  },
  ...[
    ["東港國小", "東港鎮"], ["東港國中", "東港鎮"], ["東光國小", "東港鎮"],
    ["歸來國小", "屏東市"], ["至正國中", "屏東市"],
    ["大同國中", "屏東市"]
  ].map(([name, district]) => ({
    name, city: "屏東縣", district,
    types: ["primary_school", "secondary_school", "school", "educational_institution"],
    names: [name]
  })),
  // 客人常用裸鄉鎮名問價（例：東港到左營高鐵多少錢）；以鄉鎮 locality 驗證，
  // 否則「東港」與「東港鎮」名稱相似度不足會被擋下而無回覆。
  // 真實 Google 對鄉鎮的 primaryType/types 變體很多（political、
  // administrative_area_level_2/3、sublocality…），areaOnly 別名在地區＋名稱
  // 已確認時，types 只排除商家/車站等具體錯誤類型，不要求命中特定行政類型。
  // 歷史對話鄉鎮提及頻率（客人側）：東港700、屏東589、潮州239、林邊98、
  // 新園83、萬丹63、枋寮60、南州51、竹田50、內埔41、佳冬36、鹽埔28、
  // 長治28、麟洛24、九如16、萬巒15、恆春14。裸鄉鎮名全收，問價不沉默。
  ...[["東港", "東港鎮"], ["潮州", "潮州鎮"], ["林邊", "林邊鄉"], ["佳冬", "佳冬鄉"],
    ["枋寮", "枋寮鄉"], ["南州", "南州鄉"], ["新園", "新園鄉"], ["萬丹", "萬丹鄉"],
    ["竹田", "竹田鄉"], ["內埔", "內埔鄉"], ["鹽埔", "鹽埔鄉"], ["長治", "長治鄉"],
    ["麟洛", "麟洛鄉"], ["九如", "九如鄉"], ["萬巒", "萬巒鄉"], ["恆春", "恆春鎮"],
    ["枋山", "枋山鄉"], ["車城", "車城鄉"], ["里港", "里港鄉"], ["高樹", "高樹鄉"],
    ["屏東市", "屏東市"]]
    .map(([name, district]) => ({
      name: "", city: "屏東縣", district, areaOnly: true,
      types: ["locality", "political", "administrative_area_level_2",
        "administrative_area_level_3", "sublocality", "sublocality_level_1",
        "sublocality_level_2", "neighborhood"],
      // 南州客人常寫「南洲」，一併收為輸入別名（resultNames 維持南州鄉）。
      names: district === "南州鄉" ? [name, district, "南洲"] : [name, district],
      resultNames: [district]
    }))
];

function unverified(reason, allowAreaRetry = false, diagnostics = null) {
  const error = new Error(`Location not verified: ${reason}`);
  error.code = "LOCATION_UNVERIFIED";
  error.allowAreaRetry = allowAreaRetry;
  // 診斷資訊只含原因代碼與候選統計，不含 API key、完整地址或客人資料，
  // 供 console 與 messages meta 記錄，讓每日檢討能看到失敗原因。
  error.diagnostics = { reason, ...(diagnostics || {}) };
  return error;
}

function hasText(value) {
  return typeof value === "string" && Boolean(value.trim());
}

// v5.11.39：Google 偶爾回簡體元件/formatted（如屏东县/新园乡/盐埔村/
// 圣心路），與客人繁體原文比對全失敗（partial_match 地址被擋）。
// normalize 是客人頁與 LINE 共用的比對正規化，在此做繁簡對照，
// 兩邊都轉繁體再比，顯示仍用原文。只收地址/地名/店名常見字，
// 避開干/发/斗等一對多歧義字，避免不同地名被誤併。
const SIMPLIFIED_TO_TRADITIONAL = Object.fromEntries(
  ("县縣 乡鄉 镇鎮 区區 号號 楼樓 层層 栋棟 庄莊 庙廟 宫宮 会會 学學 " +
   "医醫 诊診 药藥 车車 码碼 头頭 场場 馆館 饭飯 厅廳 饮飲 级級 农農 " +
   "渔漁 产產 业業 厂廠 办辦 邮郵 银銀 卫衛 图圖 书書 运運 动動 乐樂 " +
   "游遊 览覽 风風 义義 华華 国國 爱愛 复復 兴興 庆慶 丰豐 万萬 长長 " +
   "峦巒 内內 边邊 满滿 雾霧 玛瑪 来來 狮獅 门門 兰蘭 莲蓮 连連 云雲 " +
   "恒恆 圣聖 贤賢 岭嶺 沟溝 垦墾 辽遼 远遠 达達 输輸 铁鐵 线線 机機 " +
   "屿嶼 岛島 滩灘 坝壩 闸閘 径徑 环環 绕繞 纵縱 横橫 枢樞 滨濱 临臨 " +
   "陆陸 峡峽 顶頂 涧澗 泽澤 湿濕 绿綠 荫蔭 树樹 枫楓 樱櫻 枣棗 柠檸 " +
   "葱蔥 姜薑 烟煙 饼餅 酱醬 汤湯 饺餃 馒饅 点點 斋齋 荤葷 鲜鮮 鱼魚 " +
   "虾蝦 蟹蟹 贝貝 蚝蠔 蛤蛤 鳗鰻 鲈鱸 鲷鯛 鲑鮭 鳕鱈 鲭鯖 鲔鮪 鲨鯊 " +
   "龟龜 蚂螞 蚁蟻 蚕蠶 丝絲 绸綢 缎緞 袜襪 裤褲 饰飾 妆妝 烫燙 护護 " +
   "锣鑼 钹鈸 戏戲 剧劇 视視 录錄 摄攝 艺藝 术術 画畫 纪紀 阁閣 轩軒 " +
   "庐廬 儿兒 养養 残殘 疗療 检檢 验驗 妇婦 肤膚 经經 脏臟 肾腎 肠腸 " +
   "胆膽 体體 险險 寿壽 财財 务務 税稅 证證 贷貸 汇匯 兑兌 递遞 仓倉 " +
   "库庫 储儲 装裝 筑築 设設 计計 监監 营營 赁賃 买買 卖賣 货貨 杂雜 " +
   "电電 寝寢 厨廚 砖磚 钢鋼 铝鋁 铜銅 锡錫 锌鋅 铅鉛 盐鹽 园園 东東 " +
   "湾灣 桥橋 凤鳳 冈岡 岭嶺 贤賢 德德 礼禮 诚誠 谦謙 逊遜 温溫 俭儉 " +
   "让讓 宽寬 严嚴 肃肅 轻輕 松鬆 紧緊 张張 闲閒 饿餓 热熱 凉涼 痒癢 " +
   "咸鹹 烂爛 纹紋 皱皺 叠疊 弯彎 竖豎 钩鉤 枋枋 崁崁 澎澎 溪溪 丁丁 " +
   "济濟 宁寧 宝寶 贵貴 阳陽 阴陰 罗羅 鸟鳥 弥彌 权權 荣榮 禄祿 坛壇 " +
   "观觀 禅禪 厦廈")
    .split(" ").filter(pair => [...pair].length === 2)
    .map(pair => { const [simp, trad] = [...pair]; return [simp, trad]; }));

// v5.11.41：顯示標籤也轉繁體，避免 Google 回簡體 formatted 直接秀給客人
// （實例：屏东县新园乡盐埔村…）。只做字元對照，不改地址內容。
export function toTraditionalLabel(value) {
  return toTraditional(String(value || ""));
}

function toTraditional(value) {
  return [...String(value || "")].map(ch => SIMPLIFIED_TO_TRADITIONAL[ch] || ch).join("");
}

function normalize(value) {
  return toTraditional(String(value || "").normalize("NFKC")).replace(/臺/gu, "台")
    .replace(/([一二三四五六七八九十]{1,3})段/gu, (match, section) => {
      const digits = "零一二三四五六七八九";
      if (!section.includes("十")) return section.length === 1 ? `${digits.indexOf(section)}段` : match;
      const [tens, ones, extra] = section.split("十");
      if (extra !== undefined || tens.length > 1 || ones.length > 1) return match;
      return `${(tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0)}段`;
    })
    .replace(/(\d+)號之(\d+)/gu, "$1-$2號")
    .replace(/(\d+)之(\d+)號/gu, "$1-$2號")
    .replace(/[\s,，()（）]/gu, "").toLowerCase();
}

export function extractLocationCandidate(value) {
  // v5.11.17 歷史地址驗證：開頭句子詞（到 24 筆、在 1 筆失敗）夾在
  // 地點前會讓別名/名稱比對全失準。只剝句首到/去/在/前往/載到/送到，
  // 句中「X到Y」是路線、兩個地點用和連接，維持不拆不猜（交 parser
  // 分路線或追問）。剝完剩家/站/這裡等非地點詞由下方清單擋下。
  const query = normalizeAddressInput(String(value || "").normalize("NFKC").trim()
    .replace(/^(?:請問|麻煩|請)?\s*(?:幫我叫車到|幫我叫車|我想叫車|我要叫車|叫車|我現在在|我在|位置在|地址是|上車地點|下車地點|上車地址|下車地址|地址|載到|送到|前往|從|到|去|在)\s*[：:,，]?\s*/u, "")
    .replace(/[，,。!！\s]*(?:謝謝|麻煩了|請幫我叫車)[。!！\s]*$/u, "")
    .trim());
  if (query.length < 2 || query.length > 100 || isPlaceholderPlace(query)) return null;
  if (!/\p{L}/u.test(query) || /[\r\n@?？!！。；;:=]/u.test(query)) return null;
  if (/^(?:好|好的|謝謝|收到|出發|準時|取消|不用|不要|繼續|等一下|尚未提供|上車點|下車點|附近|這裡|那裡)$/u.test(query)) return null;
  if (/(?:是否|怎麼|為什麼|多少|沒有|不是|找不到|到了|到家|到站|還沒|稍等|請稍|請問|聊天|叫車|試算|車資|今天|明天|等一下|不需要|已經提供|提供完整|上面有寫|完整的了|已經給|已經寫|已經填|不是寫|還要提供)/u.test(query)) return null;
  if (!/^[\p{L}\p{N}\s()（）·・'&.\-之]+$/u.test(query)) return null;
  const house = /\d+(?:[-之]\d+)?號(?:之\d+)?/u.test(normalize(query));
  const road = /(?:路|街|大道)(?:(?<![一二兩三四五六七八九十\d])[一二兩三四五六七八九十\d]{1,4}(?![一二兩三四五六七八九十\d])段)?(?:(?<!\d)\d{1,6}(?!\d)巷)?(?:(?<!\d)\d{1,6}(?!\d)弄)?$/u.test(normalize(query));
  return { query, kind: house || road ? "address" : "place" };
}

// 已知別名（常用地標、裸鄉鎮）即使字尾不是車站/碼頭等明確類型詞，
// 單獨出現也視為明確上車地點（例：東港、鎮海宮、慈惠醫專）。
export function isKnownSinglePickupLocation(value) {
  const candidate = extractLocationCandidate(value);
  return Boolean(candidate && landmarkAlias(candidate.query));
}

// options.relaxed：客人網頁專用放寬比對（地址/地標名稱容忍度較高，
// 估價與派單以客人原文為準）；LINE 客服維持嚴格驗證。快取分開，
// 放寬成功不污染嚴格路徑、嚴格失敗不擋放寬重試。
export async function validateLocation(value, apiKey, options = {}) {
  const candidate = extractLocationCandidate(value);
  if (!candidate) throw unverified("not a location fragment", false, { query_kind: "unknown" });
  if (!apiKey) throw unverified("API key missing", false, { query_kind: candidate.kind });
  const relaxed = Boolean(options.relaxed);
  const cacheKey = `${relaxed ? "relaxed:" : ""}${candidate.kind}:${normalizeCacheKey(candidate.query)}`;
  const hit = apiCacheEnabled() ? locationCache.get(cacheKey) : undefined;
  if (hit) {
    if (hit.failure) throw cachedFailure(hit);
    return { ...structuredClone(hit.result), cached: true };
  }
  try {
    const result = await validateLocationUncached(candidate, apiKey, relaxed);
    if (apiCacheEnabled()) locationCache.set(cacheKey, { result: structuredClone(result) }, LOCATION_SUCCESS_TTL_MS);
    return result;
  } catch (error) {
    storeFailure(cacheKey, error);
    throw error;
  }
}

async function validateLocationUncached(candidate, apiKey, relaxed = false) {
  try {
    const lookup = candidate.kind === "address" ? geocodeAddress : searchPlace;
    try {
      return await lookup(candidate, apiKey, relaxed);
    } catch (error) {
      // Village names can change; preserve any supplied city and require an
      // explicit district, road and house number for this retry.
      const withoutVillage = candidate.kind === "address" ? candidate.query.replace(
        /^((?:(?:台灣|臺灣)?[\p{Script=Han}]{2,3}[縣市])?[\p{Script=Han}]{1,4}[區鄉鎮市])[\p{Script=Han}]{1,6}[村里](?=[\p{Script=Han}]+(?:路|街|大道).*\d+(?:[-之]\d+)?號)/u,
        "$1"
      ) : candidate.query;
      if (error.allowAreaRetry && withoutVillage !== candidate.query) {
        // v5.11.3：去村重查只是查詢手段，客人原文（含村里）保留為
        // query，派單顯示不遺失村名。
        const result = await lookup({ ...candidate, query: withoutVillage }, apiKey, relaxed);
        return { ...result, query: candidate.query };
      }
      const townshipWithoutCounty = /^[\p{Script=Han}]{1,4}[鄉鎮]/u.test(candidate.query) &&
        !/[縣市]/u.test(candidate.query.split(/[鄉鎮]/u)[0]);
      if (!error.allowAreaRetry || !townshipWithoutCounty) throw error;
      const result = await lookup({ ...candidate, query: `屏東縣${candidate.query}` }, apiKey, relaxed);
      return { ...result, query: candidate.query };
    }
  } catch (error) {
    if (error.code === "LOCATION_UNVERIFIED") {
      error.diagnostics = { query_kind: candidate.kind, ...(error.diagnostics || {}) };
      console.warn("Location validation failed:", JSON.stringify(error.diagnostics));
      if (!/HTTP|provider/u.test(error.message)) {
        error.confirmationMessage = `請確認地點「${candidate.query}」。目前無法唯一確認符合的地址。\n請重新提供上下車地點，包含鄉鎮市區、完整路名與門牌；景點或店家請提供鄉鎮市區及完整名稱。\n確認前不會建立派車單或試算車資。`;
      }
      throw error;
    }
    // Do not leak URLs containing API keys or provider error payloads into logs.
    const wrapped = unverified("provider unavailable or malformed response", false,
      { query_kind: candidate.kind });
    console.warn("Location validation failed:", JSON.stringify(wrapped.diagnostics));
    throw wrapped;
  }
}

function componentNames(component) {
  return [component.long_name ?? component.longText, component.short_name ?? component.shortText]
    .filter(value => typeof value === "string" && value.trim()).map(normalize);
}

function inServiceArea(components, address, location) {
  const country = components.find(component => component.types?.includes("country"));
  const countryCode = country?.short_name ?? country?.shortText;
  if (countryCode !== "TW" || !location ||
      typeof location.latitude !== "number" || typeof location.longitude !== "number" ||
      !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return false;
  if (location.latitude < 21.75 || location.latitude > 25.35 ||
      location.longitude < 120 || location.longitude > 122) return false;
  const text = [normalize(address), ...components.flatMap(componentNames)].join(" ");
  return !/澎湖|金門|連江|馬祖|琉球|綠島|蘭嶼/u.test(text);
}

// v5.11.80 AI 候選判斷（使用者核准）：驗證失敗/不明確時，把同一次
// Google 查詢已拿到的候選附在 error 上，交 server 的 AI（Gemini）
// 只能從清單挑編號、再傳客人確認。候選先過服務範圍把關（台灣本島、
// 外島不進清單），去重、最多 5 筆；AI/客人都沒確認前不建單。
function usableCandidates(list) {
  const seen = new Set();
  const usable = [];
  for (const candidate of list || []) {
    if (!candidate || !hasText(candidate.formattedAddress) ||
        !candidate.location ||
        !Number.isFinite(candidate.location.latitude) ||
        !Number.isFinite(candidate.location.longitude)) continue;
    // v5.11.81：formattedAddress 只有郵遞區號/「台灣」時顯示會變
    // 空白候選（真實案例清單第 1 筆空白）。剝除後名稱與地址都
    // 無實質內容的候選直接丟棄，不進 AI/客人清單。
    const meaningfulAddress = String(candidate.formattedAddress || "")
      .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, "").trim();
    if (!String(candidate.name || "").trim() &&
        meaningfulAddress.length < 2) continue;
    if (!inServiceArea(candidate.components || [],
        candidate.formattedAddress, candidate.location)) continue;
    const key = candidate.placeId || candidate.formattedAddress;
    if (seen.has(key)) continue;
    seen.add(key);
    const { components, ...rest } = candidate;
    usable.push(rest);
    if (usable.length >= 5) break;
  }
  return usable;
}

function candidateFromGeocode(result) {
  return {
    placeId: result.place_id || null,
    name: "",
    formattedAddress: result.formatted_address || "",
    location: { latitude: result.geometry?.location?.lat,
      longitude: result.geometry?.location?.lng },
    types: result.types || [],
    kind: "address",
    components: result.address_components || []
  };
}

function candidateFromPlace(place) {
  return {
    placeId: place.id || null,
    name: place.displayName?.text || "",
    formattedAddress: place.formattedAddress || "",
    location: place.location || null,
    types: [place.primaryType, ...(place.types || [])].filter(Boolean),
    kind: "place",
    components: place.addressComponents || []
  };
}

function withCandidates(error, candidates) {
  const usable = usableCandidates(candidates);
  if (usable.length) error.candidates = usable;
  return error;
}

// v5.11.80 location bias：搜尋偏向南高屏服務範圍（像真人查地圖先看
// 附近），同名地點先落在合理區域。bias 是軟性偏好、不是限制，
// 明寫外縣市的長途地點仍查得到。
const SERVICE_AREA_BIAS = { latitude: 22.65, longitude: 120.4 };
const SERVICE_AREA_BIAS_RADIUS_M = 50000;
function locationBiasBody(biasLocation) {
  const center = biasLocation &&
      Number.isFinite(biasLocation.latitude) &&
      Number.isFinite(biasLocation.longitude)
    ? biasLocation : SERVICE_AREA_BIAS;
  return { circle: { center: { latitude: center.latitude,
    longitude: center.longitude }, radius: SERVICE_AREA_BIAS_RADIUS_M } };
}

// 補查（只在驗證失敗時由 server 呼叫，次數由 server 上限控制）：
// Places Text Search 拿候選清單給 AI 判斷，bias 偏向路線另一端
// 座標（有給時）或南高屏服務範圍。任何失敗回空陣列，server 退回
// 原本流程，不卡客人、不重試燒額度。
export async function searchLocationCandidates(value, apiKey, options = {}) {
  const candidate = extractLocationCandidate(value);
  if (!candidate || !apiKey) return [];
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType,places.addressComponents"
      },
      body: JSON.stringify({ textQuery: candidate.query,
        languageCode: "zh-TW", regionCode: "TW", pageSize: 5,
        locationBias: locationBiasBody(options.biasLocation) }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) return [];
    const payload = await response.json();
    if (payload.error || !Array.isArray(payload.places)) return [];
    return usableCandidates(payload.places.map(candidateFromPlace));
  } catch {
    return [];
  }
}

function isDistrict(component) {
  return component.types?.some(type => DISTRICT_TYPES.has(type)) &&
    /[區鄉鎮市]$/u.test(normalize(component.long_name ?? component.longText ?? ""));
}

function stripAddressArea(value, components) {
  let text = normalize(value);
  const prefixes = components.filter(component => isDistrict(component) ||
    component.types?.some(type => ["country", "postal_code", "administrative_area_level_1"].includes(type)))
    .flatMap(componentNames).sort((a, b) => b.length - a.length);
  for (let i = 0; i < prefixes.length; i += 1) {
    const prefix = prefixes.find(name => text.startsWith(name));
    if (!prefix) break;
    text = text.slice(prefix.length);
  }
  return text;
}

function matchesAddressText(source, formatted, components, district, route) {
  const input = stripAddressArea(source, components);
  const output = stripAddressArea(formatted.replace(/^\d{3,6}(?=台灣)/u, ""), components);
  return componentNames(route).some(road => {
    const inputIndex = input.indexOf(road);
    const outputIndex = output.indexOf(road);
    if (inputIndex < 0 || outputIndex < 0 || input.slice(inputIndex) !== output.slice(outputIndex)) return false;
    const inputVillage = input.slice(0, inputIndex);
    const outputVillage = output.slice(0, outputIndex);
    // v5.11.75 每日檢討：里名本身可含區鄉鎮市字（例：鎮海里），
    // 舊版一律排除，完整地址與 Google formatted 完全一致也被擋。
    // 只要求整段以村/里結尾；客人寫的鄉鎮與候選不符時下方
    // district 佐證仍會擋下，不靠里名排除。
    const isVillage = text => /^[\p{Script=Han}]{1,8}[村里]$/u.test(text);
    if ((inputVillage && !isVillage(inputVillage)) || (outputVillage && !isVillage(outputVillage))) return false;
    // 里名差異（例：客人寫內關帝里、Google 回關帝里）不擋：鄉鎮、路名與
    // 門牌已精確吻合時，里鄰只是輔助資訊。但只有里名+路名、沒給鄉鎮不接受。
    if (inputVillage && !componentNames(district).some(name => source.includes(name))) return false;
    return true;
  });
}

function matchesAddress(query, result) {
  if (result.partial_match || !hasText(result.place_id) || !hasText(result.formatted_address)) return false;
  const components = result.address_components || [];
  if (components.some(component => component.inferred || component.replaced ||
      component.spellCorrected || (component.confirmationLevel && component.confirmationLevel !== "CONFIRMED"))) return false;
  const types = result.types || [];
  if (!types.some(type => ["street_address", "premise", "subpremise", "route"].includes(type))) return false;
  const source = normalize(query);
  const formatted = normalize(result.formatted_address);
  // Administrative areas may be omitted, but supplied areas must agree.
  const city = components.find(component => component.types?.includes("administrative_area_level_1"));
  const district = components.find(isDistrict);
  const route = components.find(component => component.types?.includes("route"));
  if (!city || !district || !route || !matchesAddressText(source, formatted, components, district, route)) return false;
  const critical = components.filter(component =>
    component.types?.some(type => ["route", "street_number", "subpremise"].includes(type)));
  if (!critical.every(component => componentNames(component).some(name => {
    if (component.types?.includes("street_number")) {
      const number = name.replace(/^no\.?/iu, "").replace(/號$/u, "").replace(/之/gu, "-");
      const inputNumber = source.match(/(\d+(?:-\d+)?)號/u)?.[1];
      return number === inputNumber;
    }
    if (component.types?.includes("subpremise")) {
      const unit = name.replace(/(?:樓|室)$/u, "");
      return [...source.matchAll(/(?:^|[^\d])(\d{1,6})(?!\d)(?:樓|室)/gu)].some(match => match[1] === unit);
    }
    return source.includes(name);
  }))) return false;
  const inputHasNumber = /\d+(?:-\d+)?號/u.test(source);
  if (inputHasNumber && (!components.some(component => component.types?.includes("street_number")) ||
      result.geometry?.location_type !== "ROOFTOP")) return false;
  return true;
}

// v5.11.3 完整地址佐證 fallback：客人給縣市/鄉鎮（可含村里）＋路名＋
// 門牌（含之號）時，鄉下地址 Google 常回 partial_match、
// RANGE_INTERPOLATED/GEOMETRIC_CENTER、泛型 types，或把「8之3號」拆成
// street_number=8＋subpremise=3，嚴格比對（matchesAddress）全擋，
// 客人重傳幾次都過不了。此 fallback 只放寬上述「形式」差異：
// supplied 縣市/鄉鎮、路名、門牌必須由 components 精確佐證、
// 在服務範圍內；v5.11.10 起逐筆看完同一次回應的全部候選，
// 優先挑門牌完全符合者（正確筆排第二也選它），無完全符合才用
// 主號相同放寬；路名/門牌主號/鄉鎮任一不符、無門牌
// component、推測組件一律仍拒絕，交 server 計數轉真人。
// v5.11.75 每日檢討：鄉鎮名與路名首字同為區鄉鎮市字時（例：
// 東港鎮＋鎮海路），貪婪比對把路名首字吃進鄉鎮（東港鎮鎮＋海路），
// 與 Google components 的鄉鎮對不上，完整地址被整筆拒絕。鄉鎮
// 切分改逐一嘗試所有可能長度（長到短，維持舊行為優先），由
// components 佐證哪個切分成立；錯誤切分佐證不過、不會誤接受。
function districtPrefixVariants(text) {
  const variants = [];
  for (let length = 5; length >= 2; length -= 1) {
    const prefix = String(text || "").slice(0, length);
    if (/^[\p{Script=Han}]{1,4}[區鄉鎮市]$/u.test(prefix)) {
      variants.push(prefix);
    }
  }
  return variants;
}

function completeAddressPartsVariants(query) {
  if (!extractSingleAddressPickup(query)) return [];
  const source = normalize(query);
  const afterTaiwan = source.replace(/^台灣/u, "");
  const city = afterTaiwan.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0] || "";
  const variants = [];
  // 縣轄市（屏東市民生路）開頭同時像縣市與鄉鎮，兩種切分都試，
  // 由下方整串 regex 與 components 佐證決定。
  const districtCandidates = [...new Set([
    ...(city ? districtPrefixVariants(afterTaiwan.slice(city.length)) : []),
    ...districtPrefixVariants(afterTaiwan)
  ])];
  for (const district of districtCandidates) {
    const pattern = new RegExp(
      `^(?:台灣)?(?:([\\p{Script=Han}]{2,3}[縣市]))?` +
      `([\\p{Script=Han}]{${district.length - 1}}[區鄉鎮市])` +
      `(?:[\\p{Script=Han}]{1,6}[村里])?` +
      `([\\p{Script=Han}]{1,8}(?:路|街|大道)(?:\\d+段)?(?:\\d+巷)?(?:\\d+弄)?)` +
      `(\\d+(?:-\\d+)?)號(?:\\d{1,3}(?:樓|f)(?:之\\d+)?|\\d{1,4}室)?$`, "u");
    const match = source.match(pattern);
    if (match && match[2] === district) {
      variants.push({ source, city: match[1] || "", district: match[2],
        road: match[3], house: match[4] });
    }
  }
  return variants;
}

function completeAddressParts(query) {
  return completeAddressPartsVariants(query)[0] || null;
}

function corroboratedCompleteAddress(parts, result) {
  if (!hasText(result.place_id) || !hasText(result.formatted_address)) return false;
  // v5.11.5：鄉下門牌 Google 常只給 APPROXIMATE，座標精度差不代表
  // 地址不存在；路名/鄉鎮/門牌主號仍須下方完整佐證才接受。
  if (!["ROOFTOP", "RANGE_INTERPOLATED", "GEOMETRIC_CENTER", "APPROXIMATE"]
    .includes(result.geometry?.location_type)) return false;
  const types = result.types || [];
  // v5.11.5：types 形式不一（可能只有 premise/route 甚至空），只擋
  // 純行政區結果；地址真偽由路名/鄉鎮/門牌佐證決定。
  if (types.length && types.every(type => ["locality", "political",
    "administrative_area_level_1", "administrative_area_level_2",
    "administrative_area_level_3", "sublocality", "neighborhood",
    "country", "postal_code"].includes(type))) return false;
  const components = result.address_components || [];
  const critical = components.filter(component =>
    component.types?.some(type => ["route", "street_number", "subpremise"].includes(type)));
  if (critical.some(component => component.inferred || component.replaced ||
      component.spellCorrected ||
      (component.confirmationLevel && component.confirmationLevel !== "CONFIRMED"))) return false;
  const location = { latitude: result.geometry?.location?.lat,
    longitude: result.geometry?.location?.lng };
  if (!inServiceArea(components, result.formatted_address, location)) return false;
  const formatted = normalize(result.formatted_address);
  const areaAgrees = (supplied, names) => !supplied ||
    (names.length ? names.includes(supplied) : formatted.includes(supplied));
  const cityNames = components
    .filter(component => component.types?.includes("administrative_area_level_1"))
    .flatMap(componentNames);
  const districtNames = components.filter(isDistrict).flatMap(componentNames);
  if (!areaAgrees(parts.city, cityNames) ||
      !areaAgrees(parts.district, districtNames)) return false;
  // v5.11.8 門牌之號放寬：完整地址路名＋鄉鎮市區＋門牌主號相同時，
  // 之號不同也接受（如客人「106之13號」Google 回「106之16號」，
  // 用 Google 座標估價、訂單保留客人原始地址）。主號不同仍拒絕；
  // 客人沒給之號時 Google 多出之號仍拒（樓層/戶別不可推測）。
  const houseCompatible = candidate => {
    const match = String(candidate).match(/^(\d+)(?:-(\d+))?$/u);
    if (!match) return false;
    const [base, sub] = parts.house.split("-");
    if (match[1] !== base) return false;
    return !match[2] || Boolean(sub);
  };
  // formatted 地址本身也必須含 supplied 縣市/鄉鎮與相容門牌，避免
  // components 與 formatted 互相矛盾（如 formatted 已是別鄉鎮/別門牌）
  // 時只靠 components 佐證誤接受。村里可省略，樓層不可推測。
  const formattedHouses = [...formatted.matchAll(/(\d+(?:-\d+)?)號/gu)]
    .map(match => match[1]);
  // v5.11.5：formatted 可能省略縣市/鄉鎮（components 已佐證即可），
  // 也可能帶樓層；但 formatted 若明寫別的縣市/鄉鎮仍拒絕。
  const formattedCity = formatted.replace(/^\d{3,6}/u, "")
    .replace(/^台灣/u, "").match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0];
  const formattedAfterCity = formatted
    .replace(/^\d{3,6}/u, "").replace(/^台灣/u, "")
    .replace(/^[\p{Script=Han}]{2,3}[縣市]/u, "");
  // v5.11.75：formatted 鄉鎮後接鎮海里/鎮海路時貪婪比對會多吃
  // 一字（東港鎮鎮）；supplied 鄉鎮正是 formatted 前綴時以它為準。
  const formattedDistrict = parts.district &&
      formattedAfterCity.startsWith(parts.district)
    ? parts.district
    : formattedAfterCity.match(/^[\p{Script=Han}]{1,4}[區鄉鎮市]/u)?.[0];
  if ((parts.city && formattedCity && formattedCity !== parts.city) ||
      (formattedDistrict && formattedDistrict !== parts.district) ||
      !formattedHouses.some(houseCompatible) ||
      formattedHouses.some(house => house.split("-")[0] !== parts.house.split("-")[0])) return false;
  // v5.11.8：Google formatted 可能同時帶兩個門牌，如客人「2之11號」
  // 回「新生路2之2號2之11號」、street_number component 只給「2之2號」。
  // formatted 明確含客人完整門牌、且所有 formatted 門牌主號相同
  // （上方縣市/鄉鎮檢查已過、路名下方再驗）時，component 之號不同
  // 不再擋下；formatted 含不同主號門牌時不適用此放寬。
  const houseBase = parts.house.split("-")[0];
  const formattedExactHouse = parts.house.includes("-") && new RegExp(
    `(?:^|[^\\d-])${parts.house}號`, "u").test(formatted) &&
    formattedHouses.every(house => house.split("-")[0] === houseBase);
  const subpremiseNames = components
    .filter(component => component.types?.includes("subpremise"))
    .flatMap(componentNames)
    .map(name => name.replace(/^之/u, "").replace(/(?:樓|室|號)$/u, ""));
  const houseSub = parts.house.split("-")[1] || "";
  // v5.11.8：客人有之號時 subpremise 之號不同不再擋（主號已佐證）；
  // 客人沒給之號時仍擋，避免推測樓層/戶別。
  if (!formattedExactHouse && !houseSub &&
      subpremiseNames.some(name => name !== houseSub)) return false;
  const roadBase = parts.road.match(/^[\p{Script=Han}]+(?:路|街|大道)/u)?.[0] || parts.road;
  if (!formatted.includes(roadBase)) return false;
  const route = components.find(component => component.types?.includes("route"));
  if (route && !componentNames(route).some(name =>
    parts.source.includes(name) && formatted.includes(name))) return false;
  if (formattedExactHouse) return true;
  const street = components.find(component => component.types?.includes("street_number"));
  // v5.11.5：Google 可能不給 street_number component，但 formatted
  // 已含相容門牌（上方已驗）時仍接受。
  if (!street) return true;
  const streetNumbers = componentNames(street)
    .map(name => name.replace(/^no\.?/iu, "").replace(/號$/u, "").replace(/之/gu, "-"));
  return streetNumbers.some(houseCompatible);
}

// 門牌完全符合判定（在 corroboratedCompleteAddress 已佐證路名/鄉鎮/
// 主號的前提下）：formatted 明確含完整門牌、street_number component
// 精確、或 street_number 主號＋subpremise 之號拆分精確，任一成立。
function exactHouseMatch(parts, result) {
  const formatted = normalize(result.formatted_address);
  if (new RegExp(`(?:^|[^\\d-])${parts.house}號`, "u").test(formatted)) return true;
  const components = result.address_components || [];
  const streetNumbers = components
    .filter(component => component.types?.includes("street_number"))
    .flatMap(componentNames)
    .map(name => name.replace(/^no\.?/iu, "").replace(/號$/u, "").replace(/之/gu, "-"));
  if (streetNumbers.includes(parts.house)) return true;
  const [base, sub] = parts.house.split("-");
  if (!sub || !streetNumbers.includes(base)) return false;
  const subpremiseNames = components
    .filter(component => component.types?.includes("subpremise"))
    .flatMap(componentNames)
    .map(name => name.replace(/^之/u, "").replace(/(?:樓|室|號)$/u, ""));
  return subpremiseNames.includes(sub);
}

function completeAddressFallback(query, results) {
  const variants = completeAddressPartsVariants(query);
  if (!variants.length || !results.length) return null;
  // v5.11.10：同一次 Geocoding 回應的全部候選逐筆佐證，不再只看
  // 第一筆。Google 地圖 App 搜尋會列候選讓人挑，API 只回清單，
  // 挑選責任在這裡：門牌完全符合者優先（排第幾筆都選），
  // 無完全符合才退回主號相同、之號不同的放寬（v5.11.8 規則）。
  // v5.11.75：鄉鎮切分逐一嘗試（東港鎮＋鎮海路），任一切分佐證
  // 成立即用該切分判讀門牌。
  const corroborated = results
    .map((result, index) => ({ result, index,
      parts: variants.find(parts =>
        corroboratedCompleteAddress(parts, result)) }))
    .filter(item => item.parts);
  if (!corroborated.length) return null;
  const exact = corroborated.filter(item =>
    exactHouseMatch(item.parts, item.result));
  const parts = exact[0]?.parts || variants[0];
  // v5.11.10 使用者規則：完全符合優先（多筆取排名最前者）；
  // 沒有完全符合時不在這裡挑後面候選，交 firstCandidateFallback 選第一筆。
  if (!exact.length) return null;
  const chosen = exact[0];
  const first = chosen.result;
  // v5.11.8：之號不同接受時訂單/顯示保留客人原始地址，不用 Google
  // 的別之號 formatted 覆蓋；座標仍用 Google 結果估價。
  const customerSub = parts.house.split("-")[1] || "";
  const providerSubs = [...normalize(first.formatted_address).matchAll(/(\d+)-(\d+)號/gu)]
    .filter(m => m[1] === parts.house.split("-")[0]).map(m => m[2]);
  const subDiffers = Boolean(customerSub) && providerSubs.length &&
    !providerSubs.includes(customerSub);
  return {
    query, kind: "address", placeId: first.place_id,
    formattedAddress: subDiffers ? query : first.formatted_address,
    location: { latitude: first.geometry?.location?.lat,
      longitude: first.geometry?.location?.lng },
    diagnostics: {
      provider_result_count: results.length,
      provider_candidate_count: corroborated.length,
      provider_exact_candidate_count: exact.length,
      provider_selected_index: chosen.index,
      provider_selected_match: "exact"
    }
  };
}

function repairPostalNumberSuffix(query, result) {
  const source = normalize(query);
  const number = source.match(/(\d+(?:-\d+)?)號$/u)?.[1];
  if (!number || (source.match(/號/gu) || []).length !== 1) return result;
  const components = result.address_components || [];
  const postal = components.find(component => component.types?.includes("postal_code"));
  const code = postal && componentNames(postal).find(value => /^\d{3,6}$/u.test(value));
  const street = components.find(component => component.types?.includes("street_number"));
  if (!code || !street) return result;
  const malformed = `${number}號${code}`;
  if (!componentNames(street).every(value => value === malformed || value === `${malformed}號`)) return result;
  const address = normalize(result.formatted_address);
  if (!address.endsWith(`${malformed}號`)) return result;
  // Only remove a duplicated postal-code suffix corroborated by both Google fields.
  return { ...result,
    formatted_address: address.slice(0, -`${malformed}號`.length) + `${number}號`,
    address_components: components.map(component => component === street ?
      { ...component, long_name: number, short_name: number } : component)
  };
}

// 客人頁放寬地址：路名＋（有門牌時）門牌吻合、 supplied 縣市/鄉鎮不衝突、
// 在服務範圍內即接受最佳候選（partial_match/推測組件/非 ROOFTOP 不擋），
// 估價用座標、派單顯示客人原文，司機仍看得到完整地址。
function relaxedAddressCandidate(query, results) {
  const source = normalize(query);
  const houseNumber = source.match(/(\d+(?:-\d+)?)號/u)?.[1] || null;
  const road = source.match(/([\p{Script=Han}]{1,12}(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?)/u)?.[1] || "";
  const suppliedCity = source.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0] || "";
  // v5.11.75：鄉鎮/路名切分逐一嘗試（東港鎮＋鎮海路），任一切分
  // 與 formatted/components 相符即算 supplied 鄉鎮吻合。
  const queryVariants = addressQueryPartsVariants(query);
  const suppliedDistricts = [...new Set(queryVariants
    .map(parts => parts.district).filter(Boolean))];
  const suppliedRoads = [...new Set(queryVariants
    .map(parts => parts.road).filter(Boolean))];
  const scored = results.map((result, index) => {
    const formatted = normalize(result.formatted_address);
    const components = result.address_components || [];
    const location = { latitude: result.geometry?.location?.lat,
      longitude: result.geometry?.location?.lng };
    if (!hasText(result.place_id) || !formatted ||
        !inServiceArea(components, result.formatted_address, location)) return null;
    if (suppliedCity && !formatted.includes(suppliedCity)) return null;
    const districtMatches = suppliedDistricts.some(district =>
      formatted.includes(district) ||
      components.flatMap(componentNames).includes(district));
    if (suppliedDistricts.length && !districtMatches) return null;
    let score = 0;
    if ((road && formatted.includes(road)) ||
        suppliedRoads.some(name => formatted.includes(name))) score += 3;
    else if (road || suppliedRoads.length) return null;
    const street = components.find(c => c.types?.includes("street_number"));
    const streetNames = street ? componentNames(street)
      .map(v => v.replace(/^no\.?/iu, "").replace(/號$/u, "").replace(/之/gu, "-")) : [];
    if (houseNumber) {
      const [base, sub] = houseNumber.split("-");
      const mainMatches = [...streetNames,
        ...[...formatted.matchAll(/(\d+(?:-\d+)?)號/gu)].map(m => m[1])]
        .some(name => { const m = name.match(/^(\d+)(?:-(\d+))?$/u);
          return m && m[1] === base && (!m[2] || sub); });
      // v5.11.10：門牌完全符合計分高於主號相同，候選清單裡正確筆
      // 排後面也贏過排前面的別之號。
      if (streetNames.includes(houseNumber) ||
          formatted.includes(`${houseNumber}號`)) score += 6;
      else if (index !== 0) return null;
      else if (mainMatches && sub) score += 3;
      else if (streetNames.length) return null;
    }
    if (districtMatches) score += 1;
    if (result.geometry?.location_type === "ROOFTOP") score += 1;
    return { result, score, location, index };
  }).filter(Boolean).sort((a, b) => b.score - a.score || a.index - b.index);
  const best = scored[0];
  if (!best || best.score < 3) return null;
  const subDiffers = houseNumber?.includes("-") &&
    !normalize(best.result.formatted_address).includes(`${houseNumber}號`);
  return {
    query, kind: "address", placeId: best.result.place_id,
    formattedAddress: subDiffers ? query : best.result.formatted_address,
    location: best.location,
    diagnostics: {
      provider_result_count: results.length,
      provider_candidate_count: scored.length,
      provider_selected_index: best.index,
      provider_selected_match: subDiffers ? "first" : "exact"
    }
  };
}

// v5.11.5：地址失敗 diagnostics 附 Google 原始回傳摘要（僅地址本身，
// 無客人資料/金鑰），讓檢討看得到 formatted_address 與 components，
// 不再只能猜哪個欄位不符。
function providerAddressSummary(results) {
  const first = results?.[0] || {};
  const keep = ["country", "postal_code", "administrative_area_level_1",
    "administrative_area_level_2", "administrative_area_level_3",
    "locality", "sublocality", "route", "street_number", "subpremise"];
  return {
    provider_result_count: Array.isArray(results) ? results.length : 0,
    provider_candidate_count: Array.isArray(results) ? results.length : 0,
    provider_candidate_addresses: (Array.isArray(results) ? results : [])
      .slice(0, 5).map(result => result.formatted_address || null),
    provider_selected_index: null,
    provider_formatted_address: first.formatted_address || null,
    provider_types: first.types || [],
    provider_partial_match: Boolean(first.partial_match),
    provider_location_type: first.geometry?.location_type || null,
    provider_components: (first.address_components || [])
      .filter(c => c.types?.some(t => keep.includes(t)))
      .map(c => `${(c.types || []).find(t => keep.includes(t))}:${c.long_name ?? c.longText ?? ""}`)
      .slice(0, 12)
  };
}

// v5.11.10 使用者規則：候選中門牌完全符合優先；沒有完全符合就選
// 第一個候選（之號/主號不同不再擋）。安全底線：第一筆路名或鄉鎮
// 與客人地址明顯不符（完全無關）時仍拒絕，避免估到別條路。
function addressQueryPartsVariants(query) {
  const source = normalize(query);
  const house = source.match(/(\d+(?:-\d+)?)號/u)?.[1] || "";
  const afterTaiwan = source.replace(/^台灣/u, "");
  const city = afterTaiwan.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0] || "";
  const floor = source.match(/(\d{1,6})(?:樓|室)$/u)?.[1] || "";
  // v5.11.75：鄉鎮切分逐一嘗試（東港鎮＋鎮海路、屏東市＋民生路），
  // 長切分優先維持舊行為，正確切分由 candidateRelated 佐證。
  // 縣市後已有鄉鎮切分時不再把縣市本身當鄉鎮（高雄市苓雅區），
  // 否則錯誤鄉鎮候選會靠 formatted 含縣市名誤判相關；縣市後無
  // 鄉鎮切分（屏東市民生路）才試縣轄市當鄉鎮。
  const interpretations = city &&
      districtPrefixVariants(afterTaiwan.slice(city.length)).length
    ? [{ city, rest: afterTaiwan.slice(city.length) }]
    : city
      ? [{ city, rest: afterTaiwan.slice(city.length) },
         { city: "", rest: afterTaiwan }]
      : [{ city: "", rest: afterTaiwan }];
  const variants = [];
  for (const { city: cityName, rest: afterCity } of interpretations) {
    const districts = districtPrefixVariants(afterCity);
    for (const district of districts.length ? districts : [""]) {
      const rest = afterCity.slice(district.length)
        .replace(/^[\p{Script=Han}]{1,6}[村里](?=[\p{Script=Han}]{1,8}(?:路|街|大道))/u, "");
      const roadFull = rest.match(/^[\p{Script=Han}]{1,8}(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?/u)?.[0] || "";
      const road = roadFull.match(/^[\p{Script=Han}]+(?:路|街|大道)/u)?.[0] || "";
      variants.push({ source, house, city: cityName, district, road,
        roadFull, floor });
    }
  }
  return variants;
}

function addressQueryParts(query) {
  return addressQueryPartsVariants(query)[0];
}

function candidateRelated(parts, result) {
  if (!hasText(result.place_id) || !hasText(result.formatted_address)) return false;
  const components = result.address_components || [];
  const location = { latitude: result.geometry?.location?.lat,
    longitude: result.geometry?.location?.lng };
  if (!inServiceArea(components, result.formatted_address, location)) return false;
  // 推測/修正組件與樓層推測不因選第一筆而放寬。
  const critical = components.filter(c =>
    c.types?.some(type => ["route", "street_number", "subpremise"].includes(type)));
  if (critical.some(c => c.inferred || c.replaced || c.spellCorrected ||
      (c.confirmationLevel && c.confirmationLevel !== "CONFIRMED"))) return false;
  const subpremise = components.filter(c => c.types?.includes("subpremise"))
    .flatMap(componentNames)
    .map(name => name.replace(/^之/u, "").replace(/(?:樓|室|號)$/u, ""));
  const allowedSub = [parts.house.split("-")[1] || "", parts.floor].filter(Boolean);
  if (subpremise.some(name => !allowedSub.includes(name))) return false;
  const formatted = normalize(result.formatted_address);
  const cityNames = components
    .filter(c => c.types?.includes("administrative_area_level_1"))
    .flatMap(componentNames);
  if (parts.city && cityNames.length && !cityNames.includes(parts.city)) return false;
  if (parts.city && !cityNames.length && !formatted.includes(parts.city)) return false;
  const routeNames = components.filter(c => c.types?.includes("route"))
    .flatMap(componentNames);
  const candidateRoadFull = routeNames[0] ||
    formatted.match(/[\p{Script=Han}]{1,8}(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?/u)?.[0] || "";
  const candidateRoad = candidateRoadFull
    .match(/^[\p{Script=Han}]+(?:路|街|大道)/u)?.[0] || "";
  // formatted 路名與 route component 衝突（formatted 已是別條路）仍拒絕。
  let formattedRest = formatted.replace(/^\d{3,6}/u, "").replace(/^台灣/u, "");
  const areaNames = components.filter(c => isDistrict(c) ||
    c.types?.some(type => ["administrative_area_level_1",
      "administrative_area_level_3", "neighborhood", "sublocality"].includes(type)))
    .flatMap(componentNames).sort((a, b) => b.length - a.length);
  // v5.11.75：郵遞區號＋台灣＋縣市＋鄉鎮＋村里共 5 段前綴，
  // 舊上限 4 段剝不完，formatted 路名誤判成村里＋路名而拒絕。
  for (let i = 0; i < areaNames.length + 2; i += 1) {
    const prefix = areaNames.find(name => formattedRest.startsWith(name));
    if (!prefix) break;
    formattedRest = formattedRest.slice(prefix.length);
  }
  const formattedRoad = formattedRest
    .match(/^[\p{Script=Han}]{1,8}(?:路|街|大道)/u)?.[0] || "";
  if (parts.road && formattedRoad && formattedRoad !== parts.road) return false;
  const roadMatch = Boolean(parts.road) && candidateRoad === parts.road;
  const sectionOf = value => value.match(/(\d+段|\d+巷|\d+弄)/gu)?.join("") || "";
  if (roadMatch && sectionOf(parts.roadFull) && sectionOf(candidateRoadFull) &&
      sectionOf(parts.roadFull) !== sectionOf(candidateRoadFull)) return false;
  const districtNames = components.filter(isDistrict).flatMap(componentNames);
  const districtMatch = parts.district && (formatted.includes(parts.district) ||
    districtNames.includes(parts.district));
  if (!roadMatch && !districtMatch) return false;
  if (parts.road && !roadMatch) return false;
  if (parts.district && districtNames.length && !districtMatch) return false;
  return true;
}

function candidateResult(query, results, index, match, exactCount) {
  const result = results[index];
  return {
    query, kind: "address", placeId: result.place_id,
    // 選第一筆但門牌不同時保留客人原始地址顯示，座標用 Google 結果。
    formattedAddress: match === "first" ? query : result.formatted_address,
    location: { latitude: result.geometry?.location?.lat,
      longitude: result.geometry?.location?.lng },
    diagnostics: {
      provider_result_count: results.length,
      provider_candidate_count: results.length,
      provider_exact_candidate_count: exactCount,
      provider_selected_index: index,
      provider_selected_match: match
    }
  };
}

function exactOrFirstCandidate(query, results) {
  const variants = addressQueryPartsVariants(query)
    .filter(parts => parts.house && parts.district);
  // 沒給鄉鎮市區時維持舊嚴格規則（唯一完全符合才接受），
  // 避免同路名在別鄉鎮的第一筆被誤選。
  if (!variants.length || !results.length) return null;
  const related = result => variants.some(parts =>
    candidateRelated(parts, result));
  const exactIndexes = results.map((result, index) => ({ result, index }))
    .filter(({ result }) => related(result) &&
      exactHouseMatch({ house: variants[0].house }, result))
    .map(item => item.index);
  if (exactIndexes.length) {
    return candidateResult(query, results, exactIndexes[0], "exact", exactIndexes.length);
  }
  // 選第一筆仍須有門牌證據（street_number 或 formatted 門牌）；
  // 只有路名層級的候選座標太粗，不因鄉鎮切分修復而放寬。
  const firstHasHouse = (results[0].address_components || [])
      .some(c => c.types?.includes("street_number")) ||
    /\d+(?:-\d+)?號/u.test(normalize(results[0].formatted_address));
  if (!related(results[0]) || !firstHasHouse) return null;
  return candidateResult(query, results, 0, "first", 0);
}

async function geocodeAddress(candidate, apiKey, relaxed = false) {
  const params = new URLSearchParams({
    address: candidate.query, components: "country:TW", language: "zh-TW", key: apiKey,
    // v5.11.80：bounds 軟性偏向南高屏服務範圍，同名路先落在合理區域；
    // 明寫外縣市的地址仍查得到（bounds 不是限制）。
    bounds: "21.9,120.0|23.5,121.2"
  });
  // 一次呼叫拿全部候選逐筆比對，不為挑候選增加 API 呼叫次數。
  const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) throw unverified(`geocoding HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.status === "ZERO_RESULTS") throw unverified("address not found", true, providerAddressSummary(payload.results));
  if (payload.status !== "OK" || !Array.isArray(payload.results)) throw unverified("provider geocoding rejected");
  const repaired = payload.results.map(result =>
    repairPostalNumberSuffix(candidate.query, result));
  const houseCount = (normalize(candidate.query).match(/\d+(?:-\d+)?號/gu) || []).length;
  // v5.11.10：嚴格比對掃全部候選，不再只認第一筆。例：客人
  // 「106之13號」Google 第一筆回「106之16號」、第二筆才是
  // 「106之13號」，挑完全符合的第二筆。完全符合多筆不同
  // place_id 仍視為歧義拒絕（客人頁放寬模式除外）。
  if (houseCount <= 1) {
    const strict = repaired
      .map((result, index) => ({ result, index }))
      .filter(item => matchesAddress(candidate.query, item.result) &&
        inServiceArea(item.result.address_components || [],
          item.result.formatted_address,
          { latitude: item.result.geometry?.location?.lat,
            longitude: item.result.geometry?.location?.lng }));
    const uniqueStrict = [...new Map(strict.map(item =>
      [item.result.place_id, item])).values()];
    // 沒給鄉鎮市區且多筆完全符合：維持歧義拒絕；有給鄉鎮則取第一筆 exact。
    if (uniqueStrict.length > 1 && !addressQueryParts(candidate.query).district && !relaxed) {
      throw withCandidates(unverified("address missing, inferred, partial or ambiguous", true,
        { ...providerAddressSummary(repaired),
          provider_candidate_count: strict.length }),
        uniqueStrict.map(item => candidateFromGeocode(item.result)));
    }
    if (uniqueStrict.length >= 1) {
      const chosen = uniqueStrict[0];
      return {
        query: candidate.query, kind: "address",
        placeId: chosen.result.place_id,
        formattedAddress: chosen.result.formatted_address,
        location: { latitude: chosen.result.geometry?.location?.lat,
          longitude: chosen.result.geometry?.location?.lng },
        diagnostics: {
          provider_result_count: repaired.length,
          provider_candidate_count: strict.length,
          provider_exact_candidate_count: strict.length,
          provider_selected_index: chosen.index,
          provider_selected_match: "exact"
        }
      };
    }
  }
  if (relaxed && houseCount !== 1) {
    const fallback = relaxedAddressCandidate(candidate.query, repaired);
    if (fallback) return fallback;
  }
  if (houseCount === 1) {
    const fallback = completeAddressFallback(candidate.query, repaired) ||
      exactOrFirstCandidate(candidate.query, repaired);
    if (fallback) return fallback;
  }
  throw withCandidates(unverified("first address does not match road and house number", true,
    providerAddressSummary(repaired)),
    repaired.map(candidateFromGeocode));
}

function nameSimilarity(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  // Only tolerate a small name extension; do not correct a different place name.
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length);
  return 0;
}

// v5.11.17 歷史地址驗證：地名失敗 116 筆中 77 筆帶行政前綴
// （鄉鎮簡稱 49、縣市全稱 13、鄉鎮全稱 6、縣市簡稱 4、組合 5），
// 舊比對只剝客人查詢的行政全稱前綴，簡稱前綴（東港＋地標）與
// Google 顯示名自帶縣市鄉鎮前綴都讓相似度掉到門檻下。改為：
// 以候選地點自己的 addressComponents／formattedAddress 佐證的
// 行政名（全稱與簡稱）同時剝查詢與顯示名，核心名仍須精確吻合；
// 客人寫的鄉鎮與候選鄉鎮不同時，簡稱不會被剝、核心不符照樣拒絕。
// 通用尾字等價（國小＝國民小學、國中＝國民中學、高中＝高級中學、
// 火車站＝車站）只換尾字、不改核心名；學校 14 筆、車站 34 筆失敗
// 多屬此類。唯一性、類型、服務範圍與 supplied 行政區檢查不放寬。
function adminNameVariants(place) {
  const names = new Set();
  const add = value => {
    const text = normalize(value);
    if (!text) return;
    names.add(text);
    const short = text.replace(/[縣市區鄉鎮]$/u, "");
    if (short.length >= 2) names.add(short);
  };
  for (const component of place.addressComponents || []) {
    if (isDistrict(component) ||
        component.types?.includes("administrative_area_level_1")) {
      componentNames(component).forEach(add);
    }
  }
  // components 缺行政區時，以 formattedAddress 開頭的縣市＋鄉鎮佐證。
  const address = normalize(place.formattedAddress)
    .replace(/^\d{3,6}/u, "").replace(/^台灣/u, "");
  const city = address.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0];
  if (city) add(city);
  const district = address.slice(city?.length || 0)
    .match(/^[\p{Script=Han}]{1,4}[區鄉鎮市]/u)?.[0];
  if (district) add(district);
  return [...names].sort((a, b) => b.length - a.length);
}

function stripAdminPrefix(text, variants) {
  let core = normalize(text);
  for (let i = 0; i < 3; i += 1) {
    const prefix = variants.find(value =>
      core.startsWith(value) && core.length - value.length >= 2);
    if (!prefix) break;
    core = core.slice(prefix.length);
  }
  return core;
}

function normalizePlaceCore(text, { stripLiPrefix = false } = {}) {
  let core = normalize(text)
    .replace(/國民小學$/u, "國小")
    .replace(/國民中學$/u, "國中")
    .replace(/高級中學$/u, "高中")
    .replace(/火車站$/u, "車站");
  // 顯示名常帶國立/縣立/市立，客人多半省略；客人明寫立別時不剝，
  // 避免私立/國立同名校互相誤認。
  if (stripLiPrefix) {
    core = core.replace(/^(?:國立|縣立|市立|私立)/u, "")
      // 「屏東縣立東光國小」剝縣名後剩「立東光國小」；只在立後接
      // 至少兩字校名＋學校尾字時剝立，不誤傷立人國小這類校名。
      .replace(/^立(?=[\p{Script=Han}]{2,}(?:國小|國中|高中|大學|學校)$)/u, "");
  }
  return core;
}

function placeNameScore(query, place) {
  const name = place.displayName?.text;
  if (!hasText(name)) return 0;
  const variants = adminNameVariants(place);
  const queryCore = stripAdminPrefix(query, variants);
  const nameCore = stripAdminPrefix(name, variants);
  const querySpecifiesLi = /^(?:國立|縣立|市立|私立)/u.test(queryCore);
  const compare = (left, right) => nameSimilarity(
    normalizePlaceCore(left),
    normalizePlaceCore(right, { stripLiPrefix: !querySpecifiesLi }));
  return Math.max(compare(query, name), compare(queryCore, nameCore));
}

// 客人 supplied 行政區（全稱與南高屏簡稱）：簡稱須接至少 2 字核心名
// 才算 supplied（鳳山寺的鳳山是廟名一部分、核心只剩寺，不算）。
// 東山簡稱不唯一，單獨出現不判 supplied，須有台南前綴才認東山區。
function suppliedPlaceArea(query) {
  const text = normalize(query);
  // 裸泛稱設施名尾字是「市」不是鄉鎮（夜市/超市/門市），
  // 不可當 supplied 鄉鎮，否則候選地區永遠衝突。
  if (["夜市", "超市", "門市", "早市", "市集"].includes(text)) {
    return { city: "", district: "" };
  }
  const cityFull = text.match(/^[\p{Script=Han}]{2,3}[縣市]/u)?.[0] || "";
  const afterCity = text.slice(cityFull.length);
  const districtFull = afterCity.match(/^[\p{Script=Han}]{1,4}[區鄉鎮市]/u)?.[0] || "";
  if (cityFull || districtFull) return { city: cityFull, district: districtFull };
  const countyShort = text.match(/^(屏東|高雄|台南|臺南)(.+)$/u);
  if (countyShort) {
    const county = { 屏東: "屏東縣", 高雄: "高雄市", 台南: "台南市", 臺南: "台南市" }[countyShort[1]];
    const rest = countyShort[2];
    const hit = SERVICE_DISTRICTS.find(item => item.county === county &&
      ((rest.startsWith(item.district) && rest.length - item.district.length >= 2) ||
        (rest.startsWith(item.short) && rest.length - item.short.length >= 2)));
    return { city: county, district: hit?.district || "" };
  }
  const hit = SERVICE_DISTRICTS.find(item => item.short !== "東山" &&
    text.startsWith(item.short) && text.length - item.short.length >= 2);
  return { city: "", district: hit?.district || "" };
}

// 客人常用寫法多半是「鄉鎮去尾字＋地標名」（東港鎮海宮＝東港＋鎮海宮、
// 南州慈惠醫專），或再加上縣市。系統性產生前綴變體，不要逐一補字串；
// resultNames 是 Google 回傳名稱，不當客人輸入別名（例：裸「左營」不強制
// 對應高鐵站）。裸鄉鎮 locality（name 為空）維持原 names，避免「東港東港」
// 之類無意義變體搶先比對。
function aliasInputNames(alias) {
  const bases = [...new Set([alias.name, ...alias.names].filter(Boolean))];
  if (!alias.name) return bases;
  const districtShort = alias.district.replace(/[區鄉鎮市]$/u, "");
  const prefixes = ["", alias.city, alias.district, districtShort,
    alias.city + alias.district, alias.city + districtShort];
  return [...new Set(prefixes.flatMap(prefix => bases.map(name => prefix + name)))];
}

function landmarkAlias(query) {
  const text = normalize(query);
  return LANDMARK_ALIASES.find(alias =>
    aliasInputNames(alias).some(name => normalize(name) === text));
}

// 別名候選逐項比對。真實 Google 回應與 mock 常有出入，逐項放寬但不放棄把關：
// - types：primaryType 可能是泛型（point_of_interest/establishment），此時改看
//   types 陣列交集；primaryType 是具體但不符的類型（bus_stop、restaurant）仍拒絕。
// - 地區：formattedAddress 可能省略縣市，改以 addressComponents 佐證；但地址
//   明寫的縣市/鄉鎮與別名衝突時，以地址為準拒絕（components 可能殘留舊值）。
// - 名稱：維持精確別名比對，避免「高鐵左營站租車店」這類周邊商家混入。
// - 街道門牌：同區同名靠它消歧義（高鐵左營站 vs 台鐵新左營），維持硬性門檻。
function landmarkAliasMatch(alias, place) {
  const address = normalize(place.formattedAddress);
  const componentText = (place.addressComponents || []).flatMap(componentNames).join(" ");
  const cleanAddress = address.replace(/^\d{3,6}/u, "").replace(/^台灣/u, "");
  const explicitCity = cleanAddress.match(/^([\p{Script=Han}]{2}[縣市])/u)?.[1];
  const explicitDistrict = cleanAddress.slice(explicitCity?.length || 0)
    .match(/^([\p{Script=Han}]{1,3}?[區鄉鎮市])/u)?.[1];
  const areaConflict = (explicitCity && explicitCity !== normalize(alias.city)) ||
    (explicitDistrict && explicitDistrict !== normalize(alias.district) &&
      // 地址以路名開頭時 explicitDistrict 可能是誤判，只在地址含縣市時才採信鄉鎮衝突。
      Boolean(explicitCity));
  const areaMatch = !areaConflict &&
    (address.includes(normalize(alias.city)) || componentText.includes(normalize(alias.city))) &&
    (address.includes(normalize(alias.district)) || componentText.includes(normalize(alias.district)));
  const primaryIndex = alias.types.indexOf(place.primaryType);
  // political 是行政區的泛型標記（真實回應常見 primaryType=political、
  // types=[political, locality]），不能當具體不符類型直接拒絕。
  const genericPrimary = ["point_of_interest", "establishment", "premise", "political",
    undefined, null].includes(place.primaryType);
  const typesIndex = alias.types.findIndex(type => place.types?.includes(type));
  const displayName = normalize(String(place.displayName?.text || "")
    .replace(/[（(][^）)]*[）)]/gu, ""));
  // v5.11.17：顯示名帶縣市/立別/通用全稱（屏東縣立東光國民小學）
  // 與別名核心（東光國小）等價時也算名稱吻合；地區/類型/街道門牌
  // 仍須全符合，周邊商家（核心多出店名）不因剝前綴而混入。
  const aliasVariants = [...new Set([
    ...adminNameVariants(place),
    normalize(alias.city), normalize(alias.city).replace(/[縣市]$/u, ""),
    normalize(alias.district), normalize(alias.district).replace(/[區鄉鎮市]$/u, "")
  ].filter(value => value.length >= 2))].sort((a, b) => b.length - a.length);
  const displayCore = normalizePlaceCore(
    stripAdminPrefix(displayName, aliasVariants), { stripLiPrefix: true });
  // 只在顯示名確實帶行政/立別前綴或通用全稱尾字時才用核心等價，
  // 裸核心名（福安宮、夜市）維持原精確比對，避免同區同名地標誤認。
  const displayHasPrefixOrFullSuffix =
    aliasVariants.some(value => displayName.startsWith(value)) ||
    /^(?:國立|縣立|市立|私立)/u.test(displayName) ||
    /(?:國民小學|國民中學|高級中學|火車站)$/u.test(displayName);
  const coreNameMatch = displayHasPrefixOrFullSuffix && displayCore.length >= 2 &&
    [...new Set([alias.name, ...alias.names, ...(alias.resultNames || [])].filter(Boolean))]
      .some(name => normalizePlaceCore(
        stripAdminPrefix(name, aliasVariants), { stripLiPrefix: true }) === displayCore);
  const nameMatch = coreNameMatch ||
    [...aliasInputNames(alias), ...(alias.resultNames || [])]
      .some(name => normalize(name) === displayName);
  // 裸鄉鎮（areaOnly）：地區＋名稱已確認時，types 全為行政/泛型即接受，
  // 只排除商家、車站等具體錯誤類型，避免 Google 行政類型變體誤擋。
  const ADMIN_OR_GENERIC_TYPES = new Set(["locality", "political",
    "administrative_area_level_1", "administrative_area_level_2",
    "administrative_area_level_3", "administrative_area_level_4",
    "sublocality", "sublocality_level_1", "sublocality_level_2",
    "neighborhood", "point_of_interest", "establishment", "premise",
    "geocode", "route", "postal_code"]);
  const allTypes = [place.primaryType, ...(place.types || [])].filter(Boolean);
  const areaOnlyTypeMatch = Boolean(alias.areaOnly && areaMatch && nameMatch &&
    allTypes.length > 0 && allTypes.every(type => ADMIN_OR_GENERIC_TYPES.has(type)));
  const typeMatch = primaryIndex >= 0 || (genericPrimary && typesIndex >= 0) ||
    areaOnlyTypeMatch;
  const typeIndex = primaryIndex >= 0 ? primaryIndex
    : typesIndex >= 0 ? typesIndex
    : Math.min(alias.types.length - 1, 3);
  const streetOptions = alias.streetAddresses ||
    (alias.streetAddress ? [alias.streetAddress] : []);
  const streetMatch = !streetOptions.length ||
    streetOptions.some(option => address.includes(normalize(option)));
  // v5.11.71：部署 v5.11.70 後左營高鐵站仍失敗（線上 batch validate
  // 新查左營高鐵/高鐵左營站皆 place name mismatch），證明真實候選
  // primaryType 不是 transportation_service，類型清單逐一補永遠追不完。
  // 別名有明確門牌時，名稱精確＋地區＋門牌三者全符合即身分證明，
  // 強於 Google 類型標籤：未知/未收類型豁免，但明確錯誤類型
  // （商家/停車/公車站等）仍拒絕，周邊商家靠名稱精確比對擋下。
  const EXCLUDED_PRIMARY_TYPES = new Set(["restaurant", "cafe", "bakery", "bar",
    "store", "shopping_mall", "supermarket", "convenience_store",
    "department_store", "parking", "bus_station", "bus_stop", "gas_station", "lodging",
    "hotel", "motel", "hostel", "bank", "pharmacy", "car_rental",
    "car_repair", "real_estate_agency", "travel_agency"]);
  const identityMatch = areaMatch && nameMatch && streetOptions.length > 0 &&
    streetMatch && !EXCLUDED_PRIMARY_TYPES.has(place.primaryType);
  // 地址完全沒寫街道門牌（只有縣市鄉鎮）時，名稱＋地區＋類型全符合
  // 不因門牌缺席被擋；地址明寫其他門牌仍靠 streetMatch 區隔同名站。
  const streetUnknown = streetOptions.length > 0 && !streetMatch &&
    !/\d+(?:-\d+)?號/u.test(address);
  let score = 0;
  if (areaMatch && typeMatch && nameMatch && streetMatch) {
    // Prefer a railway station over a generic transit entry for the same name.
    // 步距要小且封頂：別名 types 清單後段（index>=3）仍須高於
    // NAME_THRESHOLD，否則地區/名稱/類型全符合也被擋下。
    score = 1 - Math.min(typeIndex, 3) * 0.02 - (primaryIndex < 0 ? 0.01 : 0);
  } else if (identityMatch) {
    score = 0.97;
  } else if (areaMatch && typeMatch && nameMatch && streetUnknown) {
    score = 0.96;
  }
  return { score, areaMatch, typeMatch, nameMatch, streetMatch };
}

function landmarkAliasScore(alias, place) {
  return landmarkAliasMatch(alias, place).score;
}

function bigramDice(a, b) {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const grams = text => new Map([...text].slice(0, -1)
    .map((ch, i) => text.slice(i, i + 2))
    .reduce((map, gram) => map.set(gram, (map.get(gram) || 0) + 1), new Map()));
  const left = grams(a); const right = grams(b);
  let common = 0;
  for (const [gram, count] of left) common += Math.min(count, right.get(gram) || 0);
  return (2 * common) / (a.length - 1 + b.length - 1);
}

// 客人頁放寬地標比對：去縣市/鄉鎮前綴與站/碼頭等通用尾字後，
// 包含關係或字元相似度夠高即給分；唯一性仍由排名間距把關。
function relaxedPlaceNameScore(query, place) {
  const name = normalize(place.displayName?.text);
  if (!name) return 0;
  let core = normalize(query);
  core = core.replace(/^[\p{Script=Han}]{2,3}[縣市]/u, "")
    .replace(/^[\p{Script=Han}]{1,4}[區鄉鎮市]/u, "");
  const stripSuffix = text => text.replace(/(?:火車站|車站|站|碼頭|機場|醫院|學校)$/u, "");
  const candidates = [...new Set([normalize(query), core,
    stripSuffix(core), stripSuffix(normalize(query))].filter(Boolean))];
  const names = [...new Set([name, stripSuffix(name)].filter(Boolean))];
  let best = 0;
  for (const a of candidates) for (const b of names) {
    if (a === b) best = Math.max(best, 1);
    else if (a.includes(b) || b.includes(a)) {
      best = Math.max(best, Math.min(a.length, b.length) / Math.max(a.length, b.length));
    } else best = Math.max(best, bigramDice(a, b));
  }
  return best;
}

// 放寬模式下「屏東東港鎮海宮」這類縣市簡稱＋地標也認得別名。
function relaxedLandmarkAlias(query) {
  const exact = landmarkAlias(query);
  if (exact) return exact;
  const text = normalize(query);
  return LANDMARK_ALIASES.find(alias => alias.name &&
    [...new Set([alias.name, ...alias.names])].some(name => {
      const base = normalize(name);
      return text.length > base.length && text.endsWith(base) &&
        text.length - base.length <= 6;
    })) || null;
}

async function searchPlace(candidate, apiKey, relaxed = false) {
  const alias = relaxed ? relaxedLandmarkAlias(candidate.query) : landmarkAlias(candidate.query);
  // 別名查詢帶縣市＋鄉鎮消歧義（屏東縣東港鎮鎮海宮），不要用裸地標名查，
  // 否則全台同名地標（各縣市的鎮海宮）會一起回來干擾篩選。
  const textQuery = alias ? `${alias.city}${alias.district}${alias.name}` : candidate.query;
  // 跟隨分頁把候選看完再判唯一性：真實查詢常回 nextPageToken，
  // 只看第一頁就拒絕會讓明明唯一的地標也過不了。最多 3 頁。
  const places = [];
  let pageToken = null;
  let payload = null;
  for (let page = 0; page < 3; page += 1) {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType,places.addressComponents,nextPageToken"
      },
      body: JSON.stringify({ textQuery,
        languageCode: "zh-TW", regionCode: "TW", pageSize: 20,
        locationBias: locationBiasBody(null),
        ...(pageToken ? { pageToken } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) throw unverified(`places HTTP ${response.status}`, false, { alias: Boolean(alias) });
    payload = await response.json();
    if (payload.error) throw unverified("provider places rejected", false, { alias: Boolean(alias) });
    const pagePlaces = payload.places === undefined && !payload.error ? [] : payload.places;
    if (!Array.isArray(pagePlaces)) throw unverified("incomplete place candidates", false, { alias: Boolean(alias) });
    places.push(...pagePlaces);
    pageToken = payload.nextPageToken || null;
    if (!pageToken) break;
  }

  const evaluated = places.map(place => {
    if (alias) {
      const match = landmarkAliasMatch(alias, place);
      return { place, ...match };
    }
    return { place, score: relaxed
        ? Math.max(placeNameScore(candidate.query, place),
            relaxedPlaceNameScore(candidate.query, place))
        : placeNameScore(candidate.query, place),
      areaMatch: false, typeMatch: false, nameMatch: false, streetMatch: false };
  });
  const diagnostics = {
    alias: Boolean(alias),
    candidate_count: places.length,
    area_match_count: evaluated.filter(item => item.areaMatch).length,
    name_match_count: evaluated.filter(item => item.nameMatch).length,
    type_match_count: evaluated.filter(item => item.typeMatch).length,
    street_match_count: evaluated.filter(item => item.streetMatch).length,
    has_next_page: Boolean(pageToken)
  };
  // 多候選時以地區＋名稱＋類型全符合者為準；其他縣市同名地標 score 為 0，
  // 不會因平手把正確候選一起拒絕。只有符合地區的候選不唯一時才拒絕。
  const nameThreshold = relaxed && !alias ? 0.6 : NAME_THRESHOLD;
  const ranked = [...new Map(evaluated
    .filter(item => item.score >= nameThreshold - NAME_TIE_MARGIN)
    .sort((a, b) => b.score - a.score)
    .map(item => [item.place.id || Symbol(), item])).values()];
  diagnostics.qualified_count = ranked.filter(item => item.score >= nameThreshold).length;
  diagnostics.best_score = ranked[0] ? Number(ranked[0].score.toFixed(3)) : 0;
  // v5.11.80：失敗時附同一次查詢候選（依分數排序）給 AI 判斷＋客人確認。
  const sortedCandidates = [...evaluated]
    .sort((a, b) => b.score - a.score)
    .map(item => candidateFromPlace(item.place));

  // 三頁後仍有下一頁：別名查詢已帶縣市鄉鎮消歧義且合格候選恰一筆時接受；
  // 其餘情況唯一性無法證明，拒絕並留下診斷供檢討。
  if (pageToken && !(alias && diagnostics.qualified_count === 1)) {
    throw withCandidates(unverified("incomplete place candidates", true, diagnostics),
      sortedCandidates);
  }
  const best = ranked[0];
  if (!best || best.score < nameThreshold) {
    throw withCandidates(unverified("place name mismatch", true, diagnostics),
      sortedCandidates);
  }
  if (ranked.some(item => item !== best &&
      best.score - item.score <= (alias ? 0.01 : relaxed ? 0.02 : NAME_TIE_MARGIN))) {
    throw withCandidates(unverified("ambiguous place name", true, diagnostics),
      sortedCandidates);
  }
  const place = best.place;
  const relaxedTypes = new Set([...PLACE_TYPES, "point_of_interest",
    "establishment", "premise", "political", "locality", "geocode", "route"]);
  const allowedType = alias ? best.score > 0 : relaxed
    ? (!place.primaryType || relaxedTypes.has(place.primaryType) ||
        place.types?.some(type => relaxedTypes.has(type)))
    : (place.primaryType && PLACE_TYPES.has(place.primaryType)) ||
      // v5.11.71：泛型 primaryType（point_of_interest 等）改看 types 交集，
      // 與別名路徑一致；具體不符類型（restaurant 等）仍拒絕。
      (["point_of_interest", "establishment", "premise", "political"]
        .includes(place.primaryType) &&
        place.types?.some(type => PLACE_TYPES.has(type))) ||
      (!place.primaryType &&
        place.types?.some(type => PLACE_TYPES.has(type)));
  if (!hasText(place.id) || !hasText(place.formattedAddress) || !allowedType ||
      !inServiceArea(place.addressComponents || [], place.formattedAddress, place.location)) {
    throw withCandidates(unverified("place metadata, type or service area rejected", false, diagnostics),
      sortedCandidates);
  }
  if (!alias) {
    const district = (place.addressComponents || []).find(isDistrict);
    const formatted = normalize(place.formattedAddress);
    const { city: suppliedCity, district: suppliedDistrict } =
      suppliedPlaceArea(candidate.query);
    const districtOk = !suppliedDistrict || (district
      ? componentNames(district).includes(suppliedDistrict)
      : formatted.includes(suppliedDistrict)) ||
      (relaxed && formatted.includes(suppliedDistrict));
    const cityOk = !suppliedCity || formatted.includes(suppliedCity) ||
      (place.addressComponents || [])
        .filter(component => component.types?.includes("administrative_area_level_1"))
        .flatMap(componentNames).includes(suppliedCity) ||
      (relaxed && formatted.includes(suppliedCity.replace(/[縣市]$/u, "")));
    if (!districtOk || !cityOk) {
      throw withCandidates(unverified("place supplied area conflicts"),
        sortedCandidates);
    }
  }
  return {
    query: candidate.query, kind: "place", placeId: place.id,
    formattedAddress: place.formattedAddress, location: place.location,
    diagnostics: {
      provider_result_count: places.length,
      provider_candidate_count: diagnostics.qualified_count,
      provider_selected_index: places.indexOf(place),
      provider_selected_match: "exact"
    }
  };
}

function areaPrefixFromVerified(verified) {
  const address = String(verified?.formattedAddress || verified?.query || "")
    .replace(/^\d{3,6}\s*/u, "").replace(/^台灣\s*/u, "");
  const match = address.match(/^([\p{Script=Han}]{2,3}[縣市])([\p{Script=Han}]{1,4}[區鄉鎮市])/u);
  return match ? `${match[1]}${match[2]}` : "";
}

// 小地標 fallback：裸店名（如魚鮮生）驗證失敗時，以另一邊已確認的
// 縣市＋鄉鎮再查一次（東港鎮魚鮮生），結果在服務範圍內接受。
export async function validateLocationWithAreaFallback(value, areaText, apiKey, options = {}) {
  try {
    return await validateLocation(value, apiKey, options);
  } catch (error) {
    const name = String(value || "").trim();
    const area = typeof areaText === "string" ? areaText : areaPrefixFromVerified(areaText);
    if (!area || !name || name.startsWith(area) ||
        /^[\p{Script=Han}]{2,3}[縣市]/u.test(name) ||
        /^[\p{Script=Han}]{1,4}[區鄉鎮市]/u.test(name) ||
        /\d+(?:[-之]\d+)?號/u.test(name)) throw error;
    try {
      const result = await validateLocation(`${area}${name}`, apiKey, options);
      return { ...result, query: name };
    } catch {
      throw error;
    }
  }
}

// v5.11.73 距離異常攔截（NTR 2026-12-30 真實案例）：裸路名
// （自立南路）與裸設施名（監理站）各自驗證都「成功」，但 Google
// 配到外縣市同名路/同名設施，屏東市內短程報出 361 公里 7,820 元。
// 單邊驗證看不出錯，兩邊座標距離才看得出：直線距離異常遠、且至少
// 一邊是沒帶縣市鄉鎮的泛稱片段時，先以另一邊已確認的縣市鄉鎮重查
// 泛稱邊（同縣市優先）；重查仍異常就攔下請客人補完整地點，不報天價。
// 兩邊都明寫縣市/鄉鎮或已知地標別名的長途（東港到台北）不受影響。
const DISTANCE_ANOMALY_KM = 120;
const TAIWAN_CITY_SHORTS = ["台北", "臺北", "新北", "桃園", "台中", "臺中",
  "台南", "臺南", "高雄", "基隆", "新竹", "嘉義", "苗栗", "彰化", "南投",
  "雲林", "屏東", "宜蘭", "花蓮", "台東", "臺東", "澎湖", "金門", "連江"];

function haversineKm(a, b) {
  if (!a || !b) return null;
  const rad = value => value * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) *
    Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 客人文字本身有沒有錨點：明寫縣市/鄉鎮、已知地標別名、座標，
// 或縣市簡稱開頭（台中火車站）。有錨點的一邊不當泛稱片段重查。
function locationQueryAnchored(query, verified) {
  if (verified?.kind === "coordinates") return true;
  const text = normalize(query);
  if (!text) return true;
  if (landmarkAlias(text)) return true;
  const supplied = suppliedPlaceArea(text);
  if (supplied.city || supplied.district) return true;
  return TAIWAN_CITY_SHORTS.some(city =>
    text.startsWith(city) && text.length - city.length >= 2);
}

// 泛稱片段：沒錨點的裸路名（自立南路/中山路12號）、裸設施名
// （監理站/夜市）或短店名。這類文字全台同名者眾，配到哪一縣市
// 全看 Google 排名，不能單獨信任其座標。
function isGenericLocationFragment(query, verified) {
  if (locationQueryAnchored(query, verified)) return false;
  const text = normalize(query);
  if (/(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?(?:\d+(?:-\d+)?號)?$/u.test(text)) return true;
  if (text.length <= 5) return true;
  return /(?:監理站|車站|火車站|醫院|學校|國小|國中|高中|大學|市場|夜市|碼頭|機場|郵局|銀行|派出所|消防局|衛生所|圖書館|體育場|停車場)$/u.test(text);
}

async function retryGenericWithArea(query, otherVerified, apiKey, options) {
  const area = areaPrefixFromVerified(otherVerified);
  if (!area) return null;
  // area 固定為「縣市全稱（3字）＋鄉鎮市區」；鄉鎮不可用貪婪尾綴
  // 比對，否則「屏東縣屏東市」會切成「東縣屏東市」。
  const district = area.match(/^[\p{Script=Han}]{2}[縣市]([\p{Script=Han}]{1,4}[區鄉鎮市])$/u)?.[1] || "";
  const districtShort = district.replace(/[區鄉鎮市]$/u, "");
  // 兩種重查寫法：縣市鄉鎮全稱（地址路名靠它消歧義）與鄉鎮簡稱
  // （屏東＋監理站＝屏東監理站，命中地標別名）。依序試，成功即用。
  const variants = [...new Set([`${area}${query}`,
    districtShort ? `${districtShort}${query}` : "",
    district ? `${district}${query}` : ""])].filter(Boolean);
  for (const variant of variants) {
    try {
      const result = await validateLocation(variant, apiKey, options);
      return { ...result, query };
    } catch { /* 試下一種寫法 */ }
  }
  return null;
}

export async function validateRideLocations(parsed, apiKey, options = {}) {
  if (!parsed?.pickup) throw unverified("pickup missing");
  const preVerified = parsed.verifiedLocations;
  let pickup = null;
  let destination = null;
  let pickupError = null;
  try {
    pickup = preVerified?.pickup?.location
      ? preVerified.pickup
      : await validateLocation(parsed.pickup, apiKey, options);
  } catch (error) {
    pickupError = error;
  }
  if (parsed.destination) {
    try {
      destination = preVerified?.destination?.location
        ? preVerified.destination
        : pickup
          ? await validateLocationWithAreaFallback(parsed.destination, pickup, apiKey, options)
          : await validateLocation(parsed.destination, apiKey, options);
    } catch (error) {
      if (!pickupError) {
        error.side = "destination";
        if (error.diagnostics) error.diagnostics.side = "destination";
        // v5.11.80：附另一邊已確認地點，AI 候選判斷可用距離排除同名異地。
        if (pickup) error.otherVerified = pickup;
        throw error;
      }
    }
  }
  if (pickupError) {
    // 上車小地標失敗但下車已確認：以下車鄉鎮再查上車一次。
    if (destination) {
      try {
        pickup = await validateLocationWithAreaFallback(parsed.pickup, destination, apiKey, options);
        pickupError = null;
      } catch { /* 維持原錯誤與診斷 */ }
    }
    if (pickupError) {
      pickupError.side = "pickup";
      if (pickupError.diagnostics) pickupError.diagnostics.side = "pickup";
      if (destination) pickupError.otherVerified = destination;
      throw pickupError;
    }
  }
  if (destination?.location && pickup?.location) {
    let distanceKm = haversineKm(pickup.location, destination.location);
    if (distanceKm !== null && distanceKm > DISTANCE_ANOMALY_KM) {
      const pickupGeneric = isGenericLocationFragment(parsed.pickup, pickup);
      const destinationGeneric =
        isGenericLocationFragment(parsed.destination, destination);
      // 同縣市優先：泛稱邊以另一邊縣市鄉鎮重查，距離回到合理範圍才接受。
      if (destinationGeneric && !pickupGeneric) {
        const retry = await retryGenericWithArea(
          parsed.destination, pickup, apiKey, options);
        if (retry?.location &&
            haversineKm(pickup.location, retry.location) <= DISTANCE_ANOMALY_KM) {
          destination = retry;
          distanceKm = haversineKm(pickup.location, destination.location);
        }
      } else if (pickupGeneric && !destinationGeneric) {
        const retry = await retryGenericWithArea(
          parsed.pickup, destination, apiKey, options);
        if (retry?.location &&
            haversineKm(retry.location, destination.location) <= DISTANCE_ANOMALY_KM) {
          pickup = retry;
          distanceKm = haversineKm(pickup.location, destination.location);
        }
      }
      if (distanceKm > DISTANCE_ANOMALY_KM && (pickupGeneric || destinationGeneric)) {
        const side = destinationGeneric ? "destination" : "pickup";
        const error = unverified("distance anomaly generic location", true, {
          side, distance_km: Math.round(distanceKm),
          generic_side: pickupGeneric && destinationGeneric ? "both" : side
        });
        error.side = side;
        error.otherVerified = side === "destination" ? pickup : destination;
        throw error;
      }
    }
  }
  return { ...parsed, pickup: pickup.query || parsed.pickup,
    destination: destination?.query || parsed.destination || "",
    verifiedLocations: { pickup, destination } };
}

// Google Maps 連結名稱驗證：連結是客人明確指定的位置，名稱可能是完整地址
// 字串（例：屏東縣東港鎮鎮海路一帶，無門牌或門牌與 geocode 不完全一致）。
// 先走既有嚴格驗證；失敗時改以 geocode 第一筆在服務範圍內的結果座標為準，
// 不再用路名門牌二次驗證擋下。名稱路徑以外的一般地址輸入維持嚴格驗證。
export async function validateMapsLinkPlace(placeName, apiKey) {
  // 連結名稱 fallback geocode 也快取，避免同連結反覆打 API。
  const cacheKey = `link:${normalizeCacheKey(placeName)}`;
  const hit = apiCacheEnabled() ? locationCache.get(cacheKey) : undefined;
  if (hit) {
    if (hit.failure) throw cachedFailure(hit);
    return { ...structuredClone(hit.result), cached: true };
  }
  try {
    const result = await validateMapsLinkPlaceUncached(placeName, apiKey);
    if (apiCacheEnabled()) locationCache.set(cacheKey, { result: structuredClone(result) }, LOCATION_SUCCESS_TTL_MS);
    return result;
  } catch (error) {
    storeFailure(cacheKey, error);
    throw error;
  }
}

async function validateMapsLinkPlaceUncached(placeName, apiKey) {
  try {
    return await validateLocation(placeName, apiKey);
  } catch (error) {
    if (!apiKey || !hasText(placeName)) throw error;
    let payload;
    try {
      const params = new URLSearchParams({
        address: placeName, components: "country:TW", language: "zh-TW", key: apiKey
      });
      const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (!response.ok) throw error;
      payload = await response.json();
    } catch (fetchError) {
      if (fetchError === error) throw error;
      throw error;
    }
    const first = payload.status === "OK" ? payload.results?.[0] : null;
    const location = first?.geometry?.location
      ? { latitude: first.geometry.location.lat, longitude: first.geometry.location.lng }
      : null;
    if (!first?.formatted_address || !location ||
        !inServiceArea(first.address_components || [], first.formatted_address, location)) {
      throw error;
    }
    return {
      query: placeName, kind: "coordinates", placeId: first.place_id || null,
      formattedAddress: first.formatted_address, location
    };
  }
}

// Google Maps 連結座標驗證：座標本身就是客人指定的可信上車點，只驗台灣本島
// 服務範圍；reverse geocode 只取可讀名稱顯示，不用地址字串二次驗證路名門牌，
// geocode 失敗或組件不齊也仍接受座標（僅地址明示外島/國外時拒絕）。
export async function validateCoordinates(latitude, longitude, apiKey, label = "") {
  const lat = Number(latitude);
  const lng = Number(longitude);
  const diagnostics = { query_kind: "coordinates" };
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < 21.75 || lat > 25.35 || lng < 120 || lng > 122) {
    throw unverified("coordinates outside service area", false, diagnostics);
  }
  const location = { latitude: lat, longitude: lng };
  // v5.11.47：泛稱標籤（目前位置/屏東縣目前位置等）不是地址，
  // 不可蓋掉 reverse geocode 反查地址；真地標名才保留。
  const rawLabel = String(label || "").trim();
  const displayLabel = /^(?:我的位置|目前位置|所在位置|位置|定位|地點)$/u.test(rawLabel) ||
      /(?:縣|市)(?:[^縣市]{0,4}(?:鄉|鎮|市|區))?目前位置$/u.test(rawLabel)
    ? "" : rawLabel;
  const cleanReverse = value => toTraditionalLabel(
    String(value || "").replace(/^\d{3,6}\s*/u, "")
      .replace(/^台灣\s*/u, "").trim());
  // v5.11.47 使用者定案：目前位置/LINE 定位反查不到地址不要擋單，
  // 直接以經緯度當上車點派單（ZERO_RESULTS/API 失敗/無 key 都走此路）。
  const fallback = {
    query: displayLabel || `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
    kind: "coordinates", placeId: null,
    formattedAddress: displayLabel || `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
    location
  };
  if (!apiKey) return fallback;
  // reverse geocode 顯示名稱快取（座標四捨五入 4 位，約 11m）；
  // 座標本身仍用客人連結的原始值，不用快取座標取代。
  const cacheKey = `coord:${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = apiCacheEnabled() ? locationCache.get(cacheKey) : undefined;
  if (hit && !hit.failure) {
    return {
      query: displayLabel || cleanReverse(hit.result.formattedAddress),
      kind: "coordinates",
      placeId: hit.result.placeId,
      formattedAddress: cleanReverse(hit.result.formattedAddress),
      location,
      cached: true
    };
  }
  try {
    const params = new URLSearchParams({
      latlng: `${lat},${lng}`, language: "zh-TW", key: apiKey
    });
    const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) return fallback;
    const payload = await response.json();
    const first = payload.status === "OK" ? payload.results?.[0] : null;
    if (!first?.formatted_address) return fallback;
    // 座標已通過台灣本島範圍檢查；reverse 結果只取顯示名稱。僅在地址明示
    // 外島（澎湖/金門/馬祖/琉球等）時拒絕，組件缺 country 或無門牌不擋。
    if (/澎湖|金門|連江|馬祖|琉球|綠島|蘭嶼/u.test(normalize(first.formatted_address))) {
      throw unverified("coordinates outside service area", false, diagnostics);
    }
    const result = {
      query: displayLabel || cleanReverse(first.formatted_address),
      kind: "coordinates",
      placeId: first.place_id || null,
      formattedAddress: cleanReverse(first.formatted_address),
      location
    };
    if (apiCacheEnabled()) locationCache.set(cacheKey, {
      result: { placeId: result.placeId, formattedAddress: result.formattedAddress }
    }, LOCATION_SUCCESS_TTL_MS);
    return result;
  } catch (error) {
    if (error.code === "LOCATION_UNVERIFIED") throw error;
    return fallback;
  }
}
