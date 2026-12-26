import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const at = (needle) => {
  const i = adminHtml.indexOf(needle);
  assert.ok(i >= 0, `後台缺少：${needle}`);
  return i;
};

test("v5.11.56 版號", () => assert.equal(pkg.version, "5.11.56"));

test("v5.11.56 排列模式：桌面雙欄儀表板＋管理工具雙欄", () => {
  for (const s of [
    "車隊後台排列模式", 'class="dash"', 'class="dash-main"', 'class="dash-side"',
    'class="tools-grid"', 'id="group-tools"', "grid-template-columns:minmax(0,7fr) minmax(0,5fr)",
    "repeat(auto-fill,minmax(250px,1fr))",
  ]) assert.ok(adminHtml.includes(s), `缺少排列 ${s}`);
  // 主欄：即時處置/訂單/客人在 dash-main 內；側欄：錢包/司機/監控在 dash-side 內
  const mainCol = adminHtml.slice(at('class="dash-main"'), at('class="dash-side"'));
  for (const id of ["eventsPanel", "ordersPanel", "completedPanel", "customersPanel"])
    assert.ok(mainCol.includes(`id="${id}"`), `主欄缺少 ${id}`);
  const sideCol = adminHtml.slice(at('class="dash-side"'), at('id="monthlyFeePanel"'));
  for (const id of ["walletPanel", "driversPanel", "monitorPanel"])
    assert.ok(sideCol.includes(`id="${id}"`), `側欄缺少 ${id}`);
  // 側欄視覺順序司機先於錢包（flex order），DOM 順序不變
  assert.match(adminHtml, /\.dash-side #driversPanel\{order:1\}/);
  assert.match(adminHtml, /\.dash-side #walletPanel\{order:2\}/);
  assert.ok(at('id="walletPanel"') < at('id="driversPanel"'));
});

test("v5.11.56 重要優先：KPI 置頂、車隊篩選進導覽列、次要預設收起", () => {
  // 車隊篩選在導覽列（總覽標題之前），且只有一個
  assert.equal(adminHtml.split('id="fleetFilter"').length - 1, 1);
  assert.ok(at('id="fleetFilter"') < at('id="group-overview"'));
  assert.match(adminHtml, /id="fleetFilter" onchange="renderFleetFiltered\(\)"/);
  // KPI 在訂單之前
  assert.ok(at('id="summaryPanel"') < at('id="ordersPanel"'));
  // 次要區塊預設收起（badge 仍可見），重要區塊預設展開
  for (const id of ["fleetStatsPanel", "monitorPanel"])
    assert.match(adminHtml, new RegExp(`<details class="panel" id="${id}">`), `${id} 應預設收起`);
  for (const id of ["summaryPanel", "eventsPanel", "ordersPanel", "customersPanel", "driversPanel", "walletPanel", "monthlyFeePanel"])
    assert.match(adminHtml, new RegExp(`<details class="panel[^"]*" id="${id}" open>`), `${id} 應預設展開`);
});

test("v5.11.56 手機單欄依重要度排序＋搜尋切單欄", () => {
  assert.match(adminHtml, /@media\(max-width:1023px\)/);
  assert.match(adminHtml, /\.dash,\.dash-main,\.dash-side,\.tools-grid\{display:contents\}/);
  const mobileCss = adminHtml.slice(adminHtml.indexOf("@media(max-width:1023px)"));
  const orderOf = (id) => {
    const m = mobileCss.match(new RegExp(`#${id}\\{order:(\\d+)\\}`));
    assert.ok(m, `缺少手機排序 ${id}`);
    return Number(m[1]);
  };
  // 訂單 < 司機 < 錢包 < 監控 < 客人 < 月費
  const seq = ["ordersPanel", "driversPanel", "walletPanel", "monitorPanel", "customersPanel", "monthlyFeePanel"].map(orderOf);
  assert.deepEqual(seq, [...seq].sort((a, b) => a - b));
  assert.match(adminHtml, /body\.searching \.dash/);
  assert.match(adminHtml, /classList\.toggle\("searching"/);
  assert.match(adminHtml, /data-title-group/);
});

test("v5.11.56 功能不變：全部面板/API/按鈕保留", () => {
  for (const id of ["loginPanel", "summaryPanel", "eventsPanel", "ordersPanel", "chatPanel", "trackPanel",
    "completedPanel", "customersPanel", "walletPanel", "driversPanel", "monthlyFeePanel", "fleetStatsPanel",
    "vehiclesPanel", "addDriverPanel", "monitorPanel", "settingsPanel", "auditPanel"])
    assert.ok(adminHtml.includes(`id="${id}"`), `遺失面板 ${id}`);
  for (const s of ["/api/admin/drivers", "/api/admin/orders", "filterPanels", "panelSearch",
    "toggleDriver(${Number(d.id)||0})", "deletePendingOrders()", "saveSettings()"])
    assert.ok(adminHtml.includes(s), `遺失功能 ${s}`);
});
