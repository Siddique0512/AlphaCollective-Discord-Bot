import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  PermissionFlagsBits, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { AuctionError } from "./auction-service";
import { buildPrivateSubmitWalletButton, buildWalletNetworkMessage, buildWinnerWalletModal } from "./auction-bid-form";
import { getOwnWinningBid, getWinnerWallets, saveWinnerWallet } from "./auction-winner-wallets";
import { validateAuctionWallet } from "./auction-wallet";
import { auctionButtonPrefix, buildWinningBidDetails } from "./auction-view";
import { embedBorderColor } from "./embed-theme";
import { resolveSavedAuctionImage, sendWithOptionalAuctionImage } from "./auction-image";

const defaultDependencies = {
  own: getOwnWinningBid, wallets: getWinnerWallets, save: saveWinnerWallet,
  image: resolveSavedAuctionImage,
};

export function formatPrivateWinnerWalletLine(
  userId: string,
  network: string,
  address: string,
): string {
  return `<@${userId}> • ${network.toUpperCase()} \`${address}\``;
}

export async function handleWinnerWalletButton(interaction: ButtonInteraction, guildId: string,
  deps = defaultDependencies): Promise<boolean> {
  const match = /^alpha-auction:(winner-details|winner-wallet|winner-wallets|winner-network:(evm|solana|btc)):(\d+)$/.exec(interaction.customId);
  const pageMatch = /^alpha-auction:winner-wallets-page:(\d+):(\d+):(\d+)$/.exec(interaction.customId);
  if (!match && !pageMatch) return false;
  if (interaction.guildId !== guildId) throw new AuctionError("Auctions are only available in the configured server.");
  const id = Number(match?.[3] ?? pageMatch![1]);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new AuctionError("Auction ID is invalid.");
  const action = match?.[1] ?? "winner-wallets";
  if (action === "winner-wallets") {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      throw new AuctionError("Only authorized staff with Manage Server permission can view winner wallets.");
    }
    if (pageMatch && pageMatch[2] !== interaction.user.id) {
      throw new AuctionError("Only the staff member who opened this view can change its pages.");
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { auction, winners } = await deps.wallets(guildId, id, true);
    const pages = Math.max(1, Math.ceil(winners.length / 10));
    const requested = Number(pageMatch?.[3] ?? 0);
    const page = Number.isSafeInteger(requested) ? Math.min(requested, pages - 1) : 0;
    const embed = new EmbedBuilder().setColor(embedBorderColor).setTitle(`Winner Wallet • Auction #${id}`)
      .setDescription(winners.slice(page * 10, (page + 1) * 10).map(winner =>
        `<@${winner.userId}>\n${winner.wallet
          ? `${winner.wallet.network.toUpperCase()} • \`${winner.wallet.address}\``
          : winner.unavailable ? "Wallet unavailable; staff must check the original encryption key." : "No wallet has been submitted yet."}`,
      ).join("\n\n") || "No winning bids.")
      .setFooter({ text: `Private fulfillment details · Page ${page + 1}/${pages}` });
    // No addresses in public messages, attachments, mentions, or logs.
    const components = pages > 1 ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...([-1, 1] as const).map(direction => new ButtonBuilder()
        .setCustomId(`${auctionButtonPrefix}:winner-wallets-page:${auction.id}:${interaction.user.id}:${page + direction}`)
        .setLabel(direction < 0 ? "Prev" : "Next").setStyle(ButtonStyle.Secondary)
        .setDisabled(direction < 0 ? page === 0 : page === pages - 1)),
    )] : [];
    await interaction.editReply({ embeds: [embed], components, allowedMentions: { parse: [] } });
    return true;
  }
  if (action.startsWith("winner-network:")) {
    const { bid } = await deps.own(guildId, id, interaction.user.id);
    if (bid.walletCiphertext) throw new AuctionError("Your wallet has already been submitted.");
    await interaction.showModal(buildWinnerWalletModal(id, match![2] as "evm" | "solana" | "btc"));
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { auction, bid } = await deps.own(guildId, id, interaction.user.id);
  if (action === "winner-wallet") {
    if (bid.walletCiphertext) throw new AuctionError("Your wallet has already been submitted.");
    await interaction.editReply(buildWalletNetworkMessage(id));
  } else {
    await sendWithOptionalAuctionImage({
      embeds: [buildWinningBidDetails({ ...auction,
        imageUrl: await deps.image(auction.imageUrl).catch(() => undefined) ?? null }, bid)],
      content: bid.walletCiphertext ? "Your wallet has already been submitted privately."
        : "Submit your receiving wallet privately using the button below.",
      components: bid.walletCiphertext ? [] : [buildPrivateSubmitWalletButton(id)],
      allowedMentions: { parse: [] },
    }, value => interaction.editReply(value));
  }
  return true;
}

export async function handleWinnerWalletModal(interaction: ModalSubmitInteraction, guildId: string,
  deps = defaultDependencies): Promise<boolean> {
  const match = /^alpha-auction:winner-submit:(evm|solana|btc):(\d+)$/.exec(interaction.customId);
  if (!match) return false;
  if (interaction.guildId !== guildId) throw new AuctionError("Auctions are only available in the configured server.");
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // Save repeats authorization transactionally, including for forged/stale forms.
  const wallet = validateAuctionWallet(match[1]!, interaction.fields.getTextInputValue("wallet"));
  await deps.save(guildId, Number(match[2]), interaction.user.id, wallet);
  await interaction.editReply({ content: `Your ${wallet.network.toUpperCase()} wallet was saved securely for auction #${Number(match[2])}. Only authorized fulfillment staff can view it.`,
    components: [], allowedMentions: { parse: [] } });
  return true;
}
