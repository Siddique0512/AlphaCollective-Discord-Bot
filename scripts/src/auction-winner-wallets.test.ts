import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ButtonInteraction, MessageFlags, PermissionFlagsBits, PermissionsBitField,
  type ModalBuilder, type ModalSubmitInteraction } from "discord.js";
import { pool, type AlphaAuction, type AlphaAuctionBid } from "@workspace/db";
import { AuctionError } from "./auction-service";
import { getWinnerWallets } from "./auction-winner-wallets";
import {
  formatPrivateWinnerWalletLine,
  handleWinnerWalletButton,
  handleWinnerWalletModal,
} from "./auction-winner-wallet-discord";
import { buildAuctionWinnerPages } from "./auction-view";

after(() => pool.end());
const wallets = [
  { network: "evm" as const, address: "0x52908400098527886E0F7030069857D2E4169EE7" },
  { network: "solana" as const, address: "So11111111111111111111111111111111111111112" },
  { network: "btc" as const, address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" },
];
test("private winner wallet export keeps full addresses copyable with the winner mention", () => {
  assert.equal(
    formatPrivateWinnerWalletLine("123", "evm", wallets[0]!.address),
    `<@123> • EVM \`${wallets[0]!.address}\``,
  );
});
const auction = { id: 12, guildId: "guild", title: "Private wallet auction",
  status: "completed", spotType: "WL", burnPercentage: 40, treasuryPercentage: 60,
  imageUrl: null } as AlphaAuction;
const bid = { id: 1, auctionId: 12, userId: "123", amount: 100, status: "won",
  walletNetwork: null, walletCiphertext: null } as AlphaAuctionBid;
const dependencies = () => ({
  own: async (guild: string, id: number, user: string) => {
    if (guild !== "guild" || id !== 12 || user !== "123") throw new AuctionError("Only a winner can submit.");
    return { auction, bid };
  },
  wallets: async (_guild: string, _id: number, authorized: boolean) => {
    assert.equal(authorized, true);
    return { auction, winners: [{ userId: "123", wallet: wallets[0]!, unavailable: false }] };
  },
  save: async (_guild: string, _id: number, user: string) => {
    if (user !== "123") throw new AuctionError("Only a winner can submit.");
  },
  image: async () => undefined,
});
function fixture(customId: string, staff = false, userId = "123", address = wallets[0]!.address) {
  const responses: unknown[] = [];
  let modal: ModalBuilder | undefined;
  let privateReply = false;
  const mock = {
    customId, guildId: "guild", user: { id: userId },
    memberPermissions: new PermissionsBitField(staff ? PermissionFlagsBits.ManageGuild : PermissionFlagsBits.ViewChannel),
    fields: { getTextInputValue: (field: string) => { assert.equal(field, "wallet"); return address; } },
    async deferReply(options: { flags: number }) {
      assert.equal(options.flags, MessageFlags.Ephemeral); privateReply = true;
    },
    async editReply(value: unknown) { assert.equal(privateReply, true); responses.push(value); },
    async showModal(value: ModalBuilder) { modal = value; },
  };
  return { mock, responses, modal: () => modal, isPrivate: () => privateReply };
}

test("public winner announcements expose the renamed controls without wallet addresses", () => {
  const payload = buildAuctionWinnerPages(auction, [{ ...bid, username: "winner" }])[0]!;
  assert.deepEqual(payload.components[0]?.components.map(button => {
    const data = button.toJSON(); return "label" in data ? data.label : undefined;
  }),
    ["Submit Wallet", "Winner Wallet"]);
  for (const wallet of wallets) assert.ok(!JSON.stringify(payload).includes(wallet.address));
  assert.ok(JSON.stringify(payload).includes('"label":"Submit Wallet"'));
});

test("only the winning member receives a private Submit Wallet button and network choices", async () => {
  const details = fixture("alpha-auction:winner-details:12");
  await handleWinnerWalletButton(details.mock as unknown as ButtonInteraction, "guild", dependencies());
  assert.equal(details.isPrivate(), true);
  assert.match(JSON.stringify(details.responses), /Submit Wallet/);
  const choose = fixture("alpha-auction:winner-wallet:12");
  await handleWinnerWalletButton(choose.mock as unknown as ButtonInteraction, "guild", dependencies());
  assert.equal(choose.isPrivate(), true);
  const json = JSON.stringify(choose.responses);
  for (const network of ["evm", "solana", "btc"]) assert.ok(json.includes(`winner-network:${network}:12`));
  for (const action of ["winner-details:12", "winner-wallet:12", "winner-network:evm:12"]) {
    const other = fixture(`alpha-auction:${action}`, false, "999");
    await assert.rejects(handleWinnerWalletButton(other.mock as unknown as ButtonInteraction, "guild", dependencies()), /Only a winner/);
    assert.equal(other.modal(), undefined);
    assert.equal(other.responses.length, 0);
  }
});

test("each winner network button serializes a valid Discord wallet-only modal", async () => {
  for (const wallet of wallets) {
    const f = fixture(`alpha-auction:winner-network:${wallet.network}:12`);
    const requests: unknown[] = [];
    f.mock.showModal = async modal => {
      const callback = { ...f.mock, id: "unit", token: "unit-placeholder",
        client: { rest: { async post(_route: string, options: { body: unknown }) { requests.push(options.body); } } } };
      await ButtonInteraction.prototype.showModal.call(callback as unknown as ButtonInteraction, modal);
    };
    await handleWinnerWalletButton(f.mock as unknown as ButtonInteraction, "guild", dependencies());
    const payload = JSON.stringify(requests);
    assert.ok(payload.includes(`winner-submit:${wallet.network}:12`));
    assert.ok(payload.includes('"custom_id":"wallet"'));
    assert.ok(!payload.includes('"custom_id":"amount"'));
    assert.equal((payload.match(/"required":true/g) ?? []).length, 1);
  }
});

test("valid wallet forms bind the authenticated member and never echo the address", async () => {
  for (const wallet of wallets) {
    const f = fixture(`alpha-auction:winner-submit:${wallet.network}:12`, false, "123", wallet.address);
    let saved = false;
    await handleWinnerWalletModal(f.mock as unknown as ModalSubmitInteraction, "guild", {
      ...dependencies(),
      save: async (guild, id, user, value) => {
        assert.deepEqual([guild, id, user, value], ["guild", 12, "123", wallet]); saved = true;
      },
    });
    assert.equal(saved, true);
    assert.equal(f.isPrivate(), true);
    assert.match(JSON.stringify(f.responses), /saved securely/);
    assert.ok(!JSON.stringify(f.responses).includes(wallet.address));
  }
});

test("bad and network-mismatched addresses never reach storage", async () => {
  for (const [network, address] of [["evm", ""], ["evm", wallets[1]!.address],
    ["solana", "invalid"], ["btc", wallets[0]!.address], ["btc", "1BoatSLRHtKNngkdXEeobR76b53LETtpyU"]]) {
    const f = fixture(`alpha-auction:winner-submit:${network}:12`, false, "123", address);
    await assert.rejects(handleWinnerWalletModal(f.mock as unknown as ModalSubmitInteraction, "guild", {
      ...dependencies(), save: async () => assert.fail("Invalid wallet cannot be saved"),
    }), /address/i);
    assert.equal(f.responses.length, 0);
  }
});

test("forged nonwinner and cross-server wallet forms cannot save", async () => {
  const other = fixture("alpha-auction:winner-submit:evm:12", false, "999");
  await assert.rejects(handleWinnerWalletModal(other.mock as unknown as ModalSubmitInteraction, "guild", dependencies()), /Only a winner/);
  const foreign = fixture("alpha-auction:winner-submit:evm:12");
  foreign.mock.guildId = "other";
  await assert.rejects(handleWinnerWalletModal(foreign.mock as unknown as ModalSubmitInteraction, "guild", {
    ...dependencies(), save: async () => assert.fail("Cross-server write"),
  }), /configured server/);
});

test("nonstaff, including the winner, cannot read wallets or forge private pagination", async () => {
  for (const customId of ["alpha-auction:winner-wallets:12", "alpha-auction:winner-wallets-page:12:123:1"]) {
    const f = fixture(customId);
    await assert.rejects(handleWinnerWalletButton(f.mock as unknown as ButtonInteraction, "guild", {
      ...dependencies(), wallets: async () => assert.fail("Unauthorized read"),
    }), /Only authorized staff/);
    assert.equal(f.responses.length, 0);
  }
  const wrongOpener = fixture("alpha-auction:winner-wallets-page:12:123:1", true, "456");
  await assert.rejects(handleWinnerWalletButton(wrongOpener.mock as unknown as ButtonInteraction, "guild", dependencies()), /staff member who opened/);
  await assert.rejects(getWinnerWallets("guild", 12, false, {
    select: () => assert.fail("Service must deny access before database reads"),
  } as unknown as Parameters<typeof getWinnerWallets>[3]), /Only authorized staff/);
});

test("staff wallet retrieval is ephemeral, shows network/address, and handles missing wallets clearly", async () => {
  const f = fixture("alpha-auction:winner-wallets:12", true);
  await handleWinnerWalletButton(f.mock as unknown as ButtonInteraction, "guild", dependencies());
  assert.equal(f.isPrivate(), true);
  const rendered = JSON.stringify(f.responses);
  assert.ok(rendered.includes(wallets[0]!.address));
  assert.ok(rendered.includes(`Winner Wallet • Auction #12`));
  const embed = (f.responses[0] as { embeds?: Array<{ data?: { description?: string } }> })
    .embeds?.[0]?.data?.description;
  assert.ok(embed?.includes(`<@123>\nEVM • \`${wallets[0]!.address}\``));
  const empty = fixture("alpha-auction:winner-wallets:12", true);
  await handleWinnerWalletButton(empty.mock as unknown as ButtonInteraction, "guild", {
    ...dependencies(),
    wallets: async () => ({ auction, winners: [{ userId: "123", wallet: null, unavailable: false }] }),
  });
  assert.match(JSON.stringify(empty.responses), /No wallet has been submitted yet/);
});

test("staff wallet lists paginate privately and submitted winners cannot overwrite via stale buttons", async () => {
  const paged = fixture("alpha-auction:winner-wallets-page:12:123:1", true);
  await handleWinnerWalletButton(paged.mock as unknown as ButtonInteraction, "guild", {
    ...dependencies(), wallets: async () => ({ auction,
      winners: Array.from({ length: 21 }, (_, i) => ({ userId: String(i), wallet: null, unavailable: false })) }),
  });
  assert.match(JSON.stringify(paged.responses), /Page 2\/3/);
  assert.ok(!JSON.stringify(paged.responses).includes("<@0>"));
  for (const customId of ["alpha-auction:winner-wallet:12", "alpha-auction:winner-network:btc:12"]) {
    const f = fixture(customId);
    await assert.rejects(handleWinnerWalletButton(f.mock as unknown as ButtonInteraction, "guild", {
      ...dependencies(), own: async () => ({ auction, bid: { ...bid, walletCiphertext: "already-encrypted" } }),
    }), /already been submitted/);
    assert.equal(f.modal(), undefined);
  }
});
