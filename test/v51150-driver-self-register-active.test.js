import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

test("v5.11.50 司機自助註冊直接啟用", () => {
  assert.match(server, /5\.11\.54/);
  const idx = server.indexOf("driver.self_register");
  const registerBlock = server.slice(idx - 2000, idx);
  assert.match(registerBlock, /自助註冊直接啟用/);
  assert.match(registerBlock, /status: "offline",\s*\n\s*is_active: true/);
  assert.doesNotMatch(registerBlock, /is_active: false/);
  assert.match(server, /註冊完成，已啟用，請直接登入/);
  assert.doesNotMatch(server, /待管理員審核啟用後即可登入/);
});
