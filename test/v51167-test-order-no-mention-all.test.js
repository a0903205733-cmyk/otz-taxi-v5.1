import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  TEST_DISPATCH_GROUP_ID, getTestDispatchGroupId, isTestDispatchOrder
} from "../src/group-intake.js";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const NORMAL_GROUP = "Cebe9050e93e50d49a29f58cdc28a2fe2";
const DEDICATED_GROUP = "C72bb1066c19a12f1655218370fb7f30a";

function loadDispatchMention() {
  const context = vm.createContext({
    normalizeLineText: text => String(text || ""),
    getTestDispatchGroupId, isTestDispatchOrder
  });
  for (const name of ["dispatchMentionAllForGroup", "stripDispatchMentionAll",
    "withDispatchMentionAll", "createDispatchTextMessage"]) {
    const start = server.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const next = server.slice(start + 1).search(/^(?:async )?function |^app\./m);
    vm.runInContext(server.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

test("v5.11.69 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.74");
});

test("test orders never mention all, normal orders still do", () => {
  const { dispatchMentionAllForGroup } = loadDispatchMention();
  // 測試單群組本身不 @All（取消/App 接走等通知也走這裡）。
  assert.equal(dispatchMentionAllForGroup(TEST_DISPATCH_GROUP_ID, {}), false);
  // 測試派單指令 options.isTest，即使誤派正式群組也不 @All。
  assert.equal(dispatchMentionAllForGroup(NORMAL_GROUP, { isTest: true }), false);
  // 測試單訂單的後續通知不 @All。
  assert.equal(dispatchMentionAllForGroup(NORMAL_GROUP,
    { order: { ride_details: "測試單" } }), false);
  assert.equal(dispatchMentionAllForGroup(NORMAL_GROUP,
    { order: { ride_details: "百回+30\n測試單" } }), false);
  // 反方向：一般訂單派正式群組維持 @All，專用群組維持不 @All。
  assert.equal(dispatchMentionAllForGroup(NORMAL_GROUP,
    { order: { ride_details: "服務類型：叫車" } }), true);
  assert.equal(dispatchMentionAllForGroup(NORMAL_GROUP, {}), true);
  assert.equal(dispatchMentionAllForGroup(DEDICATED_GROUP, {}), false);
});

test("test dispatch message is plain text without @All", () => {
  const { createDispatchTextMessage } = loadDispatchMention();
  const testMessage = createDispatchTextMessage(
    "@All\n【OTZ車隊】測試單 OTZ-000123 60/20/2\n上車:東港碼頭", false);
  assert.equal(testMessage.type, "text");
  assert.equal(testMessage.substitution, undefined);
  assert.doesNotMatch(testMessage.text, /@All|\{all\}/u);
  assert.match(testMessage.text, /^【OTZ車隊】測試單/u);

  const normalMessage = createDispatchTextMessage(
    "【OTZ車隊】 OTZ-000124 60/20/2\n上車:東港碼頭", true);
  assert.equal(normalMessage.type, "textV2");
  assert.equal(normalMessage.substitution.all.mentionee.type, "all");
});

test("both dispatch push layers apply the no-mention-all rule", () => {
  assert.match(server, /dispatchMentionAllForGroup\(groupId, options\)/u);
  assert.equal(
    (server.match(/dispatchMentionAllForGroup\(groupId, options\)/gu) || []).length, 2);
  // 後台 dispatch-test 開頭「測試單」也帶 isTest。
  assert.match(server, /pushDispatchLineMessages\(groupIds, text, \{ isTest \}\)/u);
});
