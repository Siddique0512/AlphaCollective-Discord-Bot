import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { validateAuctionWallet, WalletError } from "./auction-wallet";
import { marketplaceCommand } from "./marketplace-command";
import {
  canMarketplaceBotAssignRole,
  hasMarketplaceStaffPermission,
} from "./marketplace-discord";
import {
  hashMarketplaceCaptcha,
  hasMarketplaceRoleGate,
  matchesMarketplaceCaptcha,
  marketplaceCheckoutCost,
  toWalletNetwork,
  validateMarketplaceItemInput,
} from "./marketplace-service";
import {
  buildMarketplacePurchaseModal,
  buildMarketplaceHeaderEmbed,
  buildMarketplaceItemComponents,
  buildMarketplaceItemEmbed,
  buildPrivateMarketplaceWalletReply,
} from "./marketplace-view";

test("marketplace item fields reject invalid price, quantity, limits, and CAPTCHA digest", () => {
  const base = {
    guildId: "guild",
    createdBy: "staff",
    channelId: "channel",
    name: "Alpha Item",
    description: null,
    price: 25,
    quantity: 2,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
  };
  assert.doesNotThrow(() => validateMarketplaceItemInput(base));
  assert.throws(() => validateMarketplaceItemInput({ ...base, price: 0 }));
  assert.throws(() => validateMarketplaceItemInput({ ...base, quantity: 0 }));
  assert.throws(() => validateMarketplaceItemInput({ ...base, maxPerMember: 0 }));
  assert.throws(() => validateMarketplaceItemInput({ ...base, captchaHash: "123456" }));
  assert.equal(marketplaceCheckoutCost({ price: 25 }, 3), 75);
  assert.throws(() => marketplaceCheckoutCost({ price: 25 }, 0));
});

test("marketplace CAPTCHA validates exactly six digits without exposing the code", () => {
  const digest = hashMarketplaceCaptcha("042681");
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(matchesMarketplaceCaptcha("042681", digest), true);
  assert.equal(matchesMarketplaceCaptcha("042680", digest), false);
  assert.equal(matchesMarketplaceCaptcha("42681", digest), false);
  assert.equal(matchesMarketplaceCaptcha("１２３４５６", digest), false);
  assert.notEqual(digest, "042681");
});

test("wallet validation accepts EVM, Solana, BTC and rejects malformed values", () => {
  assert.equal(
    validateAuctionWallet("evm", "0x0000000000000000000000000000000000000001").network,
    "evm",
  );
  assert.equal(
    validateAuctionWallet("solana", "Vote111111111111111111111111111111111111111").network,
    "solana",
  );
  assert.equal(
    validateAuctionWallet("btc", "1BoatSLRHtKNngkdXEeobR76b53LETtpyT").network,
    "btc",
  );
  for (const [network, address] of [
    ["evm", "not-an-address"],
    ["solana", "short"],
    ["btc", "bad-btc-address"],
  ]) {
    assert.throws(() => validateAuctionWallet(network, address), WalletError);
  }
});

test("role gate and staff authorization use server-side membership and Manage Server", () => {
  assert.equal(hasMarketplaceRoleGate(["buyer", "vip"], "vip"), true);
  assert.equal(hasMarketplaceRoleGate(["buyer"], "vip"), false);
  assert.equal(hasMarketplaceRoleGate([], null), true);

  const noPermissions = new PermissionsBitField([]);
  const staffPermissions = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
  assert.equal(hasMarketplaceStaffPermission(noPermissions), false);
  assert.equal(hasMarketplaceStaffPermission(staffPermissions), true);
  assert.equal(hasMarketplaceStaffPermission(null), false);
  assert.equal(
    canMarketplaceBotAssignRole({
      roleIsManaged: false,
      hasManageRoles: true,
      botHighestRolePosition: 10,
      targetRolePosition: 9,
    }),
    true,
  );
  assert.equal(
    canMarketplaceBotAssignRole({
      roleIsManaged: true,
      hasManageRoles: true,
      botHighestRolePosition: 10,
      targetRolePosition: 9,
    }),
    false,
  );
  assert.equal(
    canMarketplaceBotAssignRole({
      roleIsManaged: false,
      hasManageRoles: false,
      botHighestRolePosition: 10,
      targetRolePosition: 9,
    }),
    false,
  );
});

test("private wallet view is ephemeral and wallet details never enter public embeds", () => {
  const reply = buildPrivateMarketplaceWalletReply(
    52,
    "buyer-123",
    "evm",
    "0x0000000000000000000000000000000000000001",
  );
  assert.equal(reply.flags, MessageFlags.Ephemeral);
  assert.match(reply.content, /0x0000000000000000000000000000000000000001/);
  assert.deepEqual(reply.allowedMentions.parse, []);

  const item = {
    id: 1,
    guildId: "guild",
    name: "Alpha Item",
    description: "Details",
    price: 25,
    quantity: 1,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "channel",
    messageId: "message",
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as const;
  const listing = buildMarketplaceItemEmbed(item).toJSON();
  assert.equal(JSON.stringify(listing).includes("0x0000000000000000000000000000000000000001"), false);
  assert.equal(buildMarketplaceItemComponents(item).length, 1);
  assert.equal(
    buildMarketplaceItemComponents({ ...item, status: "sold_out" }).length,
    0,
  );
  assert.equal(
    buildMarketplaceItemComponents({ ...item, quantity: null }).length,
    1,
  );
});

test("public marketplace views display stock and recent buyers without wallet data", () => {
  const header = buildMarketplaceHeaderEmbed([
    {
      itemName: "Alpha Item",
      userId: "buyer-123",
      totalPrice: 50,
      createdAt: new Date(),
    },
  ]).toJSON();
  assert.match(header.description ?? "", /Recent Buyers/);
  assert.match(header.description ?? "", /<@buyer-123> • 50 Alpha\$/);
  assert.doesNotMatch(header.description ?? "", /0x[a-f0-9]{40}/i);
});

test("chain mapping and private purchase form ask only the required fields", () => {
  assert.equal(toWalletNetwork("ETH"), "evm");
  assert.equal(toWalletNetwork("SOL"), "solana");
  assert.equal(toWalletNetwork("BTC"), "btc");
  assert.equal(toWalletNetwork("unknown"), null);

  const withoutCaptcha = buildMarketplacePurchaseModal(4, "evm", false).toJSON();
  const withCaptcha = buildMarketplacePurchaseModal(4, "solana", true).toJSON();
  assert.equal(withoutCaptcha.components.length, 2);
  assert.equal(withCaptcha.components.length, 3);
  assert.match(JSON.stringify(withCaptcha), /6-digit verification code/);
});

test("marketplace command is staff scoped and exposes setup, add item, history, wallet, and recovery", () => {
  const command = marketplaceCommand();
  assert.equal(command.name, "marketplace");
  assert.equal(command.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
  const names = command.options?.flatMap((option) => [
    option.name,
    ...("options" in option
      ? (option.options?.map((child) => child.name) ?? [])
      : []),
  ]);
  assert.ok(names?.includes("setup"));
  assert.ok(names?.includes("add"));
  assert.ok(names?.includes("item"));
  assert.ok(names?.includes("history"));
  assert.ok(names?.includes("wallet"));
  assert.ok(names?.includes("retry_role"));
});
