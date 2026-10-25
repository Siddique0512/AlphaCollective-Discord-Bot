import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateChatReward, chatRewardRules, eligibleChatRule, type ChatRewardMessage } from "./chat-reward-policy";

const message: ChatRewardMessage = {
  guildId: "server", userId: "member", channelId: "1505079951676801132",
  messageId: "message", content: "a".repeat(15), bot: false,
};

test("all three channels have the requested reward rates and preserve remainders", () => {
  for (const [channel, threshold, amount] of [
    ["1505079951676801132", 5, 1],
    ["1510311541403287593", 3, 1],
    ["1510671295401033738", 1, 2],
  ] as const) {
    assert.deepEqual(eligibleChatRule({ ...message, channelId: channel }, "server"), chatRewardRules[channel]);
    let pending = 0;
    let paid = 0;
    for (let i = 1; i <= 17; i++) {
      const next = calculateChatReward(pending, threshold, amount);
      pending = next.pendingMessages;
      paid += next.reward;
      assert.equal(pending, i % threshold);
      assert.equal(paid, Math.floor(i / threshold) * amount);
    }
  }
});

test("15-character boundary uses trimmed Unicode characters, not UTF-16 halves", () => {
  for (const content of ["a".repeat(14), " ".repeat(30), "   short   ", "😀".repeat(14)]) {
    assert.equal(eligibleChatRule({ ...message, content }, "server"), undefined);
  }
  for (const content of ["a".repeat(15), "😀".repeat(15), `  ${"a".repeat(15)}  `]) {
    assert.ok(eligibleChatRule({ ...message, content }, "server"));
  }
});

test("bots, webhooks, system messages, DMs, other servers and other channels cannot earn", () => {
  for (const patch of [
    { bot: true }, { webhookId: "webhook" }, { system: true },
    { guildId: null }, { guildId: "another-server" }, { channelId: "other-channel" },
    { messageId: "" }, { userId: "" },
  ]) assert.equal(eligibleChatRule({ ...message, ...patch }, "server"), undefined);
});

test("invalid reward calculations are rejected", () => {
  for (const args of [[-1, 5, 1], [1.5, 5, 1], [0, 0, 1], [0, 5, -1]]) {
    assert.throws(() => calculateChatReward(...args as [number, number, number]));
  }
});
