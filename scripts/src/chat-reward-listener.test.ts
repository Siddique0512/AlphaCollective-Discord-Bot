import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, test } from "node:test";
import { Client, Events, GatewayIntentBits, type Message } from "discord.js";
import pino from "pino";
import { pool } from "@workspace/db";
import { chatRewardIntents, startChatRewards } from "./chat-reward-listener";

after(() => pool.end());
const logger = pino({ enabled: false });
const message = {
  guildId: "server", channelId: "1505079951676801132", id: "message",
  author: { id: "member", bot: false }, content: "A valid chat message", system: false, webhookId: null,
} as Message;
const ignored = { status: "ignored" as const, reward: 0 };

test("gateway requests both message events and the privileged content intent", () => {
  assert.ok(chatRewardIntents.includes(GatewayIntentBits.GuildMessages));
  assert.ok(chatRewardIntents.includes(GatewayIntentBits.MessageContent));
});

test("listener handles only new eligible messages and drains work before shutdown", async () => {
  const client = new EventEmitter();
  let release!: () => void;
  const work = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const stop = await startChatRewards(client as Client, "server", logger, {
    checkStorage: async () => {},
    record: async input => {
      calls++;
      assert.equal(input.messageId, message.id);
      await work;
      return ignored;
    },
  });
  client.emit(Events.MessageCreate, { ...message, author: { id: "bot", bot: true } });
  client.emit(Events.MessageUpdate, message, message);
  assert.equal(calls, 0);
  client.emit(Events.MessageCreate, message);
  let stopped = false;
  const stopping = stop().then(() => { stopped = true; });
  client.emit(Events.MessageCreate, message);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(stopped, true);
  assert.equal(client.listenerCount(Events.MessageCreate), 0);
});

test("missing storage disables only chat rewards without attaching a broken listener", async () => {
  const client = new EventEmitter();
  const stop = await startChatRewards(client as Client, "server", logger, {
    checkStorage: async () => { throw new Error("Storage not installed"); },
    record: async () => { throw new Error("Must not run"); },
  });
  assert.equal(client.listenerCount(Events.MessageCreate), 0);
  await stop();
});

test("database failures are contained and later messages still get processed", async () => {
  const client = new EventEmitter();
  let calls = 0;
  const stop = await startChatRewards(client as Client, "server", logger, {
    checkStorage: async () => {},
    record: async () => { if (++calls === 1) throw new Error("Simulated DB failure"); return ignored; },
  });
  client.emit(Events.MessageCreate, message);
  client.emit(Events.MessageCreate, { ...message, id: "next-message" });
  await stop();
  assert.equal(calls, 2);
});
