import { Events, GatewayIntentBits, type Client, type Message } from "discord.js";
import type { Logger } from "pino";
import { eligibleChatRule } from "./chat-reward-policy";
import { checkChatRewardStorage, recordChatReward } from "./chat-reward-service";

export const chatRewardIntents = [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent];

export async function startChatRewards(
  client: Client,
  guildId: string,
  logger: Logger,
  dependencies = { checkStorage: checkChatRewardStorage, record: recordChatReward },
): Promise<() => Promise<void>> {
  try {
    await dependencies.checkStorage();
  } catch {
    logger.error("Chat rewards disabled: required storage is unavailable. Existing commands remain available; review the development schema before publishing.");
    return async () => {};
  }
  const pending = new Set<Promise<unknown>>();
  const listener = (message: Message) => {
    const input = {
      guildId: message.guildId, channelId: message.channelId, messageId: message.id,
      userId: message.author.id, content: message.content, bot: message.author.bot,
      webhookId: message.webhookId, system: message.system,
    };
    if (!eligibleChatRule(input, guildId)) return;
    const task = dependencies.record(input, guildId).catch(() => {
      // No message bodies, tokens, or credentials in logs. A failed transaction
      // rolls back its journal entry too, so replaying that ID remains safe.
      logger.error({ messageId: message.id, channelId: message.channelId },
        "Chat reward transaction failed; check storage and balance limits. No partial reward changes were committed.");
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  client.on(Events.MessageCreate, listener);
  logger.info("Persistent chat rewards enabled for General Chat, Alpha Chat, and Alpha Wins.");
  return async () => {
    client.off(Events.MessageCreate, listener);
    await Promise.allSettled([...pending]);
  };
}
