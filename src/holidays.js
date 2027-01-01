// 國定假日／連假車資 +50（使用者 2027-01-01 定案）：
// 三車隊適用，國定假日、補假日、連假全程（含其中的週六日）每天 +50，
// 一般週末不加；多種條件同時符合只加一次。颱風假由後台開關控制
// （settings.typhoon_surcharge_enabled），開著期間一律 +50，不疊加。
// 以搭車日期（Asia/Taipei）判定。
//
// 假日資料來源：行政院人事行政總處 115 年（2026）、116 年（2027）
// 政府行政機關辦公日曆表（116 年於 2026-05-21 公告），2027-01-01 查證
// 交叉核對公開整理表。含 2025 年《紀念日及節日實施條例》新增小年夜、
// 教師節（孔子誕辰）、光復節、行憲紀念日；補假規則：逢週六前一上班日、
// 逢週日次一上班日補假（春節可前後補，2027 初一初二補 2/9、2/10）。
// 涵蓋 2026-01-01～2028-01-02（含 2027/12/31 補 2028 元旦、2028 元旦連假）；
// 2028 年其餘假日官方尚未公告（每年 6 月底前公告次年），未涵蓋日期
// 只判週末不加，不編造假日，屆時更新本表。

export const HOLIDAY_SURCHARGE_AMOUNT = 50;

// date -> [名稱, 是否補假日]
const HOLIDAYS = {
  // 2026（民國 115 年）
  "2026-01-01": ["開國紀念日", false],
  "2026-02-15": ["小年夜", false],
  "2026-02-16": ["除夕", false],
  "2026-02-17": ["春節初一", false],
  "2026-02-18": ["春節初二", false],
  "2026-02-19": ["春節初三", false],
  "2026-02-20": ["補假（小年夜）", true],
  "2026-02-27": ["補假（和平紀念日）", true],
  "2026-02-28": ["和平紀念日", false],
  "2026-04-03": ["補假（兒童節）", true],
  "2026-04-04": ["兒童節", false],
  "2026-04-05": ["清明節", false],
  "2026-04-06": ["補假（清明節）", true],
  "2026-05-01": ["勞動節", false],
  "2026-06-19": ["端午節", false],
  "2026-09-25": ["中秋節", false],
  "2026-09-28": ["教師節", false],
  "2026-10-09": ["補假（國慶日）", true],
  "2026-10-10": ["國慶日", false],
  "2026-10-25": ["光復節", false],
  "2026-10-26": ["補假（光復節）", true],
  "2026-12-25": ["行憲紀念日", false],
  // 2027（民國 116 年）
  "2027-01-01": ["開國紀念日", false],
  "2027-02-04": ["小年夜", false],
  "2027-02-05": ["除夕", false],
  "2027-02-06": ["春節初一", false],
  "2027-02-07": ["春節初二", false],
  "2027-02-08": ["春節初三", false],
  "2027-02-09": ["春節補假", true],
  "2027-02-10": ["春節補假", true],
  "2027-02-28": ["和平紀念日", false],
  "2027-03-01": ["補假（和平紀念日）", true],
  "2027-04-04": ["兒童節", false],
  "2027-04-05": ["清明節", false],
  "2027-04-06": ["補假（兒童節）", true],
  "2027-04-30": ["補假（勞動節）", true],
  "2027-05-01": ["勞動節", false],
  "2027-06-09": ["端午節", false],
  "2027-09-15": ["中秋節", false],
  "2027-09-28": ["教師節", false],
  "2027-10-10": ["國慶日", false],
  "2027-10-11": ["補假（國慶日）", true],
  "2027-10-25": ["光復節", false],
  "2027-12-24": ["補假（行憲紀念日）", true],
  "2027-12-25": ["行憲紀念日", false],
  "2027-12-31": ["補假（2028開國紀念日）", true],
  // 2028 元旦（補假已在 2027/12/31 公告；其餘 2028 假日未公告不列）
  "2028-01-01": ["開國紀念日", false]
};

function taipeiDateString(date) {
  if (!date || typeof date.getTime !== "function" ||
      Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(date);
}

function shiftDateString(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function dayOfWeek(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function isRestDay(dateStr) {
  const dow = dayOfWeek(dateStr);
  return dow === 0 || dow === 6 || Boolean(HOLIDAYS[dateStr]);
}

// 連假：連續休息日（週末或假日/補假）達 3 天以上且含假日/補假，
// 全程每一天都算。回傳該日所屬連假天數（不在連假回 0）。
function longWeekendLength(dateStr) {
  if (!isRestDay(dateStr)) return 0;
  let start = dateStr;
  while (isRestDay(shiftDateString(start, -1))) {
    start = shiftDateString(start, -1);
  }
  let length = 0;
  let hasHoliday = false;
  let cursor = start;
  while (isRestDay(cursor)) {
    length += 1;
    if (HOLIDAYS[cursor]) hasHoliday = true;
    cursor = shiftDateString(cursor, 1);
  }
  return length >= 3 && hasHoliday ? length : 0;
}

// 判定某搭車日期是否加假日加成。date 可為 Date 或 ISO 字串；
// 無效日期回不加（不擋報價）。typhoonEnabled 為後台颱風假開關。
export function holidaySurchargeFor(date, { typhoonEnabled = false } = {}) {
  const parsed = date instanceof Date ? date
    : date ? new Date(date) : new Date();
  const dateStr = taipeiDateString(parsed);
  if (!dateStr) {
    return { amount: 0, reason: null, date: null, holidayName: null };
  }
  const holiday = HOLIDAYS[dateStr];
  if (holiday) {
    return {
      amount: HOLIDAY_SURCHARGE_AMOUNT,
      reason: holiday[1] ? "補假" : "國定假日",
      date: dateStr, holidayName: holiday[0]
    };
  }
  if (longWeekendLength(dateStr) >= 3) {
    return {
      amount: HOLIDAY_SURCHARGE_AMOUNT, reason: "連假",
      date: dateStr, holidayName: null
    };
  }
  if (typhoonEnabled) {
    return {
      amount: HOLIDAY_SURCHARGE_AMOUNT, reason: "颱風假",
      date: dateStr, holidayName: null
    };
  }
  return { amount: 0, reason: null, date: dateStr, holidayName: null };
}

export function holidayNameFor(dateStr) {
  return HOLIDAYS[dateStr]?.[0] || null;
}
