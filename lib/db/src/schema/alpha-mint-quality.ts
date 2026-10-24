import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const alphaMintQualityConfigTable = pgTable("alpha_mint_quality_config", {
  guildId: text("guild_id").primaryKey(),
  policy: jsonb("policy").notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("alpha_mint_quality_config_policy_check", sql`
    jsonb_typeof(${table.policy}) = 'object'
    AND (${table.policy}->>'minScore')::numeric BETWEEN 1 AND 100
    AND (${table.policy}->>'minAgeHours')::numeric BETWEEN 1 AND 8760
    AND (${table.policy}->>'minHolders')::numeric BETWEEN 2 AND 1000000
    AND (${table.policy}->>'maxTopHolderPct')::numeric > 0
    AND (${table.policy}->>'maxTop10HolderPct')::numeric >= (${table.policy}->>'maxTopHolderPct')::numeric
    AND (${table.policy}->>'maxTop10HolderPct')::numeric <= 100
    AND (${table.policy}->>'maxEvidenceAgeMinutes')::numeric BETWEEN 1 AND 60`),
]);

export const alphaMintQualityAuditTable = pgTable("alpha_mint_quality_audit", {
  auditId: text("audit_id").primaryKey(),
  guildId: text("guild_id").notNull(),
  eventType: text("event_type").notNull(),
  chain: text("chain"),
  contract: text("contract"),
  collectionSlug: text("collection_slug"),
  decision: text("decision").notNull(),
  score: integer("score"),
  reasons: jsonb("reasons").notNull(),
  details: jsonb("details").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("alpha_mint_quality_audit_recent").on(table.guildId, table.createdAt),
  check("alpha_mint_quality_audit_event_check", sql`${table.eventType} IN ('evaluation','config')`),
  check("alpha_mint_quality_audit_decision_check", sql`${table.decision} IN ('passed','rejected','manual_review','configuration_changed')`),
  check("alpha_mint_quality_audit_score_check", sql`${table.score} BETWEEN 0 AND 100`),
]);
