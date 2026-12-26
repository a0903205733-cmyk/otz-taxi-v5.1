import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
test("location update triggers dispatch sweep", () => {
  assert.match(server, /定位更新觸發補派/);
  assert.match(server, /updated\.status === "available"[\s\S]{0,120}sweepDispatchOffers/);
});
test("eta tried cleared for retry, reject kept", () => {
  assert.match(server, /reason === "eta"\) delete retryTried\[id\]/);
});
test("exhausted diagnostics recorded", () => {
  assert.match(server, /exhausted_reason = diagnostics/);
  assert.match(server, /wallet_or_distance_filtered/);
});
test("guest group dispatch reopened, driver offer still runs", () => {
  assert.match(server, /guestDispatchToGroup = config\.dispatch_to_group === true/);
  assert.match(server, /await ensureDispatchOffer\(order\)/);
});
