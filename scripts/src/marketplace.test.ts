import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { validateAuctionWallet, WalletError } from "./auction-wallet";
import { marketplaceCommand } from "./marketplace-command";
import {
  canMarketplaceBotAssignRole,
  handleMarketplaceHistoryButton,
  hasMarketplaceStaffPermission,
  marketplaceSetupErrorMessage,
  updateMarketplaceListingMessage,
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
  buildMarketplaceHeaderEmbed,
  buildMarketplacePurchaseModal,
  buildMarketplaceItemComponents,
  buildMarketplaceItemEmbed,
  buildPrivateMarketplaceHistoryReply,
  buildPrivateMarketplaceWalletReply,
  formatMarketplaceHistory,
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
  const buttons = buildMarketplaceItemComponents(item)[0]!.toJSON().components;
  assert.deepEqual(
    buttons.map((button) => ("label" in button ? button.label : "")),
    ["🛒 Buy Item", "🛍️ History"],
  );
  const historyButton = buttons[1];
  assert.ok(historyButton && "custom_id" in historyButton);
  assert.match(historyButton.custom_id, /:history:1$/);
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

test("private history shows ten newest successful purchases in the required format", () => {
  const purchases = Array.from({ length: 12 }, (_, index) => ({
    itemName: `Item ${index + 1}`,
    userId: `10000000000000000${index}`,
    totalPrice: 250 + index,
    createdAt: new Date(Date.UTC(2026, 0, 12 - index)),
  }));
  const reply = buildPrivateMarketplaceHistoryReply(purchases);
  assert.equal(reply.flags, MessageFlags.Ephemeral);
  assert.deepEqual(reply.allowedMentions.parse, []);
  assert.match(reply.content, /^Item 1\n<@100000000000000000> • 250 Alpha\$/);
  assert.match(reply.content, /Item 10\n<@100000000000000009> • 259 Alpha\$$/);
  assert.doesNotMatch(reply.content, /Item 11|Item 12|0x[a-f0-9]{40}/i);
  const longNames = formatMarketplaceHistory(
    purchases.slice(0, 10).map((purchase) => ({
      ...purchase,
      itemName: "*".repeat(100),
    })),
  );
  assert.ok(longNames.length < 2000);
  assert.equal((longNames.match(/<@/g) ?? []).length, 10);
  assert.equal(formatMarketplaceHistory([]), "No successful marketplace purchases yet.");
});

test("History button acknowledges privately, scopes the listing, and queries ten purchases", async () => {
  const deferCalls: unknown[] = [];
  const replyCalls: unknown[] = [];
  const purchases = [{
    itemName: "Limited Item",
    userId: "123456789012345678",
    totalPrice: 75,
    createdAt: new Date(),
  }];
  const interaction = {
    deferReply: async (payload: unknown) => { deferCalls.push(payload); },
    editReply: async (payload: unknown) => { replyCalls.push(payload); },
  } as unknown as Parameters<typeof handleMarketplaceHistoryButton>[0];
  const mockItem = { id: 5 } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").getMarketplaceItem>>
  >;
  let queriedGuild = "";
  let queriedLimit = 0;
  await handleMarketplaceHistoryButton(interaction, "guild-1", 5, {
    getItem: async (guildId, itemId) => {
      assert.equal(itemId, 5);
      return guildId === "guild-1" ? mockItem : undefined;
    },
    listRecent: async (guildId, limit) => {
      queriedGuild = guildId;
      queriedLimit = limit;
      return purchases;
    },
  });
  assert.deepEqual(deferCalls, [{ flags: MessageFlags.Ephemeral }]);
  assert.equal(queriedGuild, "guild-1");
  assert.equal(queriedLimit, 10);
  assert.equal(replyCalls.length, 1);
  assert.match(JSON.stringify(replyCalls[0]), /<@123456789012345678> • 75 Alpha\$/);
  assert.doesNotMatch(JSON.stringify(replyCalls[0]), /wallet|0x[a-f0-9]{40}/i);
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

test("marketplace command is staff scoped and removes the history slash subcommand", () => {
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
  assert.equal(names?.includes("history"), false);
  assert.ok(names?.includes("wallet"));
  assert.ok(names?.includes("retry_role"));
  const setupOption = command.options?.find((option) => option.name === "setup");
  assert.ok(setupOption && "options" in setupOption);
  assert.equal(setupOption.options?.[0]?.required, true);
});

test("marketplace setup reports the actual missing schema and permission errors", () => {
  assert.match(
    marketplaceSetupErrorMessage({ code: "42P01" }),
    /storage is not installed.*additive Marketplace schema/i,
  );
  assert.match(
    marketplaceSetupErrorMessage({ cause: { code: "42P01" } }),
    /storage is not installed/i,
  );
  assert.match(
    marketplaceSetupErrorMessage({ code: 50013 }),
    /View Channel, Send Messages, and Embed Links/,
  );
  assert.match(
    marketplaceSetupErrorMessage(new Error("temporary"), "interaction-1"),
    /temporary.*Reference: interaction-1/,
  );
  const sanitized = marketplaceSetupErrorMessage(
    new Error("failed postgres://user:pass@db.example/alpha token=topsecret"),
    "interaction-2",
  );
  assert.doesNotMatch(sanitized, /user:pass|topsecret/);
  assert.match(sanitized, /\[redacted URL\].*token=\[redacted\]/);
});

test("sold-out finite listings are deleted; unlimited listings stay active", async () => {
  const item = {
    id: 7,
    guildId: "guild",
    name: "Limited item",
    description: null,
    price: 25,
    quantity: 0,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "channel",
    messageId: "message",
    status: "sold_out",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as const;
  let deleted = false;
  let edited = false;
  const logger = { warn() {} } as unknown as Parameters<typeof updateMarketplaceListingMessage>[2];
  const message = {
    delete: async () => { deleted = true; },
    edit: async () => { edited = true; },
  } as unknown as Parameters<typeof updateMarketplaceListingMessage>[0];
  assert.equal(await updateMarketplaceListingMessage(message, item, logger), "deleted");
  assert.equal(deleted, true);
  assert.equal(edited, false);

  const unlimited = { ...item, status: "active", quantity: null };
  deleted = false;
  await updateMarketplaceListingMessage(message, unlimited, logger);
  assert.equal(deleted, false);
  assert.equal(edited, true);

  const soldOut = { ...item, status: "sold_out" };
  let fallbackPayload: unknown;
  const cannotDelete = {
    delete: async () => { throw Object.assign(new Error("forbidden"), { code: 50013 }); },
    edit: async (payload: unknown) => { fallbackPayload = payload; },
  } as unknown as Parameters<typeof updateMarketplaceListingMessage>[0];
  await updateMarketplaceListingMessage(cannotDelete, soldOut, logger);
  assert.ok(fallbackPayload);
  assert.deepEqual(
    (fallbackPayload as { components: unknown[] }).components,
    [],
  );
});
