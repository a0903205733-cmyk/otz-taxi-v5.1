import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyNonLocationPhrase, extractSinglePickupCandidate,
  hasExplicitRideSignal, isShortAckText, parseRideRequest,
  parseRideFormSubmission, resolvePendingPickupRoute
} from "../src/parser.js";

// v5.11.77 每日檢討（2027-01-01）：
// (1)「沒事 好 謝謝😊」等下車點時被當下車地點驗證失敗轉真人；
// (2)「稍等我一下喔/等我一下喔/掃等我一下喔」漏網走 AI＋轉真人；
// (3) pending 單一上車點時明確新路線被忽略新上車點、
//     「從X到這裡」把這裡當下車點；
// (4)「從義大世界往油廠國小」只抓成單一上車點。
// 反方向：真地點/真路線不誤殺、含「往」敘事句不誤拆、
// 正常叫車與問價不受影響。未打 Google、未派單。

test("v5.11.77 version", () => {
  const pkg = JSON.parse(readFileSync(
    new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "5.11.78");
});

test("compound thanks with emoji is ack, not a destination", () => {
  for (const text of ["沒事 好 謝謝😊", "沒事，謝謝", "沒關係 好 謝謝",
    "沒關係，謝謝你", "沒事好", "沒事 好的", "不要緊，謝謝🙏"]) {
    assert.equal(isShortAckText(text), true, text);
    assert.equal(classifyNonLocationPhrase(text)?.kind, "ack", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text), {}),
      false, text);
  }
});

test("waiting phrases stay silent progress", () => {
  for (const text of ["稍等我一下喔", "等我一下喔", "掃等我一下喔",
    "稍等一下喔", "等一下喔", "稍等我一下", "等我一下下喔",
    "稍等一下😊"]) {
    assert.equal(classifyNonLocationPhrase(text)?.kind, "progress", text);
    assert.equal(extractSinglePickupCandidate(text, { formPending: true }),
      null, text);
  }
  // 既有 dispatch 短語不變
  assert.equal(classifyNonLocationPhrase("稍等")?.kind, "dispatch");
});

test("explicit new route overrides pending pickup", () => {
  const labeled = "上車地點潮州溜冰場\n下車楠梓葵西酒食";
  const form = parseRideFormSubmission(labeled);
  assert.deepEqual(
    resolvePendingPickupRoute(parseRideRequest(labeled), "舊上車點",
      { labeledForm: Boolean(form.pickup && form.destination) }),
    { pickup: "潮州溜冰場", destination: "楠梓葵西酒食",
      pickupIsPending: false, destinationIsPending: false,
      explicitRoute: true });
  // 非標籤雙邊路線同理以新路線為準
  assert.deepEqual(
    resolvePendingPickupRoute(
      parseRideRequest("潮州溜冰場到楠梓葵西酒食"), "舊上車點"),
    { pickup: "潮州溜冰場", destination: "楠梓葵西酒食",
      pickupIsPending: false, destinationIsPending: false,
      explicitRoute: true });
});

test("deictic destination uses pending as destination", () => {
  assert.deepEqual(
    resolvePendingPickupRoute(
      parseRideRequest("請問從潮州溜冰場到這裡"), "楠梓葵西酒食"),
    { pickup: "潮州溜冰場", destination: "楠梓葵西酒食",
      pickupIsPending: false, destinationIsPending: true,
      explicitRoute: false });
  assert.deepEqual(
    resolvePendingPickupRoute(
      parseRideRequest("從潮州溜冰場到那裡多少錢"), "楠梓葵西酒食"),
    { pickup: "潮州溜冰場", destination: "楠梓葵西酒食",
      pickupIsPending: false, destinationIsPending: true,
      explicitRoute: false });
  // 對稱：從這裡到X，pending 作上車點
  assert.deepEqual(
    resolvePendingPickupRoute(
      parseRideRequest("從這裡到左營高鐵"), "東港碼頭"),
    { pickup: "東港碼頭", destination: "左營高鐵",
      pickupIsPending: true, destinationIsPending: false,
      explicitRoute: false });
});

test("non-route pending replies are not new routes", () => {
  for (const text of ["左營高鐵", "服務範圍到哪", "營業到幾點",
    "我家到這裡", "沒事 好 謝謝😊", "稍等我一下喔"]) {
    assert.equal(
      resolvePendingPickupRoute(parseRideRequest(text), "舊上車點"),
      null, text);
  }
});

test("wang route splits pickup and destination", () => {
  assert.deepEqual(
    (({ pickup, destination }) => ({ pickup, destination }))(
      parseRideRequest("從義大世界往油廠國小")),
    { pickup: "義大世界", destination: "油廠國小" });
  assert.deepEqual(
    (({ pickup, destination }) => ({ pickup, destination }))(
      parseRideRequest("義大世界往油廠國小")),
    { pickup: "義大世界", destination: "油廠國小" });
  assert.deepEqual(
    (({ pickup, destination }) => ({ pickup, destination }))(
      parseRideRequest("東港往左營高鐵多少錢")),
    { pickup: "東港", destination: "左營高鐵" });
  assert.equal(hasExplicitRideSignal("從義大世界往油廠國小",
    parseRideRequest("從義大世界往油廠國小"), {}), true);
});

test("narrative wang sentences are not split as routes", () => {
  for (const text of ["往前走", "一直往前走", "客人往左營去了",
    "車子往左營開", "方向往左", "請往前走"]) {
    assert.equal(parseRideRequest(text).destination, "", text);
  }
});

test("real places and routes are not swallowed", () => {
  for (const text of ["通知路", "有間餐廳", "鎮海宮"]) {
    assert.equal(classifyNonLocationPhrase(text), null, text);
    assert.equal(isShortAckText(text), false, text);
  }
  // 「沒事」開頭帶真路線不整句吞掉，路線照常解析
  assert.equal(classifyNonLocationPhrase("沒事，東港到左營高鐵"), null);
  assert.deepEqual(
    (({ pickup, destination }) => ({ pickup, destination }))(
      parseRideRequest("沒事，東港到左營高鐵")),
    { pickup: "東港", destination: "左營高鐵" });
  for (const text of ["東港到左營高鐵", "東港到潮州多少錢"]) {
    assert.equal(hasExplicitRideSignal(text, parseRideRequest(text), {}),
      true, text);
  }
});

test("server wires pending guard and new-route resolution", () => {
  const serverSource = readFileSync(
    new URL("../src/server.js", import.meta.url), "utf8");
  // 等下車點時 ack/progress 靜默保留 pending，不計失敗不轉真人
  assert.match(serverSource,
    /\["ack", "progress"\]\.includes\(pendingPhrase\.kind\)/u);
  // 明確新路線雙邊驗證，指示詞邊沿用 pending 已驗證結果
  assert.match(serverSource, /resolvePendingPickupRoute\(parsedTextEarly/u);
  assert.match(serverSource, /pendingRoute\.destinationIsPending/u);
  assert.match(serverSource, /validateRideLocations\(\{\s*pickup: pendingRoute\.pickup/u);
});
