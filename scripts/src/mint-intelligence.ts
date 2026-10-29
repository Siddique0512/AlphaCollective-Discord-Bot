import { object, type MintAlert, type MintWalletClassification } from "./mint-provider";

const ETH_USD_URL = "https://api.coinbase.com/v2/prices/ETH-USD/spot";
const ETHEREUM_BLOCKSCOUT = "https://eth.blockscout.com";
const ROBINHOOD_BLOCKSCOUT = "https://robinhoodchain.blockscout.com";
const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_WALLETS_PER_ALERT = 8;
const MAX_HISTORY_PAGES = 3;
const DEGEN_MIN_MINT_TRANSACTIONS = 5;
const DEGEN_MIN_COLLECTIONS = 3;

interface CacheValue<T> {
  value: T;
  expiresAt: number;
}

function retryDelay(response: Response, fallbackMs: number, now = Date.now()): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter && /^\d{1,4}$/.test(retryAfter)) {
    return Math.min(120_000, Math.max(1_000, Number(retryAfter) * 1_000));
  }
  if (retryAfter) {
    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) return Math.min(120_000, Math.max(1_000, retryAt - now));
  }
  return fallbackMs;
}

function strictPositiveNumber(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return;
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 && number < 10_000_000
    ? number : undefined;
}

export class CoinbaseEthUsdPrice {
  private cache?: CacheValue<number | undefined>;

  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async quote(): Promise<number | undefined> {
    const now = this.now();
    if (this.cache && this.cache.expiresAt > now) return this.cache.value;
    let value: number | undefined;
    let ttl = 15_000;
    try {
      const response = await this.request(ETH_USD_URL, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
        redirect: "error",
      });
      if (response.ok) {
        const data = object(object(await response.json()).data);
        if (data.base === "ETH" && data.currency === "USD") {
          value = strictPositiveNumber(data.amount);
        }
        if (value !== undefined) ttl = 60_000;
      } else if (response.status === 429) {
        ttl = retryDelay(response, 30_000);
      }
    } catch {
      // A price-feed failure never blocks the mint alert; the embed says unavailable.
    }
    this.cache = { value, expiresAt: this.now() + ttl };
    return value;
  }
}

const CURSOR_KEYS = new Set([
  "block_number", "index", "batch_log_index", "batch_block_hash",
  "batch_transaction_hash", "index_in_batch",
]);

function makeCursor(value: unknown): URLSearchParams | undefined {
  if (value === null || value === undefined) return;
  const record = object(value);
  const entries = Object.entries(record);
  if (!entries.length || entries.some(([key, item]) =>
    !CURSOR_KEYS.has(key) || (typeof item !== "number" && typeof item !== "string") ||
    String(item).length > 128)) return;
  return new URLSearchParams(entries.map(([key, item]) => [key, String(item)]));
}

function addressHash(value: unknown): string | undefined {
  const hash = object(value).hash;
  return typeof hash === "string" && /^0x[a-f0-9]{40}$/i.test(hash)
    ? hash.toLowerCase() : undefined;
}

function isValidMintTransfer(value: unknown, wallet: string, cutoff: number, now: number):
  { txHash: string; collection: string; block: number } | undefined {
  const transfer = object(value);
  const token = object(transfer.token);
  const timestamp = typeof transfer.timestamp === "string" ? Date.parse(transfer.timestamp) : NaN;
  const block = transfer.block_number;
  const txHash = transfer.transaction_hash;
  const collection = token.address_hash;
  if (transfer.type !== "token_minting" || transfer.token_type !== "ERC-721" ||
      addressHash(transfer.from) !== "0x0000000000000000000000000000000000000000" ||
      addressHash(transfer.to) !== wallet ||
      !Number.isFinite(timestamp) || timestamp < cutoff || timestamp > now + 120_000 ||
      typeof block !== "number" || !Number.isSafeInteger(block) || block <= 0 ||
      typeof txHash !== "string" || !/^0x[a-f0-9]{64}$/i.test(txHash) ||
      typeof collection !== "string" || !/^0x[a-f0-9]{40}$/i.test(collection)) return;
  return { txHash: txHash.toLowerCase(), collection: collection.toLowerCase(), block };
}

export class BlockscoutWalletClassifier {
  private readonly cache = new Map<string, CacheValue<MintWalletClassification>>();
  private readonly rateLimitedUntil = new Map<string, number>();

  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async classify(chain: string, rawWallet: string): Promise<MintWalletClassification> {
    const wallet = rawWallet.toLowerCase();
    const baseUrl = chain === "ethereum" ? ETHEREUM_BLOCKSCOUT :
      chain === "robinhood" ? ROBINHOOD_BLOCKSCOUT : undefined;
    if (!baseUrl || !/^0x[a-f0-9]{40}$/.test(wallet)) return "Wallet";

    const cacheKey = `${chain}:${wallet}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > this.now()) return cached.value;
    if ((this.rateLimitedUntil.get(baseUrl) ?? 0) > this.now()) return "Wallet";
    const result = await this.loadHistory(baseUrl, wallet);
    const ttl = result === "Wallet" ? 30_000 : 15 * 60_000;
    this.cache.set(cacheKey, { value: result, expiresAt: this.now() + ttl });
    if (this.cache.size > 1_000) {
      for (const [key, entry] of this.cache) {
        if (entry.expiresAt <= this.now()) this.cache.delete(key);
      }
      while (this.cache.size > 1_000) {
        const oldest = this.cache.keys().next().value as string | undefined;
        if (!oldest) break;
        this.cache.delete(oldest);
      }
    }
    return result;
  }

  private async loadHistory(baseUrl: string, wallet: string): Promise<MintWalletClassification> {
    const now = this.now();
    const cutoff = now - HISTORY_WINDOW_MS;
    const transactions = new Set<string>();
    const collections = new Set<string>();
    const blocks = new Set<number>();
    let cursor: URLSearchParams | undefined;
    const seenCursors = new Set<string>();

    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const query = new URLSearchParams({ type: "ERC-721", items_count: "100" });
      cursor?.forEach((value, key) => query.set(key, value));
      let response: Response;
      try {
        response = await this.request(
          `${baseUrl}/api/v2/addresses/${wallet}/token-transfers?${query}`,
          { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000),
            redirect: "error" },
        );
      } catch {
        return "Wallet";
      }
      if (response.status === 429) {
        this.rateLimitedUntil.set(baseUrl, this.now() + retryDelay(response, 30_000, this.now()));
        return "Wallet";
      }
      if (!response.ok) return "Wallet";

      let body: Record<string, unknown>;
      try { body = object(await response.json()); }
      catch { return "Wallet"; }
      if (!Array.isArray(body.items)) return "Wallet";
      for (const item of body.items) {
        const mint = isValidMintTransfer(item, wallet, cutoff, now);
        if (!mint) continue;
        transactions.add(mint.txHash);
        collections.add(mint.collection);
        blocks.add(mint.block);
      }
      // This is a deliberately conservative behavioral label: repeated,
      // successful ERC-721 mints across collections and blocks, not balances.
      if (transactions.size >= DEGEN_MIN_MINT_TRANSACTIONS &&
          collections.size >= DEGEN_MIN_COLLECTIONS && blocks.size >= 3) {
        return "Degen";
      }

      if (body.next_page_params === null || body.next_page_params === undefined) return "Wallet";
      const next = makeCursor(body.next_page_params);
      if (!next) return "Wallet";
      const signature = next.toString();
      if (seenCursors.has(signature)) return "Wallet";
      seenCursors.add(signature);
      cursor = next;
    }
    // A capped/incomplete history can prove a positive pattern, but cannot prove
    // the absence of one. In that case the visible label stays neutral.
    return "Wallet";
  }
}

export class MintAlertIntelligence {
  constructor(
    private readonly priceSource = new CoinbaseEthUsdPrice(),
    private readonly walletSource: Pick<BlockscoutWalletClassifier, "classify"> =
      new BlockscoutWalletClassifier(),
  ) {}

  async enrich(alert: MintAlert): Promise<MintAlert> {
    const result: MintAlert = { ...alert };
    result.floorUsd = undefined;
    // A symbol alone cannot prove an arbitrary WETH token is the canonical
    // 1:1 wrapper on every network, so only native ETH is converted.
    const floor = alert.floor?.match(/^(\d+(?:\.\d+)?)\s+ETH$/i);
    if (floor) {
      const amount = strictPositiveNumber(floor[1]);
      const rate = amount === undefined ? undefined : await this.priceSource.quote();
      const usd = amount !== undefined && rate !== undefined ? amount * rate : undefined;
      if (usd !== undefined && Number.isFinite(usd) && usd > 0 && usd < 1e12) {
        result.floorUsd = Math.round(usd * 100) / 100;
      }
    }

    const uniqueWallets = [...new Set(alert.wallets)];
    const labels: Record<string, MintWalletClassification> = Object.fromEntries(
      uniqueWallets.map(wallet => [wallet, "Wallet"]),
    );
    const candidates = uniqueWallets.filter(wallet => /^0x[a-f0-9]{40}$/i.test(wallet))
      .slice(0, MAX_WALLETS_PER_ALERT);
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(4, candidates.length) }, async () => {
      while (nextIndex < candidates.length) {
        const wallet = candidates[nextIndex++]!;
        try { labels[wallet] = await this.walletSource.classify(alert.chain, wallet); }
        catch { labels[wallet] = "Wallet"; }
      }
    });
    await Promise.all(workers);
    result.walletClassifications = labels;
    return result;
  }
}
