import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// Only unspent progress is stored here; separate channels never share progress.
export const alphaChatRewardProgressTable = pgTable("alpha_chat_reward_progress", {
  guildId: text("guild_id").notNull(),
  userId: text("user_id").notNull(),
  channelId: text("channel_id").notNull(),
  pendingMessages: integer("pending_messages").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({
    columns: [table.guildId, table.userId, table.channelId],
    name: "alpha_chat_reward_progress_pkey",
  }),
  check("alpha_chat_progress_nonnegative", sql`${table.pendingMessages} >= 0`),
]);

// Keep message IDs, not message bodies. Never expire IDs and allow old events
// to earn again. This journal commits atomically with progress and balance changes.
export const alphaChatRewardMessagesTable = pgTable("alpha_chat_reward_messages", {
  guildId: text("guild_id").notNull(),
  messageId: text("message_id").notNull(),
  userId: text("user_id").notNull(),
  channelId: text("channel_id").notNull(),
  reward: integer("reward").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({
    columns: [table.guildId, table.messageId],
    name: "alpha_chat_reward_messages_pkey",
  }),
  index("alpha_chat_reward_messages_guild_created_idx").on(
    table.guildId,
    table.createdAt,
  ),
  check("alpha_chat_message_reward_nonnegative", sql`${table.reward} >= 0`),
]);
