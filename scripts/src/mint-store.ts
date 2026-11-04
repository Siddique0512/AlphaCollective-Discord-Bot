import type { pool } from "@workspace/db";
import { randomInt, randomUUID } from "node:crypto";
import type { MintAlert } from "./mint-provider";

export const mintSchema = `
CREATE TABLE IF NOT EXISTS alpha_mint_alert_state (
  source text PRIMARY KEY,
  after_timestamp bigint NOT NULL,
  before_timestamp bigint,
  next_cursor text
);
CREATE TABLE IF NOT EXISTS alpha_mint_alerts (
  guild_id text NOT NULL,
  chain text NOT NULL,
  contract text NOT NULL,
  collection_slug text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'uncertain')),
  payload jsonb NOT NULL,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  PRIMARY KEY (guild_id, chain, contract)
);
CREATE TABLE IF NOT EXISTS alpha_mint_delivery_history (
  delivery_id text PRIMARY KEY,
  guild_id text NOT NULL,
  chain text NOT NULL,
  contract text NOT NULL,
  collection_slug text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'uncertain')),
  payload jsonb NOT NULL,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS alpha_mint_delivery_history_lookup
  ON alpha_mint_delivery_history (guild_id, collection_slug, created_at);
CREATE TABLE IF NOT EXISTS alpha_mint_send_cooldown (
  guild_id text PRIMARY KEY,
  next_alert_at timestamptz NOT NULL,
  delay_seconds integer NOT NULL CHECK (delay_seconds BETWEEN 900 AND 1800),
  delivery_id text
);`;
export interface MintCursor { after: number; before?: number; next?: string }
export interface MintStore {
  cursor(now: number): Promise<MintCursor>;
  save(cursor: MintCursor): Promise<void>;
  ready(): Promise<boolean>;
  cooldownUntil?(): Promise<number | undefined>;
  exists(chain: string, contract: string): Promise<boolean>;
  claim(alert: MintAlert): Promise<boolean>;
  sent(alert: MintAlert, messageId: string): Promise<void>;
  uncertain(alert: MintAlert): Promise<void>;
}
// Uses only dedicated alert tables. Never updates economy or transaction tables.
export class PostgresMintStore implements MintStore {
  constructor(private readonly sql: Pick<typeof pool, "query">,
    private readonly guildId: string) {}
  private get source() { return `opensea:${this.guildId}`; }
  async initialize() {
    // Schema belongs to the development + Publish workflow, never startup DDL.
    // Missing tables disable only this optional worker and cannot reset data.
    await this.sql.query(`SELECT source,after_timestamp,before_timestamp,next_cursor
      FROM alpha_mint_alert_state LIMIT 0;
      SELECT guild_id,chain,contract,collection_slug,status,payload,message_id,created_at,sent_at
      FROM alpha_mint_alerts LIMIT 0;
      SELECT delivery_id,guild_id,chain,contract,collection_slug,status,payload,message_id,created_at,sent_at
      FROM alpha_mint_delivery_history LIMIT 0;
      SELECT guild_id,next_alert_at,delay_seconds,delivery_id FROM alpha_mint_send_cooldown LIMIT 0;`);
  }
  async cursor(now: number): Promise<MintCursor> {
    // First launch starts "now", never floods Discord with historical mints.
    await this.sql.query(`INSERT INTO alpha_mint_alert_state(source, after_timestamp)
      VALUES ($1,$2) ON CONFLICT DO NOTHING`, [this.source, now]);
    const result = await this.sql.query(`SELECT * FROM alpha_mint_alert_state WHERE source=$1`, [this.source]);
    const row = result.rows[0];
    return { after: Number(row.after_timestamp),
      before: row.before_timestamp == null ? undefined : Number(row.before_timestamp),
      next: row.next_cursor ?? undefined };
  }
  async save(cursor: MintCursor) {
    await this.sql.query(`UPDATE alpha_mint_alert_state
      SET after_timestamp=$2, before_timestamp=$3, next_cursor=$4 WHERE source=$1`,
    [this.source, cursor.after, cursor.before ?? null, cursor.next ?? null]);
  }
  async exists(chain: string, contract: string) {
    return this.duplicate(chain, contract);
  }
  private async duplicate(chain: string, contract: string) {
    const result = await this.sql.query(`SELECT 1 FROM (
      SELECT guild_id,chain,contract,status,created_at,sent_at FROM alpha_mint_alerts
      UNION ALL
      SELECT guild_id,chain,contract,status,created_at,sent_at FROM alpha_mint_delivery_history
    ) alerts WHERE guild_id=$1 AND chain=$2 AND contract=$3
      AND (status <> 'sent' OR COALESCE(sent_at,created_at) > now()-interval '24 hours')
      LIMIT 1`, [this.guildId, chain, contract]);
    return result.rows.length > 0;
  }
  private async ensureCooldown() {
    // Honor recent legacy deliveries on upgrade without altering their history.
    await this.sql.query(`INSERT INTO alpha_mint_send_cooldown
      (guild_id,next_alert_at,delay_seconds)
      SELECT $1,COALESCE(MAX(COALESCE(sent_at,created_at))+interval '30 minutes',
        '-infinity'::timestamptz),1800 FROM alpha_mint_alerts WHERE guild_id=$1
      ON CONFLICT DO NOTHING`, [this.guildId]);
  }
  async ready() {
    await this.ensureCooldown();
    const result = await this.sql.query(`SELECT 1 FROM alpha_mint_send_cooldown
      WHERE guild_id=$1 AND next_alert_at <= now()`, [this.guildId]);
    return result.rows.length === 1;
  }
  async cooldownUntil() {
    await this.ensureCooldown();
    const result = await this.sql.query(
      `SELECT next_alert_at FROM alpha_mint_send_cooldown WHERE guild_id=$1`,
      [this.guildId],
    );
    const value = result.rows[0]?.next_alert_at;
    if (!value) return undefined;
    const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(timestamp) ? timestamp : undefined;
  }
  async claim(alert: MintAlert) {
    await this.ensureCooldown();
    const delay = randomInt(900, 1801);
    const id = randomUUID();
    // One statement reserves the global send slot AND appends history. Concurrent
    // claims contend on the guild row; PostgreSQL rechecks the updated cooldown.
    // A shared slug also deduplicates a multi-chain collection.
    const result = await this.sql.query(`WITH slot AS (
      UPDATE alpha_mint_send_cooldown SET
        next_alert_at=now()+$6*interval '1 second',delay_seconds=$6,delivery_id=$7
      WHERE guild_id=$1 AND next_alert_at <= now()
        AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT guild_id,chain,contract,collection_slug,status,payload,message_id,created_at,sent_at
              FROM alpha_mint_alerts
            UNION ALL
            SELECT guild_id,chain,contract,collection_slug,status,payload,message_id,created_at,sent_at
              FROM alpha_mint_delivery_history
          ) alerts WHERE guild_id=$1
            AND (collection_slug=$4 OR (chain=$2 AND contract=$3))
            AND (status <> 'sent' OR COALESCE(sent_at,created_at) > now()-interval '24 hours')
        )
      RETURNING guild_id
    ) INSERT INTO alpha_mint_delivery_history
      (delivery_id,guild_id,chain,contract,collection_slug,status,payload)
      SELECT $7,$1,$2,$3,$4,'sending',$5 FROM slot RETURNING delivery_id`,
    [this.guildId, alert.chain, alert.contract, alert.slug,
      JSON.stringify({ ...alert, deliveryId: id }), delay, id]);
    if (result.rows.length === 1) alert.deliveryId = id;
    return result.rows.length === 1;
  }
  async sent(alert: MintAlert, messageId: string) {
    // Measure cooldown from successful delivery, not the start of a slow request.
    await this.sql.query(`WITH delivered AS (
      UPDATE alpha_mint_delivery_history SET status='sent',message_id=$3,sent_at=now()
      WHERE guild_id=$1 AND delivery_id=$2 AND status='sending' RETURNING delivery_id
    ) UPDATE alpha_mint_send_cooldown SET
      next_alert_at=GREATEST(next_alert_at,now()+delay_seconds*interval '1 second')
      WHERE guild_id=$1 AND delivery_id IN (SELECT delivery_id FROM delivered)`,
    [this.guildId, alert.deliveryId, messageId]);
  }
  async uncertain(alert: MintAlert) {
    await this.sql.query(`UPDATE alpha_mint_delivery_history SET status='uncertain'
      WHERE guild_id=$1 AND delivery_id=$2 AND status='sending'`,
    [this.guildId, alert.deliveryId]);
  }
}
