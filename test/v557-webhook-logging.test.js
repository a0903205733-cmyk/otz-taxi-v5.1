import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function load(context, name) {
  const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async )?function |^app\./m);
  vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
}

function makeContext(logMessage) {
  const context = vm.createContext({
    console: { error: () => {}, warn: () => {}, log: () => {} },
    logMessage,
    currentFleet: event => event?.fleet || "otz",
    isManualChatMessageEvent: () => false,
    lineEventContext: { getStore: () => null }
  });
  for (const name of ["getEventSourceInfo", "extractMessageContent", "logIncomingMessage", "logOutgoingMessages"]) {
    load(context, name);
  }
  return context;
}

const event = fleet => ({
  type: "message", fleet,
  source: { type: "user", userId: "Utest" },
  message: { type: "text", text: "東港到左營高鐵多少錢", id: "1" }
});

test("incoming log carries fleet (v5.5.4 bare-fleet ReferenceError regression)", async () => {
  const rows = [];
  const context = makeContext(async row => { rows.push(row); });
  for (const fleet of ["otz", "ntr", "syd"]) {
    assert.doesNotThrow(() => context.logIncomingMessage(event(fleet)));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(rows.map(row => row.fleet), ["otz", "ntr", "syd"]);
  assert.ok(rows.every(row => row.direction === "in" && row.content.includes("多少錢")));
});

test("messages insert failure never blocks handling or replies", async () => {
  const rejecting = makeContext(async () => { throw new Error("column fleet does not exist"); });
  assert.doesNotThrow(() => rejecting.logIncomingMessage(event("ntr")));
  await rejecting.logOutgoingMessages({ event: event("ntr"), messages: [{ type: "text", text: "預估車資" }] });

  const throwing = makeContext(() => { throw new Error("db down"); });
  assert.doesNotThrow(() => throwing.logIncomingMessage(event("syd")));
  await throwing.logOutgoingMessages({ event: event("syd"), messages: [{ type: "text", text: "預估車資" }] });
});

test("webhook isolates per-event failures (allSettled) and still returns 200 first", () => {
  assert.match(serverSource, /res\.status\(200\)\.end\(\);\s*\n\s*try \{\s*\n\s*const results = await Promise\.allSettled/);
  assert.match(serverSource, /handler_error/);
});

test("no bare fleet variable in logIncomingMessage / replyAiCustomerService", () => {
  for (const name of ["logIncomingMessage", "replyAiCustomerService"]) {
    const start = serverSource.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
    const rest = serverSource.slice(start + 1);
    const next = rest.search(/^(?:async )?function |^app\./m);
    const body = serverSource.slice(start, next < 0 ? undefined : start + 1 + next);
    assert.ok(!/^\s*fleet,$/m.test(body), `${name} must not reference bare fleet`);
  }
});
