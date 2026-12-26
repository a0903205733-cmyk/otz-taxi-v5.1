import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  extractSingleAddressPickup, extractSinglePickupCandidate,
  classifyNonLocationPhrase, hasExplicitRideSignal
} from "../src/parser.js";
import { toTraditionalLabel } from "../src/locations.js";

// v5.11.47 每日檢討（2026-12-24，依 12-23 去識別化紀錄）：
// (1)「完整地址\n店名」被黏成一串驗證失敗轉真人；
// (2)「叫車系統無法處理喔」被當上車地點；
// (3) Google 回簡體 formatted 直接秀給客人（屏东县…）。

const ADDR = "屏東縣東港鎮共和街12號";

test("v5.11.47 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.61");
});

test("address line + shop name line extracts the address", () => {
  assert.equal(extractSingleAddressPickup(`${ADDR}\n東津薑母鴨`), ADDR);
  assert.equal(extractSingleAddressPickup(`東津薑母鴨\n${ADDR}`), ADDR);
  const cand = extractSinglePickupCandidate(`${ADDR}\n東津薑母鴨`,
    { formPending: true });
  assert.equal(cand.pickup, ADDR);
  assert.equal(cand.explicit, true);
});

test("two addresses or address + destination line stay unextracted", () => {
  assert.equal(extractSingleAddressPickup(
    `${ADDR}\n屏東縣潮州鎮延平路1號`), null);
  assert.equal(extractSingleAddressPickup(`${ADDR}\n下車：左營高鐵`), null);
  assert.equal(extractSingleAddressPickup(`${ADDR}\n到左營高鐵`), null);
});

test("system-failure complaint is not a pickup place", () => {
  for (const text of ["叫車系統無法處理喔", "系統無法處理", "網頁打不開",
    "連結點不了", "無法下單", "表單沒反應"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "complaint", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
    assert.equal(hasExplicitRideSignal(text, {}, { formPending: true }),
      false, text);
  }
});

test("real places are not swallowed by complaint patterns", () => {
  for (const text of ["通知路", "系統路", "東港鎮海宮", ADDR]) {
    assert.notEqual(classifyNonLocationPhrase(text)?.kind, "complaint", text);
  }
  assert.equal(extractSingleAddressPickup(ADDR), ADDR);
});

test("display label converts simplified Google formatted to traditional", () => {
  assert.equal(
    toTraditionalLabel("屏东县新园乡盐埔村圣心路106巷2号"),
    "屏東縣新園鄉鹽埔村聖心路106巷2號");
  assert.equal(toTraditionalLabel(ADDR), ADDR);
});
