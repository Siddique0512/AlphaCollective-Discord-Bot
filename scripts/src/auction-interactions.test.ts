import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MessageFlags, PermissionsBitField, ButtonInteraction, type ModalSubmitInteraction,
  type ChatInputCommandInteraction, type Client, type ModalBuilder } from "discord.js";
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

test("Bid and legacy network buttons open the amount-only bid form", async () => {
  const first = interaction("alpha-auction:bid:12");
  await handleAuctionButton(first.mock as unknown as ButtonInteraction, client, "guild", logger);
  assert.match(JSON.stringify(first.modal()), /submit:12/);
  assert.ok(!JSON.stringify(first.modal()).includes('"custom_id":"wallet"'));
  for (const network of ["evm", "solana", "btc"]) {
    const f = interaction(`alpha-auction:bid-wallet:${network}:12`);
    await handleAuctionButton(f.mock as unknown as ButtonInteraction, client, "guild", logger);
    assert.match(JSON.stringify(f.modal()), /submit:12/);
    assert.ok(!JSON.stringify(f.modal()).includes('"custom_id":"wallet"'));
  }
});

test("all network buttons use the real Discord.js modal callback serializer before any database work", async () => {
  for (const network of ["evm", "solana", "btc"]) {
    const f = interaction(`alpha-auction:bid-wallet:${network}:12`);
    const requests: unknown[] = [];
    f.mock.showModal = async (modal: unknown) => {
      const callback = { ...f.mock, id: "unit-interaction", token: "unit-placeholder",
        client: { rest: { async post(_route: string, options: { body: unknown; auth: boolean }) {
          assert.equal(options.auth, false); requests.push(options.body);
        } } } };
      await ButtonInteraction.prototype.showModal.call(callback as unknown as ButtonInteraction, modal as ModalBuilder);
    };
    await handleAuctionButton(f.mock as unknown as ButtonInteraction, client, "guild", logger);
    assert.equal(f.replies.length, 0);
    assert.equal(requests.length, 1);
    const payload = JSON.stringify(requests[0]);
    assert.ok(payload.includes('"type":9'));
    assert.ok(payload.includes("alpha-auction:submit:12"));
    assert.ok(payload.includes('"custom_id":"amount"') && !payload.includes('"custom_id":"wallet"'));
    assert.equal((payload.match(/"required":true/g) ?? []).length, 1);
  }
});

test("bad auction IDs and invalid amounts never reach expiry checks or database writes", async () => {
  for (const [id, amount] of [
    ["0", "200"], ["2147483648", "200"], ["12", ""], ["12", "-1"],
    ["12", "1.5"], ["12", "2147483648"], ["12", "abc"],
  ]) {
    const f = interaction(`alpha-auction:submit:evm:${id}`, "guild",
      "0x52908400098527886E0F7030069857D2E4169EE7");
    f.mock.fields.getTextInputValue = name => name === "amount" ? amount! :
      "0x52908400098527886E0F7030069857D2E4169EE7";
    let touchedStorage = false;
    await handleAuctionModal(f.mock as unknown as ModalSubmitInteraction, client, "guild", logger, {
      async expired() { touchedStorage = true; return false; },
      async place() { touchedStorage = true; throw new Error("Unexpected write"); },
      async refresh() { touchedStorage = true; },
    });
    assert.equal(touchedStorage, false);
    assert.match(f.replies[0]?.content ?? "", /invalid|positive whole-number/i);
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

test("amount-only and legacy forms never read a wallet field while reserving a bid", async () => {
  for (const id of ["alpha-auction:submit:12", "alpha-auction:submit:evm:12",
    "alpha-auction:submit:solana:12", "alpha-auction:submit:btc:12"]) {
    const f = interaction(id);
    f.mock.fields.getTextInputValue = name => {
      assert.equal(name, "amount", "Bidding must never request wallet data");
      return "200";
    };
    await handleAuctionModal(f.mock as unknown as ModalSubmitInteraction, client, "guild", logger, {
      expired: async () => false,
      place: async (...args) => {
        assert.deepEqual(args, ["guild", 12, "member", 200]);
        return { amount: 200, auctionId: 12 } as Awaited<ReturnType<typeof import("./auction-service").placeAuctionBid>>;
      },
      refresh: async () => {},
    });
    assert.match(f.replies[0]?.content ?? "", /bid was saved/);
    assert.ok(!f.replies[0]?.content?.includes("wallet were saved"));
  }
});

test("forged cross-server winner controls and forms are rejected privately", async () => {
  for (const action of ["winner-wallet:12", "winner-network:evm:12", "winner-wallets:12", "winner-submit:evm:12"]) {
    const f = interaction(`alpha-auction:${action}`, "other");
    if (action.startsWith("winner-submit")) await handleAuctionModal(f.mock as unknown as ModalSubmitInteraction, client, "guild", logger);
    else await handleAuctionButton(f.mock as unknown as ButtonInteraction, client, "guild", logger);
    assert.equal(f.replies[0]?.flags, MessageFlags.Ephemeral);
    assert.match(f.replies[0]?.content ?? "", /configured server/);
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
