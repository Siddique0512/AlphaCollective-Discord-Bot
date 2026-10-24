import type { pool } from "@workspace/db";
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
);`;
export interface MintCursor { after: number; before?: number; next?: string }
export interface MintStore {
  cursor(now: number): Promise<MintCursor>;
  save(cursor: MintCursor): Promise<void>;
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
  async initialize() { await this.sql.query(mintSchema); }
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
    const result = await this.sql.query(`SELECT 1 FROM alpha_mint_alerts
      WHERE guild_id=$1 AND chain=$2 AND contract=$3`, [this.guildId, chain, contract]);
    return result.rows.length > 0;
  }
  async claim(alert: MintAlert) {
    const result = await this.sql.query(`INSERT INTO alpha_mint_alerts
      (guild_id,chain,contract,collection_slug,status,payload) VALUES ($1,$2,$3,$4,'sending',$5)
      ON CONFLICT DO NOTHING RETURNING chain`,
    [this.guildId, alert.chain, alert.contract, alert.slug, JSON.stringify(alert)]);
    return result.rows.length === 1;
  }
  async sent(alert: MintAlert, messageId: string) {
    await this.sql.query(`UPDATE alpha_mint_alerts SET status='sent',message_id=$4,sent_at=now()
      WHERE guild_id=$1 AND chain=$2 AND contract=$3`, [this.guildId, alert.chain, alert.contract, messageId]);
  }
  async uncertain(alert: MintAlert) {
    await this.sql.query(`UPDATE alpha_mint_alerts SET status='uncertain'
      WHERE guild_id=$1 AND chain=$2 AND contract=$3 AND status='sending'`,
    [this.guildId, alert.chain, alert.contract]);
  }
}
