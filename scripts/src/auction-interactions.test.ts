import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MessageFlags, PermissionsBitField, type ButtonInteraction, type ModalSubmitInteraction,
  type ChatInputCommandInteraction, type Client } from "discord.js";
import pino from "pino";
import { pool } from "@workspace/db";
import { handleAuctionButton, handleAuctionCommand, handleAuctionModal } from "./auction-discord";

after(() => pool.end());
const logger = pino({ level: "silent" });
const client = {} as Client;
function interaction(customId: string, guildId = "guild", wallet = "") {
  const replies: Array<{ content?: string; flags?: number }> = [];
  let shown: unknown;
  const mock = {
    customId, guildId, user: { id: "member", bot: false }, deferred: false, replied: false,
    fields: { getTextInputValue(name: string) { return name === "amount" ? "200" : wallet; } },
    isChatInputCommand() { return false; },
    async deferReply() { mock.deferred = true; },
    async reply(reply: { content?: string; flags?: number }) { replies.push(reply); mock.replied = true; },
    async editReply(reply: { content?: string }) { replies.push(reply); },
    async showModal(modal: unknown) { shown = modal; },
  };
  return { mock, replies, modal: () => shown };
}

test("Bid asks privately for a network; each network button opens its required wallet form", async () => {
  const first = interaction("alpha-auction:bid:12");
  await handleAuctionButton(first.mock as unknown as ButtonInteraction, client, "guild", logger);
  assert.equal(first.replies[0]?.flags, MessageFlags.Ephemeral);
  for (const network of ["evm", "solana", "btc"]) {
    const f = interaction(`alpha-auction:bid-wallet:${network}:12`);
    await handleAuctionButton(f.mock as unknown as ButtonInteraction, client, "guild", logger);
    assert.match(JSON.stringify(f.modal()), new RegExp(`submit:${network}:12`));
  }
});

test("cross-server wallet buttons and modals cannot access the database", async () => {
  const button = interaction("alpha-auction:bid-wallet:evm:12", "other");
  await handleAuctionButton(button.mock as unknown as ButtonInteraction, client, "guild", logger);
  assert.match(button.replies[0]?.content ?? "", /configured server/);
  assert.equal(button.modal(), undefined);
  const modal = interaction("alpha-auction:submit:evm:12", "other");
  await handleAuctionModal(modal.mock as unknown as ModalSubmitInteraction, client, "guild", logger);
  assert.equal(modal.replies[0]?.flags, MessageFlags.Ephemeral);
});

test("legacy forms and wrong-network addresses fail privately before any bid can be reserved", async () => {
  for (const [id, address, expected] of [
    ["alpha-auction:submit:12", "", /outdated/],
    ["alpha-auction:submit:evm:12", "So11111111111111111111111111111111111111112", /EVM address/],
    ["alpha-auction:submit:solana:12", "", /Solana address/],
  ] as const) {
    const f = interaction(id, "guild", address);
    await handleAuctionModal(f.mock as unknown as ModalSubmitInteraction, client, "guild", logger);
    assert.equal(f.mock.deferred, true);
    assert.match(f.replies[0]?.content ?? "", expected);
  }
});

test("non-staff cannot access auction results or private winner wallet exports", async () => {
  const f = interaction("");
  const mock = { ...f.mock, memberPermissions: new PermissionsBitField(),
    isChatInputCommand: () => true };
  await handleAuctionCommand(mock as unknown as ChatInputCommandInteraction, client, "guild", logger);
  assert.match(f.replies[0]?.content ?? "", /Manage Server/);
  assert.equal(f.replies[0]?.flags, MessageFlags.Ephemeral);
});

test("a forged Staff Results button cannot bypass the server-side wallet-export permission check", async () => {
  const f = interaction("alpha-auction:staff-results:12");
  await handleAuctionButton(f.mock as unknown as ButtonInteraction, client, "guild", logger);
  assert.equal(f.mock.deferred, true);
  assert.match(f.replies[0]?.content ?? "", /Manage Server permission/);
});
