import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAddressInput } from "../src/parser.js";
import { extractLocationCandidate } from "../src/locations.js";
test("v5.11.15 floor/building suffix stripped", () => {
  assert.equal(normalizeAddressInput("屏東縣東港鎮光復路三段10號2樓"), "屏東縣東港鎮光復路三段10號2樓");
  assert.equal(normalizeAddressInput("屏東縣東港鎮光復路三段10號(某大樓)"), "屏東縣東港鎮光復路三段10號");
  assert.equal(normalizeAddressInput("崁頂鄉振興路5號之1"), "崁頂鄉振興路5-1號");
  assert.equal(normalizeAddressInput("屏東縣南州鄉新興路七巷3號"), "屏東縣南州鄉新興路7巷3號");
  assert.equal(normalizeAddressInput("屏東縣南州鄉新興路兩巷3號"), "屏東縣南州鄉新興路2巷3號");
  assert.equal(extractLocationCandidate("屏東縣東港鎮光復路三段10號2樓")?.kind, "address");
});
