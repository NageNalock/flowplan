import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSchwabHash, schwabHashUrl } from "../lib/schwab-shared";

test("parseSchwabHash & schwabHashUrl round-trip standalone #schwab routes", () => {
  assert.deepEqual(parseSchwabHash("#schwab"), {});
  assert.deepEqual(parseSchwabHash("schwab"), {});
  assert.deepEqual(parseSchwabHash("#schwab?tab=orders"), { tab: "orders" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=reviews"), { tab: "reviews" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=system"), { tab: "system" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=events"), { tab: "system" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=unknown"), {});
  assert.equal(parseSchwabHash("#ic"), null);
  assert.equal(parseSchwabHash("#schwabx"), null);

  assert.equal(schwabHashUrl(), "schwab");
  assert.equal(schwabHashUrl({ tab: "desk" }), "schwab");
  assert.equal(schwabHashUrl({ tab: "orders" }), "schwab?tab=orders");
  assert.equal(schwabHashUrl({ tab: "reviews" }), "schwab?tab=reviews");
  assert.equal(schwabHashUrl({ tab: "system" }), "schwab?tab=system");
});
