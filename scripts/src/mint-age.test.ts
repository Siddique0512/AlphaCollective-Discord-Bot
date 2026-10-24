import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMintAge, maximumMintAgeMs, openSeaMintStart, utcTimestamp,
  type MintStartEvidence } from "./mint-age";
import { defaultQualityPolicy, evaluateMintQuality, qualityStatus, requireQualityPass,
  type QualityComponent, type QualityEvidence } from "./mint-quality";
import type { MintAlert } from "./mint-provider";

const nowMs = Date.parse("2026-10-24T17:00:00.000Z");
const identity = { chain: "ethereum", contract: `0x${"a".repeat(40)}`, slug: "example" };
function proof(startedAtUtc: string): MintStartEvidence {
  return { ...identity, startedAtUtc, verifiedAtMs: nowMs,
    method: "opensea-complete-drop-stages",
    source: "https://api.opensea.io/api/v2/drops/example" };
}
function candidate(start: string | undefined): MintAlert {
  return { ...identity, name: "Example", timestamp: nowMs / 1000, wallets: [],
    activeOffers: 5, observedMints: 1, activity: { window: "one_day", sales: 10, volume: 1, symbol: "ETH" },
    mintUrl: "https://opensea.io/collection/example/overview",
    openseaUrl: "https://opensea.io/collection/example", twitterUrl: "https://x.com/example",
    mintStart: start ? proof(start) : undefined };
}
function evidence(): QualityEvidence {
  const meta = { chain: identity.chain, contract: identity.contract,
    source: "https://verified.example/report", checkedAt: nowMs / 1000 };
  return {
    security: { ...meta, value: { malicious: false, confirmedRug: false, knownScam: false,
      impersonator: false, suspiciousPermissions: false, warnings: [] } },
    identity: { ...meta, value: { verified: true, mintUrl: candidate(undefined).mintUrl!,
      twitterUrl: candidate(undefined).twitterUrl! } },
    trading: { ...meta, value: { genuineSales: true, washTradingDetected: false } },
    ownership: { ...meta, value: { ageHours: 500, holders: 100, topHolderPct: 10,
      top10HolderPct: 40, suspiciousClusters: false } },
    liquidity: { ...meta, value: { executableOffers: 5, reliable: true } },
    wallets: { ...meta, value: { analyzed: 1, positiveTrackRecords: 1, knownScamInteractions: 0 } },
  };
}
for (const [ageMinutes, expected] of [[47 * 60 + 59, "pass"], [48 * 60, "pass"], [48 * 60 + 1, "fail"]] as const) {
  test(`verified mint age ${Math.floor(ageMinutes / 60)}h ${ageMinutes % 60}m: ${expected}`, () => {
    const alert = candidate(new Date(nowMs - ageMinutes * 60_000).toISOString());
    assert.equal(checkMintAge(alert, nowMs).status, expected);
    const result = evaluateMintQuality(alert, evidence(), undefined, nowMs / 1000);
    assert.equal(result.status, expected === "pass" ? "passed" : "rejected");
    if (expected === "pass") requireQualityPass({ ...alert, quality: result }, nowMs);
    else assert.throws(() => requireQualityPass({ ...alert, quality: result }, nowMs));
  });
}
test("October 22 at 17:00 UTC is inclusive; even 1ms earlier fails at October 24 at 17:00 UTC", () => {
  assert.equal(checkMintAge(candidate("2026-10-22T17:00:00.000Z"), nowMs).status, "pass");
  assert.equal(checkMintAge(candidate("2026-10-22T16:59:59.999Z"), nowMs).status, "fail");
  assert.equal(nowMs - utcTimestamp("2026-10-22T17:00:00Z")!, maximumMintAgeMs);
});
test("UTC comparisons are independent of timezone offsets and local calendar days", () => {
  for (const value of ["2026-10-22T17:00:00Z", "2026-10-22T22:00:00+05:00",
    "2026-10-22T10:00:00-07:00"]) {
    assert.equal(utcTimestamp(value), Date.parse("2026-10-22T17:00:00Z"));
    assert.equal(checkMintAge(candidate(value), nowMs).status, "pass");
  }
  assert.equal(checkMintAge(candidate("2026-10-22T21:59:00+05:00"), nowMs).status, "fail");
});
test("missing, invalid, ambiguous, future and untrusted start times block automatic alerts", () => {
  for (const start of [undefined, "", "invalid", "2026-10-22T17:00:00", "2026-02-30T17:00:00Z",
    "2026-10-22T24:00:00Z", "2026-10-22T17:00:00+15:00", "2026-10-24T17:00:01Z"]) {
    assert.equal(checkMintAge(candidate(start), nowMs).status, "unknown");
    assert.notEqual(evaluateMintQuality(candidate(start), evidence(), undefined, nowMs / 1000).status, "passed");
  }
  const alert = candidate("2026-10-24T16:00:00Z");
  alert.mintStart!.source = "https://unverified.example";
  assert.equal(checkMintAge(alert, nowMs).status, "unknown");
  delete alert.mintStart;
  // A freshly detected mint, or an old collection, cannot substitute for mint start.
  assert.equal(alert.timestamp, nowMs / 1000);
  assert.equal(checkMintAge(alert, nowMs).status, "unknown");
});
function stage(uuid: string, start_time: string) {
  return { uuid, start_time, end_time: "2026-10-25T17:00:00Z" };
}
function drop(starts = ["2026-10-24T16:00:00Z", "2026-10-22T17:00:00Z"]) {
  const stages = starts.map((start, i) => stage(`stage-${i}`, start));
  return { chain: identity.chain, contract_address: identity.contract, collection_slug: identity.slug,
    is_minting: true, stages, active_stage: stages[0], created_date: "1999-01-01T00:00:00Z" };
}
test("verified mint start is earliest stage, including presales, not active stage or collection creation", () => {
  const start = openSeaMintStart(drop(), identity, nowMs);
  assert.equal(start?.startedAtUtc, "2026-10-22T17:00:00.000Z");
  const old = openSeaMintStart(drop(["2026-10-24T16:00:00Z", "2026-10-22T16:59:00Z"]), identity, nowMs);
  assert.equal(checkMintAge({ ...identity, mintStart: old }, nowMs).status, "fail");
});
test("partial, malformed or contradictory stage schedules never manufacture a mint start", () => {
  const fixture = drop();
  for (const change of [
    { stages: undefined }, { stages: [] }, { stages: [{ uuid: "no-time" }] },
    { stages: [fixture.stages[0], fixture.stages[0]] }, { chain: "ink" },
    { contract_address: `0x${"b".repeat(40)}` }, { collection_slug: "other" },
    { is_minting: false }, { active_stage: undefined },
    { active_stage: { ...fixture.active_stage, start_time: "2026-10-24T15:00:00Z" } },
    { stages: [stage("invalid", "2026-10-24T16:00:00")] },
  ]) assert.equal(openSeaMintStart({ ...fixture, ...change }, identity, nowMs), undefined);
});
const passing: QualityComponent[] = [{ check: "Example mandatory check", mandatory: true,
  status: "pass", points: 0, maximum: 0, reason: "fixture" }];
for (const score of [64, 65, 66]) {
  test(`quality score ${score} is ${score < 65 ? "rejected" : "accepted"} at the 65 floor`, () => {
    assert.equal(qualityStatus(passing, score), score < 65 ? "rejected" : "passed");
    // Legacy policy cannot weaken the new floor without altering stored records.
    assert.equal(qualityStatus(passing, score, 50), score < 65 ? "rejected" : "passed");
  });
}
test("65 and higher cannot override a failed mandatory check or missing essential evidence", () => {
  for (const score of [65, 66, 100]) {
    assert.equal(qualityStatus([{ ...passing[0]!, status: "fail" }], score), "rejected");
    assert.equal(qualityStatus([{ ...passing[0]!, status: "unknown" }], score), "manual_review");
  }
  const data = evidence();
  data.security!.value.confirmedRug = true;
  delete data.wallets;
  const result = evaluateMintQuality(candidate("2026-10-23T17:00:00Z"), data, undefined, nowMs / 1000);
  assert.equal(result.score, 65);
  assert.equal(result.status, "rejected");
});
test("age is rechecked at send time, even when assessment passed exactly at 48 hours", () => {
  const alert = candidate("2026-10-22T17:00:00Z");
  const result = evaluateMintQuality(alert, evidence(), defaultQualityPolicy, nowMs / 1000);
  requireQualityPass({ ...alert, quality: result }, nowMs);
  assert.throws(() => requireQualityPass({ ...alert, quality: result }, nowMs + 1));
});
test("fresh sub-second evidence is not incorrectly treated as future evidence by a seconds-based quality assessment", () => {
  const alert = candidate("2026-10-23T17:00:00Z");
  alert.mintStart!.verifiedAtMs = nowMs + 321;
  assert.equal(evaluateMintQuality(alert, evidence(), undefined, (nowMs + 321) / 1000).status, "passed");
});
