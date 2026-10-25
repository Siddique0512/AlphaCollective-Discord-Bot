import { and, eq, sql, sum } from "drizzle-orm";
import {
  alphaAuctionBidsTable, alphaAuctionsTable, alphaBalancesTable,
  alphaBalanceTransactionsTable, alphaChatRewardMessagesTable,
  alphaChatRewardProgressTable, db,
} from "@workspace/db";
import { maxAlphaBalance } from "./owner-balance-commands";
import { calculateChatReward, eligibleChatRule, type ChatRewardMessage } from "./chat-reward-policy";

export type ChatRewardDatabase = Pick<typeof db, "transaction">;

export async function recordChatReward(
  message: ChatRewardMessage,
  configuredGuildId: string,
  database: ChatRewardDatabase = db,
) {
  const rule = eligibleChatRule(message, configuredGuildId);
  if (!rule) return { status: "ignored" as const, reward: 0 };
  const guildId = configuredGuildId;
  const { userId, channelId, messageId } = message;

  return database.transaction(async tx => {
    // The unique message ID also serializes concurrent deliveries of one event.
    const inserted = await tx.insert(alphaChatRewardMessagesTable)
      .values({ guildId, userId, channelId, messageId })
      .onConflictDoNothing().returning({ messageId: alphaChatRewardMessagesTable.messageId });
    if (!inserted.length) return { status: "duplicate" as const, reward: 0 };

    await tx.insert(alphaChatRewardProgressTable)
      .values({ guildId, userId, channelId }).onConflictDoNothing();
    const progressKey = and(
      eq(alphaChatRewardProgressTable.guildId, guildId),
      eq(alphaChatRewardProgressTable.userId, userId),
      eq(alphaChatRewardProgressTable.channelId, channelId),
    );
    const [progress] = await tx.select().from(alphaChatRewardProgressTable)
      .where(progressKey).for("update");
    if (!progress) throw new Error("Chat reward progress could not be initialized.");

    const result = calculateChatReward(progress.pendingMessages, rule.messagesPerReward, rule.reward);
    let balanceAfter: number | undefined;
    if (result.reward > 0) {
      await tx.insert(alphaBalancesTable).values({ guildId, userId, balance: 0 }).onConflictDoNothing();
      const balanceKey = and(eq(alphaBalancesTable.guildId, guildId), eq(alphaBalancesTable.userId, userId));
      const [balance] = await tx.select().from(alphaBalancesTable).where(balanceKey).for("update");
      if (!balance) throw new Error("Chat reward balance could not be initialized.");
      const [reserved] = await tx.select({ amount: sum(alphaAuctionBidsTable.amount) })
        .from(alphaAuctionBidsTable)
        .innerJoin(alphaAuctionsTable, eq(alphaAuctionBidsTable.auctionId, alphaAuctionsTable.id))
        .where(and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionBidsTable.userId, userId),
          eq(alphaAuctionBidsTable.status, "active"),
        ));
      balanceAfter = balance.balance + result.reward;
      if (balanceAfter + Number(reserved?.amount ?? 0) > maxAlphaBalance) {
        throw new Error("Chat reward would exceed the maximum Alpha$ balance, including reserved bids.");
      }
      await tx.update(alphaBalancesTable).set({ balance: balanceAfter }).where(balanceKey);
      await tx.insert(alphaBalanceTransactionsTable).values({
        guildId, userId, actorId: "system:chat-rewards", direction: "add",
        amount: result.reward, balanceBefore: balance.balance, balanceAfter,
        reason: `${rule.name} message reward · Discord message ${messageId}`,
      });
    }
    await tx.update(alphaChatRewardProgressTable)
      .set({ pendingMessages: result.pendingMessages, updatedAt: new Date() }).where(progressKey);
    await tx.update(alphaChatRewardMessagesTable).set({ reward: result.reward }).where(and(
      eq(alphaChatRewardMessagesTable.guildId, guildId),
      eq(alphaChatRewardMessagesTable.messageId, messageId),
    ));
    return { status: "counted" as const, ...result, balanceAfter };
  });
}

export async function checkChatRewardStorage() {
  // Read-only readiness check. Never add tables at runtime or break other features
  // just because a deployment has not received its reviewed schema changes yet.
  await db.execute(sql`SELECT pending_messages FROM ${alphaChatRewardProgressTable} LIMIT 0`);
  await db.execute(sql`SELECT reward FROM ${alphaChatRewardMessagesTable} LIMIT 0`);
}
