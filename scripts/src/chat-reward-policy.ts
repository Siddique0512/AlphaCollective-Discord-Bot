export const chatRewardRules: Readonly<Record<string, {
  name: string;
  messagesPerReward: number;
  reward: number;
}>> = {
  "1505079951676801132": { name: "General Chat", messagesPerReward: 5, reward: 1 },
  "1510311541403287593": { name: "Alpha Chat", messagesPerReward: 3, reward: 1 },
  // Verified against the configured Discord server's channel list.
  "1510671295401033738": { name: "Alpha Wins", messagesPerReward: 1, reward: 2 },
};

export interface ChatRewardMessage {
  guildId: string | null;
  channelId: string;
  messageId: string;
  userId: string;
  content: string;
  bot: boolean;
  webhookId?: string | null;
  system?: boolean;
}

export function eligibleChatRule(message: ChatRewardMessage, configuredGuildId: string) {
  if (
    message.guildId !== configuredGuildId ||
    message.bot || message.webhookId || message.system ||
    !message.messageId || !message.userId ||
    Array.from(message.content.trim()).length < 15
  ) return undefined;
  return chatRewardRules[message.channelId];
}

export function calculateChatReward(pending: number, messagesPerReward: number, reward: number) {
  if (![pending, messagesPerReward, reward].every(Number.isSafeInteger) ||
    pending < 0 || messagesPerReward < 1 || reward < 1) {
    throw new Error("Invalid chat reward calculation.");
  }
  const total = pending + 1;
  return {
    pendingMessages: total % messagesPerReward,
    reward: Math.floor(total / messagesPerReward) * reward,
  };
}
