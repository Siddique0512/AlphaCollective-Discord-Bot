import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMintAlert } from "./mint-view";
import { OpenSeaError, OpenSeaMintProvider, mintRoleId, parseMintEvent,
  httpsUrl, type MintAlert, type MintEvent } from "./mint-provider";
import { MintPoller } from "./mint-worker";
import type { MintCursor, MintStore } from "./mint-store";
import { mintActivityPolicy, walletExplorer } from "./mint-policy";

const contract = `0x${"a".repeat(40)}`;
const wallet = `0x${"b".repeat(40)}`;
const rawEvent = { event_type: "transfer", transfer_type: "mint",
  chain: "ink", event_timestamp: 950, to_address: wallet,
  nft: { collection: "example", contract, identifier: "1", is_disabled: false, is_nsfw: false } };
const event: MintEvent = { chain: "ink", contract, wallet, timestamp: 950,
  slug: "example", identifier: "1" };
const alert: MintAlert = { chain: "ink", contract, name: "Example", slug: "example",
  timestamp: 950, wallets: [wallet], observedMints: 1, activeOffers: 4,
  openseaUrl: "https://opensea.io/collection/example" };
const collection = { name: "Example", collection: "example", is_disabled: false, is_nsfw: false,
  contracts: [{ chain: "ink", address: contract }], opensea_url: alert.openseaUrl,
  image_url: "https://example.com/logo.png", twitter_username: "example" };
const offers = Array.from({ length: 4 }, (_, index) => ({
  chain: "ink", status: "ACTIVE", remaining_quantity: 1,
  order_hash: `0x${String(index + 1).repeat(64)}`,
  protocol_data: { parameters: { startTime: "1", endTime: "9999999999" } },
}));
const activeStats = { intervals: [{ interval: "one_day", sales: 12, volume: 1,
  volume_symbol: "ETH" }], total: { floor_price: 1.25, floor_price_symbol: "ETH" } };
function providerFixture(options: {
  collection?: unknown; offers?: unknown; stats?: unknown; drop?: unknown; fail?: number;
  statsFail?: number; policy?: ReturnType<typeof mintActivityPolicy>;
} = {}) {
  const calls: string[] = [];
  const request = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(new Headers(init?.headers).get("x-api-key"), "private-test-key");
    let data: unknown;
    let status = options.fail ?? 200;
    if (url.pathname === "/api/v2/events") data = { asset_events: [rawEvent] };
    else if (url.pathname === "/api/v2/chains") data = { chains: [{ chain: "ink" }] };
    else if (url.pathname.includes("/offers/")) data = { offers: options.offers ?? offers };
    else if (url.pathname.endsWith("/stats")) {
      data = options.stats ?? activeStats;
      status = options.statsFail ?? status;
    }
    else if (url.pathname.includes("/drops/")) {
      data = options.drop ?? {};
      if (!options.drop && !options.fail) status = 404;
    } else data = options.collection ?? collection;
    return new Response(JSON.stringify(data), { status });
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
test("four active offers qualify; unavailable mint/grade/progress are not invented", async () => {
  const result = await providerFixture().provider.enrich([event]);
  assert.equal(result?.activeOffers, 4);
  assert.equal(result?.floor, "1.25 ETH");
  assert.equal(result?.mintUrl, undefined);
  assert.equal(result?.progress, undefined);
  assert.equal(result?.tier, undefined);
});
for (const count of [0, 1, 2, 3]) test(`${count} offers never qualifies`, async () => {
  assert.equal(await providerFixture({ offers: offers.slice(0, count) }).provider.enrich([event]), undefined);
});
test("cancelled, duplicate, expired, empty, unknown-status and wrong-chain offers do not qualify", async () => {
  for (const bad of [
    { ...offers[0], status: "CANCELLED" }, { ...offers[0], status: undefined },
    { ...offers[0], chain: "ethereum" }, { ...offers[0], remaining_quantity: 0 },
    { ...offers[0], protocol_data: { parameters: { startTime: "1", endTime: "2" } } },
    offers[1],
  ]) assert.equal(await providerFixture({ offers: [bad, ...offers.slice(1)] }).provider.enrich([event]), undefined);
});
test("disabled, unverified status, NSFW and mismatched collections are suppressed", async () => {
  for (const change of [{ is_disabled: true }, { is_disabled: undefined }, { is_nsfw: true },
    { collection: "other" }, { contracts: [] }, { opensea_url: "https://evil.test" }]) {
    assert.equal(await providerFixture({ collection: { ...collection, ...change } }).provider.enrich([event]), undefined);
  }
});
test("verified live drop supplies the mint button, real tier and bounded progress", async () => {
  const result = await providerFixture({ drop: { chain: "ink", contract_address: contract,
    collection_slug: "example", is_minting: true, opensea_url: "https://opensea.io/collection/example/overview",
    active_stage: { label: "Public" }, total_supply: "25", max_supply: "100" } }).provider.enrich([event]);
  assert.equal(result?.tier, "Public");
  assert.equal(result?.progress, "25 / 100 (25%)");
  assert.ok(result?.mintUrl);
});
test("OpenSea enrichment attaches the full-schedule mint start with source provenance", async () => {
  const now = Date.now();
  const stages = [
    { uuid: "public", start_time: new Date(now - 3600_000).toISOString(),
      end_time: new Date(now + 3600_000).toISOString() },
    { uuid: "presale", start_time: new Date(now - 24 * 3600_000).toISOString(),
      end_time: new Date(now - 2 * 3600_000).toISOString() },
  ];
  const result = await providerFixture({ drop: { chain: "ink", contract_address: contract,
    collection_slug: "example", is_minting: true, stages, active_stage: stages[0] } }).provider.enrich([event]);
  assert.equal(result?.mintStart?.startedAtUtc, stages[1]?.start_time);
  assert.equal(result?.mintStart?.source, "https://api.opensea.io/api/v2/drops/example");
  assert.equal(result?.mintStart?.chain, "ink");
  assert.equal(result?.mintStart?.contract, contract);
});
test("non-live drops and missing floor symbols never produce fabricated mint links or floors", async () => {
  const result = await providerFixture({ stats: { ...activeStats, total: { floor_price: 0.5 } },
    drop: { is_minting: false, opensea_url: "https://opensea.io" } }).provider.enrich([event]);
  assert.equal(result?.mintUrl, undefined);
  assert.equal(result?.floor, undefined);
});
test("provider errors disclose only status, not API keys or remote error bodies", async () => {
  await assert.rejects(providerFixture({ fail: 429 }).provider.enrich([event]),
    (error: unknown) => error instanceof OpenSeaError && error.message === "OpenSea HTTP 429");
});
test("embed uses near-black, contains actual wallets, and allows exactly one role ping", () => {
  const message = buildMintAlert(alert);
  assert.equal(message.content, `<@&${mintRoleId}>`);
  assert.deepEqual(message.allowedMentions?.parse, []);
  assert.deepEqual(message.allowedMentions?.roles, [mintRoleId]);
  const embed = JSON.parse(JSON.stringify(message.embeds?.[0]));
  assert.equal(embed.color, 0x111111);
  assert.ok(JSON.stringify(embed).includes(wallet));
  assert.ok(!embed.fields.some((field: { name: string }) => field.name.includes("Grade")));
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
});

test("contract field and lifetime footer are removed; wallets link to explorers with honest history fallback", () => {
  const embed = JSON.parse(JSON.stringify(buildMintAlert(alert).embeds?.[0]));
  assert.ok(!JSON.stringify(embed).includes(contract));
  assert.equal(embed.footer.text, "AlphaCollective · OpenSea data");
  const field = embed.fields.find((value: { name: string }) => value.name === "Wallet address");
  assert.ok(field.value.includes(`https://explorer.inkonchain.com/address/${wallet}`));
  assert.ok(field.value.includes("Insufficient wallet history"));
  assert.equal(walletExplorer("ethereum", wallet), `https://etherscan.io/address/${wallet}`);
  assert.equal(walletExplorer("robinhood", wallet), `https://robinhoodchain.blockscout.com/address/${wallet}`);
  assert.equal(walletExplorer("unknown", wallet), undefined);
  assert.equal(walletExplorer("ink", "invalid"), undefined);
});
test("sourced wallet history renders only present, valid metrics; missing metrics are not invented", () => {
  const withHistory = { ...alert, walletHistory: { [wallet]: {
    sourceUrl: "https://example.com/verified-history", trackingName: "Wallet One",
    successfulMints: 3, profitableTrades: 2, winRate: 50, scamRugExposures: 1,
  } } };
  const serialized = JSON.stringify(buildMintAlert(withHistory));
  for (const expected of ["Wallet One", "Successful mints: 3", "Profitable trades: 2",
    "Win rate: 50%", "Scam/rug exposures: 1", "History source"]) assert.ok(serialized.includes(expected));
  const invalid = JSON.stringify(buildMintAlert({ ...alert, walletHistory: { [wallet]: {
    sourceUrl: "https://example.com/history", winRate: 120, successfulMints: -1,
  } } }));
  assert.ok(invalid.includes("Insufficient wallet history"));
  assert.ok(!invalid.includes("Win rate"));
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
  assert.equal(policy.minOffers, 5);
  assert.equal(policy.minSales, 10);
  assert.equal(policy.window, "one_hour");
  assert.equal(policy.minVolume.ETH, 2);
  assert.equal(policy.blockedCollections.has("example"), true);
  // Inject the same fixture transport; a block must happen before any provider request.
  const blocked = new OpenSeaMintProvider("private-test-key",
    (async () => { throw new Error("blocked collection must not be requested"); }) as typeof fetch, policy);
  assert.equal(await blocked.enrich([event]), undefined);
  for (const env of [
    { ALPHA_MINT_MIN_SALES: "0" }, { ALPHA_MINT_MIN_ACTIVE_OFFERS: "3" },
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
  assert.equal(await providerFixture({ policy: moreOffers }).provider.enrich([event]), undefined);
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
  async ready() { return !this.cooling; }
  async cursor() { return { ...this.state }; }
  async save(cursor: MintCursor) { this.state = { ...cursor }; }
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
  next?: string; permissionFail?: boolean } = {}) {
  const store = options.store ?? new MemoryStore();
  const calls: (string | undefined)[] = [];
  let sends = 0;
  const provider = {
    async events(_after: number, _before: number, next?: string) {
      calls.push(next);
      if (options.apiFail) throw new OpenSeaError(429);
      return { events: [event], next: options.next };
    },
    async enrich() { return alert; },
  };
  const poller = new MintPoller(provider, store, async () => {
    sends++; if (options.sendFail) throw new Error("ambiguous send"); return "message-id";
  }, logger, () => 1000, async () => {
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
  await assert.rejects(fixture.poller.tick(), OpenSeaError);
  assert.equal(fixture.store.state.after, 900);
  assert.equal(fixture.sends, 0);
  const retry = pollFixture({ store: fixture.store });
  await retry.poller.tick();
  assert.equal(retry.sends, 1);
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
