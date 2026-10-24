import { sql } from "drizzle-orm";
import { bigint, check, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Mirror the optional worker's additive DDL so future Drizzle schema operations
// recognize these persistent tables instead of proposing to remove them.
export const alphaMintAlertStateTable = pgTable("alpha_mint_alert_state", {
  source: text("source").primaryKey(),
  afterTimestamp: bigint("after_timestamp", { mode: "number" }).notNull(),
  beforeTimestamp: bigint("before_timestamp", { mode: "number" }),
  nextCursor: text("next_cursor"),
});

export const alphaMintAlertsTable = pgTable("alpha_mint_alerts", {
  guildId: text("guild_id").notNull(),
  chain: text("chain").notNull(),
  contract: text("contract").notNull(),
  collectionSlug: text("collection_slug").notNull(),
  status: text("status", { enum: ["sending", "sent", "uncertain"] }).notNull(),
  payload: jsonb("payload").notNull(),
  messageId: text("message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.guildId, table.chain, table.contract] }),
  check("alpha_mint_alerts_status_check", sql`${table.status} IN ('sending', 'sent', 'uncertain')`),
]);
