import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import crypto from "crypto";
import { getFleetChannelConfig, fleetChannelStatus } from "../src/fleets.js";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

function loadFunction(source, context, name) {
  const start = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = source.slice(start + 1);
  const next = rest.search(/^(?:export )?(?:async )?function |^app\./m);
  vm.runInContext(
    source.slice(start, next < 0 ? undefined : start + 1 + next).replace(/^export /, ""),
    context);
}

function makeHandler(env) {
  const handled = [];
  const context = vm.createContext({
    process: { env }, crypto, Buffer, console,
    getFleetChannelConfig: fleet => getFleetChannelConfig(fleet, env),
    fleetCode: fleet => fleet.toUpperCase(),
    rememberLineWebhookEvent() {}, rememberLineWebhookEvents() {},
    handleLineEvent: async (event, fleet) => handled.push(fleet)
  });
  loadFunction(serverSource, context, "getLineChannelSecrets");
  loadFunction(serverSource, context, "isValidLineSignature");
  loadFunction(serverSource, context, "lineWebhookHandler");
  return { handler: context.lineWebhookHandler, handled };
}

const mockRes = () => ({
  statusCode: 200, body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
  end() { return this; }
});

// LINE 後台 Verify：簽章正確、events 為空陣列的 POST。
function verifyRequest(secret) {
  const body = Buffer.from(JSON.stringify({ destination: "U0123456789abcdef", events: [] }));
  const signature = crypto.createHmac("sha256", secret).update(body).digest("base64");
  return { body, get: name => (name === "x-line-signature" ? signature : "") };
}

const fullEnv = {
  LINE_CHANNEL_SECRET: "otz-secret",
  LINE_CHANNEL_ACCESS_TOKEN: "otz-token",
  LINE_CHANNEL_SECRET_NTR: "ntr-secret",
  LINE_CHANNEL_ACCESS_TOKEN_NTR: "ntr-token",
  LINE_CHANNEL_SECRET_SYD: "syd-secret",
  LINE_CHANNEL_ACCESS_TOKEN_SYD: "syd-token"
};

test("LINE Verify empty events returns 200 for all three fleets", async () => {
  const { handler, handled } = makeHandler(fullEnv);
  for (const [fleet, secret] of [["otz", "otz-secret"], ["ntr", "ntr-secret"], ["syd", "syd-secret"]]) {
    const res = mockRes();
    await handler(fleet)(verifyRequest(secret), res);
    assert.equal(res.statusCode, 200, fleet);
  }
  assert.deepEqual(handled, []); // 空 events 不觸發事件處理
});

test("bad signature returns 401, missing secret returns 503", async () => {
  const { handler } = makeHandler(fullEnv);
  const badRes = mockRes();
  await handler("ntr")(verifyRequest("wrong-secret"), badRes);
  assert.equal(badRes.statusCode, 401);
  // 用別車隊 secret 簽也不行
  const crossRes = mockRes();
  await handler("ntr")(verifyRequest("otz-secret"), crossRes);
  assert.equal(crossRes.statusCode, 401);

  const { handler: noKeyHandler } = makeHandler({
    LINE_CHANNEL_SECRET: "otz-secret",
    LINE_CHANNEL_ACCESS_TOKEN: "otz-token"
  });
  const missingRes = mockRes();
  await noKeyHandler("ntr")(verifyRequest("ntr-secret"), missingRes);
  assert.equal(missingRes.statusCode, 503);
});

test("secret set but access token missing: Verify still 200 (token not needed to verify)", async () => {
  const { handler } = makeHandler({
    LINE_CHANNEL_SECRET_NTR: "ntr-secret"
    // 故意不設 LINE_CHANNEL_ACCESS_TOKEN_NTR
  });
  const res = mockRes();
  await handler("ntr")(verifyRequest("ntr-secret"), res);
  assert.equal(res.statusCode, 200);
});

test("env aliases and quoted values are accepted", async () => {
  const env = {
    LINE_SECRET_NTR: '"ntr-secret"',
    LINE_ACCESS_TOKEN_NTR: "'ntr-token'",
    CHANNEL_SECRET_SYD: "syd-secret",
    CHANNEL_ACCESS_TOKEN_SYD: "syd-token"
  };
  assert.equal(getFleetChannelConfig("ntr", env).configured, true);
  assert.equal(getFleetChannelConfig("ntr", env).secret, "ntr-secret");
  assert.equal(getFleetChannelConfig("syd", env).configured, true);
  assert.equal(fleetChannelStatus(env).ntr.configured, true);
  const { handler } = makeHandler(env);
  const res = mockRes();
  await handler("ntr")(verifyRequest("ntr-secret"), res);
  assert.equal(res.statusCode, 200);
});
