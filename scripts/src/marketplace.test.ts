import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { validateAuctionWallet, WalletError } from "./auction-wallet";
import { marketplaceCommand } from "./marketplace-command";
import {
  canMarketplaceBotAssignRole,
  handleMarketplaceBuyersButton,
  hasMarketplaceStaffPermission,
  marketplaceSetupErrorMessage,
  updateMarketplaceListingMessage,
} from "./marketplace-discord";
import {
  hasMarketplaceRoleGate,
  marketplaceCheckoutCost,
  toWalletNetwork,
  validateMarketplaceItemInput,
} from "./marketplace-service";
import {
  buildMarketplaceHeaderEmbed,
  buildMarketplacePurchaseModal,
  buildMarketplaceItemComponents,
  buildMarketplaceItemEmbed,
  buildPrivateMarketplaceBuyersReply,
  buildPrivateMarketplaceWalletReply,
  formatMarketplaceBuyers,
} from "./marketplace-view";

test("marketplace item fields reject invalid price, quantity, and limits", () => {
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
  };
  assert.doesNotThrow(() => validateMarketplaceItemInput(base));
  assert.throws(() => validateMarketplaceItemInput({ ...base, price: 0 }));
  assert.throws(() => validateMarketplaceItemInput({ ...base, quantity: 0 }));
  assert.throws(() => validateMarketplaceItemInput({ ...base, maxPerMember: 0 }));
  assert.equal(marketplaceCheckoutCost({ price: 25 }, 3), 75);
  assert.throws(() => marketplaceCheckoutCost({ price: 25 }, 0));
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
  const soldOutComponents = buildMarketplaceItemComponents({ ...item, quantity: 0, status: "sold_out" });
  assert.equal(soldOutComponents.length, 1);
  const soldOutButtons = soldOutComponents[0]!.toJSON().components;
  assert.equal(soldOutButtons[0]?.disabled, true);
  assert.equal(Boolean(soldOutButtons[1]?.disabled), false);
  assert.equal(
    buildMarketplaceItemComponents({ ...item, quantity: null }).length,
    1,
  );
  const buttons = buildMarketplaceItemComponents(item)[0]!.toJSON().components;
  assert.deepEqual(
    buttons.map((button) => ("label" in button ? button.label : "")),
    ["🛒 Buy Item", "🛍️ Buyers"],
  );
  const buyersButton = buttons[1];
  assert.ok(buyersButton && "custom_id" in buyersButton);
  assert.match(buyersButton.custom_id, /:buyers:1$/);
});

test("marketplace header has no global buyer history and listings keep sold-out status", () => {
  const header = buildMarketplaceHeaderEmbed().toJSON();
  assert.doesNotMatch(header.description ?? "", /Recent Buyers|<@/);
  assert.match(buildMarketplaceItemEmbed({
    id: 1,
    guildId: "guild",
    name: "Alpha Item",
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
  }).toJSON().description ?? "", /Sold Out/);
});

test("private Buyers view shows ten newest purchases for only the selected item", () => {
  const purchases = Array.from({ length: 12 }, (_, index) => ({
    userId: `10000000000000000${index}`,
    totalPrice: 250 + index,
    createdAt: new Date(Date.UTC(2026, 0, 12 - index)),
  }));
  const reply = buildPrivateMarketplaceBuyersReply("Thebeaksart", purchases);
  assert.equal(reply.flags, MessageFlags.Ephemeral);
  assert.deepEqual(reply.allowedMentions.parse, []);
  assert.match(reply.content, /^Thebeaksart\n<@100000000000000000> • 250 Alpha\$/);
  assert.match(reply.content, /<@100000000000000009> • 259 Alpha\$$/);
  assert.doesNotMatch(reply.content, /Item 11|Item 12|0x[a-f0-9]{40}/i);
  const longNames = formatMarketplaceBuyers("*".repeat(120), purchases.slice(0, 10));
  assert.ok(longNames.length < 2_000);
  assert.equal((longNames.match(/<@/g) ?? []).length, 10);
  assert.equal(formatMarketplaceBuyers("No Buyers Item", []), "No Buyers Item\nNo buyers yet.");
});

test("Buyers button acknowledges privately and queries ten purchases for its item ID", async () => {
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
  } as unknown as Parameters<typeof handleMarketplaceBuyersButton>[0];
  const mockItem = { id: 5 } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").getMarketplaceItem>>
  >;
  let queriedGuild = "";
  let queriedItem = 0;
  let queriedLimit = 0;
  await handleMarketplaceBuyersButton(interaction, "guild-1", 5, {
    getItem: async (guildId, itemId) => {
      assert.equal(itemId, 5);
      return guildId === "guild-1" ? { ...mockItem, name: "Thebeaksart" } : undefined;
    },
    listBuyers: async (guildId, itemId, limit) => {
      queriedGuild = guildId;
      queriedItem = itemId;
      queriedLimit = limit;
      return purchases;
    },
  });
  assert.deepEqual(deferCalls, [{ flags: MessageFlags.Ephemeral }]);
  assert.equal(queriedGuild, "guild-1");
  assert.equal(queriedItem, 5);
  assert.equal(queriedLimit, 10);
  assert.equal(replyCalls.length, 1);
  assert.equal(
    (replyCalls[0] as { content: string }).content,
    "Thebeaksart\n<@123456789012345678> • 75 Alpha$",
  );
  assert.doesNotMatch(JSON.stringify(replyCalls[0]), /wallet|0x[a-f0-9]{40}/i);
});

test("chain mapping and private purchase form ask only for wallet and quantity, no CAPTCHA", () => {
  assert.equal(toWalletNetwork("ETH"), "evm");
  assert.equal(toWalletNetwork("SOL"), "solana");
  assert.equal(toWalletNetwork("BTC"), "btc");
  assert.equal(toWalletNetwork("unknown"), null);

  const modal = buildMarketplacePurchaseModal(4, "evm").toJSON();
  assert.equal(modal.components.length, 2);
  assert.doesNotMatch(JSON.stringify(modal), /captcha|verification code/i);
});

test("marketplace command is staff scoped and add-item options contain no CAPTCHA", () => {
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
  const addGroup = command.options?.find((option) => option.name === "add");
  assert.ok(addGroup && "options" in addGroup);
  const addItem = addGroup.options?.find((option) => option.name === "item");
  assert.ok(addItem && "options" in addItem);
  assert.equal(addItem.options?.some((option) => option.name.includes("captcha")), false);
  assert.equal(names?.includes("buyers"), false);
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

test("sold-out listings remain visible with Buy disabled; unlimited listings stay active", async () => {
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
  let edited = false;
  let payload: unknown;
  const message = {
    edit: async (value: unknown) => { edited = true; payload = value; },
  } as unknown as Parameters<typeof updateMarketplaceListingMessage>[0];
  assert.equal(await updateMarketplaceListingMessage(message, item), "updated");
  assert.equal(edited, true);
  assert.match(
    JSON.stringify((payload as { embeds: unknown[] }).embeds),
    /Sold Out/,
  );
  const componentRow = (
    payload as { components: Array<{ toJSON: () => { components: Array<{ disabled?: boolean }> } }> }
  ).components[0]!;
  const buttons = componentRow.toJSON().components;
  assert.equal(buttons[0]?.disabled, true);
  assert.equal(Boolean(buttons[1]?.disabled), false);

  const unlimited = { ...item, status: "active", quantity: null };
  edited = false;
  await updateMarketplaceListingMessage(message, unlimited);
  assert.equal(edited, true);
});
