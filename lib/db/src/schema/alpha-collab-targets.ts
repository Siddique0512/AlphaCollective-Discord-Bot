import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const alphaCollabTargetsTable = pgTable(
  "alpha_collab_targets",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    projectIdentity: text("project_identity").notNull(),
    projectUrl: text("project_url").notNull(),
    contactType: text("contact_type"),
    contactValue: text("contact_value"),
    // Kept as a fallback for targets whose legacy edit changed the X identity;
    // the current collab submission status takes precedence when available.
    statusSnapshot: text("status_snapshot"),
    createdByUserId: text("created_by_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_collab_targets_guild_project_uq").on(
      table.guildId,
      table.projectIdentity,
    ),
    index("alpha_collab_targets_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
    check(
      "alpha_collab_targets_valid_contact",
      sql`(${table.contactType} IS NULL AND ${table.contactValue} IS NULL)
        OR (${table.contactType} IN ('discord', 'x') AND ${table.contactValue} IS NOT NULL)`,
    ),
  ],
);

export const alphaCollabTargetSettingsTable = pgTable(
  "alpha_collab_target_settings",
  {
    guildId: text("guild_id").primaryKey(),
    channelId: text("channel_id").notNull(),
    messageId: text("message_id").notNull(),
    previousChannelId: text("previous_channel_id"),
    previousMessageId: text("previous_message_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "alpha_collab_target_settings_valid_previous_message",
      sql`(${table.previousChannelId} IS NULL AND ${table.previousMessageId} IS NULL)
        OR (${table.previousChannelId} IS NOT NULL AND ${table.previousMessageId} IS NOT NULL)`,
    ),
  ],
);

export type AlphaCollabTarget = typeof alphaCollabTargetsTable.$inferSelect;
