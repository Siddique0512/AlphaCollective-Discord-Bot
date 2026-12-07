import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type Interaction,
  type ModalSubmitInteraction,
  type Message,
  type PermissionsBitField,
  type StringSelectMenuInteraction,
} from "discord.js";
import type {
  AlphaMarketplaceItem,
  AlphaMarketplacePurchase,
} from "@workspace/db";
import {
  activateMarketplaceItem,
  cancelMarketplaceCheckout,
  clearMarketplaceListingMessage,
  confirmMarketplaceCheckout,
  createMarketplaceCheckout,
  createMarketplaceItem,
  disableMarketplaceItem,
  expireMarketplaceCheckouts,
  expireSoldOutMarketplaceItems,
  getNextMarketplaceCheckoutDeadline,
  getMarketplaceItem,
  getMarketplaceCheckoutItem,
  getMarketplaceSettings,
  hasMarketplaceRoleGate,
  listMarketplaceItemBuyers,
  listMarketplaceItemsForRefresh,
  listMarketplaceListingsPendingRemoval,
  listMarketplaceItemWallets,
  listMarketplaceRoleRetries,
  marketplaceCheckoutCost,
  saveMarketplaceSettings,
  setMarketplaceRoleStatus,
  toWalletNetwork,
  validateMarketplaceItemInput,
  MarketplaceError,
  type CreateMarketplaceItemInput,
} from "./marketplace-service";
import { startDeadlineMaintenance } from "./deadline-maintenance";
import {
  buildConfirmPurchaseRows,
  buildMarketplaceConfirmationEmbed,
  buildMarketplaceHeaderEmbed,
  buildMarketplaceItemsConfirmationEmbed,
  buildMarketplaceItemComponents,
  buildMarketplaceItemEmbed,
  buildMarketplacePurchaseModal,
  buildNetworkChoiceRows,
  buildPrivateMarketplaceBuyersReply,
  buildPrivateMarketplaceWalletsReply,
  marketplaceButtonPrefix,
  marketplaceItemsSelectId,
} from "./marketplace-view";
import { marketplaceCommand } from "./marketplace-command";
import {
  validateAuctionWallet,
  WalletError,
  type WalletNetwork,
} from "./auction-wallet";
import type { createBotLogger } from "./bot-logging";

type MarketplaceLogger = ReturnType<typeof createBotLogger>;

export async function registerMarketplaceCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const current = (await rest.get(route)) as APIApplicationCommand[];
  const body = marketplaceCommand();
  const existing = current.find(
    (command) => command.name === "marketplace" && command.type === 1,
  );
  if (existing) {
    await rest.patch(Routes.applicationGuildCommand(clientId, guildId, existing.id), {
      body,
    });
  } else {
    await rest.post(route, { body });
  }
}

export { marketplaceButtonPrefix };

export function isMarketplaceItemsSelectInteraction(
  interaction: Interaction,
): interaction is StringSelectMenuInteraction {
  return interaction.isStringSelectMenu() &&
    interaction.customId === marketplaceItemsSelectId;
}

export function routeMarketplaceItemsSelect(
  interaction: Interaction,
  handle: (interaction: StringSelectMenuInteraction) => void,
) {
  if (!isMarketplaceItemsSelectInteraction(interaction)) return false;
  handle(interaction);
  return true;
}

export const marketplaceMaintenanceIntervalMs = 5 * 60 * 1000;

export function startMarketplaceMaintenance(
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  let unavailableLogged = false;
  let roleRetryUnavailableLogged = false;
  let roleRetryOffset = 0;
  let roleRetryFailureLogged = false;
  const roleRetryAt = new Map<string, number>();
  void refreshMarketplaceListingsOnStartup(client, guildId, logger);
  return startDeadlineMaintenance({
    async runDue() {
      try {
        await removeExpiredMarketplaceListings(client, guildId, logger);
        await expireMarketplaceCheckouts(new Date(), undefined, guildId);
        unavailableLogged = false;
      } catch (error) {
        if (!unavailableLogged) {
          logger.warn(
            { err: error },
            "Marketplace checkout cleanup is waiting for the database schema.",
          );
          unavailableLogged = true;
        }
        return marketplaceMaintenanceIntervalMs;
      }
      try {
        const retries = await listMarketplaceRoleRetries(guildId, {
          limit: 25,
          offset: roleRetryOffset,
        });
        roleRetryOffset = retries.length < 25 ? 0 : roleRetryOffset + retries.length;
        roleRetryUnavailableLogged = false;
        const result = await processMarketplaceRoleRetryBatch(
          guildId,
          retries,
          Date.now(),
          roleRetryAt,
          (purchase) => assignMarketplaceRole(
            client,
            guildId,
            purchase,
            logger,
            false,
          ),
        );
        if (result.failed > 0 && !roleRetryFailureLogged) {
          logger.warn(
            { guildId, failedCount: result.failed },
            "Marketplace role assignments remain pending; automatic retries are scheduled.",
          );
          roleRetryFailureLogged = true;
        } else if (
          (result.attempted > 0 && result.failed === 0) ||
          retries.length === 0
        ) {
          roleRetryFailureLogged = false;
        }
      } catch (error) {
        if (!roleRetryUnavailableLogged) {
          logger.warn(
            { err: error, guildId },
            "Marketplace role recovery is waiting for purchase storage.",
          );
          roleRetryUnavailableLogged = true;
        }
      }
      return undefined;
    },
    nextDeadline: () => unavailableLogged
      ? Promise.resolve(undefined)
      : getNextMarketplaceCheckoutDeadline(undefined, guildId),
    onError(error) {
      if (!unavailableLogged) {
        logger.warn(
          { err: error },
          "Marketplace checkout maintenance failed; retry scheduled.",
        );
        unavailableLogged = true;
      }
    },
    retryAfterMs: marketplaceMaintenanceIntervalMs,
    pollEveryMs: marketplaceMaintenanceIntervalMs,
  });
}

export async function processMarketplaceRoleRetryBatch(
  guildId: string,
  purchases: readonly AlphaMarketplacePurchase[],
  now: number,
  retryAt: Map<string, number>,
  assign: (purchase: AlphaMarketplacePurchase) => Promise<boolean>,
) {
  let attempted = 0;
  let failed = 0;
  for (const purchase of purchases) {
    const key = `${guildId}:${purchase.id}`;
    if ((retryAt.get(key) ?? 0) > now) continue;
    retryAt.delete(key);
    attempted++;
    let assigned = false;
    try {
      assigned = await assign(purchase);
    } catch {
      assigned = false;
    }
    if (assigned) continue;
    retryAt.set(key, now + 15 * 60 * 1000);
    failed++;
  }
  return { attempted, failed };
}

export async function refreshMarketplaceListingsOnStartup(
  client: Pick<Client, "channels">,
  guildId: string,
  logger: MarketplaceLogger,
  dependencies: {
    listItems: (guildId: string) => ReturnType<typeof listMarketplaceItemsForRefresh>;
    getSettings: (guildId: string) => ReturnType<typeof getMarketplaceSettings>;
    removeExpired?: (
      client: Pick<Client, "channels">,
      guildId: string,
      logger: MarketplaceLogger,
    ) => Promise<void>;
  } = {
    listItems: listMarketplaceItemsForRefresh,
    getSettings: getMarketplaceSettings,
    removeExpired: removeExpiredMarketplaceListings,
  },
) {
  await dependencies.removeExpired?.(client, guildId, logger);
  let items: Awaited<ReturnType<typeof listMarketplaceItemsForRefresh>>;
  try {
    items = await dependencies.listItems(guildId);
  } catch (error) {
    logger.warn(
      { err: error, guildId },
      "Marketplace listing refresh is waiting for the Marketplace schema.",
    );
    return;
  }

  for (const item of items) {
    if (!item.messageId) continue;
    try {
      const channel = await client.channels.fetch(item.channelId);
      if (!channel?.isTextBased()) continue;
      const message = await channel.messages.fetch(item.messageId);
      await updateMarketplaceListingMessage(message, item);
    } catch (error) {
      logger.warn(
        { err: error, guildId, itemId: item.id },
        "Could not refresh an existing Marketplace listing.",
      );
    }
  }

  try {
    const settings = await dependencies.getSettings(guildId);
    if (!settings?.headerMessageId) return;
    const channel = await client.channels.fetch(settings.channelId);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(settings.headerMessageId);
    await message.edit({
      embeds: [buildMarketplaceHeaderEmbed()],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn(
      { err: error, guildId },
      "Could not refresh the Marketplace header.",
    );
  }
}

export async function removeExpiredMarketplaceListings(
  client: Pick<Client, "channels">,
  guildId: string,
  logger: MarketplaceLogger,
  dependencies: {
    expireDue: () => ReturnType<typeof expireSoldOutMarketplaceItems>;
    listPendingRemoval: () => ReturnType<typeof listMarketplaceListingsPendingRemoval>;
    clearMessage: (
      guildId: string,
      itemId: number,
      messageId: string,
    ) => ReturnType<typeof clearMarketplaceListingMessage>;
  } = {
    expireDue: () => expireSoldOutMarketplaceItems(new Date(), undefined, guildId),
    listPendingRemoval: () => listMarketplaceListingsPendingRemoval(guildId),
    clearMessage: clearMarketplaceListingMessage,
  },
) {
  let newlyExpired: Awaited<ReturnType<typeof expireSoldOutMarketplaceItems>> = [];
  try {
    newlyExpired = await dependencies.expireDue();
  } catch {
    logger.warn(
      { guildId },
      "Sold-out Marketplace expiry is waiting for its database schema.",
    );
  }

  let pendingRemoval: Awaited<ReturnType<typeof listMarketplaceListingsPendingRemoval>> = [];
  try {
    pendingRemoval = await dependencies.listPendingRemoval();
  } catch {
    logger.warn(
      { guildId },
      "Expired Marketplace listing cleanup is waiting for its database schema.",
    );
  }

  const listings = new Map(
    [...newlyExpired, ...pendingRemoval].map((item) => [item.id, item]),
  );
  for (const item of listings.values()) {
    const messageId = item.messageId;
    if (!messageId) continue;
    try {
      const channel = await client.channels.fetch(item.channelId);
      if (!channel?.isTextBased()) {
        await dependencies.clearMessage(guildId, item.id, messageId);
        continue;
      }
      const message = await channel.messages.fetch(messageId).catch((error: unknown) => {
        if (["10003", "10008"].includes(getErrorCode(error) ?? "")) return null;
        throw error;
      });
      await message?.delete();
      await dependencies.clearMessage(guildId, item.id, messageId);
    } catch (error) {
      const code = getErrorCode(error);
      if (code === "10003" || code === "10008") {
        await dependencies.clearMessage(guildId, item.id, messageId).catch(() => false);
        continue;
      }
      logger.warn(
        {
          guildId,
          itemId: item.id,
          errorName: getErrorName(error),
          errorCode: code,
        },
        "An expired Marketplace listing could not be removed; cleanup will retry.",
      );
    }
  }
}

export async function updateMarketplaceListingMessage(
  message: Pick<Message, "edit">,
  item: NonNullable<Awaited<ReturnType<typeof getMarketplaceItem>>>,
) {
  await message.edit({
    embeds: [buildMarketplaceItemEmbed(item)],
    components: buildMarketplaceItemComponents(item),
    allowedMentions: { parse: [] },
  });
  return "updated" as const;
}

export async function handleMarketplaceCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  if (interaction.guildId !== guildId || !interaction.guild) {
    await interaction.reply({
      content: "The AlphaCollective Marketplace is only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!isMarketplaceStaff(interaction)) {
    await interaction.reply({
      content: "You need the Manage Server permission to manage marketplace records.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const group = interaction.options.getSubcommandGroup(false);
  const subcommand = interaction.options.getSubcommand();
  if (group === "add" && subcommand === "item") {
    await addMarketplaceItem(interaction, client, guildId, logger);
    return;
  }

  switch (subcommand) {
    case "setup":
      await setupMarketplace(interaction, client, guildId, logger);
      return;
    default:
      await interaction.reply({
        content: "That marketplace action is not available.",
        flags: MessageFlags.Ephemeral,
      });
  }
}

export async function handleMarketplaceButton(
  interaction: ButtonInteraction,
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  if (interaction.guildId !== guildId || !interaction.guild) {
    await interaction.reply({
      content: "Marketplace purchases are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const [, action, id, networkText] = interaction.customId.split(":");
  if (action === "buyers" || action === "history") {
    const itemId = parsePositiveId(id);
    await handleMarketplaceBuyersButton(interaction, guildId, itemId);
    return;
  }
  if (action === "wallets") {
    await handleMarketplaceWalletsButton(
      interaction,
      guildId,
      parsePositiveId(id),
      logger,
    );
    return;
  }
  if (action === "wallets-page") {
    await handleMarketplaceWalletsPageButton(
      interaction,
      guildId,
      parsePositiveId(id),
      parsePositiveId(networkText),
      logger,
    );
    return;
  }
  if (action === "buy" || action === "network") {
    const itemId = parsePositiveId(id);
    const item = await getMarketplaceItem(guildId, itemId);
    await assertItemPurchasable(interaction.guild, interaction.user.id, item);
    if (action === "buy") {
      const requiredNetwork = item.chain ? chainToNetwork(item.chain) : null;
      if (requiredNetwork) {
        await interaction.showModal(
          buildMarketplacePurchaseModal(item.id, requiredNetwork),
        );
      } else {
        await interaction.reply({
          content: "Choose the wallet network for your private purchase details.",
          components: buildNetworkChoiceRows(item.id),
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (item.chain) {
      throw new MarketplaceRequestError(
        "This item already specifies its wallet network. Start again from its Buy Item button.",
      );
    }
    const network = parseWalletNetwork(networkText);
    await interaction.showModal(
      buildMarketplacePurchaseModal(item.id, network),
    );
    return;
  }

  if (action === "confirm") {
    await interaction.deferUpdate();
    try {
      const checkoutId = parseCheckoutId(id);
      const checkoutInfo = await getMarketplaceCheckoutItem(
        guildId,
        checkoutId,
        interaction.user.id,
      );
      if (checkoutInfo.status === "pending") {
        await assertItemPurchasable(
          interaction.guild,
          interaction.user.id,
          checkoutInfo.item,
        );
      }
      const result = await confirmMarketplaceCheckout({
        guildId,
        checkoutId,
        userId: interaction.user.id,
      });
      const purchaseLogDelivered = await logNewMarketplacePurchase(
        client,
        guildId,
        result,
        logger,
      );
      const roleAssigned = await assignMarketplaceRole(
        client,
        guildId,
        result.purchase,
        logger,
      );
      await refreshMarketplaceMessages(client, guildId, result.item, logger);
      const roleNote = result.purchase.awardRoleId
        ? roleAssigned
          ? " The item role was assigned."
          : " Payment completed, but role assignment failed. Contact Marketplace staff for help."
        : "";
      const logNote = purchaseLogDelivered === false
        ? " The purchase succeeded, but its engagement log could not be delivered; Marketplace staff should check the log channel permissions."
        : "";
      await interaction.editReply({
        content: result.alreadyCompleted
          ? `This purchase was already completed; Alpha$ was not charged again.${roleNote}`
          : `Purchase complete: **${result.purchase.totalPrice.toLocaleString()} Alpha$** charged.${roleNote}${logNote}`,
        embeds: [],
        components: [],
      });
    } catch (error) {
      logger.warn(
        { err: error, guildId, userId: interaction.user.id },
        "Marketplace purchase confirmation failed.",
      );
      await interaction.followUp({
        content: safeErrorMessage(error),
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  if (action === "cancel") {
    await interaction.deferUpdate();
    const cancelled = await cancelMarketplaceCheckout({
      guildId,
      checkoutId: parseCheckoutId(id),
      userId: interaction.user.id,
    });
    await interaction.editReply({
      content: cancelled ? "Checkout cancelled. No Alpha$ was charged." : "This checkout is no longer available.",
      embeds: [],
      components: [],
    });
  }
}

export async function handleMarketplaceItemSelect(
  interaction: StringSelectMenuInteraction,
  guildId: string,
  dependencies: {
    getItem: (
      guildId: string,
      itemId: number,
    ) => ReturnType<typeof getMarketplaceItem>;
    createCheckout: (input: {
      guildId: string;
      itemId: number;
      userId: string;
      quantity: number;
    }) => ReturnType<typeof createMarketplaceCheckout>;
  } = {
    getItem: getMarketplaceItem,
    createCheckout: createMarketplaceCheckout,
  },
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (interaction.guildId !== guildId || !interaction.guild) {
      throw new MarketplaceRequestError(
        "Marketplace purchases are only available in the configured server.",
      );
    }
    const itemId = parseMarketplaceDropdownValue(interaction.values);
    const item = await dependencies.getItem(guildId, itemId);
    await assertItemPurchasable(interaction.guild, interaction.user.id, item);

    const checkout = await dependencies.createCheckout({
      guildId,
      itemId: item.id,
      userId: interaction.user.id,
      quantity: 1,
    });
    await interaction.editReply({
      embeds: [buildMarketplaceItemsConfirmationEmbed(item)],
      components: buildConfirmPurchaseRows(checkout.id),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    await interaction.editReply({
      content: safeErrorMessage(error),
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
  }
}

const marketplaceEngagementLogChannelId = "1578721146122149988";

export async function sendMarketplacePurchaseEngagementLog(
  client: Pick<Client, "channels">,
  purchase: Pick<AlphaMarketplacePurchase, "id" | "userId" | "totalPrice">,
  itemName: string,
) {
  const channel = await client.channels.fetch(marketplaceEngagementLogChannelId);
  if (!channel?.isSendable()) {
    throw new Error("Marketplace engagement log channel is unavailable.");
  }
  const safeItemName = itemName.replace(/[\r\n]+/g, " ").trim();
  await channel.send({
    content: `🛒 <@${purchase.userId}> redeemed ${safeItemName} for ${purchase.totalPrice} Alpha$.`,
    allowedMentions: { parse: [], users: [purchase.userId], roles: [] },
    nonce: `mp-${purchase.id}`,
    enforceNonce: true,
  });
}

export async function logNewMarketplacePurchase(
  client: Pick<Client, "channels">,
  guildId: string,
  result: Awaited<ReturnType<typeof confirmMarketplaceCheckout>>,
  logger: MarketplaceLogger,
) {
  if (result.alreadyCompleted) return null;
  try {
    await sendMarketplacePurchaseEngagementLog(client, result.purchase, result.item.name);
    return true;
  } catch {
    logger.warn(
      { guildId, purchaseId: result.purchase.id },
      "A Marketplace purchase succeeded, but its engagement log could not be delivered.",
    );
    return false;
  }
}

export async function handleMarketplaceBuyersButton(
  interaction: Pick<
    ButtonInteraction,
    "deferReply" | "editReply" | "memberPermissions" | "guildId"
  >,
  guildId: string,
  itemId: number,
  dependencies: {
    getItem: (
      guildId: string,
      itemId: number,
    ) => Promise<AlphaMarketplaceItem | undefined>;
    listBuyers: (
      guildId: string,
      itemId: number,
      limit: number,
    ) => ReturnType<typeof listMarketplaceItemBuyers>;
  } = {
    getItem: getMarketplaceItem,
    listBuyers: (id, selectedItemId, limit) =>
      listMarketplaceItemBuyers(id, selectedItemId, limit),
  },
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (interaction.guildId !== guildId) {
    await interaction.editReply({
      content: "Marketplace buyer history is only available in the configured server.",
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (!hasMarketplaceStaffPermission(interaction.memberPermissions)) {
    await interaction.editReply({
      content: "Only authorized Marketplace staff can view buyer history.",
      allowedMentions: { parse: [] },
    });
    return;
  }
  try {
    const item = await dependencies.getItem(guildId, itemId);
    if (!item) {
      await interaction.editReply("This marketplace item could not be found.");
      return;
    }
    const purchases = await dependencies.listBuyers(guildId, item.id, 10);
    const reply = buildPrivateMarketplaceBuyersReply(item.name, purchases);
    await interaction.editReply({
      content: reply.content,
      allowedMentions: reply.allowedMentions,
    });
  } catch {
    await interaction.editReply({
      content: "Marketplace buyer history could not be loaded. Contact Marketplace staff.",
      allowedMentions: { parse: [] },
    });
  }
}

export async function handleMarketplaceWalletsButton(
  interaction: Pick<
    ButtonInteraction,
    "deferReply" | "editReply" | "memberPermissions" | "guildId"
  >,
  guildId: string,
  itemId: number,
  logger: MarketplaceLogger,
  dependencies: {
    getItem: (
      guildId: string,
      itemId: number,
    ) => Promise<AlphaMarketplaceItem | undefined>;
    listWallets: (
      guildId: string,
      itemId: number,
    ) => ReturnType<typeof listMarketplaceItemWallets>;
  } = {
    getItem: getMarketplaceItem,
    listWallets: listMarketplaceItemWallets,
  },
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (interaction.guildId !== guildId) {
    await interaction.editReply({
      content: "Marketplace wallets are only available in the configured server.",
      components: [],
    });
    return;
  }
  if (!hasMarketplaceStaffPermission(interaction.memberPermissions)) {
    await interaction.editReply({
      content: "Only authorized Marketplace staff can view buyer wallets.",
      components: [],
    });
    return;
  }
  try {
    const item = await dependencies.getItem(guildId, itemId);
    if (!item) {
      await interaction.editReply({
        content: "This marketplace item could not be found.",
        components: [],
      });
      return;
    }
    const wallets = await dependencies.listWallets(guildId, item.id);
    const reply = buildPrivateMarketplaceWalletsReply(item.id, item.name, wallets);
    await interaction.editReply({
      content: reply.content,
      components: reply.components,
      allowedMentions: reply.allowedMentions,
    });
  } catch (error) {
    logger.warn(
      {
        guildId,
        itemId,
        errorName: getErrorName(error),
        errorCode: getErrorCode(error),
      },
      "Marketplace buyer wallets could not be securely loaded.",
    );
    await interaction.editReply({
      content: "Buyer wallets could not be securely loaded. Contact Marketplace staff.",
      components: [],
    });
  }
}

export async function handleMarketplaceWalletsPageButton(
  interaction: Pick<
    ButtonInteraction,
    "reply" | "deferUpdate" | "editReply" | "memberPermissions" | "guildId"
  >,
  guildId: string,
  itemId: number,
  page: number,
  logger: MarketplaceLogger,
  dependencies: {
    getItem: (
      guildId: string,
      itemId: number,
    ) => Promise<AlphaMarketplaceItem | undefined>;
    listWallets: (
      guildId: string,
      itemId: number,
    ) => ReturnType<typeof listMarketplaceItemWallets>;
  } = {
    getItem: getMarketplaceItem,
    listWallets: listMarketplaceItemWallets,
  },
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Marketplace wallets are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!hasMarketplaceStaffPermission(interaction.memberPermissions)) {
    await interaction.reply({
      content: "Only authorized Marketplace staff can view buyer wallets.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferUpdate();
  try {
    const item = await dependencies.getItem(guildId, itemId);
    if (!item) {
      await interaction.editReply({
        content: "This marketplace item could not be found.",
        components: [],
      });
      return;
    }
    const wallets = await dependencies.listWallets(guildId, item.id);
    const reply = buildPrivateMarketplaceWalletsReply(
      item.id,
      item.name,
      wallets,
      page,
    );
    await interaction.editReply({
      content: reply.content,
      components: reply.components,
      allowedMentions: reply.allowedMentions,
    });
  } catch (error) {
    logger.warn(
      { guildId, itemId, errorName: getErrorName(error), errorCode: getErrorCode(error) },
      "Marketplace buyer wallet page could not be securely loaded.",
    );
    await interaction.editReply({
      content: "Buyer wallets could not be securely loaded. Contact Marketplace staff.",
      components: [],
    });
  }
}

export async function handleMarketplaceModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  dependencies: {
    process: (interaction: ModalSubmitInteraction, guildId: string) => Promise<void>;
  } = { process: processMarketplaceModal },
) {
  if (interaction.guildId !== guildId || !interaction.guild) {
    await interaction.reply({
      content: "Marketplace purchases are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await dependencies.process(interaction, guildId);
  } catch (error) {
    await interaction.editReply({ content: safeErrorMessage(error) });
  }
}

async function processMarketplaceModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
) {
  if (interaction.guildId !== guildId || !interaction.guild) {
    throw new MarketplaceRequestError(
      "Marketplace purchases are only available in the configured server.",
    );
  }
  const [, , itemIdText, networkText] = interaction.customId.split(":");
  const item = await getMarketplaceItem(guildId, parsePositiveId(itemIdText));
  await assertItemPurchasable(interaction.guild, interaction.user.id, item);
  const network = parseWalletNetwork(networkText);
  if (item.chain && chainToNetwork(item.chain) !== network) {
    throw new MarketplaceRequestError("The submitted wallet network does not match this item.");
  }
  const wallet = validateAuctionWallet(
    network,
    interaction.fields.getTextInputValue("wallet"),
  );
  const quantityText = interaction.fields.getTextInputValue("quantity").trim();
  if (!/^\d{1,6}$/.test(quantityText)) {
    throw new MarketplaceRequestError("Quantity must be a positive whole number.");
  }
  const quantity = Number(quantityText);
  if (quantity < 1 || quantity > item.maxPerMember) {
    throw new MarketplaceRequestError(
      `Quantity must be from 1 to ${item.maxPerMember} for this item.`,
    );
  }
  if (item.quantity !== null && quantity > item.quantity) {
    throw new MarketplaceRequestError(
      `Only ${item.quantity.toLocaleString()} unit(s) remain in stock.`,
    );
  }
  const totalCost = marketplaceCheckoutCost(item, quantity);

  const checkout = await createMarketplaceCheckout({
    guildId,
    itemId: item.id,
    userId: interaction.user.id,
    quantity,
    wallet,
  });
  await interaction.editReply({
    embeds: [buildMarketplaceConfirmationEmbed(item, quantity, totalCost)],
    components: buildConfirmPurchaseRows(checkout.id),
    allowedMentions: { parse: [] },
  });
}

async function setupMarketplace(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let createdMessage: Message | undefined;
  let channelMention = "";
  try {
    const selectedOption = interaction.options.getChannel("channel", true);
    const guild = interaction.guild;
    if (!guild) {
      throw new MarketplaceRequestError("Run marketplace setup in the configured server.");
    }
    const selected = await guild.channels.fetch(selectedOption.id);
    if (
      !selected ||
      (selected.type !== ChannelType.GuildText &&
        selected.type !== ChannelType.GuildAnnouncement) ||
      !selected.isSendable()
    ) {
      throw new MarketplaceRequestError("Choose a sendable text or announcement channel.");
    }
    channelMention = selected.toString();
    const prior = await getMarketplaceSettings(guildId);
    let message: Message | undefined;
    if (prior?.channelId === selected.id && prior.headerMessageId) {
      const oldChannel = await client.channels.fetch(prior.channelId);
      if (oldChannel?.isTextBased()) {
        const oldMessage = await oldChannel.messages.fetch(prior.headerMessageId).catch(() => null);
        if (oldMessage) {
          message = await oldMessage.edit({
            embeds: [buildMarketplaceHeaderEmbed()],
            allowedMentions: { parse: [] },
          });
        }
      }
    }
    if (!message) {
      message = await selected.send({
        embeds: [buildMarketplaceHeaderEmbed()],
        allowedMentions: { parse: [] },
      });
      createdMessage = message;
    }
    await saveMarketplaceSettings(guildId, selected.id, message.id);
  } catch (error) {
    await createdMessage?.delete().catch(() => undefined);
    logger.error(
      {
        guildId,
        userId: interaction.user.id,
        interactionId: interaction.id,
        errorName: getErrorName(error),
        errorCode: getErrorCode(error),
        errorSummary: safeMarketplaceErrorSummary(error),
      },
      "Marketplace setup failed.",
    );
    await interaction.editReply({
      content: marketplaceSetupErrorMessage(error, interaction.id),
    });
    return;
  }
  try {
    await interaction.editReply(
      `Marketplace is configured in ${channelMention}. New item listings will be posted there.`,
    );
  } catch (error) {
    logger.error(
      {
        guildId,
        userId: interaction.user.id,
        interactionId: interaction.id,
        errorName: getErrorName(error),
        errorCode: getErrorCode(error),
        errorSummary: safeMarketplaceErrorSummary(error),
      },
      "Marketplace setup succeeded, but Discord could not update its private confirmation.",
    );
  }
}

export function marketplaceSetupErrorMessage(
  error: unknown,
  interactionId = "unknown",
) {
  const code = getErrorCode(error);
  if (code === "42P01" || code === "42703") {
    return "Marketplace storage is not installed in this database. The bot owner must apply the additive Marketplace schema before setup can save its channel.";
  }
  if (code === "50001" || code === "50013") {
    return "The bot cannot post in that channel. Grant it View Channel, Send Messages, and Embed Links, then retry.";
  }
  if (code === "10003") {
    return "That channel no longer exists. Choose a current text or announcement channel and retry.";
  }
  if (
    error instanceof MarketplaceRequestError ||
    error instanceof MarketplaceError
  ) {
    return error.message;
  }
  const detail = safeMarketplaceErrorSummary(error);
  return `Marketplace setup failed${code ? ` (error ${code})` : ""}: ${detail}. Check its current status before retrying. Reference: ${interactionId}.`;
}

function getErrorCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") {
      return String(code);
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function getErrorName(error: unknown) {
  return error instanceof Error ? error.name : "UnknownError";
}

function safeMarketplaceErrorSummary(error: unknown) {
  let message =
    error instanceof Error
      ? error.message
      : typeof error === "object" &&
          error !== null &&
          typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "Unknown error";
  message = message
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/[^\s"'<>]+/gi, "[redacted URL]")
    .replace(
      /\b(password|token|secret|api[-_ ]?key)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    );
  return message.slice(0, 240);
}

async function addMarketplaceItem(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const settings = await getMarketplaceSettings(guildId);
  if (!settings) {
    await interaction.editReply("Run `/marketplace setup` first to select the marketplace channel.");
    return;
  }
  const channel = await client.channels.fetch(settings.channelId);
  if (!channel?.isSendable()) {
    await interaction.editReply("The configured marketplace channel is unavailable or cannot accept messages.");
    return;
  }
  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply("Create marketplace items from the configured server.");
    return;
  }
  const awardRole = interaction.options.getRole("role");
  const gateRole = interaction.options.getRole("role_gate");
  if (awardRole) {
    await assertRoleAssignable(guild, awardRole.id);
  }
  if (gateRole) {
    const resolved = await guild.roles.fetch(gateRole.id);
    if (!resolved) throw new MarketplaceRequestError("The selected role is not available in this server.");
  }
  const chainValue = interaction.options.getString("chain");
  const input: CreateMarketplaceItemInput = {
    guildId,
    createdBy: interaction.user.id,
    channelId: settings.channelId,
    name: interaction.options.getString("name", true).trim(),
    description: interaction.options.getString("description")?.trim() || null,
    price: interaction.options.getInteger("price", true),
    quantity: interaction.options.getInteger("quantity"),
    awardRoleId: awardRole?.id ?? null,
    chain: chainValue === "ETH" || chainValue === "SOL" || chainValue === "BTC"
      ? chainValue
      : null,
    roleGateId: gateRole?.id ?? null,
    maxPerMember: interaction.options.getInteger("multiple_buy") ?? 1,
  };
  validateMarketplaceItemInput(input);
  const item = await createMarketplaceItem(input);
  let messageId: string | undefined;
  try {
    const message = await channel.send({
      embeds: [buildMarketplaceItemEmbed(item)],
      components: [],
      allowedMentions: { parse: [] },
    });
    messageId = message.id;
    const activeItem = await activateMarketplaceItem(guildId, item.id, message.id);
    await message.edit({
      embeds: [buildMarketplaceItemEmbed(activeItem)],
      components: buildMarketplaceItemComponents(activeItem),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (messageId) {
      const message = await channel.messages.fetch(messageId).catch(() => null);
      await message?.delete().catch(() => undefined);
    }
    await disableMarketplaceItem(guildId, item.id).catch((disableError: unknown) => {
      logger.error(
        { err: disableError, guildId, itemId: item.id },
        "Could not disable an unposted marketplace item.",
      );
    });
    throw error;
  }
  await interaction.editReply(`Added marketplace item **#${item.id}** in ${channel}.`);
}

async function assignMarketplaceRole(
  client: Client,
  guildId: string,
  purchase: AlphaMarketplacePurchase,
  logger: MarketplaceLogger,
  reportFailure = true,
) {
  if (!purchase.awardRoleId) return true;
  if (purchase.roleStatus === "assigned" || purchase.roleStatus === "not_required") {
    return true;
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    await assertRoleAssignable(guild, purchase.awardRoleId);
    const member = await guild.members.fetch(purchase.userId);
    await member.roles.add(
      purchase.awardRoleId,
      `AlphaCollective marketplace purchase #${purchase.id}`,
    );
    await setMarketplaceRoleStatus(guildId, purchase.id, "assigned");
    return true;
  } catch (error) {
    if (purchase.roleStatus !== "failed") {
      await setMarketplaceRoleStatus(guildId, purchase.id, "failed").catch((statusError: unknown) => {
        logger.error(
          { err: statusError, guildId, purchaseId: purchase.id },
          "Could not record a failed marketplace role assignment.",
        );
      });
    }
    if (reportFailure) {
      logger.warn(
        { err: error, guildId, purchaseId: purchase.id, userId: purchase.userId },
        "Marketplace purchase role assignment failed; automatic recovery will retry.",
      );
    }
    return false;
  }
}

async function assertRoleAssignable(guild: Guild, roleId: string) {
  const role = await guild.roles.fetch(roleId);
  if (!role) {
    throw new MarketplaceRequestError("The selected award role is unavailable or managed by an integration.");
  }
  const botMember = await guild.members.fetchMe();
  if (!canMarketplaceBotAssignRole({
    roleIsManaged: role.managed,
    hasManageRoles: botMember.permissions.has(PermissionFlagsBits.ManageRoles),
    botHighestRolePosition: botMember.roles.highest.position,
    targetRolePosition: role.position,
  })) {
    throw new MarketplaceRequestError(
      "The bot needs Manage Roles and a role position above the selected award role.",
    );
  }
}

async function assertItemPurchasable(
  guild: Guild,
  userId: string,
  item: Awaited<ReturnType<typeof getMarketplaceItem>>,
): Promise<NonNullable<typeof item>> {
  if (!item || item.status !== "active" || item.quantity === 0) {
    throw new MarketplaceRequestError("This marketplace item is unavailable or sold out.");
  }
  if (item.roleGateId) {
    const member = await guild.members.fetch(userId);
    if (!hasMarketplaceRoleGate(member.roles.cache.keys(), item.roleGateId)) {
      throw new MarketplaceRequestError("You do not have the role required to buy this item.");
    }
  }
  return item;
}

async function refreshMarketplaceMessages(
  client: Client,
  guildId: string,
  item: NonNullable<Awaited<ReturnType<typeof getMarketplaceItem>>>,
  logger: MarketplaceLogger,
) {
  try {
    const channel = await client.channels.fetch(item.channelId);
    if (channel?.isTextBased() && item.messageId) {
      const message = await channel.messages.fetch(item.messageId);
      await updateMarketplaceListingMessage(message, item);
    }
  } catch (error) {
    logger.warn(
      { err: error, guildId, itemId: item.id },
      "Purchase was saved, but the item listing could not be refreshed.",
    );
  }
}

export function hasMarketplaceStaffPermission(
  memberPermissions: PermissionsBitField | null,
) {
  return memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
}

export function canMarketplaceBotAssignRole(input: {
  roleIsManaged: boolean;
  hasManageRoles: boolean;
  botHighestRolePosition: number;
  targetRolePosition: number;
}) {
  return (
    !input.roleIsManaged &&
    input.hasManageRoles &&
    input.botHighestRolePosition > input.targetRolePosition
  );
}

function isMarketplaceStaff(
  interaction: Pick<ChatInputCommandInteraction, "memberPermissions">,
) {
  return hasMarketplaceStaffPermission(interaction.memberPermissions);
}

function parsePositiveId(value: string | undefined) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new MarketplaceRequestError("Marketplace item ID is invalid.");
  }
  return parsed;
}

export function parseMarketplaceDropdownValue(values: readonly string[]) {
  if (values.length !== 1 || !/^item:\d{1,10}$/.test(values[0] ?? "")) {
    throw new MarketplaceRequestError("Choose one valid marketplace item.");
  }
  const itemId = parsePositiveId(values[0]?.slice("item:".length));
  if (itemId > 2_147_483_647) {
    throw new MarketplaceRequestError("Marketplace item ID is invalid.");
  }
  return itemId;
}

function parseCheckoutId(value: string | undefined) {
  if (!value || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new MarketplaceRequestError("Marketplace checkout is invalid.");
  }
  return value;
}

function parseWalletNetwork(value: string | undefined): WalletNetwork {
  if (value === "evm" || value === "solana" || value === "btc") return value;
  throw new MarketplaceRequestError("Choose EVM, Solana, or BTC.");
}

function chainToNetwork(chain: string): WalletNetwork {
  const network = toWalletNetwork(chain);
  if (!network) throw new MarketplaceRequestError("The item's wallet network is invalid.");
  return network;
}

function safeErrorMessage(error: unknown) {
  if (
    (error instanceof MarketplaceError ||
      error instanceof MarketplaceRequestError ||
      error instanceof WalletError) &&
    error.message
  ) {
    return error.message;
  }
  return "The marketplace action failed. No partial Alpha$ changes were applied.";
}

function escapeMarkdown(value: string) {
  return value.replace(/[\\*_~`|>]/g, "\\$&");
}

class MarketplaceRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketplaceRequestError";
  }
}

