import test from "node:test";import assert from "node:assert";import fs from "node:fs";
test("guest quote modal flow",()=>{const s=fs.readFileSync("public/guest/index.html","utf8");assert.match(s,/我想叫車/);assert.match(s,/quoteModal/);assert.match(s,/確認下單/);assert.match(s,/取消，返回修改/);});
import { buildGuestRideDetails } from "../src/guest.js";
import { vehicleRequirementLabel } from "../src/vehicle-surcharge.js";
test("dispatch dedup and vehicle label",()=>{
  const d=buildGuestRideDetails({service_label:"叫車",adults:1,children:0,option_labels:["無煙車"],needs:"無煙車"}, "x");
  assert.equal((d.match(/無煙車/g)||[]).length,1);
  assert.equal(vehicleRequirementLabel({vehicleType:null,passengers:1}),"");
  assert.equal(vehicleRequirementLabel({vehicleType:"suv",passengers:1}),"指定休旅車");
});
