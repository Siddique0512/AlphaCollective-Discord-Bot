import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMintAlert } from "./mint-view";
import { OpenSeaError, OpenSeaMintProvider, OpenSeaTransportError,
  mintRoleId, openSeaFailureDiagnostic, parseMintEvent, parseRetryAfterMs,
  httpsUrl, type MintAlert, type MintEvent } from "./mint-provider";
import { MintPoller } from "./mint-worker";
import type { MintCursor, MintStore } from "./mint-store";
import { mintActivityPolicy, walletExplorer } from "./mint-policy";
import { QualityMintProvider } from "./mint-quality-provider";

const contract = `0x${"a".repeat(40)}`;
const wallet = `0x${"b".repeat(40)}`;
const rawEvent = { event_type: "transfer", transfer_type: "mint",
  chain: "ink", event_timestamp: 950, to_address: wallet,
  nft: { collection: "example", contract, identifier: "1", is_disabled: false, is_nsfw: false } };
const event: MintEvent = { chain: "ink", contract, wallet, timestamp: 950,
  slug: "example", identifier: "1" };
const alert: MintAlert = { chain: "ink", contract, name: "Example", slug: "example",
  timestamp: 950, wallets: [wallet], observedMints: 1, activeOffers: 5,
  activeListings: 5, totalSupply: 100, listingPercent: 5,
  openseaUrl: "https://opensea.io/collection/example" };
const collection = { name: "Example", collection: "example", is_disabled: false, is_nsfw: false,
  contracts: [{ chain: "ink", address: contract }], opensea_url: alert.openseaUrl,
  image_url: "https://example.com/logo.png", twitter_username: "example", total_supply: 100 };
function activeDrop() {
  const now = Date.now();
  const start = new Date(now - 3600_000).toISOString();
  const end = new Date(now + 3600_000).toISOString();
  return { chain: "ink", contract_address: contract, collection_slug: "example",
    is_minting: true, opensea_url: "https://opensea.io/collection/example/mint",
    stages: [{ uuid: "public", start_time: start, end_time: end }],
    active_stage: { uuid: "public", start_time: start, end_time: end },
    total_supply: "25", max_supply: "100" };
}
const nowSeconds = Math.floor(Date.now() / 1000);
const validPrice = { currency: "ETH", decimals: 18, value: "1000000000000000000" };
const offers = Array.from({ length: 5 }, (_, index) => ({
  chain: "ink", status: "ACTIVE", remaining_quantity: 1, price_per_item: validPrice,
  order_hash: `0x${String(index + 1).repeat(64)}`,
  criteria: { collection: { slug: "example" } },
  protocol_data: { parameters: { startTime: String(nowSeconds - 60), endTime: String(nowSeconds + 3600) } },
}));
function activeListing(index: number, overrides: Record<string, unknown> = {}) {
  const identifier = String(index + 1);
  return { chain: "ink", status: "ACTIVE", remaining_quantity: 1,
    order_hash: `0x${String(index + 101).repeat(64).slice(0, 64)}`,
    price_per_item: validPrice,
    asset: { contract, identifier },
    protocol_data: { parameters: { startTime: String(nowSeconds - 60),
      endTime: String(nowSeconds + 3600),
      offer: [{ token: contract, identifierOrCriteria: identifier, itemType: 2,
        startAmount: "1", endAmount: "1" }] } },
    ...overrides };
}
const listings = Array.from({ length: 5 }, (_, index) => activeListing(index));
const activeStats = { intervals: [{ interval: "one_day", sales: 12, volume: 1,
  volume_symbol: "ETH" }], total: { floor_price: 1.25, floor_price_symbol: "ETH" } };
function providerFixture(options: {
  collection?: unknown; offers?: unknown; offerPages?: unknown[]; listings?: unknown;
  offerResponse?: unknown; listingPages?: unknown[]; listingResponse?: unknown;
  stats?: unknown; drop?: unknown; fail?: number;
  statsFail?: number; policy?: ReturnType<typeof mintActivityPolicy>;
  retryAfter?: string; networkFail?: boolean; invalidJson?: boolean;
} = {}) {
  const calls: string[] = [];
  const request = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(new Headers(init?.headers).get("x-api-key"), "private-test-key");
    if (options.networkFail) throw new Error("request contained private-test-key");
    let data: unknown;
    let status = options.fail ?? 200;
    if (url.pathname === "/api/v2/events") data = { asset_events: [rawEvent] };
    else if (url.pathname === "/api/v2/chains") data = { chains: [{ chain: "ink" }] };
    else if (url.pathname.includes("/offers/")) {
      const page = url.searchParams.get("next");
      const pageIndex = page ? Number(page.replace("cursor-", "")) : 0;
      data = options.offerResponse ?? (options.offerPages ?
        options.offerPages[pageIndex] ?? { offers: [], next: page ?? "cursor-1" } :
        { offers: options.offers ?? offers });
    }
    else if (url.pathname.includes("/listings/")) {
      const page = url.searchParams.get("next");
      const pageIndex = page ? Number(page.replace("cursor-", "")) : 0;
      data = options.listingResponse ?? (options.listingPages ?
        options.listingPages[pageIndex] ?? { listings: [], next: page ?? "cursor-1" } :
        { listings: options.listings ?? listings });
    }
    else if (url.pathname.endsWith("/stats")) {
      data = options.stats ?? activeStats;
      status = options.statsFail ?? status;
    }
    else if (url.pathname.includes("/drops/")) {
      data = options.drop ?? activeDrop();
    } else data = options.collection ?? collection;
    return new Response(options.invalidJson ? "not json" : JSON.stringify(data), {
      status,
      headers: options.retryAfter ? { "retry-after": options.retryAfter } : undefined,
    });
  }) as typeof fetch;
  return { provider: new OpenSeaMintProvider("private-test-key", request, options.policy), calls };
}

test("OpenSea transfer_type=mint events are accepted on all three configured networks", () => {
  for (const chain of ["ethereum", "robinhood", "ink"]) {
    assert.equal(parseMintEvent({ ...rawEvent, chain })?.chain, chain);
  }
  assert.equal(parseMintEvent({ ...rawEvent, event_type: "mint" })?.contract, contract);
});
test("unsupported networks, ordinary transfers, disabled/unknown status, and malformed wallets fail closed", () => {
  for (const input of [
    { ...rawEvent, chain: "base" }, { ...rawEvent, transfer_type: "transfer" },
    { ...rawEvent, nft: { ...rawEvent.nft, is_disabled: true } },
    { ...rawEvent, nft: { ...rawEvent.nft, is_disabled: undefined } },
    { ...rawEvent, nft: { ...rawEvent.nft, is_nsfw: true } },
    { ...rawEvent, to_address: "not-a-wallet" },
    { ...rawEvent, to_address: `0x${"0".repeat(40)}` },
    { ...rawEvent, event_timestamp: "950" },
  ]) assert.equal(parseMintEvent(input), undefined);
});
test("URLs reject insecure protocols, credentials, and lookalike OpenSea hosts", () => {
  for (const url of ["http://opensea.io", "javascript:alert(1)", "https://opensea.io.evil.test",
    "https://user:password@opensea.io"]) assert.equal(httpsUrl(url, "opensea.io"), undefined);
});
test("provider uses authenticated mint events and supported-chain endpoints", async () => {
  const { provider } = providerFixture();
  assert.deepEqual(await provider.supportedNetworks(), ["ink"]);
  assert.equal((await provider.events(900, 1000)).events.length, 1);
});
test("verified OpenSea mint, five offers, and five percent active listings qualify", async () => {
  const result = await providerFixture().provider.enrich([event]);
  assert.equal(result?.activeOffers, 5);
  assert.equal(result?.activeListings, 5);
  assert.equal(result?.totalSupply, 100);
  assert.equal(result?.listingPercent, 5);
  assert.equal(result?.floor, "1.25 ETH");
  assert.equal(result?.mintUrl, "https://opensea.io/collection/example/mint");
  assert.equal(result?.progress, "25 / 100 (25%)");
});
test("mint alerts carry the actual earliest and latest event timestamps for wallet coverage", async () => {
  const earlier = { ...event, timestamp: 900 };
  const later = { ...event, timestamp: 950, wallet: `0x${"c".repeat(40)}` };
  const result = await providerFixture().provider.enrich([later, earlier]);
  assert.deepEqual(result?.observationWindow, { start: 900, end: 950 });
});
test("exactly three active offers qualify; fewer than three do not", async () => {
  const exactlyThree = await providerFixture({ offers: offers.slice(0, 3) }).provider.enrich([event]);
  assert.equal(exactlyThree?.activeOffers, 3);
  for (const count of [0, 1, 2]) {
    assert.equal(await providerFixture({ offers: offers.slice(0, count) }).provider.enrich([event]), undefined);
  }
});
test("all offer pages are counted once and high counts are not capped at ten", async () => {
  const ten = [...offers, ...Array.from({ length: 5 }, (_, index) => ({
    ...offers[0], order_hash: `0x${(index + 6).toString(16).padStart(2, "0").repeat(32)}`,
  }))];
  const result = await providerFixture({ offerPages: [
    { offers: ten.slice(0, 5), next: "cursor-1" },
    { offers: [ten[4], ...ten.slice(5)], next: null },
  ] }).provider.enrich([event]);
  assert.equal(result?.activeOffers, 10);
});
test("cancelled, duplicate, expired, empty, invalid-price, unknown-status and wrong-chain offers do not count", async () => {
  for (const bad of [
    { ...offers[0], status: "CANCELLED" }, { ...offers[0], status: undefined },
    { ...offers[0], chain: "ethereum" }, { ...offers[0], remaining_quantity: 0 },
    { ...offers[0], price_per_item: { ...validPrice, value: "0" } },
    { ...offers[0], protocol_data: { parameters: { startTime: "1", endTime: "2" } } },
  ]) {
    assert.equal(await providerFixture({ offers: [bad, offers[1], offers[2]] }).provider.enrich([event]), undefined);
  }
  assert.equal(await providerFixture({ offers: [offers[0], offers[0], offers[1]] }).provider.enrich([event]), undefined);
});
test("three percent listing threshold is inclusive, accepts greater values, and has no upper cap", async () => {
  const atThreePercent = await providerFixture({ listings: listings.slice(0, 3) }).provider.enrich([event]);
  assert.equal(atThreePercent?.listingPercent, 3);
  const sevenPercent = await providerFixture({ listings: [...listings, activeListing(5), activeListing(6)] })
    .provider.enrich([event]);
  assert.equal(sevenPercent?.listingPercent, 7);
  const aboveSeven = await providerFixture({
    collection: { ...collection, total_supply: 200 },
    listings: Array.from({ length: 20 }, (_, index) => activeListing(index)),
  }).provider.enrich([event]);
  assert.equal(aboveSeven?.listingPercent, 10);
  assert.equal(await providerFixture({ listings: listings.slice(0, 2) }).provider.enrich([event]), undefined);
});
test("the 3 percent boundary uses exact integer arithmetic for large supplies", async () => {
  const below = await providerFixture({ collection: { ...collection, total_supply: 10_000 },
    listings: Array.from({ length: 299 }, (_, index) => activeListing(index)) })
    .provider.enrich([event]);
  assert.equal(below, undefined);
  const exact = await providerFixture({ collection: { ...collection, total_supply: 10_000 },
    listings: Array.from({ length: 300 }, (_, index) => activeListing(index)) })
    .provider.enrich([event]);
  assert.equal(exact?.listingPercent, 3);
});
test("active listings are counted across pages and duplicate token listings count once", async () => {
  const result = await providerFixture({ listingPages: [
    { listings: [listings[0], listings[1], listings[2]], next: "cursor-1" },
    { listings: [listings[2], listings[3], listings[4]], next: null },
  ] }).provider.enrich([event]);
  assert.equal(result?.activeListings, 5);
  assert.equal(result?.listingPercent, 5);
});
test("missing or unverifiable supply, offers, and listing data suppresses alerts without invented percentages", async () => {
  for (const options of [
    { collection: { ...collection, total_supply: undefined } },
    { collection: { ...collection, total_supply: 0 } },
    { offerResponse: {}, listings: listings.slice(0, 3) },
    { listingResponse: {} },
    { listingPages: [{ listings: listings, next: "cursor-1" }] },
  ]) {
    assert.equal(await providerFixture(options).provider.enrich([event]), undefined);
  }
});
test("disabled, unverified status, NSFW and mismatched collections are suppressed", async () => {
  for (const change of [{ is_disabled: true }, { is_disabled: undefined }, { is_nsfw: true },
    { collection: "other" }, { contracts: [] }, { opensea_url: "https://evil.test" }]) {
    assert.equal(await providerFixture({ collection: { ...collection, ...change } }).provider.enrich([event]), undefined);
  }
});
test("verified live drop supplies the mint button, real tier and bounded progress", async () => {
  const initialDrop = activeDrop();
  const live = { ...initialDrop,
    active_stage: { ...initialDrop.active_stage, label: "Public" } };
  const result = await providerFixture({ drop: live }).provider.enrich([event]);
  assert.equal(result?.tier, "Public");
  assert.equal(result?.progress, "25 / 100 (25%)");
  assert.equal(result?.mintUrl, "https://opensea.io/collection/example/mint");
});
test("OpenSea enrichment attaches the full-schedule mint start with source provenance", async () => {
  const now = Date.now();
  const stages = [
    { uuid: "public", start_time: new Date(now - 3600_000).toISOString(),
      end_time: new Date(now + 3600_000).toISOString() },
    { uuid: "presale", start_time: new Date(now - 24 * 3600_000).toISOString(),
      end_time: new Date(now - 2 * 3600_000).toISOString() },
  ];
  const result = await providerFixture({ drop: { ...activeDrop(),
    stages, active_stage: stages[0] } }).provider.enrich([event]);
  assert.equal(result?.mintStart?.startedAtUtc, stages[1]?.start_time);
  assert.equal(result?.mintStart?.source, "https://api.opensea.io/api/v2/drops/example");
  assert.equal(result?.mintStart?.chain, "ink");
  assert.equal(result?.mintStart?.contract, contract);
});
test("drops minting elsewhere or missing OpenSea mint links never trigger alerts", async () => {
  const result = await providerFixture({ stats: { ...activeStats, total: { floor_price: 0.5 } },
    drop: { is_minting: false, opensea_url: "https://opensea.io" } }).provider.enrich([event]);
  assert.equal(result, undefined);
  assert.equal(await providerFixture({ drop: { ...activeDrop(), is_minting: false } })
    .provider.enrich([event]), undefined);
  assert.equal(await providerFixture({ drop: { ...activeDrop(), opensea_url: "https://project.example/mint" } })
    .provider.enrich([event]), undefined);
  assert.equal(await providerFixture({ drop: { ...activeDrop(),
    opensea_url: "https://opensea.io/collection/other/mint" } })
    .provider.enrich([event]), undefined);
  assert.equal(await providerFixture({ drop: { ...activeDrop(),
    opensea_url: "https://opensea.io/account/example" } })
    .provider.enrich([event]), undefined);
});
test("missing floor symbol is omitted without blocking otherwise verified OpenSea data", async () => {
  const result = await providerFixture({
    stats: { ...activeStats, total: { floor_price: 0.5 } },
  }).provider.enrich([event]);
  assert.equal(result?.floor, undefined);
});
test("provider errors disclose only status, not API keys or remote error bodies", async () => {
  await assert.rejects(providerFixture({ fail: 429, retryAfter: "120" }).provider.enrich([event]),
    (error: unknown) => error instanceof OpenSeaError &&
      error.message === "OpenSea HTTP 429" && error.retryAfterMs === 120_000);
  await assert.rejects(providerFixture({ networkFail: true }).provider.events(900, 1000),
    (error: unknown) => error instanceof OpenSeaTransportError &&
      error.message === "OpenSea request failed or timed out." &&
      !error.message.includes("private-test-key"));
  await assert.rejects(providerFixture({ invalidJson: true }).provider.supportedNetworks(),
    (error: unknown) => error instanceof OpenSeaTransportError &&
      error.kind === "invalid_response");
});
test("OpenSea failures expose only safe categories, HTTP status and bounded Retry-After", () => {
  assert.deepEqual(openSeaFailureDiagnostic(new OpenSeaError(401)),
    { category: "authentication", status: 401, retryAfterMs: undefined });
  assert.equal(openSeaFailureDiagnostic(new OpenSeaError(403))?.category, "authentication");
  assert.equal(openSeaFailureDiagnostic(new OpenSeaError(429, 120_000))?.category, "rate_limit");
  assert.equal(openSeaFailureDiagnostic(new OpenSeaError(503))?.category, "transient_service");
  assert.equal(openSeaFailureDiagnostic(new OpenSeaError(400))?.category, "request_rejected");
  assert.deepEqual(openSeaFailureDiagnostic(new OpenSeaTransportError("network")),
    { category: "network" });
  assert.equal(parseRetryAfterMs("2.5", 1_000), 2_500);
  assert.equal(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:03 GMT", 1_000), 2_000);
  assert.equal(parseRetryAfterMs("999999999", 1_000), 24 * 60 * 60 * 1000);
  assert.equal(parseRetryAfterMs("not-a-date", 1_000), undefined);
});
test("quality wrapper rethrows OpenSea failures instead of recording a false rejection", async () => {
  let audits = 0;
  const provider = new QualityMintProvider({
    async events() { return { events: [event], next: undefined }; },
    async enrich() { throw new OpenSeaError(503); },
  }, { async inspect() { return { evidence: {}, observations: [] }; } }, {
    async policy() { return {} as never; },
    async audit() { audits++; },
  });
  await assert.rejects(provider.enrich([event]),
    (error: unknown) => error instanceof OpenSeaError && error.status === 503);
  assert.equal(audits, 0);
  const missing = new QualityMintProvider({
    async events() { return { events: [event], next: undefined }; },
    async enrich() { throw new OpenSeaError(404); },
  }, { async inspect() { return { evidence: {}, observations: [] }; } }, {
    async policy() { return {} as never; },
    async audit() { audits++; },
  });
  assert.equal(await missing.enrich([event]), undefined);
  assert.equal(audits, 1);
});
test("embed uses near-black, full copyable linked wallets, and allows exactly one role ping", () => {
  const secondWallet = `0x${"c".repeat(40)}`;
  const message = buildMintAlert({ ...alert, wallets: [wallet, secondWallet],
    observationWindow: { start: 900, end: 950 }, floor: "0.000359 ETH",
    progress: "25 / 100 (25%)" });
  assert.equal(message.content, `<@&${mintRoleId}>`);
  assert.deepEqual(message.allowedMentions?.parse, []);
  assert.deepEqual(message.allowedMentions?.roles, [mintRoleId]);
  const embed = JSON.parse(JSON.stringify(message.embeds?.[0]));
  assert.equal(embed.color, 0x111111);
  assert.ok(embed.description.includes(`[\`${wallet}\`](https://explorer.inkonchain.com/address/${wallet})`));
  assert.ok(embed.description.includes(`[\`${secondWallet}\`](https://explorer.inkonchain.com/address/${secondWallet})`));
  const visibleDescription = embed.description.replace(/\]\(https:\/\/[^)]+\)/g, "]");
  assert.ok(visibleDescription.includes(wallet));
  assert.ok(visibleDescription.includes(secondWallet));
  const row = JSON.parse(JSON.stringify(message.components?.[0]));
  assert.deepEqual(row.components.map((button: { label: string }) => button.label), ["OpenSea"]);
});
test("all available destinations produce link buttons without interaction callbacks", () => {
  const message = buildMintAlert({ ...alert, mintUrl: "https://opensea.io/mint/example",
    twitterUrl: "https://x.com/example" });
  const row = JSON.parse(JSON.stringify(message.components?.[0]));
  assert.deepEqual(row.components.map((button: { label: string }) => button.label),
    ["Mint Now", "OpenSea", "X / Twitter"]);
  assert.ok(row.components.every((button: { style: number; custom_id?: string }) =>
    button.style === 5 && !button.custom_id));
  assert.deepEqual(row.components.map((button: { url: string }) => button.url),
    ["https://opensea.io/mint/example", alert.openseaUrl, "https://x.com/example"]);
});
test("external project mint links are marked unverified while OpenSea links are not", () => {
  const external = buildMintAlert({ ...alert, mintUrl: "https://project.example/mint" });
  const description = JSON.parse(JSON.stringify(external.embeds?.[0])).description as string;
  assert.ok(description.includes(
    "⚠️ [Mint Link](https://project.example/mint) *unverified - confirm via the project's official channels before minting*"));
  assert.ok(description.includes("**⏱️ Wallet Coverage:** Unavailable\n\n⚠️ [Mint Link]"));
  const row = JSON.parse(JSON.stringify(external.components?.[0]));
  assert.equal(row.components[0].url, "https://project.example/mint");
  const externalWithoutOpenSeaEvents = buildMintAlert({
    ...alert,
    observedMints: 0,
    mintUrl: "https://project.example/mint",
  });
  const noOpenSeaEventsDescription = JSON.parse(
    JSON.stringify(externalWithoutOpenSeaEvents.embeds?.[0]),
  ).description as string;
  assert.ok(!noOpenSeaEventsDescription.includes("OpenSea recorded"));
  assert.ok(noOpenSeaEventsDescription.includes(
    "⚠️ [Mint Link](https://project.example/mint) *unverified - confirm via the project's official channels before minting*",
  ));
  const openSea = buildMintAlert({ ...alert, mintUrl: "https://opensea.io/mint/example" });
  const openSeaDescription = JSON.parse(JSON.stringify(openSea.embeds?.[0])).description as string;
  assert.ok(!openSeaDescription.includes("unverified - confirm"));
});

test("mint embed has only the requested sections in order and removes safety/contract/score details", () => {
  const walletHistory = { [wallet]: {
    sourceUrl: "https://example.com/verified-history", trackingName: "Wallet One",
    successfulMints: 3, profitableTrades: 2, winRate: 50, scamRugExposures: 1,
  } };
  const embed = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, floor: "0.000359 ETH",
    progress: "25 / 100 (25%)", observationWindow: { start: 900, end: 950 },
    walletHistory, quality: { score: 99, label: "OpenSea criteria met", components: [] } as never }).embeds?.[0]));
  assert.equal(embed.title, "🔔 Example");
  assert.equal(embed.description, [
    "**Mint Wallets**",
    `"Wallet" - [\`${wallet}\`](https://explorer.inkonchain.com/address/${wallet})`,
    "",
    "**⏱️ Wallet Coverage:** 0h",
    "",
    "**🔥 OpenSea recorded 1 mint events**",
    "",
    "**💰 Floor Price**",
    "0.000359 ETH (≈ USD unavailable)",
    "",
    "**🎟️ Mint Progress**",
    "25 / 100 (25%)",
    "",
    "**⛓️ Chain**",
    "Ink",
  ].join("\n"));
  assert.equal(embed.fields, undefined);
  assert.equal(embed.footer.text, "AlphaCollective · NFA & DYOR");
  assert.equal(embed.timestamp, undefined);
  for (const forbidden of ["Collection contract", contract, "OpenSea offers", "Grade",
    "99/100", "Successful mints", "Profitable trades", "Win rate", "Scam/rug exposures",
    "financial advice", "Recent trading activity"]) {
    assert.ok(!embed.description.includes(forbidden), `unexpected text: ${forbidden}`);
  }
  assert.equal(walletExplorer("ethereum", wallet), `https://etherscan.io/address/${wallet}`);
  assert.equal(walletExplorer("robinhood", wallet), `https://robinhoodchain.blockscout.com/address/${wallet}`);
  assert.equal(walletExplorer("unknown", wallet), undefined);
  assert.equal(walletExplorer("ink", "invalid"), undefined);
});
test("verified wallet classification and ETH/USD estimate appear only when evidence is supplied", () => {
  const embed = JSON.parse(JSON.stringify(buildMintAlert({
    ...alert,
    floor: "0.000359 ETH",
    floorUsd: 1.08,
    walletClassifications: { [wallet]: "Degen" },
  }).embeds?.[0]));
  assert.ok(embed.description.includes(`"Degen" - [\`${wallet}\`](https://explorer.inkonchain.com/address/${wallet})`));
  assert.ok(embed.description.includes("0.000359 ETH (≈ $1.08)"));
});
test("wallets use the neutral label without transaction-level degen or sniper evidence", () => {
  const embed = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, walletHistory: {
    [wallet]: { sourceUrl: "https://example.com/history", successfulMints: 20,
      profitableTrades: 10, winRate: 50 },
  } }).embeds?.[0]));
  assert.ok(embed.description.includes('"Wallet" -'));
  assert.ok(!embed.description.includes("Degen"));
  assert.ok(!embed.description.includes("Sniper"));
});
test("wallet output prefers three valid wallets and uses each network's exact explorer and chain label", () => {
  const wallets = Array.from({ length: 7 }, (_, index) =>
    `0x${String(index + 1).repeat(40)}`);
  const longList = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, wallets }).embeds?.[0]));
  assert.equal((longList.description.match(/"Wallet" - \[/g) ?? []).length, 3);
  assert.ok((longList.description.match(/"Wallet" - \[/g) ?? []).length <= 6);
  for (const wallet of wallets.slice(0, 3)) {
    assert.ok(longList.description.includes(
      `[\`${wallet}\`](https://explorer.inkonchain.com/address/${wallet})`));
  }
  const networks = [
    ["ethereum", "Ethereum", "https://etherscan.io/address/"],
    ["robinhood", "Robinhood Chain", "https://robinhoodchain.blockscout.com/address/"],
    ["ink", "Ink", "https://explorer.inkonchain.com/address/"],
  ] as const;
  for (const [chain, label, explorer] of networks) {
    const embed = JSON.parse(JSON.stringify(buildMintAlert({
      ...alert, chain, wallets: [wallet],
    }).embeds?.[0]));
    assert.ok(embed.description.endsWith(`**⛓️ Chain**\n${label}`));
    assert.ok(embed.description.includes(`](${explorer}${wallet})`));
  }
});
test("wallet output skips invalid addresses, deduplicates case variants, and shows one valid wallet when available", () => {
  const mixed = [wallet, wallet.toUpperCase().replace(/^0X/, "0x"), "not-an-address"];
  const embed = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, wallets: mixed }).embeds?.[0]));
  assert.equal((embed.description.match(/"Wallet" - \[/g) ?? []).length, 1);
  assert.ok(embed.description.includes(`https://explorer.inkonchain.com/address/${wallet})`));
});
test("wallet output stays within the compact display limit for large source lists", () => {
  const wallets = Array.from({ length: 80 }, (_, index) =>
    `0x${String(index + 1).padStart(40, "0")}`);
  const embed = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, wallets }).embeds?.[0]));
  assert.equal((embed.description.match(/"Wallet" - \[/g) ?? []).length, 3);
});
test("wallet coverage displays actual elapsed whole hours only across midnight", () => {
  const start = Date.UTC(2026, 9, 28, 18, 36) / 1000;
  const end = Date.UTC(2026, 9, 29, 0, 44) / 1000;
  const embed = JSON.parse(JSON.stringify(buildMintAlert({
    ...alert, observationWindow: { start, end },
  }).embeds?.[0]));
  assert.ok(embed.description.includes("**⏱️ Wallet Coverage:** 6h"));
  assert.ok(!embed.description.includes("Observed across"));
  assert.ok(!embed.description.includes("UTC"));
  assert.ok(!embed.description.includes("2026"));
});
test("mint embed renders sections once and in the required order", () => {
  const description = JSON.parse(JSON.stringify(buildMintAlert({
    ...alert, wallets: [wallet], observationWindow: { start: 900, end: 950 },
  }).embeds?.[0])).description as string;
  const expected = ["**Mint Wallets**", "**⏱️ Wallet Coverage:**",
    "**🔥 OpenSea recorded 1 mint events**", "**💰 Floor Price**",
    "**🎟️ Mint Progress**", "**⛓️ Chain**"];
  const positions = expected.map(section => description.indexOf(section));
  assert.ok(positions.every(position => position >= 0));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  for (const section of expected) {
    assert.equal(description.split(section).length - 1, 1);
  }
  assert.ok(description.includes(
    `"Wallet" - [\`${wallet}\`](https://explorer.inkonchain.com/address/${wallet})\n\n**⏱️ Wallet Coverage:**`));
  assert.ok(description.includes('0h\n\n**🔥 OpenSea recorded 1 mint events**'));
  assert.ok(description.includes('**🔥 OpenSea recorded 1 mint events**\n\n**💰 Floor Price**'));
  assert.ok(description.includes("Unavailable (no verified floor price)\n\n**🎟️ Mint Progress**"));
  assert.ok(description.includes("Unavailable (verified mint progress unavailable)\n\n**⛓️ Chain**"));
});
test("missing floor, progress, timestamps, and wallets are stated as unavailable without invention", () => {
  const embed = JSON.parse(JSON.stringify(buildMintAlert({ ...alert, wallets: [],
    timestamp: Number.MAX_SAFE_INTEGER }).embeds?.[0]));
  assert.ok(embed.description.includes("No wallets detected in this alert."));
  assert.ok(embed.description.includes("**⏱️ Wallet Coverage:** Unavailable"));
  assert.ok(embed.description.includes("Unavailable (no verified floor price)"));
  assert.ok(embed.description.includes("Unavailable (verified mint progress unavailable)"));
  assert.ok(embed.description.includes("≈ USD unavailable") === false);
});
test("missing, stale-window, low-volume and inactive statistics fail closed, regardless of lifetime volume", async () => {
  for (const stats of [
    {}, { total: { volume: 100000 } }, { intervals: [] },
    { intervals: [{ interval: "seven_day", volume: 100, sales: 100, volume_symbol: "ETH" }] },
    { intervals: [{ interval: "one_day", volume: 0.099, sales: 100, volume_symbol: "ETH" }] },
    { intervals: [{ interval: "one_day", volume: 1, sales: 4, volume_symbol: "ETH" }] },
    { intervals: [{ interval: "one_day", volume: 100, sales: 100, volume_symbol: "UNKNOWN" }] },
    { intervals: [{ interval: "one_day", volume: "100", sales: 100, volume_symbol: "ETH" }] },
    { intervals: [{ interval: "one_day", volume: 100, sales: 5.5, volume_symbol: "ETH" }] },
  ]) assert.equal(await providerFixture({ stats }).provider.enrich([event]), undefined);
});
test("explicit rugged or suspicious flags suppress alerts despite active trading", async () => {
  for (const flag of ["is_suspicious", "is_rugged"]) {
    assert.equal(await providerFixture({ collection: { ...collection, [flag]: true } })
      .provider.enrich([event]), undefined);
  }
});
test("activity thresholds are configurable and malformed thresholds never silently weaken filters", async () => {
  const policy = mintActivityPolicy({ ALPHA_MINT_MIN_SALES: "10",
    ALPHA_MINT_MIN_ACTIVE_OFFERS: "5", ALPHA_MINT_ACTIVITY_WINDOW: "one_hour",
    ALPHA_MINT_MIN_VOLUME_JSON: '{"ETH":2}', ALPHA_MINT_BLOCKED_COLLECTIONS: "example,ink:0xdead" });
  assert.equal(policy.minOffers, 3);
  assert.equal(policy.minSales, 10);
  assert.equal(policy.window, "one_hour");
  assert.equal(policy.minVolume.ETH, 2);
  assert.equal(policy.blockedCollections.has("example"), true);
  // Inject the same fixture transport; a block must happen before any provider request.
  const blocked = new OpenSeaMintProvider("private-test-key",
    (async () => { throw new Error("blocked collection must not be requested"); }) as typeof fetch, policy);
  assert.equal(await blocked.enrich([event]), undefined);
  for (const env of [
    { ALPHA_MINT_MIN_SALES: "0" },
    { ALPHA_MINT_MIN_VOLUME_JSON: '{"ETH":0}' }, { ALPHA_MINT_MIN_VOLUME_JSON: "bad" },
    { ALPHA_MINT_MIN_VOLUME_JSON: '{}' }, { ALPHA_MINT_ACTIVITY_WINDOW: "seven_day" },
  ]) assert.throws(() => mintActivityPolicy(env));
});
test("custom time windows and volume thresholds are applied by the provider, including exact boundaries", async () => {
  const policy = mintActivityPolicy({ ALPHA_MINT_ACTIVITY_WINDOW: "one_hour",
    ALPHA_MINT_MIN_SALES: "8", ALPHA_MINT_MIN_VOLUME_JSON: '{"USDG":100}' });
  const stats = { intervals: [{ interval: "one_hour", sales: 8, volume: 100, volume_symbol: "USDG" }] };
  const qualified = await providerFixture({ policy, stats }).provider.enrich([event]);
  assert.deepEqual(qualified?.activity, { window: "one_hour", sales: 8, volume: 100, symbol: "USDG" });
  assert.equal(await providerFixture({ policy, stats: activeStats }).provider.enrich([event]), undefined);
  const moreOffers = mintActivityPolicy({ ALPHA_MINT_MIN_ACTIVE_OFFERS: "5" });
  assert.equal(moreOffers.minOffers, 3);
  assert.equal((await providerFixture({ policy: moreOffers, offers: offers.slice(0, 3) })
    .provider.enrich([event]))?.activeOffers, 3);
  assert.equal(await providerFixture({ policy: mintActivityPolicy({
    ALPHA_MINT_BLOCKED_COLLECTIONS: `ink:${contract}`,
  }) }).provider.enrich([event]), undefined);
});
test("unavailable market statistics suppress alerts instead of inventing activity", async () => {
  assert.equal(await providerFixture({ statsFail: 404 }).provider.enrich([event]), undefined);
  await assert.rejects(providerFixture({ statsFail: 503 }).provider.enrich([event]), OpenSeaError);
});

class MemoryStore implements MintStore {
  state: MintCursor = { after: 900 };
  claims = new Map<string, string>();
  messages = 0;
  cooling = false;
  readyCalls = 0;
  cursorCalls = 0;
  saveCalls = 0;
  async ready() { this.readyCalls++; return !this.cooling; }
  async cursor() { this.cursorCalls++; return { ...this.state }; }
  async save(cursor: MintCursor) { this.saveCalls++; this.state = { ...cursor }; }
  async exists(chain: string, contract: string) { return this.claims.has(`${chain}:${contract}`); }
  async claim(value: MintAlert) {
    const key = `${value.chain}:${value.contract}`;
    if (this.cooling || this.claims.has(key)) return false;
    this.cooling = true;
    this.claims.set(key, "sending"); return true;
  }
  async sent(value: MintAlert) { this.claims.set(`${value.chain}:${value.contract}`, "sent"); this.messages++; }
  async uncertain(value: MintAlert) { this.claims.set(`${value.chain}:${value.contract}`, "uncertain"); }
}
const logger = { error() {}, warn() {} };
function pollFixture(options: { store?: MemoryStore; sendFail?: boolean; apiFail?: boolean;
  apiErrors?: unknown[]; clock?: { value: number }; warnings?: Array<{ fields: unknown; message?: string }>;
  next?: string; permissionFail?: boolean } = {}) {
  const store = options.store ?? new MemoryStore();
  const calls: (string | undefined)[] = [];
  let sends = 0;
  const provider = {
    async events(_after: number, _before: number, next?: string) {
      calls.push(next);
      if (options.apiFail) throw new OpenSeaError(429);
      if (options.apiErrors?.length) throw options.apiErrors.shift();
      return { events: [event], next: options.next };
    },
    async enrich() { return alert; },
  };
  const testLogger = {
    error() {},
    warn(fields: unknown, message?: string) { options.warnings?.push({ fields, message }); },
  };
  const poller = new MintPoller(provider, store, async () => {
    sends++; if (options.sendFail) throw new Error("ambiguous send"); return "message-id";
  }, testLogger, () => options.clock?.value ?? 1000, async () => {
    if (options.permissionFail) throw new Error("missing permission");
  });
  return { store, calls, poller, get sends() { return sends; } };
}
test("duplicate events, concurrent ticks and restarted workers send one alert only", async () => {
  const fixture = pollFixture();
  await Promise.all([fixture.poller.tick(), fixture.poller.tick(), fixture.poller.tick()]);
  const restarted = pollFixture({ store: fixture.store });
  await restarted.poller.tick();
  assert.equal(fixture.sends, 1);
  assert.equal(restarted.sends, 0);
  assert.equal(fixture.store.messages, 1);
});
test("idle minute polls reuse the in-memory cursor and cooldown without database reads or writes", async () => {
  class CachedStore extends MemoryStore {
    cooldownReads = 0;
    async cooldownUntil() { this.cooldownReads++; return undefined; }
  }
  const store = new CachedStore();
  const provider = { async events() { return { events: [] }; }, async enrich() { return undefined; } };
  const poller = new MintPoller(provider, store, async () => "unused", logger, () => 1000);
  await poller.tick();
  await poller.tick();
  assert.equal(store.cooldownReads, 1);
  assert.equal(store.cursorCalls, 1);
  assert.equal(store.readyCalls, 0);
  assert.equal(store.saveCalls, 0);
});
test("uncertain sends retain a durable claim and never trigger automatic duplicate pings", async () => {
  const fixture = pollFixture({ sendFail: true });
  await fixture.poller.tick();
  assert.equal([...fixture.store.claims.values()][0], "uncertain");
  const restarted = pollFixture({ store: fixture.store });
  await restarted.poller.tick();
  assert.equal(restarted.sends, 0);
});
test("missing permissions cannot consume a persistent alert claim", async () => {
  const fixture = pollFixture({ permissionFail: true });
  await assert.rejects(fixture.poller.tick(), /permission/);
  assert.equal(fixture.store.claims.size, 0);
  assert.equal(fixture.sends, 0);
});
test("rate limits leave the processing checkpoint intact for a subsequent retry", async () => {
  const fixture = pollFixture({ apiFail: true });
  await fixture.poller.tick();
  assert.equal(fixture.store.state.after, 900);
  assert.equal(fixture.sends, 0);
  const retry = pollFixture({ store: fixture.store });
  await retry.poller.tick();
  assert.equal(retry.sends, 1);
});
test("authentication failures are logged safely, backed off, and retry the same checkpoint", async () => {
  const clock = { value: 1000 };
  const warnings: Array<{ fields: unknown; message?: string }> = [];
  const fixture = pollFixture({
    apiErrors: [new OpenSeaError(401)],
    clock,
    warnings,
  });
  await fixture.poller.tick();
  assert.equal(fixture.store.state.after, 900);
  assert.equal(fixture.sends, 0);
  assert.equal(fixture.calls.length, 1);
  assert.deepEqual(warnings[0]?.fields, {
    openSeaFailure: "authentication",
    status: 401,
    retryAfterMs: undefined,
    retryInMs: 5 * 60_000,
  });
  clock.value = 1299;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 1);
  clock.value = 1300;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.sends, 1);
});
test("a failed startup network preflight defers polling but leaves the worker retryable", async () => {
  const clock = { value: 1000 };
  const fixture = pollFixture({ clock });
  assert.equal(fixture.poller.deferOpenSeaFailure(new OpenSeaError(401)), true);
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 0);
  clock.value = 1300;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.sends, 1);
});
test("429 Retry-After is honored while the pending event checkpoint remains unchanged", async () => {
  const clock = { value: 1000 };
  const warnings: Array<{ fields: unknown; message?: string }> = [];
  const fixture = pollFixture({
    apiErrors: [new OpenSeaError(429, 120_000)],
    clock,
    warnings,
  });
  await fixture.poller.tick();
  assert.equal(fixture.store.state.after, 900);
  assert.equal(fixture.sends, 0);
  assert.deepEqual(warnings[0]?.fields, {
    openSeaFailure: "rate_limit",
    status: 429,
    retryAfterMs: 120_000,
    retryInMs: 120_000,
  });
  clock.value = 1119;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 1);
  clock.value = 1120;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.sends, 1);
});
test("temporary service Retry-After overrides exponential retry delay", async () => {
  const clock = { value: 1000 };
  const warnings: Array<{ fields: unknown; message?: string }> = [];
  const fixture = pollFixture({
    apiErrors: [new OpenSeaError(503, 180_000)],
    clock,
    warnings,
  });
  await fixture.poller.tick();
  assert.equal((warnings[0]?.fields as { retryInMs: number }).retryInMs, 180_000);
  clock.value = 1179;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 1);
  clock.value = 1180;
  await fixture.poller.tick();
  assert.equal(fixture.sends, 1);
});
test("temporary OpenSea outages use increasing backoff and recover without skipping or duplicating", async () => {
  const clock = { value: 1000 };
  const warnings: Array<{ fields: unknown; message?: string }> = [];
  const fixture = pollFixture({
    apiErrors: [new OpenSeaError(503), new OpenSeaError(503)],
    clock,
    warnings,
  });
  await fixture.poller.tick();
  assert.equal(fixture.store.state.after, 900);
  clock.value = 1060;
  await fixture.poller.tick();
  assert.equal(fixture.store.state.after, 900);
  assert.equal((warnings[1]?.fields as { retryInMs: number }).retryInMs, 120_000);
  clock.value = 1179;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 2);
  clock.value = 1180;
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 3);
  assert.equal(fixture.sends, 1);
  assert.equal(fixture.store.messages, 1);
});
test("transient failure followed by worker restart resumes the saved page once", async () => {
  const store = new MemoryStore();
  const clock = { value: 1000 };
  const failed = pollFixture({ store, apiErrors: [new OpenSeaError(503)], clock });
  await failed.poller.tick();
  assert.equal(store.state.after, 900);
  const restarted = pollFixture({ store, clock });
  await restarted.poller.tick();
  assert.equal(restarted.calls.length, 1);
  assert.equal(restarted.sends, 1);
  const secondRestart = pollFixture({ store, clock });
  await secondRestart.poller.tick();
  assert.equal(secondRestart.sends, 0);
  assert.equal(store.messages, 1);
});
test("durable pagination resumes after bounded pages without skipping backlog", async () => {
  const fixture = pollFixture({ next: "page-two" });
  // No eligible new collection on these pages; exercise repeated cursor
  // protection without legitimately stopping early after an alert send.
  fixture.store.claims.set(`${event.chain}:${event.contract}`, "sent");
  await assert.rejects(fixture.poller.tick(), /repeated/);
  assert.equal(fixture.store.state.next, "page-two");
  assert.equal(fixture.store.state.after, 900);
});
test("stopped workers cannot send or restart polling", async () => {
  const fixture = pollFixture();
  await fixture.poller.stop();
  await fixture.poller.tick();
  assert.equal(fixture.calls.length, 0);
});
test("one missing collection does not block another collection's alert", async () => {
  const store = new MemoryStore();
  let sends = 0;
  const second = { ...event, contract: `0x${"c".repeat(40)}` };
  const poller = new MintPoller({
    async events() { return { events: [event, second] }; },
    async enrich(events) {
      if (events[0]?.contract === contract) throw new OpenSeaError(404);
      return { ...alert, contract: second.contract };
    },
  }, store, async () => { sends++; return "id"; }, logger, () => 1000);
  await poller.tick();
  assert.equal(sends, 1);
  // Keep this page for resumption after cooldown; don't lose later candidates.
  assert.equal(store.state.after, 900);
});
test("bounded pagination retains the sixth page across worker restarts", async () => {
  const store = new MemoryStore();
  const seen: (string | undefined)[] = [];
  const provider = {
    async events(_after: number, _before: number, next?: string) {
      seen.push(next);
      const index = next ? Number(next) : 0;
      return { events: [], next: index < 6 ? String(index + 1) : undefined };
    },
    async enrich() { return undefined; },
  };
  const first = new MintPoller(provider, store, async () => "unused", logger, () => 1000);
  await first.tick();
  assert.equal(store.state.next, "5");
  assert.equal(store.state.after, 900);
  const restarted = new MintPoller(provider, store, async () => "unused", logger, () => 1000);
  await restarted.tick();
  assert.deepEqual(seen, [undefined, "1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(store.state, { after: 970 });
});

test("multiple detected collections cannot trigger multiple pings; restart preserves the send interval", async () => {
  const store = new MemoryStore();
  const second = { ...event, slug: "second", contract: `0x${"c".repeat(40)}` };
  let sends = 0;
  const provider = {
    async events() { return { events: [event, second] }; },
    async enrich(events: MintEvent[]) { return { ...alert, ...events[0], wallets: [wallet], name: "Example" }; },
  };
  const first = new MintPoller(provider, store, async () => { sends++; return "id"; }, logger, () => 1000);
  await first.tick();
  const restarted = new MintPoller(provider, store, async () => { sends++; return "id"; }, logger, () => 1000);
  await restarted.tick();
  assert.equal(sends, 1);
  store.cooling = false;
  await restarted.tick();
  assert.equal(sends, 2);
});
