import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildArrivalMessage } from "../src/v570.js";
const server=readFileSync(new URL("../src/server.js",import.meta.url),"utf8");
const driver=readFileSync(new URL("../public/driver/index.html",import.meta.url),"utf8");
const guest=readFileSync(new URL("../public/guest/index.html",import.meta.url),"utf8");
const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
test("version 5.11.61",()=>assert.equal(pkg.version,"5.11.61"));
test("註冊車輛顏色必填且寫入 vehicles.color（不再 null）",()=>{
  assert.match(server,/vehicle_color \|\| req\.body\.vehicleColor/);
  assert.match(server,/!vehicle \|\| !vehicleColor/);
  assert.match(server,/車型、車輛顏色必填/);
  assert.match(server,/color: vehicleColor,/);
  assert.doesNotMatch(server,/model: vehicle,\s*\n\s*color: null/);
});
test("司機網頁註冊顏色下拉＋舊司機補填",()=>{
  assert.match(driver,/id="registerColor"/);
  assert.match(driver,/車輛顏色（必填）/);
  assert.match(driver,/vehicle_color:registerColor\.value/);
  assert.match(driver,/\/api\/driver\/vehicle-color/);
  assert.match(server,/app\.post\("\/api\/driver\/vehicle-color"/);
});
test("客人通知與叫車頁顯示車型顏色",()=>{
  assert.match(server,/車型：\$\{cleanClaim\(driverClaim\.vehicle\)\}/);
  assert.match(server,/車輛顏色：\$\{cleanClaim\(driverClaim\.color\)\}/);
  assert.match(server,/vehicle: claim\.vehicle \|\| null/);
  assert.match(guest,/車型：\$\{order\.driver\.vehicle\}/);
  assert.match(guest,/車輛顏色：\$\{order\.driver\.color\}/);
  const msg=buildArrivalMessage({orderNoText:"OTZ-1",plate:"ABC-1234",color:"白色",vehicle:"Toyota Altis"});
  assert.match(msg,/車型：Toyota Altis/);
  assert.match(msg,/車輛顏色：白色/);
});
test("後台傳訊息司機網頁版看得到（聊天介面＋SSE＋未讀）",()=>{
  assert.match(driver,/id="chatCard"/);
  assert.match(driver,/data-chat=/);
  assert.match(driver,/後台訊息/);
  assert.match(driver,/\/api\/driver\/orders\/\$\{chatOrderId\}\/chat/);
  assert.match(driver,/d\.type==="chat_message"/);
  assert.match(driver,/chat_unread_count/);
  assert.match(server,/driver_assigned: Boolean\(order\.assigned_driver_id\)/);
});
