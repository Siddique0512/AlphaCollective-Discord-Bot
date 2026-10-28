import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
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

export interface AlphaTesseraMintOverrides {
  launchDate?: string;
  name?: string;
  mintTime?: string | null;
  supply?: string | null;
  price?: string | null;
  chain?: string | null;
  twitterUrl?: string | null;
  mintUrl?: string | null;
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
    mintId: serial("mint_id").notNull(),
    guildId: text("guild_id").notNull(),
    launchDate: date("launch_date", { mode: "string" }).notNull(),
    destinationMessageIds: jsonb("destination_message_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    payloadHash: text("payload_hash").notNull().default(""),
    rolePingedAt: timestamp("role_pinged_at", { withTimezone: true }),
    announcementText: text("announcement_text"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.launchDate],
      name: "alpha_tessera_daily_mint_posts_pkey",
    }),
    uniqueIndex("alpha_tessera_daily_mint_posts_mint_id_uq").on(table.mintId),
  ],
);

export const alphaTesseraMintsTable = pgTable(
  "alpha_tessera_mints",
  {
    mintId: serial("mint_id").primaryKey(),
    guildId: text("guild_id").notNull(),
    sourceDate: date("source_date", { mode: "string" }).notNull(),
    sourceKey: text("source_key").notNull(),
    launchDate: date("launch_date", { mode: "string" }).notNull(),
    sourceProject: jsonb("source_project")
      .$type<AlphaTesseraMintProject>()
      .notNull(),
    manualOverrides: jsonb("manual_overrides")
      .$type<AlphaTesseraMintOverrides>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    announcementMessageId: text("announcement_message_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_tessera_mints_guild_source_key_uq").on(table.guildId, table.sourceKey),
    index("alpha_tessera_mints_guild_date_active_idx").on(
      table.guildId,
      table.launchDate,
      table.active,
    ),
  ],
);
