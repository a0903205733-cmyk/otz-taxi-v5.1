// 車型/人數加價（使用者 2026-12-20 確認）：
// 七人座 +350、指定休旅車 +100、五人以上 +100。
// 七人座已含大車，五人以上不另收 +100（不疊加）；休旅車與五人以上各自成立時疊加。
export const VEHICLE_SURCHARGES = {
  seven_seater: 350,
  suv: 100,
  extra_passengers: 100
};

const CHINESE_DIGITS = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function toCount(value) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === "十") return 10;
  const ten = value.match(/^([一二兩三四五六七八九])?十([一二兩三四五六七八九])?$/u);
  if (ten) return (ten[1] ? CHINESE_DIGITS[ten[1]] : 1) * 10 + (ten[2] ? CHINESE_DIGITS[ten[2]] : 0);
  return CHINESE_DIGITS[value] ?? null;
}

// 從客人訊息解析車型/人數需求。回傳 null 代表訊息沒有車型/人數訊號。
// vehicleType: "seven_seater" | "suv" | "standard" | null（null=未指定/未變更）
export function parseVehicleRequirement(text) {
  const input = String(text || "").trim();
  if (!input) return null;

  // 先剝除被否定的車型（不要七人座要休旅＝休旅；取消七人座改一般車＝一般），
  // 否則否定詞後面的替代車型會被舊車型蓋掉而多收加價。
  const negatedVehicle = /(?:不用|不要|取消|不需|無需|免)\s*(?:七人座|7人座|七座|7座|休旅車|休旅|SUV)/iu.test(input);
  const positive = input.replace(
    /(?:不用|不要|取消|不需|無需|免)\s*(?:七人座|7人座|七座|7座|休旅車|休旅|SUV)/giu, " ");
  let vehicleType = null;
  if (/(?:七人座|7人座|七座|7座)/u.test(positive)) {
    vehicleType = "seven_seater";
  } else if (/(?:休旅車|休旅|SUV)/iu.test(positive)) {
    vehicleType = "suv";
  } else if (negatedVehicle ||
      /(?:改回|改成|換成|換回|要|用)?\s*(?:一般|普通|標準)(?:車|車型|轎車)|轎車/u.test(positive) ||
      /^(?:一般|普通|標準)[。!！~～\s]*$/u.test(positive.trim())) {
    vehicleType = "standard";
  }

  // 人數：「五個人」「6人」「五位」；「七人座」的人不算人數，先剝掉車型詞。
  const withoutVehicle = input.replace(/(?:七人座|7人座|七座|7座)/gu, " ");
  let passengers = null;
  const bigSmall = withoutVehicle.match(/(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*大\s*(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*小/u);
  if (bigSmall) {
    const a = toCount(bigSmall[1]);
    const b = toCount(bigSmall[2]);
    if (a !== null && b !== null) passengers = a + b;
  } else {
    const match = withoutVehicle.match(/(?:人數|乘客)[：:\s]*([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)?(?:乘客)?/u) ||
      withoutVehicle.match(/(?<![零〇一二兩三四五六七八九十\d])([零〇一二兩三四五六七八九十\d]{1,4})(?![零〇一二兩三四五六七八九十\d])\s*(?:位|個人|人)(?:乘客)?/u);
    if (match) passengers = toCount(match[1]);
  }
  if (passengers !== null && (!Number.isInteger(passengers) || passengers <= 0 || passengers > 20)) {
    passengers = null;
  }

  if (!vehicleType && passengers === null) return null;
  return { vehicleType, passengers };
}

export function hasVehicleSignal(text) {
  return parseVehicleRequirement(text) !== null;
}

// 合併舊需求與新訊息：車型以最新指定為準（改車型不疊加舊加價），
// 人數有新值才覆蓋。standard 代表取消車型加價。
export function mergeVehicleRequirement(previous, next) {
  const prev = previous || {};
  const merged = {
    vehicleType: next?.vehicleType ?? prev.vehicleType ?? null,
    passengers: next?.passengers ?? prev.passengers ?? null
  };
  if (merged.vehicleType === "standard") merged.vehicleType = null;
  return merged;
}

// 計算加價明細。回傳 { items: [{key,label,amount}], total, label }
export function computeVehicleSurcharge(requirement, amounts = VEHICLE_SURCHARGES) {
  const surcharges = { ...VEHICLE_SURCHARGES, ...(amounts || {}) };
  const req = requirement || {};
  const items = [];
  if (req.vehicleType === "seven_seater") {
    items.push({ key: "seven_seater", label: "七人座加價", amount: surcharges.seven_seater });
  } else if (req.vehicleType === "suv") {
    items.push({ key: "suv", label: "指定休旅車加價", amount: surcharges.suv });
  }
  // 七人座已含大車，五人以上不另收；休旅/一般車五人以上 +100。
  if (req.vehicleType !== "seven_seater" &&
      Number.isInteger(req.passengers) && req.passengers >= 5) {
    items.push({
      key: "extra_passengers",
      label: `五人以上加價（${req.passengers}人）`,
      amount: surcharges.extra_passengers
    });
  }
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return { items, total, label: items.map(item => item.label).join("、") };
}

export function vehicleRequirementLabel(requirement) {
  const req = requirement || {};
  const parts = [];
  if (req.vehicleType === "seven_seater") parts.push("七人座");
  else if (req.vehicleType === "suv") parts.push("指定休旅車");
  if (Number.isInteger(req.passengers) && req.passengers >= 5) {
    parts.push(`${req.passengers}人`);
  }
  return parts.join("、");
}

// 明細文字行（客人端）：逐項列明，七人座含五人以上時寫明不另收。
export function formatSurchargeLines(requirement, surcharge) {
  const lines = (surcharge?.items || []).map(item => `${item.label}：+${item.amount} 元`);
  if (requirement?.vehicleType === "seven_seater" &&
      Number.isInteger(requirement.passengers) && requirement.passengers >= 5) {
    lines.push("七人座已含大車，五人以上不另收加價");
  }
  return lines;
}

// 把車型需求寫進 ride_details（派單資訊帶車型需求），重複更新時先移除舊標記避免疊加。
export function mergeRideDetailsWithVehicle(rideDetails, requirement, surcharge) {
  const cleaned = String(rideDetails || "")
    .split("\n")
    .filter(line => !/^車型需求：/u.test(line.trim()))
    .join("\n")
    .trim();
  const label = vehicleRequirementLabel(requirement);
  if (!label) return cleaned || null;
  // 假日加成另行標記「假日+50」，不併入車型加價金額避免跳錶重複計算。
  const vehicleTotal = (surcharge?.items || [])
    .filter(item => item.key !== "holiday")
    .reduce((sum, item) => sum + item.amount, 0);
  const surchargeText = vehicleTotal > 0 ? `（加價 ${vehicleTotal} 元）` : "";
  return [cleaned, `車型需求：${label}${surchargeText}`].filter(Boolean).join("\n");
}
