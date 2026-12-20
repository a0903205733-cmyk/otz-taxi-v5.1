import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import crypto from "crypto";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
const dbSource = readFileSync(new URL("../src/db.js", import.meta.url), "utf8");

function loadFunction(source, context, name) {
  const start = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:export )?(?:async )?function |^app\./m);
  const code = source.slice(start, next < 0 ? undefined : start + 1 + next)
    .replace(/^export /, "");
  vm.runInContext(code, context);
}

const RAW_ROWS = [
  {
    id: 1, created_at: "2026-12-20T10:19:00.000Z", source_type: "user",
    source_id: "U-secret-customer-id", line_user_id: "U-secret-customer-id",
    direction: "in", sender_type: "customer", message_type: "text",
    content: "帶輪椅可以嗎", order_id: null
  },
  {
    id: 2, created_at: "2026-12-20T10:19:05.000Z", source_type: "user",
    source_id: "U-secret-customer-id", line_user_id: "U-secret-customer-id",
    direction: "out", sender_type: "ai", message_type: "text",
    content: "可以喔，請告知輪椅類型", order_id: null
  }
];

function harness(env) {
  const dbContext = vm.createContext({ crypto });
  loadFunction(dbSource, dbContext, "toReviewMessage");

  const queries = [];
  const context = vm.createContext({
    process: { env },
    crypto,
    Buffer,
    console,
    listMessagesSince: async (options) => {
      queries.push(options);
      return RAW_ROWS.map(row => dbContext.toReviewMessage(row));
    }
  });
  loadFunction(serverSource, context, "handleReviewMessages");
  return { context, queries };
}

function mockReqRes(headers = {}, query = {}) {
  const req = {
    query,
    get: (name) => headers[name.toLowerCase()]
  };
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return { req, res };
}

test("review endpoint fails closed with 503 when REVIEW_KEY is not configured", async () => {
  const { context, queries } = harness({});
  const { req, res } = mockReqRes({ "x-review-key": "anything" });
  await context.handleReviewMessages(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false);
  assert.equal(queries.length, 0);
});

test("review endpoint rejects missing and wrong keys with 401", async () => {
  const { context, queries } = harness({ REVIEW_KEY: "correct-long-review-key" });
  for (const headers of [{}, { "x-review-key": "wrong-key" }, { "x-review-key": "correct-long-review-kez" }]) {
    const { req, res } = mockReqRes(headers);
    await context.handleReviewMessages(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.ok, false);
  }
  assert.equal(queries.length, 0);
});

test("review endpoint returns de-identified messages for the correct key", async () => {
  const { context, queries } = harness({ REVIEW_KEY: "correct-long-review-key" });
  const { req, res } = mockReqRes(
    { "x-review-key": "correct-long-review-key" },
    { since: "2026-12-20T00:00:00.000Z", limit: "100" }
  );
  await context.handleReviewMessages(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.count, 2);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].since, "2026-12-20T00:00:00.000Z");
  assert.equal(queries[0].limit, 100);

  const serialized = JSON.stringify(res.body);
  assert.doesNotMatch(serialized, /U-secret-customer-id/);
  for (const message of res.body.messages) {
    assert.equal("line_user_id" in message, false);
    assert.equal("source_id" in message, false);
    assert.match(message.conversation_key, /^[0-9a-f]{8}$/);
  }
  // 同一對話的 conversation_key 相同，可分組但不可反推原始 ID
  assert.equal(res.body.messages[0].conversation_key, res.body.messages[1].conversation_key);
  assert.equal(res.body.messages[0].content, "帶輪椅可以嗎");
  assert.equal(res.body.messages[1].sender_type, "ai");
});

test("review endpoint rejects an invalid since timestamp with 400", async () => {
  const { context, queries } = harness({ REVIEW_KEY: "correct-long-review-key" });
  const { req, res } = mockReqRes(
    { "x-review-key": "correct-long-review-key" },
    { since: "not-a-date" }
  );
  await context.handleReviewMessages(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(queries.length, 0);
});
