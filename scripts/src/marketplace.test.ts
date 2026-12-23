import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { validateAuctionWallet, WalletError } from "./auction-wallet";
import { marketplaceCommand } from "./marketplace-command";
import {
  addMarketplaceItem,
  canMarketplaceBotAssignRole,
  handleMarketplaceAutocomplete,
  handleMarketplaceBuyersButton,
  handleMarketplaceItemSelect,
  handleMarketplaceHistoryCommand,
  handleMarketplaceHistoryPageButton,
  handleMarketplaceModal,
  handleMarketplaceRemovalButton,
  handleMarketplaceRetryMenuButton,
  handleMarketplaceWalletsButton,
  handleMarketplaceWalletsPageButton,
  hasMarketplaceStaffPermission,
  logNewMarketplacePurchase,
  marketplaceRetryMenuButtonId,
  marketplaceSetupErrorMessage,
  parseMarketplaceDropdownValue,
  processMarketplaceRoleRetryBatch,
  routeMarketplaceItemsSelect,
  removeExpiredMarketplaceListings,
  refreshMarketplaceListingsOnStartup,
  sendMarketplacePurchaseEngagementLog,
} from "./marketplace-discord";
import {
  hasMarketplaceRoleGate,
  marketplaceCheckoutCost,
  toWalletNetwork,
  validateMarketplaceItemInput,
} from "./marketplace-service";
import {
  buildMarketplaceHeaderEmbed,
  buildMarketplaceHistoryContent,
  buildMarketplaceHistoryPageRows,
  buildMarketplaceMenuComponents,
  buildMarketplaceMenuMessage,
  buildMarketplaceRemoveConfirmation,
  buildMarketplacePurchaseModal,
  buildPrivateMarketplaceBuyersReply,
  buildPrivateMarketplaceWalletsReply,
  formatMarketplaceBuyers,
  marketplaceItemsSelectId,
} from "./marketplace-view";

test("live marketplace dropdown uses the exact custom ID and item value format", () => {
  assert.equal(marketplaceItemsSelectId, "alpha-marketplace:items");
  assert.equal(parseMarketplaceDropdownValue(["item:2147483647"]), 2_147_483_647);
  assert.throws(() => parseMarketplaceDropdownValue(["2147483647"]), /marketplace item/i);
  assert.throws(() => parseMarketplaceDropdownValue(["item:0"]), /marketplace item/i);
  assert.throws(() => parseMarketplaceDropdownValue(["item:1", "item:2"]), /one valid/i);

  const routeSelect = (customId: string) => {
    let routed = false;
    const wasRouted = routeMarketplaceItemsSelect({
      customId,
      isStringSelectMenu: () => true,
    } as never, () => {
      routed = true;
    });
    assert.equal(routed, wasRouted);
    return wasRouted;
  };
  assert.equal(routeSelect("alpha-marketplace:items"), true);
  assert.equal(routeSelect("alpha-marketplace:items-old"), false);
});

test("marketplace router privately defers the posted dropdown and presents current item confirmation", async () => {
  const calls: Array<{ method: string; payload?: any }> = [];
  let deferred = false;
  const item = {
    id: 2_147_483_647,
    guildId: "guild",
    name: "Current Item",
    description: "Current item details",
    price: 40,
    quantity: 3,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 2,
    captchaHash: null,
    channelId: "channel",
    messageId: "message",
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as const;
  const interaction = {
    customId: "alpha-marketplace:items",
    values: ["item:2147483647"],
    guildId: "guild",
    guild: { members: { fetch: async () => { throw new Error("No role gate expected"); } } },
    user: { id: "buyer" },
    get deferred() { return deferred; },
    async deferReply(payload: unknown) {
      calls.push({ method: "deferReply", payload });
      deferred = true;
    },
    async editReply(payload: unknown) {
      calls.push({ method: "editReply", payload });
    },
  };
  let checkoutInput: unknown;
  await handleMarketplaceItemSelect(interaction as never, "guild", {
    async getItem(guildId, itemId) {
      assert.equal(guildId, "guild");
      assert.equal(itemId, 2_147_483_647);
      return item as never;
    },
    async createCheckout(input) {
      checkoutInput = input;
      return { id: "checkout-id", expiresAt: new Date(Date.now() + 60_000) };
    },
  });

  assert.equal(calls[0]?.method, "deferReply");
  assert.equal(calls[0]?.payload.flags, MessageFlags.Ephemeral);
  assert.deepEqual(checkoutInput, {
    guildId: "guild",
    itemId: 2_147_483_647,
    userId: "buyer",
    quantity: 1,
  });
  const reply = calls.find((call) => call.method === "editReply")?.payload;
  const confirmationEmbed = reply.embeds[0].toJSON();
  assert.equal(confirmationEmbed.title, "Confirm Current Item");
  assert.match(confirmationEmbed.description, /Current item details/);
  assert.match(confirmationEmbed.description, /40 Alpha\$/);
  const buttons = reply.components[0].toJSON().components;
  assert.deepEqual(buttons.map((button: any) => button.label), ["Confirm Purchase", "Cancel"]);
  assert.equal(buttons[0].custom_id, "alpha-marketplace:confirm:checkout-id");
  assert.equal(buttons[1].custom_id, "alpha-marketplace:cancel:checkout-id");
});

test("marketplace dropdown privately rejects missing and sold-out items without creating checkout", async () => {
  const item = {
    id: 7,
    guildId: "guild",
    name: "Unavailable",
    description: null,
    price: 10,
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
  for (const currentItem of [item, undefined]) {
    const calls: Array<{ method: string; payload?: any }> = [];
    let created = false;
    const interaction = {
      customId: marketplaceItemsSelectId,
      values: ["item:7"],
      guildId: "guild",
      guild: { members: { fetch: async () => { throw new Error("No role gate expected"); } } },
      user: { id: "buyer" },
      async deferReply(payload: unknown) { calls.push({ method: "deferReply", payload }); },
      async editReply(payload: unknown) { calls.push({ method: "editReply", payload }); },
    };
    await handleMarketplaceItemSelect(interaction as never, "guild", {
      async getItem() { return currentItem as never; },
      async createCheckout() {
        created = true;
        return { id: "unexpected", expiresAt: new Date() };
      },
    });
    assert.equal(calls[0]?.method, "deferReply");
    assert.equal(calls[0]?.payload.flags, MessageFlags.Ephemeral);
    assert.match(calls.at(-1)?.payload.content, /unavailable or sold out|not found/i);
    assert.equal(created, false);
  }
});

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

test("Wallets view is private, copyable, limited per page, and absent from public views", () => {
  const wallets = Array.from({ length: 12 }, (_, index) => ({
    userId: `10000000000000000${index}`,
    address: `0x${String(index + 1).padStart(40, "0")}`,
    createdAt: new Date(Date.UTC(2026, 0, 12 - index)),
  }));
  const reply = buildPrivateMarketplaceWalletsReply(5, "Thebeaksart", wallets);
  assert.equal(reply.flags, MessageFlags.Ephemeral);
  assert.match(
    reply.content,
    /^Thebeaksart — Buyer Wallets\n\n<@100000000000000000> • "\`0x0000000000000000000000000000000000000001\`"/,
  );
  assert.equal((reply.content.match(/ • "/g) ?? []).length, 10);
  assert.deepEqual(reply.allowedMentions.parse, []);
  assert.equal(reply.components.length, 1);
  const pagination = reply.components[0]!.toJSON().components;
  assert.equal(pagination[0]?.disabled, true);
  assert.equal(pagination[2]?.disabled, false);
  assert.match("custom_id" in pagination[2]! ? pagination[2].custom_id : "", /:wallets-page:5:2$/);
  assert.equal(
    buildPrivateMarketplaceWalletsReply(5, "Thebeaksart", []).content,
    "Thebeaksart — Buyer Wallets\n\nNo buyer wallets recorded yet.",
  );

  const menuMessage = buildMarketplaceMenuMessage([{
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
    messageId: null,
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  }]);
  assert.equal(JSON.stringify(menuMessage).includes(wallets[0]!.address), false);
  assert.doesNotMatch(
    buildPrivateMarketplaceBuyersReply("Thebeaksart", [{
      userId: "buyer",
      totalPrice: 10,
      createdAt: new Date(),
    }]).content,
    /0x[a-f0-9]{40}/i,
  );
});

test("marketplace menu uses the dark 🛒 Marketplace embed and deduplicated alpha-marketplace:items dropdown", () => {
  const header = buildMarketplaceHeaderEmbed().toJSON();
  assert.equal(header.color, 0x111111);
  assert.equal(header.title, "🛒 Marketplace");
  assert.match(header.description ?? "", /Buy items with the Alpha you've earned from raids!/);
  assert.doesNotMatch(header.description ?? "", /Recent Buyers|<@/);

  const base = {
    guildId: "guild",
    description: null,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "channel",
    messageId: null,
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const menuRow = buildMarketplaceMenuComponents([
    { ...base, id: 13, name: "test", price: 5, quantity: null, status: "active" },
    { ...base, id: 13, name: "test", price: 5, quantity: null, status: "active" },
    { ...base, id: 14, name: "Sold Out", price: 25, quantity: 0, status: "sold_out" },
    { ...base, id: 15, name: "Disabled", price: 25, quantity: 5, status: "disabled" },
    { ...base, id: 16, name: "New Drop", price: 40, quantity: 3, status: "active" },
  ])[0]!.toJSON();
  const select = menuRow.components[0]!;
  assert.equal(select.custom_id, "alpha-marketplace:items");
  assert.equal(select.disabled ?? false, false);
  assert.deepEqual(
    select.options.map((option) => [option.label, option.value]),
    [
      ["test", "item:13"],
      ["New Drop", "item:16"],
    ],
  );

  const emptySelect = buildMarketplaceMenuComponents([])[0]!.toJSON().components[0]!;
  assert.equal(emptySelect.custom_id, "alpha-marketplace:items");
  assert.equal(emptySelect.disabled, true);
});

test("remove confirmation is private and identifies item, ID, price, and safe controls", () => {
  const confirmation = buildMarketplaceRemoveConfirmation({
    id: 13,
    guildId: "guild",
    name: "Test item",
    description: null,
    price: 10,
    quantity: 2,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "channel",
    messageId: null,
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  }, "staff-user");
  assert.match(confirmation.content, /Test item \(#13\)|Test item.*#13/);
  assert.match(confirmation.content, /10 Alpha\$/);
  const buttons = confirmation.components[0]!.toJSON().components;
  assert.deepEqual(buttons.map((button) => ("label" in button ? button.label : "")), ["Confirm", "Cancel"]);
  assert.match("custom_id" in buttons[0]! ? buttons[0].custom_id : "", /remove-confirm:13:staff-user$/);
  assert.match("custom_id" in buttons[1]! ? buttons[1].custom_id : "", /remove-cancel:13:staff-user$/);
  assert.deepEqual(confirmation.allowedMentions.parse, []);
});

test("history output is private, paginated, and shows add, purchase, and removal actors", () => {
  const entries = [
    {
      eventType: "purchase" as const,
      itemId: 13,
      itemName: "test",
      occurredAt: new Date("2026-12-11T12:00:00Z"),
      actorId: "buyer",
      quantity: 2,
      alphaPaid: 20,
    },
    {
      eventType: "removed" as const,
      itemId: 13,
      itemName: "test",
      occurredAt: new Date("2026-12-11T11:00:00Z"),
      actorId: "staff",
      quantity: null,
      alphaPaid: null,
    },
    {
      eventType: "added" as const,
      itemId: 13,
      itemName: "test",
      occurredAt: new Date("2026-12-10T11:00:00Z"),
      actorId: "creator",
      quantity: null,
      alphaPaid: null,
    },
  ];
  const content = buildMarketplaceHistoryContent(entries, 2, 3, { id: 13, name: "test" });
  assert.match(content, /Marketplace History — test \(#13\)/);
  assert.match(content, /Purchase.*test \(#13\)[\s\S]*Quantity: 2 • Paid: 20 Alpha\$[\s\S]*<@buyer>/);
  assert.match(content, /Removed[\s\S]*<@staff>/);
  assert.match(content, /Added[\s\S]*<@creator>/);
  assert.match(content, /Page 2 of 3/);

  const rows = buildMarketplaceHistoryPageRows(2, 3, 13);
  const buttons = rows[0]!.toJSON().components;
  assert.deepEqual(buttons.map((button) => ("label" in button ? button.label : "")), ["Previous", "2/3", "Next"]);
  assert.match("custom_id" in buttons[0]! ? buttons[0].custom_id : "", /history:1:13$/);
  assert.match("custom_id" in buttons[2]! ? buttons[2].custom_id : "", /history:3:13$/);
  assert.equal(buildMarketplaceHistoryPageRows(1, 1).length, 0);
});

test("remove confirmation archives once and immediately synchronizes the public dropdown", async () => {
  let archived = false;
  let removalEvents = 0;
  let menuSyncs = 0;
  const replies: any[] = [];
  const item = {
    id: 13,
    guildId: "guild-1",
    name: "Test item",
    description: null,
    price: 10,
    quantity: 1,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "channel",
    messageId: null,
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const interaction = {
    guildId: "guild-1",
    user: { id: "staff-user" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    deferUpdate: async () => {},
    editReply: async (payload: unknown) => { replies.push(payload); },
    reply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as import("discord.js").ButtonInteraction;
  const client = { channels: {} } as unknown as Parameters<typeof handleMarketplaceRemovalButton>[1];
  const logger = { warn() {} } as unknown as Parameters<typeof handleMarketplaceRemovalButton>[3];
  const dependencies = {
    archive: async (_guildId: string, itemId: number, actorId: string) => {
      assert.equal(itemId, 13);
      assert.equal(actorId, "staff-user");
      if (archived) return { item: { ...item, status: "disabled" }, archived: false } as never;
      archived = true;
      removalEvents++;
      return { item: { ...item, status: "disabled" }, archived: true } as never;
    },
    syncMenu: async () => {
      menuSyncs++;
      const row = buildMarketplaceMenuComponents([
        { ...item, status: archived ? "disabled" : "active" } as never,
      ])[0]!.toJSON();
      assert.equal(row.components[0]?.disabled, true);
    },
  };

  for (let click = 0; click < 2; click++) {
    await handleMarketplaceRemovalButton(
      interaction,
      client,
      "guild-1",
      logger,
      true,
      13,
      "staff-user",
      dependencies as never,
    );
  }
  assert.equal(removalEvents, 1);
  assert.equal(menuSyncs, 2);
  assert.match(replies[0].content, /archived and removed from the dropdown/i);
  assert.match(replies[1].content, /already archived/i);
});

test("nonstaff cannot confirm a Marketplace removal or trigger storage/menu changes", async () => {
  let archiveCalls = 0;
  let syncCalls = 0;
  const replies: unknown[] = [];
  const interaction = {
    guildId: "guild-1",
    user: { id: "member" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    reply: async (payload: unknown) => { replies.push(payload); },
    deferUpdate: async () => {},
    editReply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as import("discord.js").ButtonInteraction;
  await handleMarketplaceRemovalButton(
    interaction,
    { channels: {} } as unknown as Parameters<typeof handleMarketplaceRemovalButton>[1],
    "guild-1",
    { warn() {} } as unknown as Parameters<typeof handleMarketplaceRemovalButton>[3],
    true,
    13,
    "member",
    {
      archive: async () => { archiveCalls++; throw new Error("must not archive"); },
      syncMenu: async () => { syncCalls++; },
    } as never,
  );
  assert.equal(archiveCalls, 0);
  assert.equal(syncCalls, 0);
  assert.match(JSON.stringify(replies), /Only the Marketplace staff member/i);
  assert.doesNotMatch(JSON.stringify(replies), /must not archive/);
});

test("failed marketplace role rewards retry after a bounded backoff without repeat calls", async () => {
  const purchase = { id: 91 } as Parameters<typeof processMarketplaceRoleRetryBatch>[1][number];
  const retryAt = new Map<string, number>();
  let attempts = 0;
  const assign = async () => {
    attempts++;
    return false;
  };

  assert.deepEqual(
    await processMarketplaceRoleRetryBatch(
      "guild-1",
      [purchase],
      1_000,
      retryAt,
      assign,
    ),
    { attempted: 1, failed: 1 },
  );
  assert.equal(retryAt.get("guild-1:91"), 901_000);
  assert.deepEqual(
    await processMarketplaceRoleRetryBatch(
      "guild-1",
      [purchase],
      900_999,
      retryAt,
      assign,
    ),
    { attempted: 0, failed: 0 },
  );
  assert.equal(attempts, 1);

  assert.deepEqual(
    await processMarketplaceRoleRetryBatch(
      "guild-1",
      [purchase],
      901_000,
      retryAt,
      async () => {
        attempts++;
        return true;
      },
    ),
    { attempted: 1, failed: 0 },
  );
  assert.equal(attempts, 2);
  assert.equal(retryAt.has("guild-1:91"), false);
});

test("startup refresh edits the single 🛒 Marketplace menu in place without posting item cards", async () => {
  const item = {
    id: 13,
    guildId: "guild-1",
    name: "test",
    description: "DON'T BUY, ITS JUST FOR TEST PURPOSES",
    price: 5,
    quantity: null,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "market-channel",
    messageId: "legacy-card-message",
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").getMarketplaceItem>>
  >;
  const settings = {
    guildId: "guild-1",
    channelId: "market-channel",
    headerMessageId: "menu-message",
    updatedAt: new Date(),
  };
  const edits: Array<{ messageId: string; payload: unknown }> = [];
  let sendCalls = 0;
  const channel = {
    isTextBased: () => true,
    send: async () => { sendCalls++; },
    messages: {
      fetch: async (messageId: string) => ({
        id: messageId,
        edit: async (payload: unknown) => {
          edits.push({ messageId, payload });
        },
      }),
    },
  };
  const client = {
    user: { id: "bot-user" },
    channels: {
      fetch: async (channelId: string) => {
        assert.equal(channelId, "market-channel");
        return channel;
      },
    },
  } as unknown as Parameters<typeof refreshMarketplaceListingsOnStartup>[0];
  await refreshMarketplaceListingsOnStartup(
    client,
    "guild-1",
    { warn() {} } as unknown as Parameters<typeof refreshMarketplaceListingsOnStartup>[2],
    {
      getActiveItems: async (guildId) => {
        assert.equal(guildId, "guild-1");
        return [item];
      },
      getSettings: async (guildId) => {
        assert.equal(guildId, "guild-1");
        return settings;
      },
      saveSettings: async () => settings,
    },
  );

  assert.equal(sendCalls, 0);
  assert.deepEqual(edits.map((edit) => edit.messageId), ["menu-message"]);
  const menuUpdate = edits[0]!.payload as {
    embeds: Array<{ toJSON: () => { title?: string; color?: number } }>;
    components: Array<{ toJSON: () => { components: Array<{ custom_id?: string; options?: Array<{ value: string; label: string }> }> } }>;
  };
  assert.equal(menuUpdate.embeds[0]!.toJSON().title, "🛒 Marketplace");
  assert.equal(menuUpdate.embeds[0]!.toJSON().color, 0x111111);
  const select = menuUpdate.components[0]!.toJSON().components[0]!;
  assert.equal(select.custom_id, "alpha-marketplace:items");
  assert.deepEqual(select.options?.map((o) => [o.label, o.value]), [["test", "item:13"]]);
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
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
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

test("Buyers button denies nonstaff and wrong-server users before querying buyer records", async () => {
  let reads = 0;
  const repliesByGuild: unknown[][] = [];
  for (const guildId of ["other-guild", "guild-1"]) {
    const replies: unknown[] = [];
    repliesByGuild.push(replies);
    const interaction = {
      guildId,
      memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
      deferReply: async (payload: unknown) => { replies.push(payload); },
      editReply: async (payload: unknown) => { replies.push(payload); },
    } as unknown as Parameters<typeof handleMarketplaceBuyersButton>[0];

    await handleMarketplaceBuyersButton(interaction, "guild-1", 5, {
      getItem: async () => { reads++; throw new Error("must not query"); },
      listBuyers: async () => { reads++; throw new Error("must not query"); },
    });
  }
  assert.equal(reads, 0);
  assert.match(JSON.stringify(repliesByGuild[0]), /configured server/i);
  assert.match(JSON.stringify(repliesByGuild[1]), /Only authorized Marketplace staff/i);
});

test("marketplace modal defers before database work and uses a private error reply", async () => {
  const replies: unknown[] = [];
  let deferred = false;
  const interaction = {
    guildId: "guild-1",
    guild: {},
    deferReply: async (payload: unknown) => {
      deferred = true;
      replies.push(payload);
    },
    editReply: async (payload: unknown) => { replies.push(payload); },
    reply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as Parameters<typeof handleMarketplaceModal>[0];

  await handleMarketplaceModal(interaction, "guild-1", {
    process: async () => {
      assert.equal(deferred, true);
      throw new Error("must not expose private form data");
    },
  });
  assert.deepEqual(replies[0], { flags: MessageFlags.Ephemeral });
  assert.match(JSON.stringify(replies[1]), /marketplace action failed/i);
  assert.doesNotMatch(JSON.stringify(replies), /private form data/);
});

test("purchase engagement log is private from unrelated mentions and skips duplicate confirmations", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const warnings: unknown[] = [];
  const client = {
    channels: {
      fetch: async (channelId: string) => {
        assert.equal(channelId, "1578721146122149988");
        return {
          isSendable: () => true,
          send: async (payload: Record<string, unknown>) => { sent.push(payload); },
        };
      },
    },
  } as unknown as Parameters<typeof sendMarketplacePurchaseEngagementLog>[0];
  const logger = {
    warn: (...args: unknown[]) => warnings.push(args),
  } as unknown as Parameters<typeof logNewMarketplacePurchase>[3];
  const result = {
    alreadyCompleted: false,
    item: { name: "Test Item" },
    purchase: { id: 41, userId: "123456789012345678", totalPrice: 40 },
  } as unknown as Parameters<typeof logNewMarketplacePurchase>[2];

  assert.equal(await logNewMarketplacePurchase(client, "guild-1", result, logger), true);
  assert.equal(sent.length, 1);
  assert.equal(
    sent[0]?.content,
    "🛒 <@123456789012345678> redeemed Test Item for 40 Alpha$.",
  );
  assert.deepEqual(sent[0]?.allowedMentions, {
    parse: [],
    users: ["123456789012345678"],
    roles: [],
  });
  assert.equal(sent[0]?.nonce, "mp-41");
  assert.equal(sent[0]?.enforceNonce, true);

  assert.equal(
    await logNewMarketplacePurchase(
      client,
      "guild-1",
      { ...result, alreadyCompleted: true },
      logger,
    ),
    null,
  );
  assert.equal(sent.length, 1);

  const failingClient = {
    channels: {
      fetch: async () => ({
        isSendable: () => true,
        send: async () => { throw new Error("discord unavailable"); },
      }),
    },
  } as unknown as Parameters<typeof sendMarketplacePurchaseEngagementLog>[0];
  assert.equal(
    await logNewMarketplacePurchase(failingClient, "guild-1", result, logger),
    false,
  );
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(warnings), /Test Item|123456789012345678|40/);
});

test("expired Marketplace listings are deleted and failed deletions remain retryable", async () => {
  const item = {
    id: 55,
    guildId: "guild-1",
    name: "Expired Item",
    description: null,
    price: 5,
    quantity: 0,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "market-channel",
    messageId: "expired-message",
    status: "disabled",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").listMarketplaceListingsPendingRemoval>>
  >[number];
  let deleteAttempts = 0;
  let clearCalls = 0;
  const warnings: unknown[] = [];
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            delete: async () => {
              deleteAttempts++;
              if (deleteAttempts === 1) throw Object.assign(new Error("forbidden"), { code: 50013 });
            },
          }),
        },
      }),
    },
  } as unknown as Parameters<typeof removeExpiredMarketplaceListings>[0];
  const logger = { warn: (...args: unknown[]) => warnings.push(args) } as unknown as
    Parameters<typeof removeExpiredMarketplaceListings>[2];
  const dependencies = {
    expireDue: async () => [],
    listPendingRemoval: async () => [item],
    clearMessage: async () => { clearCalls++; return true; },
  };

  await removeExpiredMarketplaceListings(client, "guild-1", logger, dependencies);
  assert.equal(deleteAttempts, 1);
  assert.equal(clearCalls, 0);
  assert.equal(warnings.length, 1);

  await removeExpiredMarketplaceListings(client, "guild-1", logger, dependencies);
  assert.equal(deleteAttempts, 2);
  assert.equal(clearCalls, 1);
});

test("a failed sold-out dropdown refresh is retried on the next maintenance pass", async () => {
  let menuSyncAttempts = 0;
  const item = {
    id: 81,
    guildId: "menu-retry-guild-unique",
    status: "disabled",
    channelId: "market-channel",
    messageId: null,
  } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").expireSoldOutMarketplaceItems>>
  >[number];
  const client = { channels: {} } as unknown as
    Parameters<typeof removeExpiredMarketplaceListings>[0];
  const logger = { warn() {} } as unknown as
    Parameters<typeof removeExpiredMarketplaceListings>[2];
  const dependencies = {
    expireDue: async () => {
      if (menuSyncAttempts === 0) return [item];
      return [];
    },
    listPendingRemoval: async () => [],
    clearMessage: async () => true,
    syncMenu: async () => {
      menuSyncAttempts++;
      if (menuSyncAttempts === 1) throw new Error("temporary Discord failure");
    },
  };

  await removeExpiredMarketplaceListings(
    client,
    "menu-retry-guild-unique",
    logger,
    dependencies,
  );
  assert.equal(menuSyncAttempts, 1);

  await removeExpiredMarketplaceListings(
    client,
    "menu-retry-guild-unique",
    logger,
    dependencies,
  );
  assert.equal(menuSyncAttempts, 2);
});

test("Wallets button privately queries only the selected item and does not expose data publicly", async () => {
  const deferCalls: unknown[] = [];
  const replyCalls: unknown[] = [];
  let queriedGuild = "";
  let queriedItem = 0;
  const interaction = {
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    deferReply: async (payload: unknown) => { deferCalls.push(payload); },
    editReply: async (payload: unknown) => { replyCalls.push(payload); },
  } as unknown as Parameters<typeof handleMarketplaceWalletsButton>[0];
  const mockItem = { id: 9 } as NonNullable<
    Awaited<ReturnType<typeof import("./marketplace-service").getMarketplaceItem>>
  >;
  await handleMarketplaceWalletsButton(
    interaction,
    "guild-1",
    9,
    { warn() {} } as unknown as Parameters<typeof handleMarketplaceWalletsButton>[3],
    {
      getItem: async (guildId, itemId) => {
        assert.equal(guildId, "guild-1");
        assert.equal(itemId, 9);
        return { ...mockItem, name: "Thebeaksart" };
      },
      listWallets: async (guildId, itemId) => {
        queriedGuild = guildId;
        queriedItem = itemId;
        return [{
          userId: "123456789012345678",
          address: "0x0000000000000000000000000000000000000009",
          createdAt: new Date(),
        }];
      },
    },
  );
  assert.deepEqual(deferCalls, [{ flags: MessageFlags.Ephemeral }]);
  assert.equal(queriedGuild, "guild-1");
  assert.equal(queriedItem, 9);
  assert.match(
    (replyCalls[0] as { content: string }).content,
    /Thebeaksart — Buyer Wallets\n\n<@123456789012345678> • "\`0x0000000000000000000000000000000000000009\`"/,
  );
  assert.deepEqual((replyCalls[0] as { allowedMentions: { parse: string[] } }).allowedMentions.parse, []);
});

test("Wallets button denies nonstaff before reading wallet records", async () => {
  const replies: unknown[] = [];
  let databaseReads = 0;
  const interaction = {
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    deferReply: async (payload: unknown) => { replies.push(payload); },
    editReply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as Parameters<typeof handleMarketplaceWalletsButton>[0];

  await handleMarketplaceWalletsButton(
    interaction,
    "guild-1",
    9,
    { warn() {} } as unknown as Parameters<typeof handleMarketplaceWalletsButton>[3],
    {
      getItem: async () => { databaseReads++; throw new Error("must not read"); },
      listWallets: async () => { databaseReads++; throw new Error("must not read"); },
    },
  );

  assert.equal(databaseReads, 0);
  assert.deepEqual(replies[0], { flags: MessageFlags.Ephemeral });
  assert.match(JSON.stringify(replies[1]), /Only authorized Marketplace staff/i);
  assert.doesNotMatch(JSON.stringify(replies), /must not read/);
});

test("Wallets pagination rechecks staff and server permissions before database reads", async () => {
  let databaseReads = 0;
  let deferred = false;
  const replies: unknown[] = [];
  const interaction = {
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    reply: async (payload: unknown) => { replies.push(payload); },
    deferUpdate: async () => { deferred = true; },
    editReply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as Parameters<typeof handleMarketplaceWalletsPageButton>[0];

  await handleMarketplaceWalletsPageButton(
    interaction,
    "guild-1",
    9,
    2,
    { warn() {} } as unknown as Parameters<typeof handleMarketplaceWalletsPageButton>[4],
    {
      getItem: async () => { databaseReads++; throw new Error("must not read"); },
      listWallets: async () => { databaseReads++; throw new Error("must not read"); },
    },
  );

  assert.equal(databaseReads, 0);
  assert.equal(deferred, false);
  assert.deepEqual(replies[0], {
    content: "Only authorized Marketplace staff can view buyer wallets.",
    flags: MessageFlags.Ephemeral,
  });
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
  assert.ok(names?.includes("remove"));
  assert.ok(names?.includes("history"));
  const addGroup = command.options?.find((option) => option.name === "add");
  assert.ok(addGroup && "options" in addGroup);
  const addItem = addGroup.options?.find((option) => option.name === "item");
  assert.ok(addItem && "options" in addItem);
  assert.equal(addItem.options?.some((option) => option.name.includes("captcha")), false);
  assert.equal(names?.includes("buyers"), false);
  assert.equal(names?.includes("wallet"), false);
  assert.equal(names?.includes("wallets"), false);
  assert.equal(names?.includes("retry_role"), false);
  const setupOption = command.options?.find((option) => option.name === "setup");
  assert.ok(setupOption && "options" in setupOption);
  assert.equal(setupOption.options?.[0]?.required, true);

  const removeGroup = command.options?.find((option) => option.name === "remove");
  assert.ok(removeGroup && "options" in removeGroup);
  const removeItem = removeGroup.options?.find((option) => option.name === "item");
  assert.ok(removeItem && "options" in removeItem);
  assert.equal(removeItem.options?.[0]?.name, "item");
  assert.equal(removeItem.options?.[0]?.required, true);
  assert.equal((removeItem.options?.[0] as { autocomplete?: boolean })?.autocomplete, true);

  const history = command.options?.find((option) => option.name === "history");
  assert.ok(history && "options" in history);
  assert.equal(history.options?.[0]?.name, "item");
  assert.equal(history.options?.[0]?.required, false);
  assert.equal((history.options?.[0] as { autocomplete?: boolean })?.autocomplete, true);
});

test("Marketplace autocomplete restricts staff and includes archived items only for history", async () => {
  const responses: unknown[] = [];
  const item = {
    id: 13,
    name: "Archived Test",
    price: 10,
    status: "disabled",
  };
  const interaction = {
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    options: {
      getSubcommandGroup: () => null,
      getSubcommand: () => "history",
      getFocused: () => ({ name: "item", value: "arch" }),
    },
    respond: async (choices: unknown[]) => { responses.push(choices); },
  } as unknown as import("discord.js").AutocompleteInteraction;
  let includeArchived: boolean | undefined;
  await handleMarketplaceAutocomplete(interaction, "guild-1", {
    searchItems: async (_guildId, query, options) => {
      assert.equal(query, "arch");
      includeArchived = options?.includeArchived;
      return [item] as never;
    },
  });
  assert.equal(includeArchived, true);
  assert.deepEqual(responses[0], [{
    name: "#13 Archived Test • 10 Alpha$",
    value: "13",
  }]);

  responses.length = 0;
  const removeInteraction = {
    ...interaction,
    options: {
      getSubcommandGroup: () => "remove",
      getSubcommand: () => "item",
      getFocused: () => ({ name: "item", value: "arch" }),
    },
    respond: async (choices: unknown[]) => { responses.push(choices); },
  } as unknown as import("discord.js").AutocompleteInteraction;
  await handleMarketplaceAutocomplete(removeInteraction, "guild-1", {
    searchItems: async (_guildId, _query, options) => {
      includeArchived = options?.includeArchived;
      return [];
    },
  });
  assert.equal(includeArchived, false);

  responses.length = 0;
  const unauthorized = {
    ...interaction,
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    respond: async (choices: unknown[]) => { responses.push(choices); },
  } as unknown as import("discord.js").AutocompleteInteraction;
  let queried = false;
  await handleMarketplaceAutocomplete(unauthorized, "guild-1", {
    searchItems: async () => { queried = true; return []; },
  });
  assert.equal(queried, false);
  assert.deepEqual(responses[0], []);
});

test("Marketplace history command privately returns filtered archived activity and page buttons", async () => {
  const replies: any[] = [];
  const item = { id: 13, name: "Archived Test", status: "disabled" };
  const interaction = {
    deferReply: async (payload: unknown) => { replies.push({ method: "defer", payload }); },
    editReply: async (payload: unknown) => { replies.push({ method: "edit", payload }); },
    options: { getString: () => "13" },
  } as unknown as import("discord.js").ChatInputCommandInteraction;
  let filter: number | undefined;
  await handleMarketplaceHistoryCommand(interaction, "guild-1", {
    getItem: async (_guildId, id) => {
      assert.equal(id, 13);
      return item as never;
    },
    searchItems: async () => [],
    getHistory: async (_guildId, options) => {
      filter = options?.itemId;
      return {
        entries: [{
          eventType: "removed" as const,
          itemId: 13,
          itemName: "Archived Test",
          occurredAt: new Date("2026-12-11T12:00:00Z"),
          actorId: "staff",
          quantity: null,
          alphaPaid: null,
        }],
        page: 1,
        pageSize: 5,
        total: 6,
        totalPages: 2,
      };
    },
  });
  assert.equal(replies[0].payload.flags, MessageFlags.Ephemeral);
  assert.equal(filter, 13);
  assert.match(replies[1].payload.content, /Archived Test \(#13\)/);
  assert.match(replies[1].payload.content, /Removed[\s\S]*<@staff>/);
  assert.deepEqual(replies[1].payload.allowedMentions, { parse: [] });
  assert.equal(replies[1].payload.components.length, 1);
});

test("Marketplace history replies privately when filter lookup fails before loading history", async () => {
  const replies: any[] = [];
  const interaction = {
    deferReply: async (payload: unknown) => { replies.push({ method: "defer", payload }); },
    editReply: async (payload: unknown) => { replies.push({ method: "edit", payload }); },
    options: { getString: () => "13" },
  } as unknown as import("discord.js").ChatInputCommandInteraction;
  let historyQueries = 0;

  await handleMarketplaceHistoryCommand(interaction, "guild-1", {
    getItem: async () => { throw Object.assign(new Error("relation missing"), { code: "42P01" }); },
    searchItems: async () => [],
    getHistory: async () => {
      historyQueries++;
      throw new Error("history query should not run");
    },
  });

  assert.equal(replies[0].payload.flags, MessageFlags.Ephemeral);
  assert.equal(historyQueries, 0);
  assert.match(replies[1].payload.content, /history storage is not installed/i);
  assert.doesNotMatch(JSON.stringify(replies), /relation missing/);
});

test("Marketplace history reports an invalid numeric filter instead of leaving the reply deferred", async () => {
  const replies: any[] = [];
  const interaction = {
    deferReply: async (payload: unknown) => { replies.push({ method: "defer", payload }); },
    editReply: async (payload: unknown) => { replies.push({ method: "edit", payload }); },
    options: { getString: () => "0" },
  } as unknown as import("discord.js").ChatInputCommandInteraction;
  let itemQueries = 0;

  await handleMarketplaceHistoryCommand(interaction, "guild-1", {
    getItem: async () => {
      itemQueries++;
      return {} as never;
    },
    searchItems: async () => [],
    getHistory: async () => { throw new Error("history query should not run"); },
  });

  assert.equal(itemQueries, 0);
  assert.match(replies[1].payload.content, /item ID is invalid/i);
  assert.equal(replies[1].payload.allowedMentions.parse.length, 0);
});

test("Marketplace history pagination rechecks staff permission and stays private", async () => {
  const replies: any[] = [];
  let loaded = false;
  const interaction = {
    guildId: "guild-1",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    deferUpdate: async () => { replies.push({ method: "deferUpdate" }); },
    editReply: async (payload: unknown) => { replies.push({ method: "editReply", payload }); },
    reply: async (payload: unknown) => { replies.push({ method: "reply", payload }); },
  } as unknown as import("discord.js").ButtonInteraction;
  await handleMarketplaceHistoryPageButton(interaction, "guild-1", 2, "13", {
    getItem: async () => ({ id: 13, name: "Archived Test", status: "disabled" }) as never,
    getHistory: async (_guildId, options) => {
      loaded = true;
      assert.equal(options?.itemId, 13);
      return {
        entries: [{
          eventType: "purchase" as const,
          itemId: 13,
          itemName: "Archived Test",
          occurredAt: new Date("2026-12-11T12:00:00Z"),
          actorId: "buyer",
          quantity: 1,
          alphaPaid: 10,
        }],
        page: 2,
        pageSize: 5,
        total: 6,
        totalPages: 2,
      };
    },
  });
  assert.equal(loaded, true);
  assert.equal(replies[0].method, "deferUpdate");
  assert.match(replies[1].payload.content, /Paid: 10 Alpha\$/);
  assert.deepEqual(replies[1].payload.allowedMentions, { parse: [] });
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

test("/marketplace add item edits the existing 🛒 Marketplace message in place and sends zero public item cards", async () => {
  const existingItem = {
    id: 13,
    guildId: "guild-1",
    name: "test",
    description: "DON'T BUY, ITS JUST FOR TEST PURPOSES" as string | null,
    price: 5,
    quantity: null as number | null,
    awardRoleId: null,
    chain: null,
    roleGateId: null,
    maxPerMember: 1,
    captchaHash: null,
    channelId: "market-channel",
    messageId: null as string | null,
    status: "active",
    createdBy: "staff",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const inventory = [existingItem];
  let sendCalls = 0;
  const edits: Array<{ messageId: string; payload: any }> = [];
  const replies: Array<{ method: string; payload: any }> = [];
  let savedHeaderMessageId = "stale-message-id";

  const liveMenuMessage = {
    id: "live-menu-message",
    author: { id: "bot-user" },
    embeds: [{ title: "🛒 Marketplace" }],
    components: [{ components: [{ customId: "alpha-marketplace:items" }] }],
    edit: async (payload: any) => {
      edits.push({ messageId: "live-menu-message", payload });
      return liveMenuMessage;
    },
  };
  const channel = {
    isTextBased: () => true,
    isSendable: () => true,
    send: async () => {
      sendCalls++;
      throw new Error("Must never send a new public item card");
    },
    messages: {
      fetch: async (arg: string | { limit: number }) => {
        if (typeof arg === "string") {
          throw Object.assign(new Error("Unknown Message"), { code: 10008 });
        }
        return new Map([["live-menu-message", liveMenuMessage]]);
      },
    },
  };
  const client = {
    user: { id: "bot-user" },
    channels: { fetch: async () => channel },
  } as unknown as Parameters<typeof addMarketplaceItem>[1];

  const interaction = {
    guildId: "guild-1",
    guild: { roles: { fetch: async () => null } },
    user: { id: "staff-1" },
    options: {
      getRole: () => null,
      getString: (name: string) => (name === "name" ? "WL Spot" : name === "description" ? "Fresh drop" : null),
      getInteger: (name: string) => (name === "price" ? 25 : name === "quantity" ? 5 : null),
    },
    deferReply: async (payload: unknown) => { replies.push({ method: "deferReply", payload }); },
    editReply: async (payload: unknown) => { replies.push({ method: "editReply", payload }); },
  } as unknown as Parameters<typeof addMarketplaceItem>[0];

  await addMarketplaceItem(
    interaction,
    client,
    "guild-1",
    { warn() {} } as unknown as Parameters<typeof addMarketplaceItem>[3],
    {
      getSettings: async () => ({
        guildId: "guild-1",
        channelId: "market-channel",
        headerMessageId: savedHeaderMessageId,
        updatedAt: new Date(),
      }),
      saveSettings: async (_guildId, _channelId, messageId) => {
        savedHeaderMessageId = messageId;
        return {
          guildId: "guild-1",
          channelId: "market-channel",
          headerMessageId: messageId,
          updatedAt: new Date(),
        };
      },
      createItem: async (input) => {
        const created = {
          ...existingItem,
          id: 14,
          name: input.name,
          description: input.description,
          price: input.price,
          quantity: input.quantity,
          status: "draft",
        };
        return created as never;
      },
      activateItem: async (_guildId, itemId, messageId) => {
        assert.equal(messageId, null);
        const activated = {
          ...existingItem,
          id: itemId,
          name: "WL Spot",
          description: "Fresh drop",
          price: 25,
          quantity: 5,
          status: "active",
          messageId: null,
        };
        inventory.push(activated);
        return activated as never;
      },
      getActiveItems: async () => [...inventory] as never,
    },
  );

  assert.equal(sendCalls, 0);
  assert.equal(edits.length, 1);
  assert.equal(edits[0]?.messageId, "live-menu-message");
  assert.equal(savedHeaderMessageId, "live-menu-message");

  const embed = edits[0]!.payload.embeds[0].toJSON();
  assert.equal(embed.color, 0x111111);
  assert.equal(embed.title, "🛒 Marketplace");
  const select = edits[0]!.payload.components[0].toJSON().components[0];
  assert.equal(select.custom_id, "alpha-marketplace:items");
  assert.deepEqual(
    select.options.map((option: { label: string; value: string }) => [option.label, option.value]),
    [
      ["test", "item:13"],
      ["WL Spot", "item:14"],
    ],
  );
  assert.equal(replies[0]?.method, "deferReply");
  assert.equal(replies[0]?.payload.flags, MessageFlags.Ephemeral);
  assert.match(replies[1]?.payload.content, /Added marketplace item \*\*#14\*\*/);
});

test("menu update failure keeps item saved, notifies staff, and retries without creating duplicates", async () => {
  let createCalls = 0;
  let editAttempts = 0;
  const savedItems: any[] = [];
  const replies: any[] = [];

  const menuMessage = {
    id: "live-menu-message",
    edit: async (payload: any) => {
      editAttempts++;
      if (editAttempts === 1) {
        throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
      }
      return { id: "live-menu-message", payload };
    },
  };
  const client = {
    user: { id: "bot-user" },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async () => { throw new Error("Must never send public item cards"); },
        messages: { fetch: async () => menuMessage },
      }),
    },
  } as unknown as Parameters<typeof addMarketplaceItem>[1];

  const interaction = {
    guildId: "guild-1",
    guild: { roles: { fetch: async () => null } },
    user: { id: "staff-1" },
    options: {
      getRole: () => null,
      getString: (name: string) => (name === "name" ? "Retry Item" : null),
      getInteger: (name: string) => (name === "price" ? 15 : null),
    },
    deferReply: async () => {},
    editReply: async (payload: unknown) => { replies.push(payload); },
  } as unknown as Parameters<typeof addMarketplaceItem>[0];

  const menuDeps = {
    getSettings: async () => ({
      guildId: "guild-1",
      channelId: "market-channel",
      headerMessageId: "live-menu-message",
      updatedAt: new Date(),
    }),
    saveSettings: async () => ({
      guildId: "guild-1",
      channelId: "market-channel",
      headerMessageId: "live-menu-message",
      updatedAt: new Date(),
    }),
    getActiveItems: async () => [...savedItems],
  };

  await addMarketplaceItem(
    interaction,
    client,
    "guild-1",
    { warn() {} } as unknown as Parameters<typeof addMarketplaceItem>[3],
    {
      ...menuDeps,
      createItem: async (input) => {
        createCalls++;
        return {
          id: 20,
          guildId: input.guildId,
          name: input.name,
          description: input.description,
          price: input.price,
          quantity: input.quantity,
          awardRoleId: null,
          chain: null,
          roleGateId: null,
          maxPerMember: 1,
          captchaHash: null,
          channelId: input.channelId,
          messageId: null,
          status: "draft",
          createdBy: input.createdBy,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never;
      },
      activateItem: async (_guildId, itemId) => {
        const active = {
          id: itemId,
          guildId: "guild-1",
          name: "Retry Item",
          description: null,
          price: 15,
          quantity: null,
          awardRoleId: null,
          chain: null,
          roleGateId: null,
          maxPerMember: 1,
          captchaHash: null,
          channelId: "market-channel",
          messageId: null,
          status: "active",
          createdBy: "staff-1",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        savedItems.push(active);
        return active as never;
      },
    },
  );

  assert.equal(createCalls, 1);
  assert.equal(savedItems.length, 1);
  assert.match(
    replies[0].content,
    /Item saved, but the marketplace menu could not be updated/,
  );
  const retryButton = replies[0].components[0].toJSON().components[0];
  assert.equal(retryButton.custom_id, marketplaceRetryMenuButtonId);

  const retryReplies: any[] = [];
  await handleMarketplaceRetryMenuButton(
    {
      guildId: "guild-1",
      memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
      reply: async (payload: unknown) => { retryReplies.push(payload); },
      deferUpdate: async () => {},
      editReply: async (payload: unknown) => { retryReplies.push(payload); },
    } as unknown as Parameters<typeof handleMarketplaceRetryMenuButton>[0],
    client,
    "guild-1",
    { warn() {} } as unknown as Parameters<typeof handleMarketplaceRetryMenuButton>[3],
    menuDeps,
  );

  assert.equal(createCalls, 1);
  assert.equal(editAttempts, 2);
  assert.equal(retryReplies[0].content, "Marketplace menu updated.");
  assert.deepEqual(retryReplies[0].components, []);
});
