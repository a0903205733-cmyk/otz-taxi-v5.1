import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const page = fs.readFileSync(new URL("../public/driver/index.html", import.meta.url), "utf8");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("version 5.11.57", () => assert.equal(pkg.version, "5.11.57"));
test("driver web login online location offer claim", () => {
  assert.match(page, /\/api\/driver\/login/);
  assert.match(page, /\/api\/driver\/status/);
  assert.match(page, /上線接單/);
  assert.match(page, /\/api\/driver\/location/);
  assert.match(page, /accuracy<=900/);
  assert.match(page, /offerModal/);
  assert.match(page, /miss_deadline_at/);
  assert.match(page, /\/claim/);
  assert.match(page, /\/reject/);
  assert.match(page, /登出/);
});
