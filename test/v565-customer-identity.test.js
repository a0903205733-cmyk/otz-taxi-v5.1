import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseStoredCustomerLineId, maskLineUserId, customerIdentityKey,
  createLineProfileResolver, mergeDisplayNameCache,
  latestOrderByCustomer, sortAdminCustomers, filterAdminCustomers,
  buildAdminCustomers, CUSTOMER_DISPLAY_NAMES_SETTING
} from "../src/customer-identity.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const adminHtml = readFileSync(new URL("../public/admin/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));

const okProfile = name => ({
  ok: true, status: 200, json: async () => ({ displayName: name })
});

test("version 5.7.2 in package.json/package-lock/server", () => {
  assert.equal(pkg.version, "5.11.38");
  assert.equal(lock.version, "5.11.38");
  assert.equal(lock.packages[""].version, "5.11.38");
  assert.ok(pkg.scripts.test.includes("test/v565-customer-identity.test.js"));
  assert.match(serverSource, /V5\.11\.38 is running/u);
  assert.match(serverSource, /version: "5\.11\.38"/u);
});

test("stored id parsing: otz raw, ntr/syd prefix stripped; mask last 4", () => {
  assert.deepEqual(parseStoredCustomerLineId("U0123456789abcdefa1b2"),
    { fleet: "otz", userId: "U0123456789abcdefa1b2" });
  assert.deepEqual(parseStoredCustomerLineId("ntr:U0123456789abcdefa1b2"),
    { fleet: "ntr", userId: "U0123456789abcdefa1b2" });
  assert.deepEqual(parseStoredCustomerLineId("SYD:Uxyz"),
    { fleet: "syd", userId: "Uxyz" });
  assert.equal(maskLineUserId("U0123456789abcdefa1b2"), "…a1b2");
  assert.equal(maskLineUserId("ntr:U0123456789abcdefa1b2"), "…a1b2");
  assert.equal(maskLineUserId(""), null);
  assert.equal(customerIdentityKey("ntr", "ntr:Uabc"), "ntr:Uabc");
});

test("profile cache: second resolve does not hit LINE API; settings seed hits neither", async () => {
  let calls = 0;
  const updates = [];
  const resolver = createLineProfileResolver({
    getAccessToken: () => "token-otz",
    fetchImpl: async () => { calls++; return okProfile("小明"); },
    onCacheUpdate: update => updates.push(update)
  });
  const entry = { key: "otz:Uabc1234", fleet: "otz", userId: "Uabc1234" };
  const first = await resolver.resolveMany([entry]);
  assert.deepEqual(first.get("otz:Uabc1234"),
    { display_name: "小明", status: "ok" });
  assert.equal(calls, 1);
  assert.equal(updates[0]["otz:Uabc1234"].display_name, "小明");

  const second = await resolver.resolveMany([entry]);
  assert.equal(second.get("otz:Uabc1234").display_name, "小明");
  assert.equal(calls, 1, "第二次應命中記憶體快取");

  // 新程序以 settings 快取為種子：不打 API
  let seedCalls = 0;
  const seeded = createLineProfileResolver({
    getAccessToken: () => "token-otz",
    fetchImpl: async () => { seedCalls++; return okProfile("不該抓"); }
  });
  const fromSettings = await seeded.resolveMany([entry], {
    settingsCache: {
      "otz:Uabc1234": { display_name: "小明", fetched_at: new Date().toISOString() }
    }
  });
  assert.equal(fromSettings.get("otz:Uabc1234").display_name, "小明");
  assert.equal(seedCalls, 0);

  // 快取合併修剪
  const merged = mergeDisplayNameCache(
    { "otz:U1": { display_name: "舊", fetched_at: "2026-01-01T00:00:00Z" } },
    { "otz:U2": { display_name: "新", fetched_at: "2026-12-20T00:00:00Z" } }, 1);
  assert.deepEqual(Object.keys(merged), ["otz:U2"]);
});

test("three fleets use own token and stripped userId in profile URL", async () => {
  const seen = [];
  const tokens = { otz: "token-otz", ntr: "token-ntr", syd: "token-syd" };
  const resolver = createLineProfileResolver({
    getAccessToken: fleet => tokens[fleet],
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.Authorization });
      return okProfile("客人");
    }
  });
  const customers = [
    { id: 1, line_user_id: "Uotz0001wxyz", customer_type: "regular" },
    { id: 2, line_user_id: "ntr:Untr0002wxyz", customer_type: "regular" },
    { id: 3, line_user_id: "syd:Usyd0003wxyz", customer_type: "regular" }
  ];
  const list = await buildAdminCustomers({ customers, profileResolver: resolver });
  assert.equal(seen.length, 3);
  const byUrl = Object.fromEntries(seen.map(item => [item.url, item.auth]));
  assert.equal(byUrl["https://api.line.me/v2/bot/profile/Uotz0001wxyz"], "Bearer token-otz");
  assert.equal(byUrl["https://api.line.me/v2/bot/profile/Untr0002wxyz"], "Bearer token-ntr");
  assert.equal(byUrl["https://api.line.me/v2/bot/profile/Usyd0003wxyz"], "Bearer token-syd");
  assert.ok(seen.every(item => !/ntr%3A|syd%3A|ntr:|syd:/u.test(item.url)),
    "前綴須剝除後才呼叫");
  assert.deepEqual(list.map(c => c.fleet_brand).sort(),
    ["NTR車隊", "OTZ車隊", "SYD車隊"]);
});

test("name fetch failure / no token does not block list; negative cache", async () => {
  let calls = 0;
  const resolver = createLineProfileResolver({
    getAccessToken: fleet => (fleet === "syd" ? null : "token"),
    fetchImpl: async () => {
      calls++;
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  const list = await buildAdminCustomers({
    customers: [
      { id: 1, line_user_id: "Ufail0001aaaa", customer_type: "regular" },
      { id: 2, line_user_id: "syd:UnoToken02bbbb", customer_type: "vip" }
    ],
    profileResolver: resolver
  });
  assert.equal(list.length, 2);
  assert.ok(list.every(c => c.display_name === null &&
    c.display_name_status === "failed"));
  assert.equal(calls, 1, "無 token 不打 API");
  // 失敗負快取：短時間內重載不重打
  await buildAdminCustomers({
    customers: [{ id: 1, line_user_id: "Ufail0001aaaa", customer_type: "regular" }],
    profileResolver: resolver
  });
  assert.equal(calls, 1);
});

test("timeout and concurrency cap; over-limit entries pending then background-filled", async () => {
  // 逾時：fetch 永不回應也要在 timeout 附近回 failed，不卡列表
  const hanging = createLineProfileResolver({
    getAccessToken: () => "token",
    timeoutMs: 30,
    fetchImpl: () => new Promise(() => {})
  });
  const started = Date.now();
  const timedOut = await hanging.resolveMany([
    { key: "otz:Uhang", fleet: "otz", userId: "Uhang" }]);
  assert.equal(timedOut.get("otz:Uhang").status, "failed");
  assert.ok(Date.now() - started < 2000);

  // 整體 deadline：LINE 慢但未逾時，列表先回 pending 不等它，背景補完
  const slow = createLineProfileResolver({
    getAccessToken: () => "token",
    timeoutMs: 5000,
    deadlineMs: 30,
    fetchImpl: async () => {
      await new Promise(resolve => setTimeout(resolve, 120));
      return okProfile("慢客人");
    }
  });
  const slowStarted = Date.now();
  const pending = await slow.resolveMany([
    { key: "otz:Uslow", fleet: "otz", userId: "Uslow" }]);
  assert.equal(pending.get("otz:Uslow").status, "pending");
  assert.ok(Date.now() - slowStarted < 2000);
  await slow.whenIdle();
  const filled = await slow.resolveMany([
    { key: "otz:Uslow", fleet: "otz", userId: "Uslow" }]);
  assert.deepEqual(filled.get("otz:Uslow"),
    { display_name: "慢客人", status: "ok" });

  // 並發上限 + 單次上限：超過者 pending，背景補抓後命中快取
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const resolver = createLineProfileResolver({
    getAccessToken: () => "token",
    concurrency: 2,
    maxFetchesPerCall: 2,
    fetchImpl: async url => {
      calls++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      return okProfile(`客人${url.slice(-1)}`);
    }
  });
  const entries = [1, 2, 3, 4].map(n => ({
    key: `otz:U000${n}`, fleet: "otz", userId: `U000${n}`
  }));
  const first = await resolver.resolveMany(entries);
  assert.equal(first.get("otz:U0001").status, "ok");
  assert.equal(first.get("otz:U0003").status, "pending");
  assert.equal(first.get("otz:U0004").status, "pending");
  await resolver.whenIdle();
  assert.ok(maxActive <= 2, `並發 ${maxActive} 超過上限 2`);
  const second = await resolver.resolveMany(entries);
  assert.ok(entries.every(e => second.get(e.key).status === "ok"));
  assert.equal(calls, 4, "背景補抓後第二次全命中快取");
});

test("sorting: recent message newest first, no-message last by updated_at", async () => {
  const sorted = sortAdminCustomers([
    { id: 1, recent_message: null, updated_at: "2026-12-20T10:00:00Z" },
    { id: 2, recent_message: { content: "舊訊息", created_at: "2026-12-19T10:00:00Z" } },
    { id: 3, recent_message: { content: "新訊息", created_at: "2026-12-20T12:00:00Z" } },
    { id: 4, recent_message: null, updated_at: "2026-12-18T10:00:00Z",
      created_at: "2026-12-20T13:00:00Z" }
  ]);
  assert.deepEqual(sorted.map(c => c.id), [3, 2, 1, 4]);
});

test("search filter by display name / recent message; backend query too", async () => {
  const resolver = createLineProfileResolver({
    getAccessToken: () => "token",
    fetchImpl: async url => okProfile(url.endsWith("aaaa") ? "阿珠" : "阿國")
  });
  const input = {
    customers: [
      { id: 1, line_user_id: "U00000001aaaa", customer_type: "regular" },
      { id: 2, line_user_id: "ntr:U00000002bbbb", customer_type: "regular" }
    ],
    latestMessages: {
      "otz:U00000001aaaa": { content: "左營高鐵到東港", created_at: "2026-12-20T12:00:00Z" },
      "ntr:U00000002bbbb": { content: "小琉球接駁", created_at: "2026-12-20T11:00:00Z" }
    },
    profileResolver: resolver
  };
  const all = await buildAdminCustomers(input);
  assert.deepEqual(filterAdminCustomers(all, "阿珠").map(c => c.id), [1]);
  assert.deepEqual(filterAdminCustomers(all, "小琉球").map(c => c.id), [2]);
  assert.deepEqual(filterAdminCustomers(all, "東港").map(c => c.id), [1]);
  assert.equal(filterAdminCustomers(all, "").length, 2);
  assert.deepEqual((await buildAdminCustomers({ ...input, query: "阿國" }))
    .map(c => c.id), [2]);
});

test("admin list masks full LINE id, attaches status/recent order, stored display_name wins", async () => {
  let calls = 0;
  const resolver = createLineProfileResolver({
    getAccessToken: () => "token",
    fetchImpl: async () => { calls++; return okProfile("抓到的名字"); }
  });
  const fullId = "U0123456789abcdefa1b2";
  const list = await buildAdminCustomers({
    customers: [
      { id: 7, line_user_id: `ntr:${fullId}`, name: "陳先生", phone: "0900",
        customer_type: "vip", display_name: "欄位名字",
        updated_at: "2026-12-20T09:00:00Z" },
      { id: 8, line_user_id: "U999988887777c3d4", customer_type: "regular",
        updated_at: "2026-12-20T08:00:00Z" }
    ],
    settings: { [CUSTOMER_DISPLAY_NAMES_SETTING]: {} },
    latestMessages: {
      [`ntr:${fullId}`]: { content: "明天早上叫車", created_at: "2026-12-20T12:30:00Z" }
    },
    orders: [
      { id: 41, fleet: "ntr", customer_line_id: fullId, pickup: "東港碼頭",
        destination: "左營高鐵", status: "completed",
        created_at: "2026-12-19T08:00:00Z" },
      { id: 42, fleet: "ntr", customer_line_id: `ntr:${fullId}`,
        pickup: "潮州車站", destination: "東港碼頭", status: "pending",
        created_at: "2026-12-20T08:00:00Z" },
      { id: 43, fleet: "otz", customer_line_id: fullId, pickup: "不該對上",
        destination: "跨車隊", status: "pending",
        created_at: "2026-12-20T10:00:00Z" }
    ],
    profileResolver: resolver,
    isHumanOnly: fleet => fleet === "ntr",
    botPausedUntil: fleet => (fleet === "ntr" ? "2026-12-20T14:30:00.000Z" : null)
  });
  const [first] = list;
  assert.equal(first.id, 7, "最近訊息最新排最上");
  assert.equal(first.display_name, "欄位名字");
  assert.equal(first.fleet_brand, "NTR車隊");
  assert.equal(first.line_user_id_masked, "…a1b2");
  assert.equal(first.human_only, true);
  assert.equal(first.bot_paused_until, "2026-12-20T14:30:00.000Z");
  assert.equal(first.recent_message.content, "明天早上叫車");
  assert.equal(first.recent_order.order_no, "NTR-000042");
  assert.equal(first.recent_order.pickup, "潮州車站");
  assert.equal(first.recent_order.destination, "東港碼頭");
  assert.equal(calls, 1, "只有無 display_name 欄位者打 API");
  const serialized = JSON.stringify(list);
  assert.ok(!serialized.includes(fullId), "回應不得含完整 LINE id");
  assert.ok(!serialized.includes("U999988887777c3d4"));
  assert.ok(list.every(c => !("line_user_id" in c)));

  const latest = latestOrderByCustomer([
    { id: 1, customer_line_id: "Uabc", pickup: "A", destination: "B",
      created_at: "2026-12-20T01:00:00Z" }]);
  assert.equal(latest.get("otz:Uabc").order_no, "OTZ-000001");
});

test("server wiring: customers route, masked orders/settings, human-only by customer id", () => {
  assert.match(serverSource, /app\.get\("\/api\/admin\/customers"/u);
  assert.match(serverSource, /buildAdminCustomers\(\{/u);
  assert.match(serverSource, /customerProfileResolver/u);
  assert.match(serverSource, /getFleetChannelConfig\(fleet\)\.accessToken/u);
  assert.match(serverSource, /CUSTOMER_DISPLAY_NAMES_SETTING/u);
  // 訂單列表與 settings 回應不回完整 LINE id / 內部名單
  assert.match(serverSource, /customer_line_id_masked: maskLineUserId/u);
  assert.match(serverSource, /maskOrderForAdmin\(updated\)/u);
  assert.match(serverSource, /maskOrderForAdmin\(duplicate\)/u);
  assert.match(serverSource, /function publicSettings/u);
  assert.match(serverSource, /res\.json\(publicSettings\(/u);
  // 真人專屬/暫停仍以 customer id 操作（不受遮罩影響）
  assert.match(serverSource, /\/api\/admin\/customers\/:id\/human-only/u);
  assert.match(serverSource, /\/api\/admin\/customers\/:id\/bot-pause/u);
  assert.match(serverSource, /line_user_id_masked: maskLineUserId\(updatedLineUserId\)/u);
});

test("admin UI: search box, identity fields, failure label, no full id", () => {
  assert.match(adminHtml, /id="customerSearch"/u);
  assert.match(adminHtml, /搜尋顯示名稱／最近訊息關鍵字/u);
  assert.match(adminHtml, /customerMatchesSearch/u);
  assert.match(adminHtml, /名稱取得失敗/u);
  assert.match(adminHtml, /c\.display_name/u);
  assert.match(adminHtml, /c\.fleet_brand/u);
  assert.match(adminHtml, /c\.line_user_id_masked/u);
  assert.match(adminHtml, /c\.recent_order\.order_no/u);
  assert.match(adminHtml, /最近訂單/u);
  assert.match(adminHtml, /暫停至 /u);
  assert.ok(!adminHtml.includes("c.line_user_id)"), "前端不得讀完整 line_user_id");
  assert.ok(!/esc\(c\.line_user_id\)/u.test(adminHtml));
});
