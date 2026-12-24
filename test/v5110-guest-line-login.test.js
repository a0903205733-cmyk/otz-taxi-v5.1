import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  lineLoginConfig, buildLineAuthorizeUrl, validateLineIdTokenClaims,
  resolveLineGuestAccount, parseGuestAccountsState,
  pruneGuestAccountsState, publicGuestAccount, GUEST_ACCOUNTS_SETTING
} from "../src/guest.js";

test("line config disabled without env, enabled with both", () => {
  assert.equal(lineLoginConfig({}).enabled, false);
  assert.equal(lineLoginConfig({ LINE_LOGIN_CHANNEL_ID: "123" }).enabled, false);
  const cfg = lineLoginConfig({ LINE_LOGIN_CHANNEL_ID: "123",
    LINE_LOGIN_CHANNEL_SECRET: "secret",
    LINE_LOGIN_CALLBACK_URL: "https://example.com/api/guest/auth/line/callback" });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.callback_url,
    "https://example.com/api/guest/auth/line/callback");
});

test("authorize url carries state nonce scope redirect", () => {
  const url = new URL(buildLineAuthorizeUrl({ channelId: "123",
    redirectUri: "https://example.com/cb", state: "st", nonce: "nn" }));
  assert.equal(url.origin + url.pathname,
    "https://access.line.me/oauth2/v2.1/authorize");
  assert.equal(url.searchParams.get("client_id"), "123");
  assert.equal(url.searchParams.get("state"), "st");
  assert.equal(url.searchParams.get("nonce"), "nn");
  assert.equal(url.searchParams.get("scope"), "profile openid");
  assert.equal(url.searchParams.get("response_type"), "code");
});

test("id token claims validation iss aud exp nonce sub", () => {
  const now = 2000000000;
  const good = { iss: "https://access.line.me", aud: "123",
    exp: now + 600, nonce: "nn", sub: "U0123456789abcdef0123456789abcdef" };
  assert.equal(validateLineIdTokenClaims(good, "123", "nn", now), good.sub);
  assert.equal(validateLineIdTokenClaims({ ...good, aud: "999" }, "123", "nn", now), "");
  assert.equal(validateLineIdTokenClaims({ ...good, exp: now - 1 }, "123", "nn", now), "");
  assert.equal(validateLineIdTokenClaims({ ...good, nonce: "xx" }, "123", "nn", now), "");
  assert.equal(validateLineIdTokenClaims({ ...good, iss: "evil" }, "123", "nn", now), "");
  assert.equal(validateLineIdTokenClaims(null, "123", "nn", now), "");
});

test("line account create, re-login same, link phone account shares history", () => {
  const state = parseGuestAccountsState({ [GUEST_ACCOUNTS_SETTING]: {
    accounts: { "0912345678": { id: "0912345678", phone: "0912345678",
      favorites: [{ label: "家", address: "東港" }], order_ids: [7] } },
    sessions: {}, login_failures: {} } });
  const uid = "U0123456789abcdef0123456789abcdef";
  // 手機帳號登入中綁定：同一帳號，歷史/常用共用
  const linked = resolveLineGuestAccount(state,
    { lineUserId: uid, displayName: "小明", linkAccountId: "0912345678" });
  assert.equal(linked.linked, true);
  assert.equal(linked.account_key, "0912345678");
  assert.deepEqual(linked.account.order_ids, [7]);
  assert.equal(linked.account.favorites.length, 1);
  // 之後 LINE 直接登入進同一帳號
  const again = resolveLineGuestAccount(state, { lineUserId: uid });
  assert.equal(again.account_key, "0912345678");
  // 已綁定者不能再綁到別的手機帳號
  state.accounts["0987654321"] = { id: "0987654321", phone: "0987654321",
    favorites: [], order_ids: [] };
  assert.equal(resolveLineGuestAccount(state,
    { lineUserId: uid, linkAccountId: "0987654321" }).conflict, true);
  // 全新 LINE 使用者建 line: 帳號、無手機
  const uid2 = "Ufedcba9876543210fedcba9876543210";
  const created = resolveLineGuestAccount(state,
    { lineUserId: uid2, displayName: "阿花" });
  assert.equal(created.created, true);
  assert.equal(created.account.phone, null);
  const pub = publicGuestAccount(created.account);
  assert.equal(pub.line_linked, true);
  assert.equal(pub.display_name, "阿花");
  assert.ok(!JSON.stringify(pub).includes(uid2));
});

test("oauth states pruned when expired", () => {
  const now = Date.now();
  const state = parseGuestAccountsState({ [GUEST_ACCOUNTS_SETTING]: {
    accounts: {}, sessions: {}, login_failures: {},
    oauth_states: {
      old: { expires_at: new Date(now - 1000).toISOString() },
      fresh: { expires_at: new Date(now + 60000).toISOString() } } } });
  pruneGuestAccountsState(state, now);
  assert.deepEqual(Object.keys(state.oauth_states), ["fresh"]);
});

test("server line endpoints, state consume, verify, version, page button", () => {
  const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  for (const route of ["/api/guest/auth/line/start",
    "/api/guest/auth/line/callback"]) {
    assert.ok(server.includes(route), route);
  }
  assert.ok(server.includes("https://api.line.me/oauth2/v2.1/token"));
  assert.ok(server.includes("https://api.line.me/oauth2/v2.1/verify"));
  assert.ok(server.includes("validateLineIdTokenClaims"));
  assert.ok(server.includes("line_login_enabled"));
  assert.ok(server.includes("#line_session="));
  assert.ok(server.includes('version: "5.11.41"'));
  const page = fs.readFileSync(
    new URL("../public/guest/index.html", import.meta.url), "utf8");
  for (const id of ["lineLoginButton", "lineLinkButton"]) {
    assert.ok(page.includes(id), id);
  }
  assert.ok(page.includes("line_login_enabled"));
  assert.ok(page.includes("line_session"));
  // 未設定 env 時按鈕預設隱藏
  assert.ok(page.includes('id="lineLoginButton" type="button" hidden'));
});
