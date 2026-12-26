import test from "node:test"; import assert from "node:assert/strict";
import { dispatchFlex } from "../src/messages.js";
import fs from "node:fs";
test("dispatch flex black gold edit buttons no tip", () => {
  const f = dispatchFlex({ id: 381, fleet: "otz", pickup: "東港", destination: null, is_reservation: true, scheduled_at: "2026-12-24T11:20:00Z" }, { estimatedFare: 970 });
  const j = JSON.stringify(f);
  assert.match(j, /已開始派車/); assert.match(j, /乘車資訊/);
  assert.match(j, /●/); assert.match(j, /◆/); assert.match(j, /尚未提供/);
  for (const a of ["edit_time","edit_pickup","edit_dropoff","edit_note"]) assert.match(j, new RegExp(a));
  assert.doesNotMatch(j, /小費/);
  const s = fs.readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(s, /dispatchFlex\(order/); assert.match(s, /order\.\$\{action\}/);
  assert.match(s, /5\.11\.50/);
});
