import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const alphaBalanceTransactionsTable = pgTable(
  "alpha_balance_transactions",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    userId: text("user_id").notNull(),
    actorId: text("actor_id").notNull(),
    direction: text("direction").notNull(),
    amount: integer("amount").notNull(),
    balanceBefore: integer("balance_before").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_balance_transactions_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
    index("alpha_balance_transactions_user_created_idx").on(
      table.guildId,
      table.userId,
      table.createdAt,
    ),
    check(
      "alpha_balance_transactions_positive_amount",
      sql`${table.amount} > 0`,
    ),
    check(
      "alpha_balance_transactions_nonnegative_balances",
      sql`${table.balanceBefore} >= 0 AND ${table.balanceAfter} >= 0`,
    ),
    check(
      "alpha_balance_transactions_valid_direction",
      sql`${table.direction} IN ('add', 'remove')`,
    ),
  ],
);

export type AlphaBalanceTransaction =
  typeof alphaBalanceTransactionsTable.$inferSelect;
