import { sql } from "drizzle-orm";
import { bigint, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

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

// Legacy delivery rows remain intact. New attempts append here, including
// repeat collection alerts after the 24-hour protection interval.
export const alphaMintDeliveryHistoryTable = pgTable("alpha_mint_delivery_history", {
  deliveryId: text("delivery_id").primaryKey(),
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
  index("alpha_mint_delivery_history_lookup").on(table.guildId, table.collectionSlug, table.createdAt),
  check("alpha_mint_delivery_history_status_check", sql`${table.status} IN ('sending', 'sent', 'uncertain')`),
]);

export const alphaMintSendCooldownTable = pgTable("alpha_mint_send_cooldown", {
  guildId: text("guild_id").primaryKey(),
  nextAlertAt: timestamp("next_alert_at", { withTimezone: true }).notNull(),
  delaySeconds: integer("delay_seconds").notNull(),
  deliveryId: text("delivery_id"),
}, table => [
  check("alpha_mint_send_cooldown_delay_seconds_check", sql`${table.delaySeconds} BETWEEN 900 AND 1800`),
]);
