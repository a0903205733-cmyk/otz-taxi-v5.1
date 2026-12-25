import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyNonLocationPhrase } from "../src/parser.js";
const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("version 5.8.4", () => assert.equal(pkg.version, "5.11.47"));
test("screenshot: passenger/luggage info classified ride-info", () => {
  for (const t of ["明天可以更改，總共四大兩小","總共六件行李箱","四大兩小","6人","總共6人","六件行李"]) {
    assert.equal(classifyNonLocationPhrase(t)?.kind, "ride-info", t);
  }
  for (const loc of ["東港到左營高鐵","左營高鐵站"]) assert.equal(classifyNonLocationPhrase(loc), null, loc);
});
test("standby mode gate is before all reply logic", () => {
  const gate = serverSource.indexOf('event.mode === "standby"');
  assert.ok(gate > 0);
  assert.ok(gate < serverSource.indexOf("await isHumanOnlyLineCustomer(event)"));
  assert.ok(gate < serverSource.indexOf("return handleText(event)"));
  assert.match(serverSource, /LINE standby \(manual chat\) held silent/u);
  assert.match(serverSource, /ride-info.*!inFormState/su);
});
