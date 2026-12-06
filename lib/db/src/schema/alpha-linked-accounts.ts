import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const alphaLinkedAccountsTable = pgTable("alpha_linked_accounts", {
  userId: text("user_id").primaryKey(),
  xUsernameCiphertext: text("x_username_ciphertext").notNull(),
  ethereumAddressCiphertext: text("ethereum_address_ciphertext").notNull(),
  solanaAddressCiphertext: text("solana_address_ciphertext").notNull(),
  bitcoinAddressCiphertext: text("bitcoin_address_ciphertext").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type AlphaLinkedAccounts = typeof alphaLinkedAccountsTable.$inferSelect;
