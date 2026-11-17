import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const alphaAuctionsTable = pgTable(
  "alpha_auctions",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    creatorId: text("creator_id").notNull(),
    title: text("title").notNull(),
    projectX: text("project_x").notNull(),
    description: text("description").notNull(),
    spots: integer("spots").notNull(),
    spotType: text("spot_type").notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    // Legacy NOT NULL storage retained for historical rows; no longer affects bidding.
    minBid: integer("min_bid").notNull(),
    minIncrement: integer("min_increment").notNull(),
    burnPercentage: integer("burn_percentage").notNull().default(40),
    treasuryPercentage: integer("treasury_percentage").notNull().default(60),
    imageUrl: text("image_url"),
    rules: text("rules"),
    channelId: text("channel_id").notNull(),
    messageId: text("message_id"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    index("alpha_auctions_guild_status_ends_idx").on(
      table.guildId,
      table.status,
      table.endsAt,
    ),
    index("alpha_auctions_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
  ],
);

export const alphaAuctionBidsTable = pgTable(
  "alpha_auction_bids",
  {
    id: serial("id").primaryKey(),
    auctionId: integer("auction_id")
      .notNull()
      .references(() => alphaAuctionsTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    amount: integer("amount").notNull(),
    walletNetwork: text("wallet_network"),
    walletCiphertext: text("wallet_ciphertext"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("alpha_auction_bids_auction_user_uq").on(
      table.auctionId,
      table.userId,
    ),
    index("alpha_auction_bids_auction_status_amount_idx").on(
      table.auctionId,
      table.status,
      table.amount,
    ),
  ],
);

export const alphaAuctionBidEventsTable = pgTable(
  "alpha_auction_bid_events",
  {
    id: serial("id").primaryKey(),
    auctionId: integer("auction_id")
      .notNull()
      .references(() => alphaAuctionsTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    action: text("action").notNull(),
    amount: integer("amount").notNull(),
    burned: integer("burned"),
    treasuryAmount: integer("treasury_amount"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("alpha_auction_bid_events_auction_created_idx").on(
      table.auctionId,
      table.createdAt,
    ),
  ],
);

export const alphaTreasuriesTable = pgTable("alpha_treasuries", {
  guildId: text("guild_id").notNull(),
  balance: integer("balance").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  primaryKey({ columns: [table.guildId], name: "alpha_treasuries_guild_pk" }),
]);

export const alphaTreasuryTransactionsTable = pgTable(
  "alpha_treasury_transactions",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id").notNull(),
    auctionId: integer("auction_id")
      .notNull()
      .references(() => alphaAuctionsTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    winningBid: integer("winning_bid").notNull(),
    burned: integer("burned").notNull(),
    treasuryAmount: integer("treasury_amount").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("alpha_treasury_transactions_auction_user_uq").on(
      table.auctionId,
      table.userId,
    ),
    index("alpha_treasury_transactions_guild_created_idx").on(
      table.guildId,
      table.createdAt,
    ),
  ],
);

export type AlphaAuction = typeof alphaAuctionsTable.$inferSelect;
export type AlphaAuctionBid = typeof alphaAuctionBidsTable.$inferSelect;
export type AlphaTreasuryTransaction =
  typeof alphaTreasuryTransactionsTable.$inferSelect;

/** Settlement outbox: created atomically, never backfilled for historical auctions. */
export const alphaAuctionAnnouncementsTable = pgTable("alpha_auction_announcements", {
  auctionId: integer("auction_id").primaryKey()
    .references(() => alphaAuctionsTable.id, { onDelete: "cascade" }),
  guildId: text("guild_id").notNull(),
  channelId: text("channel_id").notNull(),
  status: text("status").notNull().default("pending"),
  nextPage: integer("next_page").notNull().default(0),
  messageIds: jsonb("message_ids").$type<string[]>().notNull().default([]),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("alpha_auction_announcements_status_idx").on(table.guildId, table.status)]);
