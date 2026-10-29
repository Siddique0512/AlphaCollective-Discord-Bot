import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockscoutWalletClassifier, CoinbaseEthUsdPrice, MintAlertIntelligence } from "./mint-intelligence";
import type { MintAlert } from "./mint-provider";

const wallet = `0x${"a".repeat(40)}`;
const zero = `0x${"0".repeat(40)}`;
const baseAlert: MintAlert = {
  chain: "ethereum",
  slug: "sample",
  contract: `0x${"f".repeat(40)}`,
  name: "Sample",
  timestamp: 1_800_000_000,
  wallets: [wallet],
  observedMints: 1,
  activeOffers: 3,
  activeListings: 3,
  totalSupply: 100,
  listingPercent: 3,
  openseaUrl: "https://opensea.io/collection/sample",
  floor: "0.000359 ETH",
};

function response(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers });
}

test("Coinbase spot quote converts ETH floor and caches successful values", async () => {
  let calls = 0;
  let now = 1_800_000_000_000;
  const priceSource = new CoinbaseEthUsdPrice(async (input, init) => {
    calls++;
    assert.equal(String(input), "https://api.coinbase.com/v2/prices/ETH-USD/spot");
    assert.ok(init?.signal);
    return response({ data: { base: "ETH", currency: "USD", amount: "3000.00" } });
  }, () => now);
  const enrichment = new MintAlertIntelligence(priceSource, {
    async classify() { return "Wallet"; },
  });
  const first = await enrichment.enrich(baseAlert);
  assert.equal(first.floorUsd, 1.08);
  assert.equal(calls, 1);
  await enrichment.enrich(baseAlert);
  assert.equal(calls, 1);
  now += 60_001;
  await enrichment.enrich(baseAlert);
  assert.equal(calls, 2);
});

test("Coinbase failures, invalid quotes and 429 responses fall back without inventing USD", async () => {
  const failures: Array<(input: string | URL | Request, init?: RequestInit) => Promise<Response>> = [
    async () => response({ data: { base: "ETH", currency: "USD", amount: "0" } }),
    async () => response({ data: { base: "BTC", currency: "USD", amount: "3000" } }),
    async () => response({ data: { base: "ETH", currency: "USD", amount: "NaN" } }),
    async () => response({}, 429, { "retry-after": "60" }),
    async () => response({}, 503),
    async () => { throw new Error("timeout"); },
  ];
  for (const request of failures) {
    const priceSource = new CoinbaseEthUsdPrice(request as typeof fetch);
    const enrichment = new MintAlertIntelligence(priceSource, {
      async classify() { return "Wallet"; },
    });
    const enriched = await enrichment.enrich(baseAlert);
    assert.equal(enriched.floorUsd, undefined);
  }
  const nonEth = await new MintAlertIntelligence(
    new CoinbaseEthUsdPrice(async () => response({ data: { base: "ETH", currency: "USD", amount: "3000" } })),
    { async classify() { return "Wallet"; } },
  ).enrich({ ...baseAlert, floor: "0.5 USDG" });
  assert.equal(nonEth.floorUsd, undefined);
  const unverifiedWrapper = await new MintAlertIntelligence(
    new CoinbaseEthUsdPrice(async () => response({ data: { base: "ETH", currency: "USD", amount: "3000" } })),
    { async classify() { return "Wallet"; } },
  ).enrich({ ...baseAlert, floor: "0.5 WETH", floorUsd: 999 });
  assert.equal(unverifiedWrapper.floorUsd, undefined);
});

test("Coinbase 429 honors Retry-After and avoids repeated requests during the cooldown", async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const provider = new CoinbaseEthUsdPrice(async () => {
    calls++;
    return response({}, 429, { "retry-after": "60" });
  }, () => now);
  assert.equal(await provider.quote(), undefined);
  now += 30_000;
  assert.equal(await provider.quote(), undefined);
  assert.equal(calls, 1);
  now += 31_000;
  assert.equal(await provider.quote(), undefined);
  assert.equal(calls, 2);
});

function mintTransfer(options: {
  transaction?: string; contract?: string; block?: number; timestamp?: string;
  type?: string; from?: string; to?: string; tokenType?: string;
} = {}) {
  const index = options.transaction?.slice(-2) ?? "01";
  return {
    type: options.type ?? "token_minting",
    token_type: options.tokenType ?? "ERC-721",
    transaction_hash: options.transaction ?? `0x${index.repeat(32)}`,
    block_number: options.block ?? 100,
    timestamp: options.timestamp ?? new Date(Date.now() - 60_000).toISOString(),
    from: { hash: options.from ?? zero },
    to: { hash: options.to ?? wallet },
    token: { address_hash: options.contract ?? `0x${"1".repeat(40)}` },
  };
}

function repeatedMintHistory() {
  return Array.from({ length: 5 }, (_, index) => mintTransfer({
    transaction: `0x${String(index + 1).padStart(2, "0").repeat(32)}`,
    contract: `0x${String(index + 1).repeat(40)}`,
    block: 100 + index,
  }));
}

test("Blockscout classifies repeated recent NFT mints only with transaction, time and block evidence", async () => {
  let requested = "";
  const classifier = new BlockscoutWalletClassifier(async (input, init) => {
    requested = String(input);
    assert.ok(init?.signal);
    return response({ items: repeatedMintHistory(), next_page_params: null });
  });
  assert.equal(await classifier.classify("ethereum", wallet), "Degen");
  assert.ok(requested.startsWith(`https://eth.blockscout.com/api/v2/addresses/${wallet}/token-transfers?`));
  assert.ok(requested.includes("type=ERC-721"));
});

test("one transaction, one collection, sales, malformed, stale or wrong-wallet events remain Wallet", async () => {
  const cases = [
    [mintTransfer()],
    Array.from({ length: 5 }, (_, index) => mintTransfer({
      transaction: `0x${String(index + 1).padStart(2, "0").repeat(32)}`,
      contract: `0x${"1".repeat(40)}`, block: 100 + index,
    })),
    repeatedMintHistory().map(item => ({ ...item, type: "token_transfer" })),
    repeatedMintHistory().map(item => ({ ...item, from: { hash: wallet } })),
    repeatedMintHistory().map(item => ({ ...item, to: { hash: `0x${"b".repeat(40)}` } })),
    repeatedMintHistory().map(item => ({ ...item, token_type: "ERC-1155" })),
    repeatedMintHistory().map(item => ({ ...item, block_number: undefined })),
    repeatedMintHistory().map(item => ({ ...item, timestamp: "invalid" })),
    repeatedMintHistory().map(item => ({ ...item,
      timestamp: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() })),
  ];
  for (const items of cases) {
    const classifier = new BlockscoutWalletClassifier(async () =>
      response({ items, next_page_params: null }));
    assert.equal(await classifier.classify("ethereum", wallet), "Wallet");
  }
});

test("Blockscout pagination finds evidence across pages and caches classifications", async () => {
  let calls = 0;
  const classifier = new BlockscoutWalletClassifier(async input => {
    calls++;
    const url = new URL(String(input));
    if (url.searchParams.has("block_number")) {
      return response({ items: repeatedMintHistory().slice(3), next_page_params: null });
    }
    return response({ items: repeatedMintHistory().slice(0, 3),
      next_page_params: { block_number: 99, index: 2 } });
  });
  assert.equal(await classifier.classify("robinhood", wallet), "Degen");
  assert.equal(calls, 2);
  await classifier.classify("robinhood", wallet);
  assert.equal(calls, 2);
});

test("Blockscout API, timeout, malformed JSON and challenge failures use the neutral label", async () => {
  const failures = [
    async () => response({}, 429),
    async () => response({}, 503),
    async () => new Response("<html>challenge</html>", { status: 200 }),
    async () => { throw new Error("timeout"); },
  ];
  for (const request of failures) {
    const classifier = new BlockscoutWalletClassifier(request as typeof fetch);
    assert.equal(await classifier.classify("ethereum", wallet), "Wallet");
  }
  assert.equal(await new BlockscoutWalletClassifier().classify("ink", wallet), "Wallet");
  assert.equal(await new BlockscoutWalletClassifier().classify("ethereum", "not-an-address"), "Wallet");
});

test("Blockscout 429 applies Retry-After across wallets on the same chain", async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const classifier = new BlockscoutWalletClassifier(async () => {
    calls++;
    return response({}, 429, { "retry-after": "60" });
  }, () => now);
  const otherWallet = `0x${"b".repeat(40)}`;
  assert.equal(await classifier.classify("ethereum", wallet), "Wallet");
  assert.equal(await classifier.classify("ethereum", otherWallet), "Wallet");
  assert.equal(calls, 1);
  now += 61_000;
  assert.equal(await classifier.classify("ethereum", otherWallet), "Wallet");
  assert.equal(calls, 2);
});

test("Robinhood history calls use its chain-specific Blockscout host", async () => {
  let url = "";
  const classifier = new BlockscoutWalletClassifier(async input => {
    url = String(input);
    return response({ items: [], next_page_params: null });
  });
  assert.equal(await classifier.classify("robinhood", wallet), "Wallet");
  assert.ok(url.startsWith(`https://robinhoodchain.blockscout.com/api/v2/addresses/${wallet}/`));
});

test("wallets with unverified early-mint histories are never labeled Sniper", async () => {
  const classifier = new BlockscoutWalletClassifier(async () =>
    response({ items: [mintTransfer()], next_page_params: null }));
  assert.equal(await classifier.classify("ethereum", wallet), "Wallet");
});
