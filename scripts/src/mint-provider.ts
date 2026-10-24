import { mintActivityPolicy, type MintActivityPolicy, type WalletHistory } from "./mint-policy";
import type { QualityResult } from "./mint-quality";
import { openSeaMintStart, type MintStartEvidence } from "./mint-age";

// OpenSea REST v2 only. Remote metadata is never fetched as an arbitrary URL.
export const mintNetworks = ["ethereum", "robinhood", "ink"] as const;
export const mintChannelId = "1556955145198116884";
export const mintRoleId = "1556174531922759701";

type RecordValue = Record<string, unknown>;
export function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as RecordValue : {};
}
function list(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
export function httpsUrl(value: unknown, host?: string): string | undefined {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:" || url.username || url.password) return;
    if (host && url.hostname !== host) return;
    return url.href.length <= 512 ? url.href : undefined;
  } catch { return; }
}
export interface MintEvent {
  chain: string; slug: string; contract: string; wallet: string;
  timestamp: number; identifier: string;
}
export function parseMintEvent(value: unknown): MintEvent | undefined {
  const event = object(value);
  const nft = object(event.nft);
  if (!(event.event_type === "mint" ||
    (event.event_type === "transfer" && event.transfer_type === "mint"))) return;
  if (!mintNetworks.some(chain => chain === event.chain)) return;
  if (nft.is_disabled !== false || nft.is_nsfw !== false) return;
  const contract = text(nft.contract);
  const wallet = text(event.to_address);
  const slug = text(nft.collection);
  const identifier = text(nft.identifier);
  const timestamp = event.event_timestamp;
  if (!contract || !/^0x[a-f0-9]{40}$/i.test(contract) ||
      !wallet || !/^0x[a-f0-9]{40}$/i.test(wallet) ||
      /^0x0{40}$/i.test(wallet) || !slug || !identifier ||
      typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return;
  return { chain: String(event.chain), slug, contract: contract.toLowerCase(),
    wallet: wallet.toLowerCase(), timestamp, identifier };
}
export interface MintAlert {
  chain: string; slug: string; contract: string; name: string; timestamp: number;
  wallets: string[]; observedMints: number; activeOffers: number;
  openseaUrl: string; mintUrl?: string; twitterUrl?: string; logoUrl?: string;
  tier?: string; floor?: string; progress?: string;
  activity?: { window: string; sales: number; volume: number; symbol: string };
  walletHistory?: Record<string, WalletHistory>;
  deliveryId?: string;
  quality?: QualityResult;
  mintStart?: MintStartEvidence;
}
export class OpenSeaError extends Error {
  constructor(public readonly status: number) { super(`OpenSea HTTP ${status}`); }
}
export class OpenSeaMintProvider {
  constructor(private readonly key: string,
    private readonly request: typeof fetch = fetch,
    private readonly policy: MintActivityPolicy = mintActivityPolicy()) {}

  async get(path: string, signal?: AbortSignal): Promise<RecordValue> {
    // Never put an API key or response body into an exception.
    let response: Response;
    try {
      response = await this.request(`https://api.opensea.io/api/v2${path}`, {
        headers: { "x-api-key": this.key, accept: "application/json" },
        signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
        redirect: "error",
      });
    } catch { throw new Error("OpenSea request failed or timed out."); }
    if (!response.ok) throw new OpenSeaError(response.status);
    try { return object(await response.json()); }
    catch { throw new Error("OpenSea returned invalid JSON."); }
  }

  async supportedNetworks(signal?: AbortSignal): Promise<string[]> {
    const result = await this.get("/chains", signal);
    return list(result.chains).map(value => object(value).chain)
      .filter((value): value is string => typeof value === "string");
  }

  async events(after: number, before: number, next?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ event_type: "mint", limit: "200",
      after: String(after), before: String(before) });
    if (next) query.set("next", next);
    const result = await this.get(`/events?${query}`, signal);
    if (!Array.isArray(result.asset_events)) throw new Error("OpenSea event list missing.");
    return { events: result.asset_events.map(parseMintEvent)
      .filter((event): event is MintEvent => !!event), next: text(result.next) };
  }

  async enrich(events: MintEvent[], signal?: AbortSignal,
    onReject: (reason: string) => void = () => {}): Promise<MintAlert | undefined> {
    const event = events[0];
    if (!event) return;
    const reject = (reason: string) => { onReject(reason); return undefined; };
    if (this.policy.blockedCollections.has(event.slug.toLowerCase()) ||
        this.policy.blockedCollections.has(`${event.chain}:${event.contract}`.toLowerCase())) {
      return reject("BLOCKLIST_MATCH: Collection is explicitly excluded.");
    }
    const slug = encodeURIComponent(event.slug);
    const collection = await this.get(`/collections/${slug}`, signal);
    if (collection.is_disabled !== false || collection.is_nsfw !== false ||
        collection.collection !== event.slug ||
        !list(collection.contracts).some(value => {
          const item = object(value);
          return item.chain === event.chain &&
            text(item.address)?.toLowerCase() === event.contract;
        })) return reject("COLLECTION_IDENTITY_OR_FLAGS_FAILED: Disabled, unknown, NSFW or contract/chain mismatch.");
    const openseaUrl = httpsUrl(collection.opensea_url, "opensea.io");
    const name = text(collection.name);
    if (!openseaUrl || !name) return reject("COLLECTION_METADATA_INVALID: Trusted OpenSea URL or name missing.");
    // OpenSea's positive disabled flag is mandatory above. Honor additional
    // explicit warnings if present, but never infer "rug free" from their absence.
    if (collection.is_suspicious === true || collection.is_rugged === true) {
      return reject("COLLECTION_CRITICAL_FLAG: Upstream reported suspicious/rugged collection.");
    }
    // Recent interval statistics are required, not optional enrichment. Lifetime
    // volume, a floor price, and offers alone cannot establish recent trading.
    let statsResponse: RecordValue;
    try {
      statsResponse = await this.get(`/collections/${slug}/stats`, signal);
    } catch (error) {
      if (error instanceof OpenSeaError && error.status === 404) return reject("RECENT_STATS_UNAVAILABLE");
      throw error;
    }
    const intervals = list(statsResponse.intervals).map(object)
      .filter(item => item.interval === this.policy.window);
    if (intervals.length !== 1) return reject("RECENT_STATS_INTERVAL_MISSING_OR_CONTRADICTORY");
    const recent = intervals[0]!;
    const symbol = text(recent.volume_symbol)?.toUpperCase();
    const threshold = symbol ? this.policy.minVolume[symbol] : undefined;
    if (typeof recent.sales !== "number" || !Number.isSafeInteger(recent.sales) ||
        recent.sales < this.policy.minSales ||
        typeof recent.volume !== "number" || !Number.isFinite(recent.volume) ||
        !symbol || threshold === undefined || recent.volume < threshold) {
      return reject("RECENT_ACTIVITY_BELOW_THRESHOLD_OR_UNRELIABLE: Volume, sales or currency validation failed.");
    }

    // Count unique, currently active EVM offers on this network. Fail closed if
    // OpenSea omits the status, identity, expiry, or remaining quantity.
    const hashes = new Set<string>();
    let next: string | undefined;
    for (let page = 0; page < 3; page++) {
      const query = new URLSearchParams({ limit: "100" });
      if (next) query.set("next", next);
      const result = await this.get(`/offers/collection/${slug}?${query}`, signal);
      if (!Array.isArray(result.offers)) throw new Error("OpenSea offers missing.");
      const now = Date.now() / 1000;
      for (const value of result.offers) {
        const offer = object(value);
        const parameters = object(object(offer.protocol_data).parameters);
        const hash = text(offer.order_hash);
        const start = Number(parameters.startTime);
        const end = Number(parameters.endTime);
        if (offer.chain === event.chain && offer.status === "ACTIVE" &&
            typeof offer.remaining_quantity === "number" && offer.remaining_quantity > 0 &&
            hash && /^0x[a-f0-9]{64}$/i.test(hash) &&
            Number.isFinite(start) && Number.isFinite(end) && start <= now && end > now) {
          hashes.add(hash.toLowerCase());
        }
      }
      next = text(result.next);
      if (hashes.size >= this.policy.minOffers || !next) break;
    }
    if (hashes.size < this.policy.minOffers) return reject("INSUFFICIENT_ACTIVE_OFFERS");
    const alert: MintAlert = { chain: event.chain, slug: event.slug,
      contract: event.contract, name, timestamp: Math.max(...events.map(e => e.timestamp)),
      wallets: [...new Set(events.map(e => e.wallet))], observedMints: events.length,
      activeOffers: hashes.size, openseaUrl, logoUrl: httpsUrl(collection.image_url),
      activity: { window: this.policy.window, sales: recent.sales,
        volume: recent.volume, symbol } };
    const twitter = text(collection.twitter_username)?.replace(/^@/, "");
    if (twitter && /^[a-z0-9_]{1,15}$/i.test(twitter)) alert.twitterUrl = `https://x.com/${twitter}`;
    // Optional enrichment must not invent a zero floor or a supply cap.
    {
      const stats = object(statsResponse.total);
      if (typeof stats.floor_price === "number" && Number.isFinite(stats.floor_price) &&
          stats.floor_price > 0 && text(stats.floor_price_symbol)) {
        alert.floor = `${stats.floor_price} ${String(stats.floor_price_symbol).slice(0, 20)}`;
      }
    }
    try {
      const drop = await this.get(`/drops/${slug}`, signal);
      alert.mintStart = openSeaMintStart(drop, event);
      if (drop.chain === event.chain &&
          text(drop.contract_address)?.toLowerCase() === event.contract &&
          drop.collection_slug === event.slug && drop.is_minting === true) {
        alert.mintUrl = httpsUrl(drop.opensea_url, "opensea.io");
        const stage = object(drop.active_stage);
        alert.tier = text(stage.label) ?? text(stage.stage_type);
        const minted = text(drop.total_supply);
        const maximum = text(drop.max_supply);
        if (minted && maximum && /^\d{1,30}$/.test(minted) && /^\d{1,30}$/.test(maximum) &&
            BigInt(maximum) > 0n && BigInt(minted) <= BigInt(maximum)) {
          alert.progress = `${minted} / ${maximum} (${BigInt(minted) * 100n / BigInt(maximum)}%)`;
        }
      }
    } catch (error) {
      if (!(error instanceof OpenSeaError && error.status === 404)) throw error;
    }
    return alert;
  }
}
