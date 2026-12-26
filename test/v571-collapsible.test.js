import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("version 5.7.5", () => assert.equal(pkg.version, "5.11.56"));

test("v5.7.1 後台全部區塊標題列可點收起展開", () => {
  const panels = [...adminHtml.matchAll(/<details class="panel[^"]*" id="(\w+Panel)"/g)].map(m => m[1]);
  // v5.11.56 排列模式：監控移至側欄（司機/錢包旁），月費/回金統計全寬其後
  assert.deepEqual(panels, ["loginPanel","summaryPanel","eventsPanel","ordersPanel","chatPanel","trackPanel","completedPanel","customersPanel","walletPanel","driversPanel","monitorPanel","monthlyFeePanel","fleetStatsPanel","vehiclesPanel","addDriverPanel","settingsPanel","auditPanel"]);
  assert.doesNotMatch(adminHtml, /<section class="panel"/);
  for (const id of panels) assert.match(adminHtml, new RegExp(`id="${id}"[^>]*><summary`), `${id} 缺標題列`);
});

test("v5.7.1 收起狀態記住 localStorage，聊天/路線圖開啟時強制展開", () => {
  assert.match(adminHtml, /otzAdminPanelsV1/);
  assert.match(adminHtml, /addEventListener\("toggle"/);
  assert.match(adminHtml, /chatPanel\.open=true/);
  assert.match(adminHtml, /trackPanel\.open=true/);
  assert.match(adminHtml, /OTZ 車隊管理後台 V5\.11\.56/);
});
