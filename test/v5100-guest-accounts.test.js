import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  normalizeGuestPhone, validateGuestPassword, hashGuestPassword,
  verifyGuestPassword, parseGuestAccountsState, pruneGuestAccountsState,
  normalizeGuestFavorite, publicGuestAccount, GUEST_ACCOUNTS_SETTING
} from "../src/guest.js";

test("phone normalize +886 and reject invalid", () => {
  assert.equal(normalizeGuestPhone("0912-345-678"), "0912345678");
  assert.equal(normalizeGuestPhone("+886912345678"), "0912345678");
  assert.equal(normalizeGuestPhone("12345"), "");
  assert.equal(normalizeGuestPhone("0812345678"), "");
});

test("password scrypt hash never plaintext, verify works", () => {
  const stored = hashGuestPassword("secret-password");
  assert.ok(stored.startsWith("scrypt$"));
  assert.ok(!stored.includes("secret-password"));
  assert.equal(verifyGuestPassword("secret-password", stored), true);
  assert.equal(verifyGuestPassword("wrong-password", stored), false);
  assert.equal(verifyGuestPassword("secret-password", "garbage"), false);
  assert.notEqual(hashGuestPassword("secret-password"), stored);
  assert.ok(validateGuestPassword("short"));
  assert.equal(validateGuestPassword("long-enough"), "");
});

test("accounts state prune expired sessions and old failures", () => {
  const now = Date.now();
  const state = parseGuestAccountsState({ [GUEST_ACCOUNTS_SETTING]: {
    accounts: { "0912345678": { phone: "0912345678" } },
    sessions: {
      old: { phone: "0912345678", expires_at: new Date(now - 1000).toISOString() },
      fresh: { phone: "0912345678", expires_at: new Date(now + 60000).toISOString() }
    },
    login_failures: {
      "0912345678": { count: 5, last_at: new Date(now).toISOString(),
        locked_until: new Date(now + 60000).toISOString() }
    }
  }});
  pruneGuestAccountsState(state, now);
  assert.deepEqual(Object.keys(state.sessions), ["fresh"]);
  assert.ok(state.login_failures["0912345678"]);
});

test("favorite normalize and public account hides hash", () => {
  assert.equal(normalizeGuestFavorite({ address: "東港鎮海宮" }).value.address, "東港鎮海宮");
  assert.ok(normalizeGuestFavorite({ address: "" }).error);
  const pub = publicGuestAccount({ phone: "0912345678",
    password_hash: "scrypt$secret", favorites: [], order_ids: [1] });
  assert.equal(pub.phone, "0912345678");
  assert.ok(!JSON.stringify(pub).includes("scrypt"));
  assert.ok(!("order_ids" in pub));
});

test("server auth endpoints, lockout, internal setting, version", () => {
  const server = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  for (const route of ["/api/guest/auth/register", "/api/guest/auth/login",
    "/api/guest/auth/logout", "/api/guest/auth/me",
    "/api/guest/account/orders", "/api/guest/account/favorites"]) {
    assert.ok(server.includes(route), route);
  }
  assert.ok(server.includes("GUEST_LOGIN_MAX_FAILURES"));
  assert.ok(server.includes("登入失敗次數過多"));
  assert.ok(server.includes("guestSession.account.phone"));
  const internal = server.slice(server.indexOf("INTERNAL_SETTINGS_KEYS"));
  assert.ok(internal.slice(0, 600).includes("GUEST_ACCOUNTS_SETTING"));
  assert.ok(server.includes('version: "5.11.43"'));
  const page = fs.readFileSync(
    new URL("../public/guest/index.html", import.meta.url), "utf8");
  for (const id of ["accountCard", "loginButton", "registerButton",
    "logoutButton", "historyButton", "favoritesBox"]) {
    assert.ok(page.includes(id), id);
  }
  assert.ok(page.includes("不登入也可直接叫車"));
});
