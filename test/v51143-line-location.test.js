import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const serverSource = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
assert.match(serverSource, /5\.11\.58/u);

function load(context, name) {
  const start = serverSource.search(new RegExp(`^(?:async\\s+)?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  const rest = serverSource.slice(start + 1);
  const next = rest.search(/^(?:async\s+)?function |^app\.|^const [A-Z_]+ =/m);
  vm.runInContext(serverSource.slice(start, next < 0 ? undefined : start + 1 + next), context);
  return context;
}

function harness() {
  const replies = [];
  const pendingMapsPickups = new Map();
  const context = load(vm.createContext({
    console: { error() {} },
    process: { env: {} },
    pendingMapsPickups,
    getRideConfirmationKey: () => "k",
    toTraditionalLabel: v => v,
    validateCoordinates: async (lat, lng) => {
      if (lat > 26) throw Object.assign(new Error("outside"), { diagnostics: { reason: "outside" } });
      return { query: "", formattedAddress: "932台灣屏東縣東港鎮共和街12號",
        location: { latitude: lat, longitude: lng } };
    },
    reply: async (_t, text, opts) => replies.push({ text, opts })
  }), "handleLocationMessage");
  return { context, replies, pendingMapsPickups };
}
const ev = message => ({ type: "message", source: { type: "user", userId: "u" },
  replyToken: "r", message: { type: "location", latitude: 22.46, longitude: 120.45, ...message } });

test("LINE location: reverse address is pickup label, asks ride", async () => {
  const h = harness();
  await h.context.handleLocationMessage(ev({ title: "我的位置", address: "" }));
  assert.match(h.replies[0].text, /收到上車地點：屏東縣東港鎮共和街12號。請問要叫車嗎？/u);
  assert.equal(h.pendingMapsPickups.get("k").source, "line-location");
  assert.equal(h.pendingMapsPickups.get("k").verified.location.latitude, 22.46);
  assert.equal(h.replies[0].opts.meta.diagnostics.reverse_address, true);
});

test("LINE location: landmark title shown with reverse address", async () => {
  const h = harness();
  await h.context.handleLocationMessage(ev({ title: "東港碼頭", address: "屏東縣東港鎮" }));
  assert.match(h.replies[0].text, /東港碼頭（屏東縣東港鎮共和街12號）/u);
});

test("LINE location: outside area rejected, no pending", async () => {
  const h = harness();
  await h.context.handleLocationMessage(ev({ latitude: 35 }));
  assert.match(h.replies[0].text, /不在我們的服務範圍/u);
  assert.equal(h.pendingMapsPickups.size, 0);
});
