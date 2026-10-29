import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultQualityPolicy, evaluateMintQuality, requireQualityPass, validateQualityPolicy,
  type QualityEvidence } from "./mint-quality";
import { GoPlusNftRiskSource, QualityMintProvider, type QualityRepository } from "./mint-quality-provider";
import { buildMintAlert } from "./mint-view";
import type { MintAlert, MintEvent } from "./mint-provider";

const now = Math.floor(Date.now() / 1000);
const contract = `0x${"a".repeat(40)}`;
const alert: MintAlert = {
  chain: "ethereum", contract, slug: "fixture", name: "Fixture", timestamp: now,
  wallets: [], observedMints: 1, activeOffers: 5, activeListings: 5,
  totalSupply: 100, listingPercent: 5,
  activity: { window: "one_day", sales: 10, volume: 1, symbol: "ETH" },
  openseaUrl: "https://opensea.io/collection/fixture",
  mintUrl: "https://opensea.io/collection/fixture/mint", twitterUrl: "https://x.com/fixture",
  mintStart: { startedAtUtc: new Date(now * 1000 - 3600_000).toISOString(),
    verifiedAtMs: now * 1000, chain: "ethereum", contract, slug: "fixture",
    method: "opensea-complete-drop-stages", source: "https://api.opensea.io/api/v2/drops/fixture" },
};
const event: MintEvent = { chain: alert.chain, contract, slug: alert.slug,
  timestamp: now, wallet: `0x${"b".repeat(40)}`, identifier: "1" };
function evidence(): QualityEvidence {
  const meta = { source: "https://verified-provider.example/report", checkedAt: now,
    chain: alert.chain, contract };
  return {
    security: { ...meta, value: { malicious: false, confirmedRug: false, knownScam: false,
      impersonator: false, suspiciousPermissions: false, warnings: [] } },
    identity: { ...meta, value: { verified: true, mintUrl: alert.mintUrl!, twitterUrl: alert.twitterUrl! } },
    trading: { ...meta, value: { genuineSales: true, washTradingDetected: false } },
    ownership: { ...meta, value: { ageHours: 48, holders: 500, topHolderPct: 10,
      top10HolderPct: 40, suspiciousClusters: false } },
    liquidity: { ...meta, value: { reliable: true, executableOffers: 5 } },
    wallets: { ...meta, value: { analyzed: 3, positiveTrackRecords: 2, knownScamInteractions: 0 } },
  };
}
test("transparent component weights sum to 100 and fully verified evidence passes", () => {
  const result = evaluateMintQuality(alert, evidence(), undefined, now);
  assert.equal(result.score, 100);
  assert.equal(result.threshold, 0);
  assert.equal(result.label, "OpenSea criteria met");
  assert.equal(result.status, "passed");
  assert.equal(result.components.reduce((sum, c) => sum + c.maximum, 0), 100);
  requireQualityPass({ ...alert, quality: result });
  const embed = JSON.stringify(buildMintAlert({ ...alert, quality: result }));
  assert.ok(!embed.includes("100/100"));
  assert.ok(!embed.includes("OpenSea criteria met"));
  assert.ok(!embed.includes("not a guarantee"));
  assert.ok(!embed.includes("Mint start age"));
  assert.ok(!embed.includes("timestamp"));
});
for (const field of ["malicious", "confirmedRug", "knownScam", "impersonator", "suspiciousPermissions"] as const) {
  test(`critical ${field} finding blocks even a minimum score of 1`, () => {
    const data = evidence();
    data.security!.value[field] = true;
    const result = evaluateMintQuality(alert, data, { ...defaultQualityPolicy, minScore: 1 }, now);
    assert.equal(result.status, "rejected");
    assert.ok(result.reasons.some(reason => reason.startsWith("SECURITY_CRITICAL")));
    assert.throws(() => requireQualityPass({ ...alert, quality: result }));
  });
}
test("verified warnings and partial security responses with a critical flag cannot be hidden by missing fields", () => {
  const data = evidence();
  data.security!.value = { malicious: true };
  assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "rejected");
  data.security!.value = { ...evidence().security!.value, warnings: ["Verified exploit warning"] };
  assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "rejected");
});
for (const check of ["security", "identity", "trading", "ownership"] as const) {
  test(`missing optional ${check} evidence lowers the score but does not require manual approval`, () => {
    const data = evidence();
    delete data[check];
    const result = evaluateMintQuality(alert, data, { ...defaultQualityPolicy, minScore: 1 }, now);
    assert.equal(result.status, "passed");
    assert.ok(result.score < 100);
    requireQualityPass({ ...alert, quality: result });
  });
}
test("verified OpenSea listings and offers remain the liquidity gate when optional telemetry is absent", () => {
  const data = evidence();
  delete data.liquidity;
  const result = evaluateMintQuality(alert, data, undefined, now);
  assert.equal(result.status, "passed");
  assert.equal(result.score, 100);
});
test("optional wallet history and low quality score never block mandatory OpenSea eligibility", () => {
  const data = evidence();
  delete data.wallets;
  assert.equal(evaluateMintQuality(alert, data, undefined, now).score, 90);
  assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "passed");
  assert.equal(evaluateMintQuality(alert, data, { ...defaultQualityPolicy, minScore: 100 }, now).status, "passed");
  const unverified = evaluateMintQuality(alert, {}, undefined, now);
  assert.ok(unverified.score < 50);
  assert.equal(unverified.status, "passed");
  requireQualityPass({ ...alert, quality: unverified });
  data.wallets = { ...evidence().wallets!, value: { analyzed: 1, positiveTrackRecords: 0, knownScamInteractions: 2 } };
  assert.equal(evaluateMintQuality(alert, data, undefined, now).score, 90);
});
test("stale, future, cross-network, cross-contract and insecure evidence cannot clear mandatory checks", () => {
  for (const patch of [
    { checkedAt: now - 3601 }, { checkedAt: now + 60 }, { chain: "ink" },
    { contract: `0x${"c".repeat(40)}` }, { source: "http://insecure.example" },
  ]) {
    const data = evidence();
    data.security = { ...data.security!, ...patch };
    assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "passed");
  }
});
test("wash trading, unverified sales, identity contradictions and poor liquidity fail mandatory gates", () => {
  const wash = evidence(); wash.trading!.value.washTradingDetected = true;
  const sales = evidence(); sales.trading!.value.genuineSales = false;
  const identity = evidence(); identity.identity!.value.mintUrl = "https://fake.example";
  for (const data of [wash, sales, identity]) {
    assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "rejected");
  }
  assert.equal(evaluateMintQuality({ ...alert, activeOffers: 2 }, evidence(), undefined, now).status, "rejected");
  assert.equal(evaluateMintQuality({ ...alert, activeListings: 2, listingPercent: 2 },
    evidence(), undefined, now).status, "rejected");
});
test("collection age, holder counts, concentration and wallet clustering are enforced", () => {
  for (const patch of [
    { ageHours: 23 }, { holders: 2 }, { topHolderPct: 21 },
    { top10HolderPct: 61 }, { suspiciousClusters: true },
  ]) {
    const data = evidence(); Object.assign(data.ownership!.value, patch);
    assert.equal(evaluateMintQuality(alert, data, undefined, now).status, "rejected");
  }
});
test("invalid scoring thresholds are rejected and cannot disable mandatory checks", () => {
  for (const patch of [{ minScore: 101 }, { maxTopHolderPct: 70 },
    { minHolders: 0 }, { maxEvidenceAgeMinutes: 61 }, { minAgeHours: 0 }]) {
    assert.throws(() => validateQualityPolicy({ ...defaultQualityPolicy, ...patch }));
  }
  assert.equal(evaluateMintQuality(alert, {}, { ...defaultQualityPolicy, minScore: 1 }, now).status, "passed");
  assert.throws(() => requireQualityPass(alert));
  const expired = evaluateMintQuality(alert, evidence(), undefined, now - 1000);
  assert.throws(() => requireQualityPass({ ...alert, quality: expired }));
});

function wrapperFixture(options: { riskFail?: boolean; marketFail?: boolean; auditFail?: boolean;
  missing?: boolean; changePolicy?: boolean; missingMintStart?: boolean; mintAgeHours?: number } = {}) {
  const audits: unknown[] = [];
  let reads = 0;
  const repository: QualityRepository = {
    async policy() { reads++; return { ...defaultQualityPolicy, minScore: options.changePolicy && reads > 1 ? 99 : 50 }; },
    async audit(...args) { if (options.auditFail) throw new Error("audit unavailable"); audits.push(args); },
  };
  return { audits, provider: new QualityMintProvider({
    async events() { return { events: [event], next: undefined }; },
    async enrich() {
      if (options.marketFail) throw new Error("upstream unavailable");
      return { ...alert, mintStart: options.missingMintStart ? undefined :
        options.mintAgeHours !== undefined ? { ...alert.mintStart!,
          startedAtUtc: new Date(Date.now() - options.mintAgeHours * 3600_000).toISOString() } : alert.mintStart };
    },
  }, { async inspect() {
    if (options.riskFail) throw new Error("security unavailable");
    return { evidence: options.missing ? {} : evidence(), observations: [] };
  } }, repository) };
}
test("real production wrapper returns only audited passing candidates", async () => {
  const fixture = wrapperFixture();
  const result = await fixture.provider.enrich([event]);
  assert.equal(result?.quality?.status, "passed");
  assert.equal(fixture.audits.length, 1);
});
test("unknown and over-48-hour mint starts are audited but never returned for publication", async () => {
  for (const options of [{ missingMintStart: true }, { mintAgeHours: 48 + 1 / 60 }]) {
    const fixture = wrapperFixture(options);
    assert.equal(await fixture.provider.enrich([event]), undefined);
    const log = JSON.stringify(fixture.audits);
    assert.ok(log.includes(options.missingMintStart ? "MINT_START_UNVERIFIED" : "MINT_TOO_OLD"));
  }
});
test("unknown optional risk data does not create a manual-review gate; core market failures and config races still block", async () => {
  for (const options of [{ missing: true }, { riskFail: true }]) {
    const fixture = wrapperFixture(options);
    assert.equal((await fixture.provider.enrich([event]))?.quality?.status, "passed");
    assert.equal(fixture.audits.length, 1);
  }
  for (const options of [{ marketFail: true }, { changePolicy: true }]) {
    const fixture = wrapperFixture(options);
    assert.equal(await fixture.provider.enrich([event]), undefined);
    assert.equal(fixture.audits.length, 1);
  }
  await assert.rejects(wrapperFixture({ auditFail: true }).provider.enrich([event]), /audit unavailable/);
});
test("pre-filter rejects retain specific audit reasons", async () => {
  const audits: unknown[][] = [];
  const provider = new QualityMintProvider({
    async events() { return { events: [event], next: undefined }; },
    async enrich(_events, _signal, reject) { reject?.("BLOCKLIST_MATCH"); return undefined; },
  }, { async inspect() { throw new Error("must not inspect rejected project"); } },
  { async policy() { return { ...defaultQualityPolicy }; }, async audit(...args) { audits.push(args); } });
  assert.equal(await provider.enrich([event]), undefined);
  assert.ok(JSON.stringify(audits).includes("BLOCKLIST_MATCH"));
});
test("GoPlus adapter never reuses Ethereum findings for Ink or Robinhood", async () => {
  let requests = 0;
  const source = new GoPlusNftRiskSource((async () => { requests++; throw new Error("must not fetch"); }) as typeof fetch);
  for (const chain of ["ink", "robinhood"]) {
    const result = await source.inspect({ ...alert, chain });
    assert.deepEqual(result.evidence, {});
    assert.ok(result.observations[0]?.includes("NETWORK_UNSUPPORTED"));
  }
  assert.equal(requests, 0);
});
test("GoPlus partial/unknown findings remain unknown, malicious and dangerous permissions are rejected", async () => {
  for (const bad of [false, true]) {
    const request = (async () => new Response(JSON.stringify({ code: 1, result: {
      nft_address: contract, malicious_nft_contract: bad ? 1 : 0,
      privileged_minting: { value: bad ? 1 : -1 },
    } }))) as typeof fetch;
    const result = await new GoPlusNftRiskSource(request).inspect(alert);
    assert.equal(result.evidence.security?.value.confirmedRug, undefined);
    assert.equal(evaluateMintQuality(alert, { ...evidence(), ...result.evidence }, undefined, now).status,
      bad ? "rejected" : "passed");
  }
});
test("security adapter rejects mismatched contract responses and unavailable APIs", async () => {
  const bad = new GoPlusNftRiskSource((async () => new Response(JSON.stringify({
    code: 1, result: { nft_address: `0x${"c".repeat(40)}` },
  }))) as typeof fetch);
  await assert.rejects(bad.inspect(alert), /identity mismatch/);
  const unavailable = new GoPlusNftRiskSource((async () => new Response("error", { status: 429 })) as typeof fetch);
  await assert.rejects(unavailable.inspect(alert), /unavailable/);
});
