import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export const alphaCollectWalletRequestsTable = pgTable(
  "alpha_collect_wallet_requests",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    projectName: text("project_name").notNull(),
    eligibleUserIds: text("eligible_user_ids").array().notNull().default([]),
    chain: text("chain"),
    deadline: timestamp("deadline", { withTimezone: true }),
    channelId: text("channel_id").notNull(),
    messageId: text("message_id"),
    status: text("status").notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    displayedSubmissions: integer("displayed_submissions").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("alpha_collect_wallet_requests_guild_id_uq").on(table.guildId, table.id),
    index("alpha_collect_wallet_requests_due_idx").on(table.guildId, table.status, table.deadline),
    check(
      "alpha_collect_wallet_requests_valid_chain",
      sql`${table.chain} IS NULL OR ${table.chain} IN ('evm', 'solana', 'btc')`,
    ),
    check(
      "alpha_collect_wallet_requests_valid_status",
      sql`${table.status} IN ('draft', 'open', 'expired', 'closed', 'failed')`,
    ),
    check(
      "alpha_collect_wallet_requests_displayed_nonnegative",
      sql`${table.displayedSubmissions} >= 0`,
    ),
  ],
);

export const alphaCollectWalletSubmissionsTable = pgTable(
  "alpha_collect_wallet_submissions",
  {
    guildId: text("guild_id").notNull(),
    requestId: integer("request_id").notNull(),
    userId: text("user_id").notNull(),
    username: text("username").notNull(),
    walletCiphertext: text("wallet_ciphertext").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "alpha_collect_wallet_submissions_pk",
      columns: [table.requestId, table.userId],
    }),
    foreignKey({
      name: "alpha_collect_wallet_submissions_request_fk",
      columns: [table.guildId, table.requestId],
      foreignColumns: [
        alphaCollectWalletRequestsTable.guildId,
        alphaCollectWalletRequestsTable.id,
      ],
    }).onDelete("restrict"),
    index("alpha_collect_wallet_submissions_request_time_idx").on(
      table.guildId,
      table.requestId,
      table.submittedAt,
    ),
  ],
);

export type AlphaCollectWalletRequest =
  typeof alphaCollectWalletRequestsTable.$inferSelect;
export type AlphaCollectWalletSubmission =
  typeof alphaCollectWalletSubmissionsTable.$inferSelect;
