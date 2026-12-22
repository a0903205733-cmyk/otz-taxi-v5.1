import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("v5.11.15 batch validate endpoint guarded", () => {
  const src = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(src, /\/api\/review\/validate-addresses/);
  assert.match(src, /addresses\.length > 600/);
  assert.match(src, /5\.11\.15/);
});
