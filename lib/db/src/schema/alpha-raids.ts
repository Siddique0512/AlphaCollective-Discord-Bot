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
import { alphaAuctionsTable } from "./alpha-auctions";

export const alphaRaidsTable = pgTable(
  "alpha_raids",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    creatorId: text("creator_id").notNull(),
    channelId: text("channel_id"),
    messageId: text("message_id"),
    postUrl: text("post_url").notNull(),
    postId: text("post_id").notNull(),
    task: text("task").notNull().default("LIKE+COMMENT"),
    assignRoleId: text("assign_role_id"),
    reward: integer("reward").notNull(),
    totalPool: integer("total_pool").notNull(),
    remainingPool: integer("remaining_pool").notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("alpha_raids_guild_status_ends_idx").on(
      table.guildId,
      table.status,
      table.endsAt,
    ),
    check("alpha_raids_positive_reward", sql`${table.reward} > 0`),
    check("alpha_raids_positive_pool", sql`${table.totalPool} > 0`),
    check(
      "alpha_raids_pool_bounds",
      sql`${table.remainingPool} >= 0 AND ${table.remainingPool} <= ${table.totalPool}`,
    ),
    check(
      "alpha_raids_valid_status",
      sql`${table.status} IN ('active', 'ended')`,
    ),
  ],
);

export const alphaRaidSubmissionsTable = pgTable(
  "alpha_raid_submissions",
  {
    id: serial("id").primaryKey(),
    raidId: integer("raid_id")
      .notNull()
      .references(() => alphaRaidsTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    userId: text("user_id").notNull(),
    proofUrl: text("proof_url"),
    repostUrl: text("repost_url"),
    likeProof: text("like_proof"),
    status: text("status").notNull().default("pending"),
    submittedAt: timestamp("submitted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewReason: text("review_reason"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("alpha_raid_submissions_raid_user_uq").on(
      table.raidId,
      table.userId,
    ),
    index("alpha_raid_submissions_guild_status_submitted_idx").on(
      table.guildId,
      table.status,
      table.submittedAt,
    ),
    index("alpha_raid_submissions_guild_submitted_idx").on(
      table.guildId,
      table.submittedAt,
    ),
    check(
      "alpha_raid_submissions_valid_status",
      sql`${table.status} IN ('pending', 'approved', 'rejected', 'reward_paid')`,
    ),
  ],
);

export const alphaRaidRewardsTable = pgTable(
  "alpha_raid_rewards",
  {
    id: serial("id").primaryKey(),
    raidId: integer("raid_id")
      .notNull()
      .references(() => alphaRaidsTable.id, { onDelete: "cascade" }),
    submissionId: integer("submission_id")
      .notNull()
      .references(() => alphaRaidSubmissionsTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    userId: text("user_id").notNull(),
    approvedBy: text("approved_by").notNull(),
    amount: integer("amount").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_raid_rewards_submission_uq").on(table.submissionId),
    index("alpha_raid_rewards_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
    check("alpha_raid_rewards_positive_amount", sql`${table.amount} > 0`),
  ],
);

export const alphaRaidSubmissionEventsTable = pgTable(
  "alpha_raid_submission_events",
  {
    id: serial("id").primaryKey(),
    raidId: integer("raid_id")
      .notNull()
      .references(() => alphaRaidsTable.id, { onDelete: "cascade" }),
    submissionId: integer("submission_id")
      .notNull()
      .references(() => alphaRaidSubmissionsTable.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    userId: text("user_id").notNull(),
    actorId: text("actor_id"),
    status: text("status").notNull(),
    detail: text("detail"),
    amount: integer("amount"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_raid_submission_events_submission_created_idx").on(
      table.submissionId,
      table.createdAt,
    ),
    check(
      "alpha_raid_submission_events_valid_status",
      sql`${table.status} IN ('pending', 'approved', 'rejected', 'reward_paid')`,
    ),
  ],
);

export type AlphaRaid = typeof alphaRaidsTable.$inferSelect;
export type AlphaRaidSubmission = typeof alphaRaidSubmissionsTable.$inferSelect;
