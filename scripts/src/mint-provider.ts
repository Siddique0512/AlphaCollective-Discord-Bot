import { mintActivityPolicy, type MintActivityPolicy, type WalletHistory } from "./mint-policy";
import type { QualityResult } from "./mint-quality";
import { checkMintAge, openSeaMintStart, type MintStartEvidence } from "./mint-age";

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
function positiveSafeInteger(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d{1,16}$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}
function unixSeconds(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d{1,12}$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return undefined;
}
function hasPositiveOrderPrice(value: unknown) {
  const price = object(value);
  return typeof price.value === "string" && /^\d{1,80}$/.test(price.value) &&
    BigInt(price.value) > 0n && typeof price.currency === "string" &&
    !!price.currency && Number.isSafeInteger(price.decimals) &&
    Number(price.decimals) >= 0 && Number(price.decimals) <= 36;
}
function validOrderHash(value: unknown) {
  return typeof value === "string" && /^0x[a-f0-9]{64}$/i.test(value);
}
export function httpsUrl(value: unknown, host?: string): string | undefined {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:" || url.username || url.password) return;
    if (host && url.hostname !== host) return;
    return url.href.length <= 512 ? url.href : undefined;
  } catch { return; }
}
export function isOpenSeaCollectionUrl(value: unknown, slug: string) {
  const url = httpsUrl(value, "opensea.io");
  if (!url) return false;
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    return segments[0] === "collection" && segments[1] === slug;
  }
  catch { return false; }
}
export interface MintEvent {
  chain: string; slug: string; contract: string; wallet: string;
  timestamp: number; identifier: string;
}
export type MintWalletClassification = "Degen" | "Sniper" | "Wallet";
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
  observationWindow?: { start: number; end: number };
  wallets: string[]; observedMints: number; activeOffers: number;
  activeListings: number; totalSupply: number; listingPercent: number;
  openseaUrl: string; mintUrl?: string; twitterUrl?: string; logoUrl?: string;
  tier?: string; floor?: string; progress?: string;
  floorUsd?: number;
  walletClassifications?: Record<string, MintWalletClassification>;
  activity?: { window: string; sales: number; volume: number; symbol: string };
  walletHistory?: Record<string, WalletHistory>;
  deliveryId?: string;
  quality?: QualityResult;
  mintStart?: MintStartEvidence;
}
export class OpenSeaError extends Error {
  constructor(public readonly status: number, public readonly retryAfterMs?: number) {
    super(`OpenSea HTTP ${status}`);
  }
}

export class OpenSeaTransportError extends Error {
  constructor(public readonly kind: "network" | "invalid_response") {
    super(kind === "network" ? "OpenSea request failed or timed out." :
      "OpenSea returned invalid JSON.");
  }
}

export type OpenSeaFailureCategory =
  | "authentication"
  | "rate_limit"
  | "transient_service"
  | "request_rejected"
  | "network"
  | "invalid_response";

export interface OpenSeaFailureDiagnostic {
  category: OpenSeaFailureCategory;
  status?: number;
  retryAfterMs?: number;
}

export function openSeaFailureDiagnostic(error: unknown): OpenSeaFailureDiagnostic | undefined {
  if (error instanceof OpenSeaError) {
    const category: OpenSeaFailureCategory =
      error.status === 401 || error.status === 403 ? "authentication" :
      error.status === 429 ? "rate_limit" :
      error.status === 408 || error.status === 425 || error.status >= 500
        ? "transient_service" : "request_rejected";
    return { category, status: error.status, retryAfterMs: error.retryAfterMs };
  }
  if (error instanceof OpenSeaTransportError) {
    return { category: error.kind };
  }
  return undefined;
}

export function parseRetryAfterMs(value: string | null, nowMs = Date.now()): number | undefined {
  if (!value) return;
  let delayMs: number;
  if (/^\d+(?:\.\d+)?$/.test(value.trim())) {
    delayMs = Number(value.trim()) * 1000;
  } else {
    const dateMs = Date.parse(value);
    if (!Number.isFinite(dateMs)) return;
    delayMs = dateMs - nowMs;
  }
  if (!Number.isFinite(delayMs) || delayMs < 0) return;
  return Math.min(Math.ceil(delayMs), 24 * 60 * 60 * 1000);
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
    } catch { throw new OpenSeaTransportError("network"); }
    if (!response.ok) throw new OpenSeaError(response.status,
      parseRetryAfterMs(response.headers.get("retry-after")));
    try { return object(await response.json()); }
    catch { throw new OpenSeaTransportError("invalid_response"); }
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

  private async countActiveOffers(slug: string, chain: string,
    contracts: Set<string>, signal?: AbortSignal): Promise<number | undefined> {
    const hashes = new Set<string>();
    let next: string | undefined;
    const now = Math.floor(Date.now() / 1000);
    for (let page = 0; page < 100; page++) {
      const query = new URLSearchParams({ limit: "100" });
      if (next) query.set("next", next);
      const result = await this.get(`/offers/collection/${slug}?${query}`, signal);
      if (!Array.isArray(result.offers) ||
          (result.next !== undefined && result.next !== null &&
            typeof result.next !== "string")) return;
      for (const value of result.offers) {
        const offer = object(value);
        const asset = object(offer.asset);
        const criteria = object(offer.criteria);
        const parameters = object(object(offer.protocol_data).parameters);
        const start = unixSeconds(parameters.startTime);
        const end = unixSeconds(parameters.endTime);
        const hash = text(offer.order_hash);
        const remaining = positiveSafeInteger(offer.remaining_quantity);
        if (offer.chain !== chain || offer.status !== "ACTIVE" || !remaining ||
            !hash || !validOrderHash(hash) || !hasPositiveOrderPrice(offer.price_per_item) ||
            start === undefined || end === undefined || start > now || end <= now ||
            (text(asset.contract) &&
              !contracts.has(String(asset.contract).toLowerCase())) ||
            (!text(asset.contract) && Object.keys(criteria).length === 0)) continue;
        hashes.add(hash.toLowerCase());
      }
      const following = text(result.next);
      if (!following) return hashes.size;
      if (following === next) return;
      next = following;
    }
    // An incomplete cursor walk must not be presented as an exact count.
    return;
  }

  private async countActiveListings(slug: string, chain: string,
    contracts: Set<string>, signal?: AbortSignal): Promise<number | undefined> {
    const tokens = new Set<string>();
    let next: string | undefined;
    const now = Math.floor(Date.now() / 1000);
    for (let page = 0; page < 100; page++) {
      const query = new URLSearchParams({ limit: "100" });
      if (next) query.set("next", next);
      const result = await this.get(`/listings/collection/${slug}/all?${query}`, signal);
      if (!Array.isArray(result.listings) ||
          (result.next !== undefined && result.next !== null &&
            typeof result.next !== "string")) return;
      for (const value of result.listings) {
        const listing = object(value);
        const asset = object(listing.asset);
        const contract = text(asset.contract)?.toLowerCase();
        const identifier = text(asset.identifier);
        const parameters = object(object(listing.protocol_data).parameters);
        const offeredItems = list(parameters.offer);
        const item = object(offeredItems[0]);
        const start = unixSeconds(parameters.startTime);
        const end = unixSeconds(parameters.endTime);
        const remaining = positiveSafeInteger(listing.remaining_quantity);
        if (listing.chain !== chain || listing.status !== "ACTIVE" || !remaining ||
            !validOrderHash(listing.order_hash) || !hasPositiveOrderPrice(listing.price_per_item) ||
            !contract || !contracts.has(contract) || !identifier || !/^\d{1,78}$/.test(identifier) ||
            offeredItems.length !== 1 || String(item.token).toLowerCase() !== contract ||
            String(item.identifierOrCriteria) !== identifier ||
            ![2, 3].includes(Number(item.itemType)) ||
            start === undefined || end === undefined || start > now || end <= now) continue;
        tokens.add(`${contract}:${identifier}`);
      }
      const following = text(result.next);
      if (!following) return tokens.size;
      if (following === next) return;
      next = following;
    }
    return;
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
    if (!openseaUrl || !isOpenSeaCollectionUrl(openseaUrl, event.slug) || !name) {
      return reject("COLLECTION_METADATA_INVALID: Matching OpenSea collection URL or name missing.");
    }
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

    const contracts = new Set(list(collection.contracts).map(object)
      .filter(item => item.chain === event.chain)
      .map(item => text(item.address)?.toLowerCase())
      .filter((value): value is string => !!value));
    const totalSupply = positiveSafeInteger(collection.total_supply);
    if (!totalSupply) return reject("LISTING_SUPPLY_UNAVAILABLE");
    const activeOffers = await this.countActiveOffers(slug, event.chain, contracts, signal);
    if (activeOffers === undefined) return reject("ACTIVE_OFFER_COUNT_UNAVAILABLE");
    if (activeOffers < this.policy.minOffers) return reject("INSUFFICIENT_ACTIVE_OFFERS");
    const activeListings = await this.countActiveListings(slug, event.chain, contracts, signal);
    if (activeListings === undefined) return reject("ACTIVE_LISTING_COUNT_UNAVAILABLE");
    if (activeListings > totalSupply) return reject("ACTIVE_LISTING_COUNT_EXCEEDS_SUPPLY");
    const listingPercent = Number((activeListings * 100 / totalSupply).toFixed(2));
    if (BigInt(activeListings) * 100n < BigInt(totalSupply) * 3n) {
      return reject("LISTED_SUPPLY_BELOW_3_PERCENT");
    }
    const alert: MintAlert = { chain: event.chain, slug: event.slug,
      contract: event.contract, name, timestamp: Math.max(...events.map(e => e.timestamp)),
      observationWindow: {
        start: Math.min(...events.map(e => e.timestamp)),
        end: Math.max(...events.map(e => e.timestamp)),
      },
      wallets: [...new Set(events.map(e => e.wallet))], observedMints: events.length,
      activeOffers, activeListings, totalSupply, listingPercent,
      openseaUrl, logoUrl: httpsUrl(collection.image_url),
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
    let drop: RecordValue;
    try {
      drop = await this.get(`/drops/${slug}`, signal);
    } catch (error) {
      if (error instanceof OpenSeaError && error.status === 404) {
        return reject("OPENSEA_DROP_NOT_FOUND");
      }
      throw error;
    }
    const mintStart = openSeaMintStart(drop, event);
    const mintUrl = httpsUrl(drop.opensea_url, "opensea.io");
    if (!mintStart || !mintUrl || !isOpenSeaCollectionUrl(mintUrl, event.slug)) {
      return reject("OPENSEA_MINT_NOT_CONFIRMED: Matching live OpenSea drop or start schedule missing.");
    }
    if (checkMintAge({ ...event, mintStart }).status !== "pass") {
      return reject("MINT_START_UNVERIFIED_OR_OLDER_THAN_48_HOURS");
    }
    alert.mintStart = mintStart;
    alert.mintUrl = mintUrl;
    const stage = object(drop.active_stage);
    alert.tier = text(stage.label) ?? text(stage.stage_type);
    const minted = text(drop.total_supply);
    const maximum = text(drop.max_supply);
    if (minted && maximum && /^\d{1,30}$/.test(minted) && /^\d{1,30}$/.test(maximum) &&
        BigInt(maximum) > 0n && BigInt(minted) <= BigInt(maximum)) {
      alert.progress = `${minted} / ${maximum} (${BigInt(minted) * 100n / BigInt(maximum)}%)`;
    }
    return alert;
  }
}
