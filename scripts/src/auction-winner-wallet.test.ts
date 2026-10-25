import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MessageFlags, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { pool } from "@workspace/db";
import { handleWinnerWalletInteraction, type WinnerWalletService } from "./auction-winner-wallet";
after(() => pool.end());

function fixture(id: string, options: { outsider?: boolean; winner?: boolean; bot?: boolean; bad?: boolean } = {}) {
  const replies: Array<{ content?: string; flags?: number }> = [];
  const calls: unknown[][] = [];
  let modal: unknown;
  const isModal = id.includes("winner-submit");
  const interaction = {
    customId: id, guildId: options.outsider ? "other" : "guild", user: { id: "winner", bot: options.bot ?? false },
    deferred: false, replied: false,
    isButton: () => !isModal, isModalSubmit: () => isModal,
    fields: { getTextInputValue: () => options.bad ? "invalid" : "0x52908400098527886E0F7030069857D2E4169EE7" },
    async deferReply(value: { flags?: number }) { interaction.deferred = true; replies.push(value); },
    async reply(value: { content?: string; flags?: number }) { interaction.replied = true; replies.push(value); },
    async editReply(value: { content?: string }) { replies.push(value); },
    async showModal(value: unknown) { modal = value; },
  };
  const store: WinnerWalletService = {
    async isWinner(...args) { calls.push(args); return options.winner !== false; },
    async save(...args) { calls.push(args); },
  };
  return { interaction: interaction as unknown as ButtonInteraction | ModalSubmitInteraction,
    replies, calls, store, modal: () => modal };
}

test("only the announced winner can open the private network choice and required wallet form", async () => {
  const f = fixture("alpha-auction:winner-wallet:12");
  assert.equal(await handleWinnerWalletInteraction(f.interaction, "guild", f.store), true);
  assert.equal(f.replies[0]?.flags, MessageFlags.Ephemeral);
  assert.match(f.replies[1]?.content ?? "", /required winning-auction/);
  for (const network of ["evm", "solana", "btc"]) {
    const next = fixture(`alpha-auction:winner-network:${network}:12`);
    await handleWinnerWalletInteraction(next.interaction, "guild", next.store);
    const json = JSON.stringify(next.modal());
    assert.ok(json.includes(`winner-submit:${network}:12`));
    assert.ok(json.includes('"required":true'));
    assert.ok(!json.includes('"custom_id":"amount"'));
  }
});

test("wallet submission targets the exact winner, server and auction without a new bid", async () => {
  const f = fixture("alpha-auction:winner-submit:evm:12");
  await handleWinnerWalletInteraction(f.interaction, "guild", f.store);
  assert.equal(f.replies[0]?.flags, MessageFlags.Ephemeral);
  assert.deepEqual(f.calls[1]?.slice(0, 3), ["guild", 12, "winner"]);
  assert.match(f.replies[1]?.content ?? "", /No Alpha\$ was deducted/);
});

test("non-winners, cross-server requests, bots and malformed wallets cannot update an address", async () => {
  for (const options of [{ winner: false }, { outsider: true }, { bot: true }, { bad: true }]) {
    const f = fixture("alpha-auction:winner-submit:evm:12", options);
    await handleWinnerWalletInteraction(f.interaction, "guild", f.store);
    assert.ok(f.calls.length <= 1);
    assert.equal(f.replies[0]?.flags, MessageFlags.Ephemeral);
    assert.ok(!f.replies.at(-1)?.content?.includes("was saved"));
  }
});
