import assert from "node:assert/strict";
import test from "node:test";
import { apiBindHost, parseApiPort } from "./server-config";

test("Railway API binds on all interfaces", () => {
  assert.equal(apiBindHost, "0.0.0.0");
});

test("PORT accepts valid TCP port numbers", () => {
  assert.equal(parseApiPort("3000"), 3000);
  assert.equal(parseApiPort("65535"), 65_535);
});

test("PORT rejects missing, fractional, non-numeric, and out-of-range values", () => {
  for (const value of [undefined, "", "abc", "1.5", "0", "65536", "-1"]) {
    assert.throws(() => parseApiPort(value));
  }
});
