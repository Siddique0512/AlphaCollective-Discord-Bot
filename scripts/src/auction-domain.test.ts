import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAuctionEndTime, splitWinningBid } from "./auction-domain";

test("auction durations and zoned ISO deadlines are parsed consistently", () => {
  const now = Date.UTC(2026, 9, 24, 12);

  assert.equal(
    parseAuctionEndTime("10h", now).getTime(),
    now + 10 * 60 * 60 * 1000,
  );
  assert.equal(
    parseAuctionEndTime("2026-10-24T18:00+05:00", now).toISOString(),
    "2026-10-24T13:00:00.000Z",
  );
});

test("auction deadlines reject missing timezones and deadlines under one minute", () => {
  const now = Date.UTC(2026, 9, 24, 12);

  assert.throws(() => parseAuctionEndTime("2026-10-24T18:00", now), /timezone/i);
  assert.throws(() => parseAuctionEndTime("30s", now), /duration|future/i);
});

test("winning-bid splits use floor rounding and preserve the exact total", () => {
  assert.deepEqual(splitWinningBid(200), { burned: 0, treasury: 200 });
  assert.deepEqual(splitWinningBid(101), { burned: 0, treasury: 101 });
  assert.deepEqual(splitWinningBid(1), { burned: 0, treasury: 1 });
  assert.deepEqual(splitWinningBid(199, 100), { burned: 199, treasury: 0 });
  assert.deepEqual(splitWinningBid(199, 0), { burned: 0, treasury: 199 });
});

