import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { AsyncLocalStorage } from "node:async_hooks";
import { askAiCustomerService } from "../src/ai.js";
import { getRouteBetweenLocations, getPickupEtaMinutes } from "../src/maps.js";
import { normalizeFleet, fleetCustomerLineId } from "../src/fleets.js";
import { orderNo } from "../src/messages.js";

// v5.6.3 十輪嚴格測試第 9-10 輪回歸：
// 第9輪 併發競態（雙司機接單/確認取消競態/取消完成競態）與
// DB/LINE/Google/Gemini 失敗降級（不假裝成功、不重複派單）；
// 第10輪 總回歸守門（版號/test script/條件更新不回退）。
// 情境皆去識別化。

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");
const mapsSource = readFileSync(new URL("../src/maps.js", import.meta.url), "utf8");
const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const DEDICATED = "C72bb1066c19a12f1655218370fb7f30a";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function loadFunctions(context, names) {
  for (const name of names) {
    const start = serverSource.search(
      new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
    assert.ok(start >= 0, name);
    const rest = serverSource.slice(start + 1);
    const next = rest.search(
      /^(?:async\s+)?function |^app\.|^subscribeToFleetChanges|^const |^let /m);
    vm.runInContext(
      serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  }
  return context;
}

// ---- 第9輪：同時兩司機接單（不同派單群平行）只結案一次 ----

test("round9: two drivers claim in parallel, exactly one completes", async () => {
  const replies = [];
  let order = { id: 123, fleet: "otz", status: "pending", customer_line_id: "cust" };
  let completions = 0;
  const context = loadFunctions(vm.createContext({
    console: { error() {} },
    getDispatchGroupIds: () => ["G1", "G2", DEDICATED],
    isIntakeGroup: () => false,
    findDispatchQuotedOrder: async () => null,
    getOrder: async () => { await delay(5); return { ...order }; },
    completeDispatchOrder: async () => {
      await delay(5);
      // 模擬 DB 條件更新：檢查與寫入同一原子步驟
      if (order.status !== "pending") return null;
      order = { ...order, status: "completed", completed_at: "now" };
      completions += 1;
      return { ...order };
    },
    clearDispatchSearchPromptForOrder() {},
    createAuditLog: async () => {},
    notifyCustomer: async () => {},
    getLineNickname: async () => "driver",
    logLinePushError() {},
    orderNo,
    formatIntakeDispatch: () => null,
    reply: async (_t, text) => replies.push(text),
    replyMentionUser: async (_t, _u, _n, text) => replies.push(text)
  }), ["handleDispatchBotTagged", "normalizeMainBotMention",
    "isOnlyDispatchBotMention", "parseDispatchCompletionText",
    "parseDispatchCompletionSegment", "isDispatchArrivalText"]);
  const event = groupId => ({
    replyToken: "r", destination: "bot",
    source: { type: "group", groupId, userId: `driver-${groupId}` },
    message: { type: "text", text: "OTZ-000123 1234/白/12",
      mention: { mentionees: [{ type: "user", userId: "bot", isSelf: true, index: 0, length: 0 }] } }
  });
  await Promise.all([
    context.handleDispatchBotTagged(event("G1"), "OTZ-000123 1234/白/12"),
    context.handleDispatchBotTagged(event("G2"), "OTZ-000123 1234/白/12")
  ]);
  assert.equal(completions, 1);
  assert.equal(order.status, "completed");
  assert.equal(replies.filter(text => text.includes("紀錄完成")).length, 1, replies.join("|"));
  assert.ok(replies.some(text => /已記錄完成|狀態已變更|不接受第二位/u.test(text)),
    replies.join("|"));
});

// ---- 第9輪：客人連點確認 vs 取消競態，只派一次或只取消 ----

function postbackHarness(options = {}) {
  const replies = [];
  let order = { id: 10, fleet: "otz", status: "awaiting_customer",
    customer_line_id: "owner", pickup: "東港", destination: "左營高鐵",
    ride_details: null };
  let dispatchCount = 0;
  const context = loadFunctions(vm.createContext({
    console: { error() {} }, URLSearchParams,
    currentFleet: () => "otz", normalizeFleet, fleetCustomerLineId,
    getOrder: async () => { await delay(3); return { ...order }; },
    updateOrder: async (_id, values) => { order = { ...order, ...values }; return { ...order }; },
    updateOrderIfStatus: async (_id, expected, values) => {
      await delay(3);
      if (options.updateFails) throw new Error("DB down");
      if (order.status !== expected) return null;
      order = { ...order, ...values }; return { ...order };
    },
    clearPendingQuoteOrder() {}, clearDispatchSearchPromptForOrder() {},
    createAuditLog: async () => {},
    pushOrderToDispatchGroup: async () => {
      dispatchCount += 1;
      if (options.dispatchFails) throw new Error("LINE push failed");
      return true;
    },
    scheduleDispatchSearchNotice() {},
    isBlacklistedLineCustomer: async () => false,
    getRecentRideDispatch: () => null,
    rememberRecentRideDispatch() {},
    reply: async (_t, text) => replies.push(text),
    orderNo: o => `OTZ-${String(o.id).padStart(6, "0")}`,
    formatCustomerRideSummary: () => "摘要",
    getRideSearchNotice: () => "尋車中提示",
    logLinePushError() {}
  }), ["isOrderOwnedByEvent", "handlePostback"]);
  const event = action => ({ type: "postback",
    postback: { data: `action=${action}&id=10` },
    source: { type: "user", userId: "owner" }, replyToken: "r" });
  return { context, replies, event,
    getOrder: () => order, getDispatchCount: () => dispatchCount };
}

test("round9: confirm vs cancel race resolves once, never both", async () => {
  const h = postbackHarness();
  await Promise.all([
    h.context.handlePostback(h.event("confirm")),
    h.context.handlePostback(h.event("cancel"))
  ]);
  const final = h.getOrder().status;
  assert.ok(["pending", "cancelled"].includes(final), final);
  assert.equal(h.getDispatchCount(), final === "pending" ? 1 : 0);
  assert.ok(h.replies.some(text => text.includes("已處理")), h.replies.join("|"));
  assert.ok(!(h.replies.some(text => text.includes("叫車已確認")) &&
    h.replies.some(text => text.includes("已取消訂單"))), h.replies.join("|"));
});

test("round9: LINE dispatch push failure is disclosed, not fake success", async () => {
  const h = postbackHarness({ dispatchFails: true });
  await h.context.handlePostback(h.event("confirm"));
  assert.equal(h.getOrder().status, "pending");
  assert.match(h.replies.at(-1), /派單群組通知.*失敗/u);
  assert.ok(!h.replies.at(-1).includes("已進入派單系統"));
});

test("round9: postback DB update failure replies failure, no dispatch", async () => {
  const h = postbackHarness({ updateFails: true });
  await h.context.handlePostback(h.event("confirm"));
  assert.equal(h.getDispatchCount(), 0);
  assert.match(h.replies.at(-1), /叫車確認失敗/u);
  assert.ok(!h.replies.at(-1).includes("叫車已確認"));
});

// ---- 第9輪：取消與完成競態（尋車回 2 vs 司機完成） ----

test("round9: cancel-search vs completion race keeps single final state", async () => {
  const replies = [];
  let order = { id: 7, fleet: "otz", status: "pending",
    customer_line_id: "cust", pickup: "東港" };
  const conditional = async (_id, expected, values) => {
    await delay(3);
    if (order.status !== expected) return null;
    order = { ...order, ...values }; return { ...order };
  };
  const context = loadFunctions(vm.createContext({
    console: { error() {} },
    getOrder: async () => ({ ...order }),
    updateOrderIfStatus: conditional,
    updateOrder: async (_id, values) => { order = { ...order, ...values }; return { ...order }; },
    clearPendingDispatchSearchPrompt() {},
    clearDispatchSearchPromptForOrder() {},
    createAuditLog: async () => {},
    pushDispatchLineMessages: async () => { throw new Error("LINE down"); },
    getDispatchGroupIds: () => ["G1"],
    sanitizeDispatchField: value => value,
    logLinePushError() {},
    reply: async (_t, text) => replies.push(text),
    orderNo: o => `OTZ-${String(o.id).padStart(6, "0")}`
  }), ["cancelDispatchSearch"]);
  const event = { replyToken: "r", source: { type: "user", userId: "cust" } };
  // 司機完成與客人取消同時搶 pending：條件更新只讓一邊成功
  const [, completed] = await Promise.all([
    context.cancelDispatchSearch(event, { orderId: 7 }),
    conditional(7, "pending", { status: "completed", completed_at: "now" })
  ]);
  assert.ok(["cancelled", "completed"].includes(order.status), order.status);
  if (order.status === "cancelled") {
    assert.equal(completed, null);
    // 派單群通知失敗須揭露，不假裝已通知
    assert.match(replies.at(-1), /已取消訂單.*通知未確認送達/su);
  } else {
    assert.match(replies.at(-1), /已處理|已完成/u);
    assert.ok(!replies.at(-1).includes("已取消訂單"));
  }
});

// ---- 第9輪：DB select/update 失敗降級（文字取消） ----

function cancelIntentHarness(options = {}) {
  const replies = [];
  const context = loadFunctions(vm.createContext({
    console: { error() {} },
    currentFleet: () => "otz", normalizeFleet, fleetCustomerLineId,
    orderFleet: () => "otz",
    listOrders: async () => {
      if (options.selectFails) throw new Error("DB select down");
      return [{ id: 1, status: "pending", customer_line_id: "U1",
        pickup: "東港", created_at: "2026-01-01" }];
    },
    updateOrderIfStatus: async (_id, _expected, values) => {
      if (options.updateFails) throw new Error("DB update down");
      return { id: 1, status: values.status, pickup: "東港" };
    },
    updateOrder: async () => { throw new Error("unused"); },
    clearDispatchSearchPromptForOrder() {}, clearPendingQuoteOrder() {},
    createAuditLog: async () => {},
    pushDispatchLineMessages: async () => {},
    getDispatchGroupIds: () => ["G1"],
    sanitizeDispatchField: value => value,
    logLinePushError() {},
    getLineSourceKey: () => "k",
    startHumanHandoff: async () => {},
    reply: async (_t, text) => replies.push(text),
    orderNo: o => `OTZ-${String(o.id ?? o).padStart(6, "0")}`
  }), ["handleCustomerCancelIntent"]);
  const event = { replyToken: "r", source: { type: "user", userId: "U1" } };
  return { context, replies, event };
}

test("round9: text-cancel DB select/update failures never claim cancelled", async () => {
  for (const options of [{ selectFails: true }, { updateFails: true }]) {
    const h = cancelIntentHarness(options);
    await h.context.handleCustomerCancelIntent(h.event);
    assert.equal(h.replies.length, 1, JSON.stringify(options));
    assert.match(h.replies[0], /取消尚未完成|無法確認訂單狀態/u);
    assert.ok(!h.replies[0].includes("已取消訂單"), h.replies[0]);
  }
  const ok = cancelIntentHarness();
  await ok.context.handleCustomerCancelIntent(ok.event);
  assert.match(ok.replies.at(-1), /已取消訂單/u);
});

// ---- 第9輪：報價卡改車型競態/DB 失敗 ----

test("round9: quote vehicle change conditional on awaiting, DB fail disclosed", async () => {
  for (const mode of ["raced", "dbfail", "ok"]) {
    const replies = [];
    let order = { id: 2, status: "awaiting_customer", passengers: 1, ride_details: "" };
    const context = loadFunctions(vm.createContext({
      console: { error() {} },
      getPendingQuoteOrder: () => ({ orderId: 2, baseEstimatedFare: 100,
        requirement: {}, createdAt: Date.now() }),
      getOrder: async () => ({ ...order }),
      clearPendingQuoteOrder() {}, rememberPendingVehicleRequirement() {},
      rememberFareQuoteIntent() {},
      mergeVehicleRequirement: (a, b) => ({ ...a, ...b }),
      fleetSurcharge: () => ({ total: 350 }),
      computeVehicleSurcharge: () => ({ total: 350 }),
      mergeRideDetailsWithVehicle: () => "七人座",
      vehicleRequirementLabel: () => "七人座",
      formatSurchargeLines: () => ["+350"],
      updateOrderIfStatus: async (_id, expected, values) => {
        if (mode === "dbfail") throw new Error("DB down");
        if (mode === "raced") order = { ...order, status: "cancelled" };
        if (order.status !== expected) return null;
        order = { ...order, ...values }; return { ...order };
      },
      updateOrder: async (_id, values) => { order = { ...order, ...values }; return { ...order }; },
      reply: async (_t, text) => replies.push(text),
      replyMessages: async (_t, messages) => replies.push(messages),
      quoteFlex: o => ({ type: "flex", o }),
      cachedSettings: {}
    }), ["replyQuoteVehicleChange"]);
    await context.replyQuoteVehicleChange(
      { replyToken: "r", source: { type: "user", userId: "U1" } },
      { sevenSeater: true });
    if (mode === "raced") {
      assert.match(String(replies.at(-1)), /已處理/u);
      assert.equal(order.ride_details, "");
    } else if (mode === "dbfail") {
      assert.match(String(replies.at(-1)), /無法更新車型需求/u);
    } else {
      assert.equal(order.estimated_fare, 450);
    }
  }
});

// ---- 第9輪：待確認回 1 設定讀取失敗保留 pending ----

test("round9: pending confirm settings failure keeps pending for retry", async () => {
  const replies = [];
  let confirmation = { parsed: { pickup: "東港", destination: "左營高鐵" },
    createdAt: Date.now() };
  let settingsFail = true;
  const created = [];
  const { isHumanServiceRequest, isOversizeVehicleOrBargainRequest,
    shouldEscalateByRule } = await import("../src/ai.js");
  const { isPaymentNoticeText } = await import("../src/parser.js");
  const context = loadFunctions(vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    currentFleet: () => "otz",
    loadSettings: async () => {
      if (settingsFail) throw new Error("DB select down");
      return {};
    },
    listSettings: async () => ({}),
    isDispatchBotTagged: () => false,
    extractMapsLink: () => null,
    isHumanServiceRequest, isOversizeVehicleOrBargainRequest, shouldEscalateByRule,
    isPaymentNoticeText,
    getPendingRideConfirmation: () => confirmation,
    clearPendingRideConfirmation: () => { confirmation = null; },
    getPendingDispatchSearchPrompt: () => null,
    clearPendingRideFormState() {}, clearPendingMapsPickup() {},
    createLineRideOrder: async (_e, parsed, _q, _s, options) => {
      created.push(parsed);
      options?.onOrderCreated?.({ id: 1 });
    },
    replyEscalationByRule: async () => replies.push("escalate"),
    reply: async (_t, text) => replies.push(text)
  }), ["isCustomerCancelIntent", "isFareQuoteKeyword",
    "isFareQuoteInlineRequest", "handleText", "continueVerifiedRoute"]);
  const event = text => ({ type: "message", message: { type: "text", text },
    source: { type: "user", userId: "u1" }, replyToken: "r" });
  await context.handleText(event("1"));
  assert.equal(created.length, 0);
  assert.ok(confirmation, "pending must survive settings failure");
  assert.match(replies.at(-1), /叫車尚未建立/u);
  settingsFail = false;
  await context.handleText(event("1"));
  assert.equal(created.length, 1);
  assert.equal(confirmation, null, "pending cleared after order created");
});

// ---- 第9輪：未預期例外不沉默（handleLineEvent 降級回覆） ----

test("round9: unexpected handler failure replies degradation, not silence", async () => {
  const replies = [];
  const context = loadFunctions(vm.createContext({
    console: { error() {} },
    AsyncLocalStorage,
    lineEventContext: new AsyncLocalStorage(),
    lineEventQueues: new Map(),
    normalizeFleet,
    handleLineEventInner: async () => { throw new Error("DB exploded"); },
    reply: async (_t, text) => replies.push(text)
  }), ["handleLineEvent"]);
  await context.handleLineEvent({
    type: "message", message: { type: "text", text: "東港到左營" },
    source: { type: "user", userId: "u1" }, replyToken: "r"
  }, "otz");
  assert.equal(replies.length, 1);
  assert.match(replies[0], /系統處理異常.*請勿重複傳送/su);
});

// ---- 第9輪：靜音名單併發讀-改-寫不遺失 ----

test("round9: concurrent mute updates do not overwrite each other", async () => {
  let stored = [];
  const context = loadFunctions(vm.createContext({
    console: { error() {} },
    settingsWriteQueue: Promise.resolve(),
    LINE_MUTED_SOURCES_SETTING: "muted_line_sources",
    HUMAN_HANDOFF_AUTO_RESUME_MS: 180000,
    loadSettings: async () => { await delay(5); return { muted_line_sources: stored }; },
    parseMutedLineSources: (value, nowMs = Date.now()) => new Map((Array.isArray(value) ? value : [])
      .filter(e => e && typeof e === "object" && Date.parse(e.until || "") > nowMs)
      .map(e => [e.key, Date.parse(e.until)])),
    updateSetting: async (_key, value) => { await delay(5); stored = [...value]; }
  }), ["withSettingsWriteLock", "setLineSourceMuted"]);
  await Promise.all([
    context.setLineSourceMuted("otz:user:a", true),
    context.setLineSourceMuted("otz:user:b", true),
    context.setLineSourceMuted("ntr:user:c", true)
  ]);
  assert.deepEqual(stored.map(e => e.key).sort(),
    ["ntr:user:c", "otz:user:a", "otz:user:b"]);
  assert.ok(stored.every(e => Date.parse(e.until) > Date.now()));
});

// ---- 第9輪：Google Routes timeout / 失敗降級 ----

test("round9: Google Routes requests carry timeout signal and degrade", async () => {
  assert.equal((mapsSource.match(/AbortSignal\.timeout/gu) || []).length, 2);
  const originalFetch = globalThis.fetch;
  const signals = [];
  try {
    globalThis.fetch = async (_url, init) => {
      signals.push(init.signal);
      return { ok: true, text: async () => JSON.stringify({
        routes: [{ distanceMeters: 12000, duration: "1500s", staticDuration: "1400s" }]
      }) };
    };
    const route = await getRouteBetweenLocations(
      { latitude: 22.46, longitude: 120.45 },
      { latitude: 22.68, longitude: 120.31 }, "test-key", {});
    assert.equal(route.distanceKm, 12);
    const eta = await getPickupEtaMinutes(22.46, 120.45,
      { latitude: 22.47, longitude: 120.46 }, "test-key");
    assert.equal(eta.durationMin, 25);
    assert.ok(signals.every(signal => signal instanceof AbortSignal));
    // Google timeout/連線失敗：拋錯由呼叫端降級，不回假路線
    globalThis.fetch = async () => {
      const error = new Error("The operation was aborted");
      error.name = "TimeoutError";
      throw error;
    };
    await assert.rejects(getRouteBetweenLocations(
      { latitude: 22.46, longitude: 120.45 },
      { latitude: 22.68, longitude: 120.31 }, "test-key", {}));
    await assert.rejects(getPickupEtaMinutes(22.46, 120.45,
      { latitude: 22.47, longitude: 120.46 }, "test-key"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---- 第9輪：Gemini timeout 降級為 null（交規則/真人，不假裝） ----

test("round9: Gemini timeout returns null quickly", async () => {
  const started = Date.now();
  const out = await askAiCustomerService({ text: "東港到左營多少錢" }, {
    env: { GEMINI_API_KEY: "test-key" },
    timeoutMs: 30,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    })
  });
  assert.equal(out, null);
  assert.ok(Date.now() - started < 2000, "must not hang");
});

// ---- 第9-10輪：API/DB 降級守門（source 斷言防回退） ----

test("round9: API success paths do not fake-fail on LINE notify errors", () => {
  // 後台 action 原引用不存在的 req.driver，成功後回 500
  const adminAction = serverSource.slice(
    serverSource.indexOf('"/api/admin/orders/:id/action"'),
    serverSource.indexOf('"/api/admin/orders/:id/fare"'));
  assert.ok(!adminAction.includes("req.driver."), adminAction.slice(0, 200));
  assert.match(adminAction, /notification_failed/u);
  assert.ok((serverSource.match(/notification_failed: notificationFailed/gu) || [])
    .length >= 4, "assign/action/claim/driver-action");
  // 收款：payment 已建立後 receipt 失敗不可回滾造成重複收款
  assert.match(serverSource, /if \(claimed && !paymentCreated\)/u);
  assert.match(serverSource, /補開收據，不重複建 payment/u);
  // 改車資條件更新防收款競態
  assert.match(serverSource, /updateOrderFareIfUnpaid\(order\.id, amount\)/u);
  assert.match(dbSource, /export async function updateOrderFareIfUnpaid/u);
});

test("round9: DB timeout, narrow fleet retry, intake source guard", () => {
  assert.match(dbSource, /AbortSignal\.timeout\(DB_TIMEOUT_MS\)/u);
  assert.match(dbSource, /global: \{ fetch: fetchWithTimeout \}/u);
  // fleet 重試只限欄位不存在類錯誤
  assert.match(dbSource, /column\|schema cache/u);
  assert.ok(!/values\?\.fleet && \/fleet\/iu/u.test(dbSource));
  // Intake 來源寫入失敗仍派單，不留孤兒單
  assert.match(serverSource, /intakeSourceFailed = true/u);
  assert.match(serverSource, /來源紀錄失敗，取消請以單號人工處理/u);
  // LINE SDK 推播/回覆 timeout
  assert.ok((serverSource.match(/withLineTimeout\(/gu) || []).length >= 5);
  // 建單後失敗不誤報未建立
  assert.match(serverSource, /訂單已建立：.*請勿重複叫車/su);
  assert.match(serverSource, /尚未建立訂單，請稍後再試/u);
});

test("round10: version and test script include round910 suite", () => {
  assert.equal(packageJson.version, "5.11.81");
  assert.ok(packageJson.scripts.test.includes("test/v563-round910.test.js"));
  assert.ok(packageJson.scripts.test.includes("test/v563-round78.test.js"));
  // 條件更新守門：確認/取消/完成/收款皆不得回退無條件 update
  for (const pattern of [
    /updateOrderIfStatus\(id, "awaiting_customer", \{ status: "pending" \}\)/u,
    /completeDispatchOrder\(order\.id\)/u,
    /updateOrderIfUnpaid\(order\.id/u
  ]) assert.match(serverSource, pattern);
});
