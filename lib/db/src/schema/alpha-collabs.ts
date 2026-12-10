import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const alphaCollabSubmissionsTable = pgTable(
  "alpha_collab_submissions",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    submitterUserId: text("submitter_user_id").notNull(),
    submitterUsername: text("submitter_username").notNull(),
    projectIdentity: text("project_identity").notNull(),
    projectUrl: text("project_url").notNull(),
    spots: integer("spots"),
    status: text("status").notNull().default("pending"),
    messageChannelId: text("message_channel_id"),
    messageId: text("message_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_collab_submissions_guild_user_project_uq").on(
      table.guildId,
      table.submitterUserId,
      table.projectIdentity,
    ),
    index("alpha_collab_submissions_guild_project_created_idx").on(
      table.guildId,
      table.projectIdentity,
      table.createdAt,
    ),
    check(
      "alpha_collab_submissions_spots_range",
      sql`${table.spots} IS NULL OR ${table.spots} BETWEEN 1 AND 1000000`,
    ),
    check(
      "alpha_collab_submissions_valid_status",
      sql`${table.status} IN ('pending', 'reached_out', 'awaiting_reply', 'replied', 'interested', 'not_interested', 'completed')`,
    ),
  ],
);

export const alphaCollabStatusHistoryTable = pgTable(
  "alpha_collab_status_history",
  {
    id: serial("id").primaryKey(),
    submissionId: integer("submission_id")
      .notNull()
      .references(() => alphaCollabSubmissionsTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_collab_status_history_submission_created_idx").on(
      table.submissionId,
      table.createdAt,
    ),
    check(
      "alpha_collab_status_history_valid_status",
      sql`${table.status} IN ('pending', 'reached_out', 'awaiting_reply', 'replied', 'interested', 'not_interested', 'completed')`,
    ),
  ],
);

export type AlphaCollabSubmission =
  typeof alphaCollabSubmissionsTable.$inferSelect;
