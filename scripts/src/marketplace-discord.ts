import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type ModalSubmitInteraction,
  type PermissionsBitField,
} from "discord.js";
import type { AlphaMarketplacePurchase } from "@workspace/db";
import {
  activateMarketplaceItem,
  cancelMarketplaceCheckout,
  confirmMarketplaceCheckout,
  createMarketplaceCheckout,
  createMarketplaceItem,
  disableMarketplaceItem,
  expireMarketplaceCheckouts,
  getMarketplaceItem,
  getMarketplaceCheckoutItem,
  getMarketplacePurchase,
  getMarketplacePurchaseWallet,
  getMarketplaceSettings,
  hashMarketplaceCaptcha,
  hasMarketplaceRoleGate,
  listMarketplacePurchaseHistory,
  listRecentMarketplacePurchases,
  matchesMarketplaceCaptcha,
  marketplaceCheckoutCost,
  saveMarketplaceSettings,
  setMarketplaceRoleStatus,
  toWalletNetwork,
  validateMarketplaceItemInput,
  MarketplaceError,
  type CreateMarketplaceItemInput,
} from "./marketplace-service";
import {
  buildBuyItemRow,
  buildConfirmPurchaseRows,
  buildMarketplaceConfirmationEmbed,
  buildMarketplaceHeaderEmbed,
  buildMarketplaceItemComponents,
  buildMarketplaceItemEmbed,
  buildMarketplacePurchaseModal,
  buildNetworkChoiceRows,
  buildPrivateMarketplaceWalletReply,
  marketplaceButtonPrefix,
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

export function startMarketplaceMaintenance(logger: MarketplaceLogger) {
  let stopped = false;
  let unavailableLogged = false;
  const cleanExpiredCheckouts = async () => {
    if (stopped) return;
    try {
      await expireMarketplaceCheckouts();
      unavailableLogged = false;
    } catch (error) {
      if (!unavailableLogged) {
        logger.warn(
          { err: error },
          "Marketplace checkout cleanup is waiting for the additive database schema.",
        );
        unavailableLogged = true;
      }
    }
  };
  void cleanExpiredCheckouts();
  const timer = setInterval(() => void cleanExpiredCheckouts(), 5 * 60 * 1000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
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
      await setupMarketplace(interaction, client, guildId);
      return;
    case "history":
      await showMarketplaceHistory(interaction, guildId);
      return;
    case "wallet":
      await showPurchaseWallet(interaction, guildId);
      return;
    case "retry_role":
      await retryMarketplaceRole(interaction, client, guildId, logger);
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
  if (action === "buy" || action === "network") {
    const itemId = parsePositiveId(id);
    const item = await getMarketplaceItem(guildId, itemId);
    await assertItemPurchasable(interaction.guild, interaction.user.id, item);
    if (action === "buy") {
      const requiredNetwork = item.chain ? chainToNetwork(item.chain) : null;
      if (requiredNetwork) {
        await interaction.showModal(
          buildMarketplacePurchaseModal(item.id, requiredNetwork, Boolean(item.captchaHash)),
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
      buildMarketplacePurchaseModal(item.id, network, Boolean(item.captchaHash)),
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
          : " Payment completed, but role assignment failed. Staff can retry it with `/marketplace retry_role`."
        : "";
      await interaction.editReply({
        content: result.alreadyCompleted
          ? `This purchase was already completed; Alpha$ was not charged again.${roleNote}`
          : `Purchase complete: **${result.purchase.totalPrice.toLocaleString()} Alpha$** charged.${roleNote}`,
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
    const cancelled = await cancelMarketplaceCheckout({
      guildId,
      checkoutId: parseCheckoutId(id),
      userId: interaction.user.id,
    });
    await interaction.update({
      content: cancelled ? "Checkout cancelled. No Alpha$ was charged." : "This checkout is no longer available.",
      embeds: [],
      components: [],
    });
  }
}

export async function handleMarketplaceModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
) {
  try {
    await processMarketplaceModal(interaction, guildId);
  } catch (error) {
    await interaction.reply({
      content: safeErrorMessage(error),
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function processMarketplaceModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
) {
  if (interaction.guildId !== guildId || !interaction.guild) {
    await interaction.reply({
      content: "Marketplace purchases are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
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
  if (item.captchaHash) {
    const captcha = interaction.fields.getTextInputValue("captcha").trim();
    if (!matchesMarketplaceCaptcha(captcha, item.captchaHash)) {
      throw new MarketplaceRequestError("The six-digit verification code is incorrect.");
    }
  }

  const checkout = await createMarketplaceCheckout({
    guildId,
    itemId: item.id,
    userId: interaction.user.id,
    quantity,
    wallet,
  });
  await interaction.reply({
    embeds: [buildMarketplaceConfirmationEmbed(item, quantity, totalCost)],
    components: buildConfirmPurchaseRows(checkout.id),
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function setupMarketplace(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
) {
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
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const prior = await getMarketplaceSettings(guildId);
  const recent = await listRecentMarketplacePurchases(guildId);
  let message;
  let createdNewMessage = false;
  if (prior?.channelId === selected.id && prior.headerMessageId) {
    const oldChannel = await client.channels.fetch(prior.channelId);
    if (oldChannel?.isTextBased()) {
      const oldMessage = await oldChannel.messages.fetch(prior.headerMessageId).catch(() => null);
      if (oldMessage) {
        message = await oldMessage.edit({
          embeds: [buildMarketplaceHeaderEmbed(recent)],
          allowedMentions: { parse: [] },
        });
      }
    }
  }
  if (!message) {
    message = await selected.send({
      embeds: [buildMarketplaceHeaderEmbed(recent)],
      allowedMentions: { parse: [] },
    });
    createdNewMessage = true;
  }
  try {
    await saveMarketplaceSettings(guildId, selected.id, message.id);
  } catch (error) {
    if (createdNewMessage) {
      await message.delete().catch(() => undefined);
    }
    throw error;
  }
  await interaction.editReply(`Marketplace is configured in ${selected}. New item listings will be posted there.`);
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
  const captcha = interaction.options.getString("captcha_code")?.trim() ?? "";
  if (captcha && !/^\d{6}$/.test(captcha)) {
    await interaction.editReply("CAPTCHA code must contain exactly six numeric digits.");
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
    captchaHash: captcha ? hashMarketplaceCaptcha(captcha) : null,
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
  const captchaNote = captcha
    ? " The six-digit buyer code is not shown publicly; share it privately with eligible buyers."
    : "";
  await interaction.editReply(`Added marketplace item **#${item.id}** in ${channel}.${captchaNote}`);
}

async function showMarketplaceHistory(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  const itemId = interaction.options.getInteger("item_id") ?? undefined;
  const purchases = await listMarketplacePurchaseHistory(guildId, itemId, 15);
  const description = purchases.length
    ? purchases
        .map(
          (purchase) =>
            `**#${purchase.id} · ${escapeMarkdown(purchase.itemName)}**\n<@${purchase.userId}> • ${purchase.totalPrice.toLocaleString()} Alpha$ • ${purchase.roleStatus.replaceAll("_", " ")}`,
        )
        .join("\n\n")
    : "No successful purchases were found.";
  await interaction.reply({
    embeds: [
      new EmbedBuilder()
        .setColor(0x111111)
        .setTitle("Marketplace Purchase History")
        .setDescription(description)
        .setFooter({ text: itemId ? `Item #${itemId}` : "Recent purchases" }),
    ],
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function showPurchaseWallet(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  const purchaseId = interaction.options.getInteger("purchase_id", true);
  const purchase = await getMarketplacePurchase(guildId, purchaseId);
  if (!purchase) {
    await interaction.reply({
      content: "Marketplace purchase was not found.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const wallet = await getMarketplacePurchaseWallet(guildId, purchaseId);
  await interaction.reply({
    ...buildPrivateMarketplaceWalletReply(
      purchaseId,
      purchase.userId,
      wallet.network,
      wallet.address,
    ),
  });
}

async function retryMarketplaceRole(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  logger: MarketplaceLogger,
) {
  const purchaseId = interaction.options.getInteger("purchase_id", true);
  const purchase = await getMarketplacePurchase(guildId, purchaseId);
  if (!purchase) {
    await interaction.reply({
      content: "Marketplace purchase was not found.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!purchase.awardRoleId) {
    await interaction.reply({
      content: "This purchase has no role to assign.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (purchase.roleStatus === "assigned") {
    await interaction.reply({
      content: "The purchase role is already assigned.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const assigned = await assignMarketplaceRole(client, guildId, purchase, logger);
  await interaction.reply({
    content: assigned
      ? `Role assignment recovered for purchase #${purchaseId}.`
      : `Role assignment still failed for purchase #${purchaseId}. The purchase and Alpha$ charge remain recorded.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

async function assignMarketplaceRole(
  client: Client,
  guildId: string,
  purchase: AlphaMarketplacePurchase,
  logger: MarketplaceLogger,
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
    await setMarketplaceRoleStatus(guildId, purchase.id, "failed").catch((statusError: unknown) => {
      logger.error(
        { err: statusError, guildId, purchaseId: purchase.id },
        "Could not record a failed marketplace role assignment.",
      );
    });
    logger.warn(
      { err: error, guildId, purchaseId: purchase.id, userId: purchase.userId },
      "Marketplace purchase role assignment failed; staff can retry it.",
    );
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
      await message.edit({
        embeds: [buildMarketplaceItemEmbed(item)],
        components: buildMarketplaceItemComponents(item),
        allowedMentions: { parse: [] },
      });
    }
  } catch (error) {
    logger.warn(
      { err: error, guildId, itemId: item.id },
      "Purchase was saved, but the item listing could not be refreshed.",
    );
  }
  try {
    const settings = await getMarketplaceSettings(guildId);
    if (!settings?.headerMessageId) return;
    const channel = await client.channels.fetch(settings.channelId);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(settings.headerMessageId);
    const recent = await listRecentMarketplacePurchases(guildId);
    await message.edit({
      embeds: [buildMarketplaceHeaderEmbed(recent)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn(
      { err: error, guildId },
      "Purchase was saved, but the marketplace buyer summary could not be refreshed.",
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

