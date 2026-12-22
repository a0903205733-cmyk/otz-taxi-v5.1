import test from "node:test";
import assert from "node:assert/strict";
import { assessIntakeConfidence, extractIntakeText, isPlaceLikePickup, parseIntakeMention } from "../src/group-intake.js";

const BOT = "main-bot";
const GID = "C0b0d5b3bce8b7d9cfe8eb2e133afeafa";
const mk = (text, mentionees) => ({
  destination: BOT,
  source: { type: "group", groupId: GID, userId: "sender" },
  message: { type: "text", text, mention: { mentionees } }
});

test("v5.11.24 地名+店名 @車隊標記偵測派單", () => {
  const text = "屏東 花漾年華小吃部\n@OTZ車隊 ";
  const event = mk(text, [{ type: "user", userId: BOT, index: 12, length: 6 }]);
  const parsed = parseIntakeMention(event, BOT);
  assert.ok(parsed?.pickup.includes("花漾年華小吃部"));
  assert.equal(assessIntakeConfidence(parsed), "high");
  assert.equal(isPlaceLikePickup("屏東 花漾年華小吃部"), true);
});

test("v5.11.24 @All 前綴偵測（mention type all 與文字 fallback）", () => {
  const withMeta = mk("@All \n屏東 花漾年華小吃部", [{ type: "all", index: 0, length: 4 }]);
  assert.ok(parseIntakeMention(withMeta, BOT)?.pickup.includes("花漾年華小吃部"));
  const textOnly = mk("@All 屏東 花漾年華小吃部", []);
  assert.ok(parseIntakeMention(textOnly, BOT)?.pickup.includes("花漾年華小吃部"));
  const fleetText = mk("屏東 花漾年華小吃部 @OTZ車隊", []);
  assert.ok(parseIntakeMention(fleetText, BOT)?.pickup.includes("花漾年華小吃部"));
});

test("v5.11.24 無標記一般聊天不誤判、追問不建單", () => {
  assert.equal(extractIntakeText(mk("屏東 花漾年華小吃部", []), BOT), null);
  assert.equal(parseIntakeMention(mk("@All 有車嗎", [{ type: "all", index: 0, length: 4 }]), BOT), null);
});
