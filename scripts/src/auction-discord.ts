import {
  AttachmentBuilder,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import type { Logger } from "pino";
import { auctionCommand } from "./auction-command";
import {
  AuctionError,
  AuctionWalletStorageError,
  cancelAuction,
  cancelAuctionBid,
  createAuction,
  editAuction,
  getAuction,
  getAuctionBids,
  getOpenAuctionsDue,
  getNextOpenAuctionDeadline,
  getTreasuryBalance,
  getTreasuryHistory,
  placeAuctionBid,
  saveAuctionMessage,
  settleAuction,
} from "./auction-service";
import { parseAuctionEndTime } from "./auction-domain";
import { buildBidModal, buildPrivateSubmitWalletButton } from "./auction-bid-form";
import { startDeadlineMaintenance } from "./deadline-maintenance";
import {
  formatPrivateWinnerWalletLine,
  handleWinnerWalletButton,
  handleWinnerWalletModal,
} from "./auction-winner-wallet-discord";
import { getWinnerWallets } from "./auction-winner-wallets";
import { WalletError } from "./auction-wallet";
import { dispatchAuctionAnnouncements, PostgresAuctionOutbox } from "./auction-announcements";
import { resolveSavedAuctionImage, sendWithOptionalAuctionImage } from "./auction-image";
import {
  auctionButtonPrefix,
  buildAuctionMessage,
  buildAuctionResultsMessage,
  buildWinningBidDetails,
  buildEntriesMessage,
  buildTreasuryMessage,
  type AuctionBidDisplay,
} from "./auction-view";

const maximumAuctionId = 2_147_483_647;

export async function registerAuctionCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === "auction" && command.type === 1,
  );
  const body = auctionCommand().toJSON();

  if (existing) {
    await rest.patch(Routes.applicationGuildCommand(clientId, guildId, existing.id), {
      body,
    });
  } else {
    await rest.post(route, { body });
  }
}

async function decorateBids(
  client: Client,
  guildId: string,
  bids: Awaited<ReturnType<typeof getAuctionBids>>,
): Promise<AuctionBidDisplay[]> {
  const guild = await client.guilds.fetch(guildId);
  return bids.map((bid) => {
    const member = guild.members.cache.get(bid.userId);
    const user = member?.user ?? client.users.cache.get(bid.userId);
    return {
      userId: bid.userId,
      amount: bid.amount,
      status: bid.status,
      username: member?.displayName ?? user?.username ?? "Former member",
    };
  });
}

async function auctionPayload(
  client: Client,
  guildId: string,
  auctionId: number,
) {
  const auction = await getAuction(guildId, auctionId);
  if (!auction) throw new AuctionError("Auction was not found.");
  const bids = await getAuctionBids(auctionId);
  const relevantBids =
    auction.status === "active"
      ? bids
          .filter((bid) => bid.status === "active")
          .slice(0, 10)
      : bids.filter((bid) => bid.status === "won").slice(0, auction.spots);
  const totalEntries =
    auction.status === "active"
      ? bids.filter((bid) => bid.status === "active").length
      : auction.status === "completed"
        ? bids.filter((bid) => bid.status === "won" || bid.status === "lost").length
        : bids.filter((bid) => bid.status === "cancelled").length;
  return {
    auction,
    payload: buildAuctionMessage(
      auction,
      await decorateBids(client, guildId, relevantBids),
      totalEntries,
    ),
  };
}

async function updateAuctionMessage(
  client: Client,
  guildId: string,
  auctionId: number,
) {
  const { auction, payload } = await auctionPayload(client, guildId, auctionId);
  if (!auction.messageId) return;

  const channel = await client.channels.fetch(auction.channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) return;
  const message = await channel.messages.fetch(auction.messageId).catch(() => undefined);
  if (message) await sendWithOptionalAuctionImage(payload, value => message.edit(value));
}

function validateImageUrl(value: string | null): string | null {
  if (!value) return null;
  const input = value.trim();
  if (input.toLowerCase() === "none") return null;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== "https:") throw new Error();
    return parsed.toString();
  } catch {
    throw new AuctionError("Image must be a valid HTTPS URL.");
  }
}

async function sendError(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction
    | ModalSubmitInteraction,
  error: unknown,
  logger: Logger,
  diagnostic: { stage?: string; network?: string } = {},
) {
  if (!(error instanceof AuctionError) || error instanceof AuctionWalletStorageError) {
    logger.error(
      { err: error, userId: interaction.user.id, ...diagnostic },
      "Could not process an auction interaction.",
    );
  }
  const content =
    error instanceof AuctionError
      ? error.message
      : diagnostic.stage === "bid-network-modal"
        ? "The bidding form could not be opened. No bid was placed. Please try opening Bid again."
        : diagnostic.stage?.startsWith("winner-wallet")
          ? "The wallet action could not be confirmed. Open Submit Wallet to check your submission status, or ask authorized staff for help."
        : "The auction action could not be confirmed. Check Show My Bid and your balance before retrying.";
  const reply = { content, flags: MessageFlags.Ephemeral as const };
  if (interaction.deferred) {
    await interaction.editReply({ content }).catch(() => undefined);
  } else if (interaction.replied) {
    await interaction.followUp(reply).catch(() => undefined);
  } else {
    await interaction.reply(reply).catch(() => undefined);
  }
}

function auctionIdFromInteraction(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction
    | ModalSubmitInteraction,
  optionName = "auction_id",
): number {
  const value = interaction.isChatInputCommand()
    ? interaction.options.getInteger(optionName, true)
    : Number(interaction.customId.split(":").at(-1));
  if (!Number.isInteger(value) || value < 1 || value > maximumAuctionId) {
    throw new AuctionError("Auction ID is invalid.");
  }
  return value;
}

function canManageAuctions(interaction: Pick<ChatInputCommandInteraction, "memberPermissions">) {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
}

async function requireServer(interaction: ChatInputCommandInteraction, guildId: string) {
  if (interaction.guildId !== guildId) {
    throw new AuctionError("Auctions are only available in the configured server.");
  }
  if (!canManageAuctions(interaction)) {
    throw new AuctionError("You need the Manage Server permission to manage auctions.");
  }
}

async function createAuctionFromCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
) {
  const channelId = interaction.channelId;
  if (!channelId) throw new AuctionError("Create auctions from a server channel.");
  const burnPercentage =
    interaction.options.getInteger("burn_percentage") ?? 40;
  const auction = await createAuction({
    guildId,
    creatorId: interaction.user.id,
    title: interaction.options.getString("title", true).trim(),
    projectX: interaction.options.getString("project_x", true).trim(),
    description: interaction.options.getString("description", true).trim(),
    spots: interaction.options.getInteger("spots", true),
    spotType: interaction.options.getString("spot_type", true).trim(),
    endsAt: parseAuctionEndTime(
      interaction.options.getString("end_time", true),
    ),
    minBid: interaction.options.getInteger("minimum_bid", true),
    minIncrement: interaction.options.getInteger("minimum_increment", true),
    burnPercentage,
    imageUrl: validateImageUrl(interaction.options.getString("image")),
    rules: interaction.options.getString("rules")?.trim() || null,
    channelId,
  });

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isSendable()) {
      throw new AuctionError("I can't post the auction in this channel.");
    }
    const payload = buildAuctionMessage(auction, []);
    const message = await sendWithOptionalAuctionImage(payload, async value => await channel.send(value));
    await saveAuctionMessage(guildId, auction.id, message.id);
    await interaction.editReply(
      `Auction **#${auction.id}** is live: ${message.url}\nBurn: ${auction.burnPercentage}% · Treasury: ${auction.treasuryPercentage}%.`,
    );
  } catch (error) {
    await cancelAuction(guildId, auction.id).catch(() => undefined);
    throw error;
  }
}

async function editAuctionFromCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
) {
  const auctionId = auctionIdFromInteraction(interaction);
  const changes: Parameters<typeof editAuction>[2] = {};
  const title = interaction.options.getString("title");
  const projectX = interaction.options.getString("project_x");
  const description = interaction.options.getString("description");
  const spots = interaction.options.getInteger("spots");
  const spotType = interaction.options.getString("spot_type");
  const endTime = interaction.options.getString("end_time");
  const minBid = interaction.options.getInteger("minimum_bid");
  const minIncrement = interaction.options.getInteger("minimum_increment");
  const burnPercentage = interaction.options.getInteger("burn_percentage");
  const image = interaction.options.getString("image");
  const rules = interaction.options.getString("rules");

  if (title !== null) changes.title = title.trim();
  if (projectX !== null) changes.projectX = projectX.trim();
  if (description !== null) changes.description = description.trim();
  if (spots !== null) changes.spots = spots;
  if (spotType !== null) changes.spotType = spotType.trim();
  if (endTime !== null) changes.endsAt = parseAuctionEndTime(endTime);
  if (minBid !== null) changes.minBid = minBid;
  if (minIncrement !== null) changes.minIncrement = minIncrement;
  if (burnPercentage !== null) changes.burnPercentage = burnPercentage;
  if (image !== null) changes.imageUrl = validateImageUrl(image);
  if (rules !== null) changes.rules = rules.trim().toLowerCase() === "none" ? null : rules.trim();

  const auction = await editAuction(guildId, auctionId, changes);
  await updateAuctionMessage(client, guildId, auction.id);
  await interaction.editReply(`Updated auction **#${auction.id}**.`);
}

async function handleAuctionSubcommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
) {
  await requireServer(interaction, guildId);
  const subcommand = interaction.options.getSubcommand();
  if (!["create", "edit", "end", "cancel", "treasury"].includes(subcommand)) {
    throw new AuctionError("This auction command has been removed. Winners are announced automatically.");
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (subcommand === "create") {
    await createAuctionFromCommand(interaction, client, guildId);
    return;
  }
  if (subcommand === "edit") {
    await editAuctionFromCommand(interaction, client, guildId);
    return;
  }
  if (subcommand === "treasury") {
    const [balance, history] = await Promise.all([
      getTreasuryBalance(guildId),
      getTreasuryHistory(guildId),
    ]);
    await interaction.editReply({
      embeds: [buildTreasuryMessage(balance, history)],
    });
    return;
  }

  const auctionId = auctionIdFromInteraction(interaction);
  if (subcommand === "end") {
    const result = await settleAuction(guildId, auctionId, true);
    if (!result.settled) {
      await interaction.editReply(`Auction **#${auctionId}** is already ${result.auction.status}.`);
      return;
    }
    await updateAuctionMessage(client, guildId, auctionId);
    await interaction.editReply(
      `Auction **#${auctionId}** ended. ${result.winners.length} winner(s) were settled at ${result.auction.burnPercentage}% burn and ${result.auction.treasuryPercentage}% Treasury.`,
    );
    return;
  }
  if (subcommand === "cancel") {
    const result = await cancelAuction(guildId, auctionId);
    await updateAuctionMessage(client, guildId, auctionId);
    await interaction.editReply(
      `Auction **#${auctionId}** was cancelled. ${result.refundedBids} held bid(s) were refunded.`,
    );
    return;
  }
}

/** Retained for staff via Entries, not registered as a slash command. */
async function showStaffResults(
  interaction: ButtonInteraction, client: Client, guildId: string, auctionId: number,
) {
    if (interaction.guildId !== guildId || !canManageAuctions(interaction)) {
      throw new AuctionError("You need Manage Server permission to view private winner wallets.");
    }
    const auction = await getAuction(guildId, auctionId);
    if (!auction) throw new AuctionError("Auction was not found.");
    const allBids = await getAuctionBids(auctionId);
    let walletResults: Awaited<ReturnType<typeof getWinnerWallets>> | undefined;
    let walletStorageUnavailable = false;
    if (auction.status === "completed") {
      try {
        walletResults = await getWinnerWallets(guildId, auctionId, true);
      } catch (error) {
        if (error instanceof AuctionWalletStorageError) walletStorageUnavailable = true;
        else throw error;
      }
    }
    const bids =
      auction.status === "active"
        ? allBids.filter((bid) => bid.status === "active").slice(0, 10)
        : allBids.filter((bid) => bid.status === "won").slice(0, auction.spots);
    const totalEntries =
      auction.status === "active"
        ? allBids.filter((bid) => bid.status === "active").length
        : auction.status === "completed"
          ? allBids.filter((bid) => bid.status === "won" || bid.status === "lost").length
          : allBids.filter((bid) => bid.status === "cancelled").length;
    await sendWithOptionalAuctionImage({
      embeds: [
        buildAuctionResultsMessage(
          { ...auction, imageUrl: await resolveSavedAuctionImage(auction.imageUrl) ?? null },
          await decorateBids(client, guildId, bids),
          totalEntries,
        ),
      ],
      files: auction.status === "completed" ? [new AttachmentBuilder(Buffer.from(
        ["Wallets are private: share only with authorized prize fulfillment staff.",
          ...(walletStorageUnavailable
            ? ["Wallet details are unavailable until the approved wallet schema update is installed."]
            : []),
          ...allBids.filter(bid => bid.status === "won").map(bid => {
            const winner = walletResults?.winners.find(entry => entry.userId === bid.userId);
            if (winner?.unavailable) return `${bid.userId}: Wallet unavailable; owner must verify the original encryption key.`;
            if (!winner?.wallet) return `${bid.userId}: No wallet has been submitted yet.`;
            return formatPrivateWinnerWalletLine(
              bid.userId,
              winner.wallet.network,
              winner.wallet.address,
            );
          })].join("\n")), { name: `auction-${auctionId}-winner-wallets.txt` })] : [],
      allowedMentions: { parse: [] },
    }, value => interaction.editReply(value));
}

export async function handleAuctionCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  logger: Logger,
) {
  try {
    await handleAuctionSubcommand(interaction, client, guildId);
  } catch (error) {
    await sendError(interaction, error, logger);
  }
}

async function updateIfExpired(
  client: Client,
  guildId: string,
  auctionId: number,
) {
  const auction = await getAuction(guildId, auctionId);
  if (
    auction?.status === "active" &&
    auction.endsAt.getTime() <= Date.now()
  ) {
    await settleAuction(guildId, auctionId);
    await updateAuctionMessage(client, guildId, auctionId);
    return true;
  }
  return false;
}

export async function handleAuctionButton(
  interaction: ButtonInteraction,
  client: Client,
  guildId: string,
  logger: Logger,
) {
  try {
    if (await handleWinnerWalletButton(interaction, guildId)) return;
  } catch (error) {
    await sendError(interaction, error, logger, { stage: "winner-wallet-button" });
    return;
  }
  const walletMatch = new RegExp(`^${auctionButtonPrefix}:bid-wallet:(evm|solana|btc):(\\d+)$`)
    .exec(interaction.customId);
  if (walletMatch) {
    try {
      if (interaction.guildId !== guildId) throw new AuctionError("Auctions are only available in the configured server.");
      const auctionId = auctionIdFromInteraction(interaction);
      // Old network buttons remain usable, but now open an amount-only form.
      await interaction.showModal(buildBidModal(auctionId));
    } catch (error) {
      await sendError(interaction, error, logger, { stage: "bid-network-modal", network: walletMatch[1] });
    }
    return;
  }
  const pageMatch = new RegExp(
    `^${auctionButtonPrefix}:entries-page:(\\d+):(\\d+):(\\d+)$`,
  ).exec(interaction.customId);
  if (pageMatch) {
    const auctionId = Number(pageMatch[1]);
    const ownerId = pageMatch[2];
    const page = Number(pageMatch[3]);
    if (interaction.guildId !== guildId) {
      await interaction.reply({
        content: "Auctions are only available in the configured server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (ownerId !== interaction.user.id) {
      await interaction.reply({
        content: "Only the person who opened these entries can change pages.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    try {
      await interaction.deferUpdate();
      const auction = await getAuction(guildId, auctionId);
      if (!auction) throw new AuctionError("Auction was not found.");
      const bids = await getAuctionBids(auctionId);
      await interaction.editReply(
        buildEntriesMessage(
          auction,
          await decorateBids(client, guildId, bids),
          page,
          ownerId,
          canManageAuctions(interaction),
        ),
      );
    } catch (error) {
      await sendError(interaction, error, logger);
    }
    return;
  }

  const match = new RegExp(
    `^${auctionButtonPrefix}:(bid|cancel|mine|entries|staff-results):(\\d+)$`,
  ).exec(interaction.customId);
  if (!match) return;
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Auctions are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const action = match[1];
  const auctionId = Number(match[2]);
  try {
    if (action === "bid") {
      await interaction.showModal(buildBidModal(auctionIdFromInteraction(interaction)));
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (action === "staff-results") {
      await showStaffResults(interaction, client, guildId, auctionId);
      return;
    }
    if (await updateIfExpired(client, guildId, auctionId)) {
      await interaction.editReply("This auction has ended and has been settled.");
      return;
    }
    const auction = await getAuction(guildId, auctionId);
    if (!auction) throw new AuctionError("Auction was not found.");
    if (action === "cancel") {
      const bid = await cancelAuctionBid(guildId, auctionId, interaction.user.id);
      await updateAuctionMessage(client, guildId, auctionId);
      await interaction.editReply(
        `Your ${bid.amount.toLocaleString()} Alpha$ bid was cancelled and returned to your balance.`,
      );
      return;
    }
    if (action === "mine") {
      const bids = await getAuctionBids(auctionId);
      const bid = bids.find((entry) => entry.userId === interaction.user.id);
      if (!bid) {
        await interaction.editReply("You have not placed a bid in this auction.");
      } else {
        const disposition =
          bid.status === "active"
            ? "reserved while the auction is active"
            : bid.status === "won"
              ? "won; settled according to the auction's burn/Treasury split"
              : bid.status === "lost"
                ? "refunded after the auction ended"
                : "cancelled and refunded";
        await sendWithOptionalAuctionImage({
          content: `Your latest bid was **${bid.amount.toLocaleString()} Alpha$** (${disposition}).`,
          embeds: bid.status === "won" ? [buildWinningBidDetails({
            ...auction, imageUrl: await resolveSavedAuctionImage(auction.imageUrl) ?? null,
          }, bid)] : [],
          components: bid.status === "won" && !bid.walletCiphertext
            ? [buildPrivateSubmitWalletButton(auctionId)] : [],
          allowedMentions: { parse: [] },
        }, value => interaction.editReply(value));
      }
      return;
    }
    if (action === "entries") {
      const bids = await getAuctionBids(auctionId);
      await interaction.editReply({
        ...buildEntriesMessage(
          auction,
          await decorateBids(client, guildId, bids),
          0,
          interaction.user.id,
          canManageAuctions(interaction),
        ),
      });
    }
  } catch (error) {
    await sendError(interaction, error, logger);
  }
}

export async function handleAuctionModal(
  interaction: ModalSubmitInteraction,
  client: Client,
  guildId: string,
  logger: Logger,
  dependencies: {
    expired(auctionId: number): Promise<boolean>;
    place: typeof placeAuctionBid;
    refresh(auctionId: number): Promise<void>;
  } = {
    expired: auctionId => updateIfExpired(client, guildId, auctionId),
    place: placeAuctionBid,
    refresh: auctionId => updateAuctionMessage(client, guildId, auctionId),
  },
) {
  try {
    if (await handleWinnerWalletModal(interaction, guildId)) return;
  } catch (error) {
    await sendError(interaction, error instanceof WalletError ? new AuctionError(error.message) : error,
      logger, { stage: "winner-wallet-submit" });
    return;
  }
  const match = new RegExp(
    `^${auctionButtonPrefix}:submit:(?:(evm|solana|btc):)?(\\d+)$`,
  ).exec(interaction.customId);
  if (!match) return;
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Auctions are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let committedBid: { amount: number; auctionId: number } | undefined;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const auctionId = auctionIdFromInteraction(interaction);
    const amountText = interaction.fields.getTextInputValue("amount").trim();
    const amount = Number(amountText);
    if (
      !/^\d+$/.test(amountText) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 || amount > 2_147_483_647
    ) {
      throw new AuctionError("Enter a positive whole-number Alpha$ bid.");
    }
    if (await dependencies.expired(auctionId)) {
      await interaction.editReply("This auction has ended and has been settled.");
      return;
    }
    if (interaction.user.bot) {
      throw new AuctionError("Bot accounts cannot bid in Alpha$ auctions.");
    }
    const bid = await dependencies.place(
      guildId,
      auctionId,
      interaction.user.id,
      amount,
    );
    committedBid = { amount: bid.amount, auctionId };
    let refreshFailed = false;
    try {
      await dependencies.refresh(auctionId);
    } catch (error) {
      refreshFailed = true;
      logger.warn({ err: error, auctionId }, "Bid committed; public auction message refresh failed.");
    }
    await interaction.editReply({
      content: `Your **${bid.amount.toLocaleString()} Alpha$** bid was saved for auction #${auctionId}; your bid is reserved. Winners submit their wallets privately after settlement. Use **Cancel Bid** to withdraw it before the auction ends.${refreshFailed ? " The public auction message could not refresh; your saved bid remains valid." : ""}`,
    });
  } catch (error) {
    if (committedBid) {
      // A failed Discord response cannot undo a committed database transaction.
      // Never tell the bidder "no balance changes" after successfully reserving.
      logger.warn({ err: error, auctionId: committedBid.auctionId },
        "Bid committed; private confirmation could not be delivered.");
      await interaction.editReply({
        content: `Your **${committedBid.amount.toLocaleString()} Alpha$** bid was saved for auction #${committedBid.auctionId}. Check **Show My Bid** before retrying.`,
      }).catch(() => undefined);
      return;
    }
    await sendError(interaction, error instanceof WalletError ? new AuctionError(error.message) : error,
      logger, { stage: "bid-submit", network: match[1] });
  }
}

export function startAuctionMaintenance(
  client: Client,
  guildId: string,
  logger: Logger,
) {
  return startDeadlineMaintenance({
    async runDue() {
      let retryNeeded = false;
      const dueAuctions = await getOpenAuctionsDue(guildId);
      for (const due of dueAuctions) {
        try {
          const result = await settleAuction(guildId, due.auctionId);
          if (result.settled) {
            try {
              await updateAuctionMessage(client, guildId, due.auctionId);
            } catch (error) {
              logger.warn(
                { err: error, guildId, auctionId: due.auctionId },
                "Auction settled but its public message could not be refreshed.",
              );
            }
            logger.info(
              {
                guildId,
                auctionId: due.auctionId,
                winnerCount: result.winners.length,
              },
              "Automatically settled an expired Alpha$ auction.",
            );
          }
        } catch (error) {
          retryNeeded = true;
          logger.error(
            { err: error, guildId, auctionId: due.auctionId },
            "Could not automatically settle an expired Alpha$ auction.",
          );
        }
      }
      const announcementRetry = await dispatchAuctionAnnouncements(guildId, {
        outbox: new PostgresAuctionOutbox(),
        auction: id => getAuction(guildId, id),
        bids: getAuctionBids,
        async destination(row) {
          const channel = await client.channels.fetch(row.channelId);
          if (!channel?.isSendable() || !("guildId" in channel) || channel.guildId !== guildId) {
            throw new AuctionError("Winner channel is unavailable.");
          }
          const me = channel.guild.members.me ?? await channel.guild.members.fetchMe();
          if (!channel.permissionsFor(me)?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
          ])) {
            throw new AuctionError("Missing winner channel permissions.");
          }
          return channel;
        },
        report(auctionId, uncertain) {
          logger.warn(
            { auctionId, uncertain },
            uncertain
              ? "Winner announcement needs manual delivery review; automatic retry blocked."
              : "Winner announcement pending: check channel access and configuration.",
          );
        },
      });
      return retryNeeded || announcementRetry ? 60_000 : undefined;
    },
    nextDeadline: () => getNextOpenAuctionDeadline(guildId),
    onError(error) {
      logger.error(
        { err: error, guildId },
        "Auction expiry maintenance failed; retry scheduled.",
      );
    },
    retryAfterMs: 60_000,
    pollEveryMs: auctionMaintenanceIntervalMs,
  });
}

export const auctionMaintenanceIntervalMs = 30 * 60 * 1000;
