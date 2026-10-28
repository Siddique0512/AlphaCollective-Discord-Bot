import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export interface AlphaTesseraMintProject {
  name: string;
  mintTime?: string;
  supply?: string;
  price?: string;
  chain?: string;
  twitterUrl?: string;
  mintUrl?: string;
}

export const alphaTesseraMintSourcesTable = pgTable(
  "alpha_tessera_mint_sources",
  {
    sourceMessageId: text("source_message_id").primaryKey(),
    guildId: text("guild_id").notNull(),
    launchDate: date("launch_date", { mode: "string" }).notNull(),
    dateSourceMessageId: text("date_source_message_id"),
    sourceKind: text("source_kind", { enum: ["calendar", "project"] }).notNull(),
    sourceCreatedAt: timestamp("source_created_at", { withTimezone: true }).notNull(),
    projects: jsonb("projects")
      .$type<AlphaTesseraMintProject[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("alpha_tessera_mint_sources_date_idx").on(table.guildId, table.launchDate),
    index("alpha_tessera_mint_sources_date_source_idx").on(
      table.guildId,
      table.dateSourceMessageId,
    ),
    check(
      "alpha_tessera_mint_sources_kind_check",
      sql`${table.sourceKind} IN ('calendar', 'project')`,
    ),
  ],
);

export const alphaTesseraDailyMintPostsTable = pgTable(
  "alpha_tessera_daily_mint_posts",
  {
    guildId: text("guild_id").notNull(),
    launchDate: date("launch_date", { mode: "string" }).notNull(),
    destinationMessageIds: jsonb("destination_message_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    payloadHash: text("payload_hash").notNull().default(""),
    rolePingedAt: timestamp("role_pinged_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.launchDate],
      name: "alpha_tessera_daily_mint_posts_pkey",
    }),
  ],
);
