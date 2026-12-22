import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bookingButtonFlex } from "../src/line-booking-link.js";

test("booking flex button hides long url behind 叫車 button", () => {
  const url = "https://example.com/guest/?lt=long.token.value";
  const flex = bookingButtonFlex({ fleet: "otz", url });
  assert.equal(flex.type, "flex");
  assert.ok(!flex.altText.includes(url));
  const button = flex.contents.footer.contents[0];
  assert.equal(button.type, "button");
  assert.equal(button.action.type, "uri");
  assert.equal(button.action.label, "叫車");
  assert.equal(button.action.uri, url);
  const bodyText = flex.contents.body.contents.map(c => c.text).join("");
  assert.match(bodyText, /也可以直接在這裡傳上車與下車地點/u);
  assert.ok(!bodyText.includes(url));
});

test("server replies flex button instead of raw booking url", () => {
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(server, /bookingButtonFlex\(\{ fleet: bookingFleet, url: bookingUrl \}\)/u);
  assert.ok(!server.includes("點連結叫車，填好地點就能試算車資並下單：\\n${url}"));
});
