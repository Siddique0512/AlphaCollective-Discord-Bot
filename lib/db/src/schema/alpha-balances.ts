import { createInsertSchema } from "drizzle-zod";
import {
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const alphaBalancesTable = pgTable(
  "alpha_balances",
  {
    guildId: text("guild_id").notNull(),
    userId: text("user_id").notNull(),
    balance: integer("balance").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.userId],
      name: "alpha_balances_guild_user_pk",
    }),
  ],
);

export const insertAlphaBalanceSchema = createInsertSchema(
  alphaBalancesTable,
).omit({
  createdAt: true,
  updatedAt: true,
});

export type InsertAlphaBalance = z.infer<typeof insertAlphaBalanceSchema>;
export type AlphaBalance = typeof alphaBalancesTable.$inferSelect;
