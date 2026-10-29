import { createHash } from "node:crypto";
import { PermissionFlagsBits, type Client } from "discord.js";
import type { pool as databasePool } from "@workspace/db";
import type { Logger } from "pino";
import { mintChannelId, mintRoleId, mintNetworks, OpenSeaError, OpenSeaMintProvider,
  type MintAlert, type MintEvent } from "./mint-provider";
import { PostgresMintStore, type MintStore } from "./mint-store";
import { buildMintAlert } from "./mint-view";
import { requireQualityPass } from "./mint-quality";
import { GoPlusNftRiskSource, QualityMintProvider } from "./mint-quality-provider";
import { MintQualityStore } from "./mint-quality-store";
import { MintAlertIntelligence } from "./mint-intelligence";

interface Provider {
  events(after: number, before: number, next?: string, signal?: AbortSignal):
    Promise<{ events: MintEvent[]; next?: string }>;
  enrich(events: MintEvent[], signal?: AbortSignal): Promise<MintAlert | undefined>;
}
export class MintPoller {
  private running?: Promise<void>;
  private abort = new AbortController();
  private rejected = new Map<string, number>();
  constructor(private readonly provider: Provider, private readonly store: MintStore,
    private readonly send: (alert: MintAlert) => Promise<string>,
    private readonly logger: Pick<Logger, "error" | "warn">,
    private readonly now = () => Math.floor(Date.now() / 1000),
    private readonly checkDestination: () => Promise<void> = async () => {}) {}

  tick(): Promise<void> {
    if (this.abort.signal.aborted) return Promise.resolve();
    return this.running ??= this.poll().finally(() => { this.running = undefined; });
  }
  async stop() { this.abort.abort(); await this.running?.catch(() => {}); }
  private async poll() {
    // Do not consume events while cooling down. On resumption stale events are
    // skipped and only fresh, re-enriched candidates can trigger a new ping.
    if (!await this.store.ready()) return;
    let cursor = await this.store.cursor(this.now());
    // Fixed upper bound and durable page cursor: bounded work without skipping
    // unprocessed pages. Overlap accommodates delayed indexing at boundaries.
    if (!cursor.before) {
      cursor = { after: cursor.after, before: this.now() - 30 };
      if (cursor.before! <= cursor.after) return;
      await this.store.save(cursor);
    }
    for (let page = 0; page < 5 && !this.abort.signal.aborted; page++) {
      const result = await this.provider.events(Math.max(0, cursor.after - 120),
        cursor.before!, cursor.next, this.abort.signal);
      const groups = new Map<string, MintEvent[]>();
      for (const event of result.events) {
        if (event.timestamp < cursor.after - 120 || event.timestamp > cursor.before!) continue;
        // Do not replay stale events/pings after a long outage, but do advance pages.
        if (event.timestamp < this.now() - 15 * 60) continue;
        const key = `${event.chain}:${event.contract}`;
        groups.set(key, [...(groups.get(key) ?? []), event]);
      }
      for (const [key, events] of groups) {
        if (this.abort.signal.aborted) return;
        if ((this.rejected.get(key) ?? 0) > this.now()) continue;
        if (await this.store.exists(events[0]!.chain, events[0]!.contract)) continue;
        let alert: MintAlert | undefined;
        try {
          alert = await this.provider.enrich(events, this.abort.signal);
        } catch (error) {
          // A newly indexed NFT can reference collection metadata that does not
          // exist yet. Suppress it temporarily without blocking other collections.
          if (!(error instanceof OpenSeaError && error.status === 404)) throw error;
        }
        if (!alert) { this.rejected.set(key, this.now() + 300); continue; }
        await this.checkDestination();
        if (this.abort.signal.aborted) return;
        if (alert.timestamp < this.now() - 15 * 60) continue;
        if (!await this.store.claim(alert)) continue;
        try {
          const messageId = await this.send(alert);
          await this.store.sent(alert, messageId);
        } catch {
          // Discord send + SQL cannot be one transaction. Never re-ping after
          // ambiguous delivery or a crash: retained claims need manual review.
          await this.store.uncertain(alert);
          this.logger.error({ chain: alert.chain, collection: alert.slug },
            "Mint alert delivery uncertain; automatic resend suppressed. Check channel before manual recovery.");
        }
        // At most one attempted send per tick; the durable store enforces the
        // random 15–30 minute interval across ticks and restarts.
        return;
      }
      for (const [key, expiry] of this.rejected) {
        if (expiry <= this.now()) this.rejected.delete(key);
      }
      if (!result.next) {
        await this.store.save({ after: cursor.before! });
        return;
      }
      if (result.next === cursor.next) throw new Error("OpenSea repeated its page cursor.");
      cursor = { ...cursor, next: result.next };
      await this.store.save(cursor);
    }
  }
}

export async function startMintAlerts(client: Client, pool: typeof databasePool, guildId: string, logger: Logger) {
  const key = process.env.OPENSEA_API_KEY;
  if (!key || process.env.ALPHA_MINT_ALERTS_ENABLED === "false") {
    logger.info("Mint alerts disabled or OPENSEA_API_KEY not configured.");
    return async () => {};
  }
  const opensea = new OpenSeaMintProvider(key);
  const supported = await opensea.supportedNetworks();
  const missing = mintNetworks.filter(chain => !supported.includes(chain));
  if (missing.length) throw new Error(`OpenSea mint network support missing: ${missing.join(", ")}`);
  const destination = async () => {
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(mintChannelId);
    const role = await guild.roles.fetch(mintRoleId);
    const me = await guild.members.fetchMe();
    if (!channel?.isTextBased() || !("send" in channel) || !role) {
      throw new Error("Mint alert channel or role missing.");
    }
    const permissions = channel.permissionsFor(me);
    if (!permissions?.has([PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]) ||
      (!role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))) {
      throw new Error("Mint alert channel permissions or role mention permission missing.");
    }
    return channel;
  };
  await destination();
  const store = new PostgresMintStore(pool, guildId);
  await store.initialize();
  const quality = new MintQualityStore(pool, guildId);
  await quality.policy(); // Missing schema/invalid configuration disables alerts, not other commands.
  const provider = new QualityMintProvider(opensea, new GoPlusNftRiskSource(), quality);
  const intelligence = new MintAlertIntelligence();
  const send = async (alert: MintAlert) => {
    const channel = await destination();
    requireQualityPass(alert);
    const nonce = createHash("sha256").update(`${guildId}:${alert.deliveryId}`)
      .digest("hex").slice(0, 24);
    const displayAlert = await intelligence.enrich(alert);
    const message = await channel.send({ ...buildMintAlert(displayAlert), nonce, enforceNonce: true });
    return message.id;
  };
  const poller = new MintPoller(provider, store, send, logger, undefined,
    async () => { await destination(); });
  const tick = () => {
    void poller.tick().catch(() =>
      logger.warn("Mint alert poll failed; checkpoint retained, retrying next interval. Check OpenSea access/rate limits."));
  };
  tick();
  const timer = setInterval(tick, 60_000);
  logger.info({ networks: mintNetworks, channelId: mintChannelId }, "OpenSea mint alerts scheduled.");
  return async () => { clearInterval(timer); await poller.stop(); };
}
