import fs from "fs";import assert from "assert";
const html=fs.readFileSync("public/admin/index.html","utf8");
for(const g of ["group-overview","group-orders","group-customers","group-drivers","group-system"])assert(html.includes(`id="${g}"`),g);
for(const id of ["loginPanel","summaryPanel","eventsPanel","ordersPanel","customersPanel","driversPanel","walletPanel","monthlyFeePanel","fleetStatsPanel","vehiclesPanel","addDriverPanel","monitorPanel","settingsPanel","auditPanel","chatPanel","trackPanel","completedPanel"])assert(html.includes(`id="${id}"`),id);
assert(html.includes("filterPanels")&&html.includes("panelSearch"));
assert(html.indexOf("summaryPanel")<html.indexOf("ordersPanel"));
assert(html.includes("V5.11.40"));
console.log("v593 admin groups ok");
