import { fleetBrand, fleetCode, fleetFareSettings, fleetReservationCancelReminder, orderFleet } from "./fleets.js";

// 訂單編號依來源車隊前綴（SYD-/NTR-/OTZ-），序號為 orders 共用流水號，不重號。
// 接受 orderNo(order)、orderNo(id, fleet)；未給車隊時預設 OTZ（舊單相容）。
export const orderNo = (idOrOrder, fleet) => {
  const isOrder = idOrOrder && typeof idOrOrder === "object";
  const id = isOrder ? idOrOrder.id : idOrOrder;
  const code = fleetCode(fleet || (isOrder ? orderFleet(idOrOrder) : undefined));
  const numericId = Number(id);
  const safeId = Number.isInteger(numericId) && numericId > 0 ? numericId : 0;
  return `${code}-${String(safeId).padStart(6, "0")}`;
};

export function pickupOnlyFlex(order) {
  const row = (label, value) => ({
    type: "box",
    layout: "horizontal",
    contents: [
      { type: "text", text: label, size: "sm", color: "#777777", flex: 2 },
      { type: "text", text: String(value), size: "sm", wrap: true, flex: 5 }
    ]
  });
  return {
    type: "flex",
    altText: `${orderNo(order)} 已建立，目的地與車資待確認`,
    contents: {
      type: "bubble",
      header: {
        type: "box", layout: "vertical",
        contents: [
          { type: "text", text: `🚕 ${fleetBrand(orderFleet(order))}`, weight: "bold", size: "xl" },
          { type: "text", text: "叫車需求已送出", size: "sm", color: "#777777" }
        ]
      },
      body: {
        type: "box", layout: "vertical", spacing: "md",
        contents: [
          row("訂單", orderNo(order)),
          row("上車", order.pickup),
          row("下車", "尚未提供"),
          row("時間", order.ride_time || "立即叫車"),
          row("人數", order.passengers ? `${order.passengers} 位` : "尚未提供"),
          { type: "separator" },
          { type: "text", text: "距離、車程與車資待司機確認", weight: "bold", wrap: true, align: "center" }
        ]
      }
    }
  };
}

// settings 為呼叫端已載入的設定（可為全域 settings 或該車隊 fare settings）；
// 未傳時退回車隊預設。低消/取消提醒依實際設定顯示，不再永遠用預設值。
export function quoteFlex(order, settings = null) {
  const fleet = orderFleet(order);
  const recomputed = fleetFareSettings(settings || {}, fleet, {});
  // settings 已是該車隊解析後的費率（如 env FARE_<車隊>_* 覆寫結果）時
  // 直接採用其數值，避免重算時 env 覆寫遺失、顯示低消與實際報價不一致。
  const fareCfg = settings?.fleet === fleet
    ? { ...recomputed, ...Object.fromEntries(
        ["base_fare", "per_km", "per_minute", "min_fare", "cancellation_fee",
         "reservation_cancel_notice_minutes"].filter(key =>
          Number.isFinite(Number(settings[key]))).map(key => [key, Number(settings[key])])) }
    : recomputed;
  const cancelReminder = order.is_reservation
    ? fleetReservationCancelReminder(fareCfg) : "";
  const row = (label, value) => ({
    type: "box",
    layout: "horizontal",
    contents: [
      { type: "text", text: label, size: "sm", color: "#777777", flex: 2 },
      { type: "text", text: String(value), size: "sm", wrap: true, flex: 5 }
    ]
  });

  return {
    type: "flex",
    altText: `${orderNo(order)} 預估車資 ${order.estimated_fare} 元`,
    contents: {
      type: "bubble",
      header: {
        type: "box",
        layout: "vertical",
        contents: [
          { type: "text", text: `🚖 ${fleetBrand(orderFleet(order))}`, weight: "bold", size: "xl" },
          { type: "text", text: "叫車估價", size: "sm", color: "#777777" }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          row("訂單", orderNo(order)),
          row("上車", order.pickup),
          row("下車", order.destination),
          row("時間", order.ride_time || "尚未提供"),
          row("人數", order.passengers ? `${order.passengers} 位` : "尚未提供"),
          row("距離", `${(Number.isFinite(Number(order.distance_km)) ? Number(order.distance_km) : 0).toFixed(1)} 公里`),
          row("車程", `約 ${Math.ceil(Number.isFinite(Number(order.duration_min)) ? Number(order.duration_min) : 0)} 分鐘`),
          { type: "separator" },
          row("起跳", `${order.base_fare ?? fareCfg.base_fare} 元`),
          row("低消", `${fareCfg.min_fare} 元`),
          row("里程", `${order.mileage_fare} 元`),
          row("時間", `${order.time_fare} 元`),
          row("高速費", `${order.toll || 0} 元（預估）`),
          row("夜間加成", `${order.night_surcharge || 0} 元`),
          ...(order.vehicle_label ? [row("車型", order.vehicle_label)] : []),
          ...(Number(order.vehicle_surcharge) > 0
            ? [row("車型加價", `${order.vehicle_surcharge} 元`)]
            : []),
          ...(Number(order.holiday_surcharge) > 0
            ? [row("假日加成", `+${order.holiday_surcharge} 元`)]
            : []),
          {
            type: "text",
            text: `預估車資：約 ${order.estimated_fare} 元`,
            weight: "bold",
            size: "xl",
            align: "center",
            margin: "lg"
          },
          ...(cancelReminder
            ? [{ type: "text", text: cancelReminder, size: "sm", color: "#777777", wrap: true }]
            : [])
        ]
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "primary",
            action: {
              type: "postback",
              label: "確認叫車",
              data: `action=confirm&id=${order.id}`,
              displayText: `確認叫車 ${orderNo(order)}`
            }
          },
          {
            type: "button",
            style: "secondary",
            action: {
              type: "postback",
              label: "取消",
              data: `action=cancel&id=${order.id}`,
              displayText: `取消 ${orderNo(order)}`
            }
          }
        ]
      }
    }
  };
}

// v5.11.45：叫車單 Flex 黑金生動版（自有實作）。已開始派車標頭、
// 乘車資訊日期時間、上車藍點/下車菱形、改單 postback 按鈕。
// 小費快派金額未定，不加。
export function dispatchFlex(order, options = {}) {
  const gold = "#d4af37", ink = "#111111", muted = "#8a7a4a";
  const when = order.scheduled_at ? new Date(order.scheduled_at) : new Date();
  const dateLabel = when.toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" });
  const timeLabel = order.is_reservation || order.scheduled_at
    ? when.toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false })
    : "即時叫車";
  const editBtn = (label, action) => ({
    type: "button", style: "secondary", height: "sm", flex: 1,
    color: "#2a2410",
    action: { type: "postback", label, data: `action=${action}&id=${order.id}`,
      displayText: `${label} ${orderNo(order)}` }
  });
  const place = (icon, iconColor, label, value) => ({
    type: "box", layout: "horizontal", spacing: "md", contents: [
      { type: "text", text: icon, color: iconColor, size: "lg", flex: 0 },
      { type: "box", layout: "vertical", flex: 1, contents: [
        { type: "text", text: label, size: "xs", color: muted },
        { type: "text", text: String(value || "尚未提供"), size: "md", weight: "bold", wrap: true, color: "#f5ecd2" }
      ] }
    ]
  });
  return {
    type: "flex",
    altText: `${orderNo(order)} 已開始派車，上車 ${order.pickup}`,
    contents: {
      type: "bubble", size: "mega",
      styles: { header: { backgroundColor: ink }, body: { backgroundColor: "#171410" }, footer: { backgroundColor: ink } },
      header: { type: "box", layout: "vertical", spacing: "xs", contents: [
        { type: "text", text: `${fleetBrand(orderFleet(order))} · 派車系統`, size: "xs", color: gold },
        { type: "box", layout: "horizontal", contents: [
          { type: "text", text: "✅ 已開始派車", weight: "bold", size: "xl", color: gold, flex: 1 },
          { type: "text", text: orderNo(order), size: "sm", color: "#f5ecd2", align: "end" }
        ] },
        { type: "text", text: "請確認叫車單內容", size: "sm", color: muted }
      ] },
      body: { type: "box", layout: "vertical", spacing: "lg", contents: [
        { type: "text", text: "｜乘車資訊", weight: "bold", size: "lg", color: gold },
        { type: "box", layout: "horizontal", contents: [
          { type: "box", layout: "vertical", flex: 1, contents: [
            { type: "text", text: "📅 日期", size: "xs", color: muted },
            { type: "text", text: dateLabel, weight: "bold", color: "#f5ecd2" } ] },
          { type: "box", layout: "vertical", flex: 1, contents: [
            { type: "text", text: "🕐 時間", size: "xs", color: muted },
            { type: "text", text: timeLabel, weight: "bold", color: "#f5ecd2" } ] }
        ] },
        { type: "separator", color: "#3a3118" },
        place("●", "#4da3ff", "上車地點", order.pickup),
        place("◆", gold, "下車地點", order.destination),
        ...(options.estimatedFare != null ? [{ type: "text", wrap: true, size: "sm", color: muted,
          text: `預估車資 NT$${Number(options.estimatedFare).toLocaleString("zh-TW")}（實際以跳錶結算為準）` }] : []),
        { type: "text", wrap: true, size: "sm", color: muted,
          text: "要改資料直接傳訊息給客服。" }
      ] },
      footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
        { type: "box", layout: "horizontal", spacing: "sm", contents: [
          editBtn("改預約", "edit_time"), editBtn("改上車", "edit_pickup"), editBtn("改下車", "edit_dropoff") ] },
        { type: "box", layout: "horizontal", spacing: "sm", contents: [editBtn("改備註", "edit_note")] }
      ] }
    }
  };
}
