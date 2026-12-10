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

export const alphaMarketplaceSettingsTable = pgTable(
  "alpha_marketplace_settings",
  {
    guildId: text("guild_id").primaryKey(),
    channelId: text("channel_id").notNull(),
    headerMessageId: text("header_message_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

export const alphaMarketplaceItemsTable = pgTable(
  "alpha_marketplace_items",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    price: integer("price").notNull(),
    quantity: integer("quantity"),
    awardRoleId: text("award_role_id"),
    chain: text("chain"),
    roleGateId: text("role_gate_id"),
    maxPerMember: integer("max_per_member").notNull().default(1),
    captchaHash: text("captcha_hash"),
    channelId: text("channel_id").notNull(),
    messageId: text("message_id"),
    status: text("status").notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_marketplace_items_guild_status_idx").on(
      table.guildId,
      table.status,
    ),
    check("alpha_marketplace_items_positive_price", sql`${table.price} > 0`),
    check(
      "alpha_marketplace_items_quantity_nonnegative",
      sql`${table.quantity} IS NULL OR ${table.quantity} >= 0`,
    ),
    check(
      "alpha_marketplace_items_positive_limit",
      sql`${table.maxPerMember} > 0`,
    ),
    check(
      "alpha_marketplace_items_valid_chain",
      sql`${table.chain} IS NULL OR ${table.chain} IN ('ETH', 'SOL', 'BTC')`,
    ),
    check(
      "alpha_marketplace_items_valid_status",
      sql`${table.status} IN ('draft', 'active', 'sold_out', 'disabled')`,
    ),
  ],
);

export const alphaMarketplaceItemRemovalsTable = pgTable(
  "alpha_marketplace_item_removals",
  {
    itemId: integer("item_id")
      .primaryKey()
      .references(() => alphaMarketplaceItemsTable.id, { onDelete: "restrict" }),
    guildId: text("guild_id").notNull(),
    itemName: text("item_name").notNull(),
    itemPrice: integer("item_price").notNull(),
    removedBy: text("removed_by").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_marketplace_item_removals_guild_removed_idx").on(
      table.guildId,
      table.removedAt,
    ),
    check("alpha_marketplace_item_removals_positive_price", sql`${table.itemPrice} > 0`),
  ],
);

export const alphaMarketplaceCheckoutsTable = pgTable(
  "alpha_marketplace_checkouts",
  {
    id: text("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => alphaMarketplaceItemsTable.id, { onDelete: "restrict" }),
    userId: text("user_id").notNull(),
    quantity: integer("quantity").notNull(),
    walletNetwork: text("wallet_network"),
    walletCiphertext: text("wallet_ciphertext"),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("alpha_marketplace_checkouts_guild_user_idx").on(
      table.guildId,
      table.userId,
      table.status,
    ),
    check(
      "alpha_marketplace_checkouts_positive_quantity",
      sql`${table.quantity} > 0`,
    ),
    check(
      "alpha_marketplace_checkouts_valid_network",
      sql`${table.walletNetwork} IS NULL OR ${table.walletNetwork} IN ('evm', 'solana', 'btc')`,
    ),
    check(
      "alpha_marketplace_checkouts_valid_status",
      sql`${table.status} IN ('pending', 'completed', 'cancelled', 'expired')`,
    ),
  ],
);

export const alphaMarketplacePurchasesTable = pgTable(
  "alpha_marketplace_purchases",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => alphaMarketplaceItemsTable.id, { onDelete: "restrict" }),
    checkoutId: text("checkout_id")
      .notNull()
      .references(() => alphaMarketplaceCheckoutsTable.id, {
        onDelete: "restrict",
      }),
    userId: text("user_id").notNull(),
    quantity: integer("quantity").notNull(),
    unitPrice: integer("unit_price").notNull(),
    totalPrice: integer("total_price").notNull(),
    walletNetwork: text("wallet_network"),
    walletCiphertext: text("wallet_ciphertext"),
    awardRoleId: text("award_role_id"),
    roleStatus: text("role_status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_marketplace_purchases_checkout_uq").on(table.checkoutId),
    index("alpha_marketplace_purchases_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
    index("alpha_marketplace_purchases_item_user_idx").on(
      table.guildId,
      table.itemId,
      table.userId,
    ),
    check(
      "alpha_marketplace_purchases_positive_values",
      sql`${table.quantity} > 0 AND ${table.unitPrice} > 0 AND ${table.totalPrice} > 0`,
    ),
    check(
      "alpha_marketplace_purchases_valid_network",
      sql`${table.walletNetwork} IS NULL OR ${table.walletNetwork} IN ('evm', 'solana', 'btc')`,
    ),
    check(
      "alpha_marketplace_purchases_valid_role_status",
      sql`${table.roleStatus} IN ('pending', 'assigned', 'failed', 'not_required')`,
    ),
  ],
);

export type AlphaMarketplaceItem =
  typeof alphaMarketplaceItemsTable.$inferSelect;
export type AlphaMarketplacePurchase =
  typeof alphaMarketplacePurchasesTable.$inferSelect;
