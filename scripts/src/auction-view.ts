import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from "discord.js";
import type {
  AlphaAuction,
  AlphaAuctionBid,
  AlphaTreasuryTransaction,
} from "@workspace/db";
import { embedBorderColor } from "./embed-theme";
import { splitWinningBid } from "./auction-domain";
import { savedAuctionImageUrl } from "./auction-image";

export const auctionButtonPrefix = "alpha-auction";

export type AuctionBidDisplay = Pick<
  AlphaAuctionBid,
  "userId" | "amount" | "status"
> & { username?: string };

function escapeMarkdown(value: string): string {
  return value.replace(/[\\*_~`|]/g, "\\$&");
}

function auctionButtons(auction: AlphaAuction) {
  const active = auction.status === "active";
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${auctionButtonPrefix}:bid:${auction.id}`)
      .setLabel("Bid")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!active),
    new ButtonBuilder()
      .setCustomId(`${auctionButtonPrefix}:cancel:${auction.id}`)
      .setLabel("Cancel Bid")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!active),
    new ButtonBuilder()
      .setCustomId(`${auctionButtonPrefix}:mine:${auction.id}`)
      .setLabel("Show My Bid")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${auctionButtonPrefix}:entries:${auction.id}`)
      .setLabel("Entries")
      .setStyle(ButtonStyle.Secondary),
  );
}

export function buildAuctionMessage(
  auction: AlphaAuction,
  bids: AuctionBidDisplay[],
  totalEntries?: number,
) {
  const activeBids = bids.filter((bid) => bid.status === "active");
  const winningBids = bids.filter((bid) => bid.status === "won");
  const displayedBids =
    auction.status === "active" ? activeBids : winningBids;
  const sortedBids = [...displayedBids].sort(
    (a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId),
  );
  const topBids = sortedBids.slice(0, Math.min(10, auction.spots));
  const bidLines =
    topBids.length > 0
      ? topBids
          .map((bid, index) => {
            if (auction.status !== "active") {
              const split = splitWinningBid(bid.amount, auction.burnPercentage);
              return `${index + 1}. <@${bid.userId}> — **${bid.amount.toLocaleString()} Alpha$** · 🔥 ${split.burned.toLocaleString()} · 🏦 ${split.treasury.toLocaleString()}`;
            }
            return `${index + 1}. <@${bid.userId}> — **${bid.amount.toLocaleString()} Alpha$**`;
          })
          .join("\n")
      : "No bids yet.";
  const entryCount =
    totalEntries ??
    (auction.status === "active"
      ? activeBids.length
      : auction.status === "completed"
        ? bids.filter((bid) => bid.status === "won" || bid.status === "lost").length
        : bids.filter((bid) => bid.status === "cancelled").length);
  const statusLabel =
    auction.status === "active"
      ? "Active"
      : auction.status === "completed"
        ? "Completed"
        : "Cancelled";
  const displayTitle = Array.from(auction.title).slice(0, 256).join("");
  const embed = new EmbedBuilder()
    .setAuthor({ name: "🎟️ WHITELIST AUCTION" })
    .setTitle(displayTitle)
    .setColor(embedBorderColor)
    .setDescription(auction.description)
    .addFields(
      { name: "Project / X", value: escapeMarkdown(auction.projectX), inline: true },
      {
        name: "Ends",
        value: `<t:${Math.floor(auction.endsAt.getTime() / 1000)}:R> (<t:${Math.floor(auction.endsAt.getTime() / 1000)}:F>)`,
        inline: true,
      },
      { name: "Winners", value: `${auction.spots}`, inline: true },
      { name: "Spot Type", value: auction.spotType, inline: true },
      {
        name: "Minimum Bid",
        value: `${auction.minBid.toLocaleString()} Alpha$`,
        inline: true,
      },
      {
        name: "Entries",
        value: `${entryCount}`,
        inline: true,
      },
      {
        name: "Winning Bid Split",
        value: `**${auction.burnPercentage}% burned** · **${auction.treasuryPercentage}% to Treasury**\nBurn rounds down to a whole Alpha$; any remainder goes to Treasury.`,
        inline: true,
      },
      {
        name: auction.status === "active" ? `Top ${topBids.length} of ${entryCount} Entries` : "Final Winners",
        value: bidLines,
      },
      {
        name: "Minimum Increment",
        value: `${auction.minIncrement.toLocaleString()} Alpha$ above the current highest bid`,
      },
    )
    .setFooter({ text: `Auction #${auction.id} · ${statusLabel}` });

  if (auction.rules) {
    embed.addFields({ name: "Rules", value: auction.rules });
  }
  if (auction.status !== "active" && winningBids.length === 0) {
    embed.addFields({
      name: "Result",
      value:
        auction.status === "cancelled"
          ? "Auction cancelled. Held bids were returned."
          : "Auction ended with no winning bids.",
    });
  }
  const image = savedAuctionImageUrl(auction.imageUrl);
  if (image) embed.setImage(image);

  return {
    embeds: [embed],
    components: [auctionButtons(auction)],
    allowedMentions: { parse: [] as const },
  };
}

export function buildEntriesMessage(
  auction: AlphaAuction,
  bids: AuctionBidDisplay[],
  requestedPage = 0,
  ownerId?: string,
  staff = false,
) {
  const pageSize = 25;
  const sorted = [...bids]
    .filter((bid) => {
      if (auction.status === "active") return bid.status === "active";
      if (auction.status === "completed") {
        return bid.status === "won" || bid.status === "lost";
      }
      return bid.status === "cancelled";
    })
    .sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const page = Math.min(Math.max(requestedPage, 0), pageCount - 1);
  const start = page * pageSize;
  const pageLines = sorted
    .slice(start, start + pageSize)
    .map(
      (bid, index) =>
        `\`${start + index + 1}.\` <@${bid.userId}> — ${bid.amount.toLocaleString()} Alpha$${bid.status === "won" ? ` · ✅ ${escapeMarkdown(auction.spotType)} awarded` : bid.status === "lost" ? " · refunded" : bid.status === "cancelled" ? " · refunded/cancelled" : ""}`,
    );
  const embed = new EmbedBuilder()
    .setTitle(`Entries · Auction #${auction.id}`)
    .setColor(embedBorderColor)
    .setDescription(
      pageLines.length > 0
        ? pageLines.join("\n")
        : "There are no active bids yet.",
    )
    .setFooter({
      text: `Page ${page + 1}/${pageCount} · ${sorted.length} total entries`,
    });
  const components =
    ownerId && pageCount > 1
      ? [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(
                `${auctionButtonPrefix}:entries-page:${auction.id}:${ownerId}:${page - 1}`,
              )
              .setLabel("Prev")
              .setEmoji("◀")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === 0),
            new ButtonBuilder()
              .setCustomId(
                `${auctionButtonPrefix}:entries-page:${auction.id}:${ownerId}:${page + 1}`,
              )
              .setLabel("Next")
              .setEmoji("▶")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page >= pageCount - 1),
          ),
        ]
      : [];
  if (staff && auction.status === "completed") {
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:staff-results:${auction.id}`)
        .setLabel("Staff Results / Wallets").setStyle(ButtonStyle.Secondary),
    ));
  }
  return { embeds: [embed], components, allowedMentions: { parse: [] as const } };
}

export function buildAuctionWinnerPages(auction: AlphaAuction, bids: AuctionBidDisplay[]) {
  const topBids = [...bids].filter(bid => ["won", "lost"].includes(bid.status))
    .sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId)).slice(0, 10);
  const winners = [...bids].filter(bid => bid.status === "won")
    .sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
  const count = Math.max(1, Math.ceil(winners.length / 25));
  return Array.from({ length: count }, (_, page) => {
    const slice = winners.slice(page * 25, (page + 1) * 25);
    const embed = new EmbedBuilder().setColor(embedBorderColor)
      .setTitle("🏆 Auction Winners Announced!")
      .setDescription(`**${escapeMarkdown(auction.title)}**\n\n${slice.length
        ? slice.map((bid, index) => `${page * 25 + index + 1}. <@${bid.userId}> — **${bid.amount.toLocaleString()} Alpha$**`).join("\n")
        : "This auction ended with no winning bids."}`)
      .addFields(
        { name: "Spot Type", value: auction.spotType, inline: true },
        { name: "Settlement", value: `${auction.burnPercentage}% burned · ${auction.treasuryPercentage}% Treasury`, inline: true },
        { name: "Top Bids", value: topBids.map((bid, index) =>
          `${index + 1}. <@${bid.userId}> — ${bid.amount.toLocaleString()} Alpha$`).join("\n") || "No valid bids." },
        ...(slice.length ? [{ name: "Private Wallet Collection",
          value: "Winners: click **My Winning Bid**, then **Submit Wallet** privately. Authorized staff: use **Winner Wallet** for private fulfillment details." }] : []),
      )
      .setFooter({ text: `AlphaCollective · Auction #${auction.id} · Page ${page + 1}/${count}` });
    const image = savedAuctionImageUrl(auction.imageUrl);
    if (image) embed.setImage(image);
    // Mention entities render in the embed; only these winners may be pinged in content.
    const content = slice.length ? `Congratulations ${slice.map(bid => `<@${bid.userId}>`).join(" ")}!` : undefined;
    return { content, embeds: [embed], components: slice.length ? [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:winner-details:${auction.id}`)
          .setLabel("My Winning Bid").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:winner-wallets:${auction.id}`)
          .setLabel("View Winner Wallet").setStyle(ButtonStyle.Secondary),
      ),
    ] : [],
      allowedMentions: { parse: [] as const, users: slice.map(bid => bid.userId) } };
  });
}

export function buildAuctionListMessage(auctions: AlphaAuction[]) {
  const embed = new EmbedBuilder()
    .setTitle("Active Alpha$ Auctions")
    .setColor(embedBorderColor);

  if (auctions.length === 0) {
    embed.setDescription("There are no active auctions.");
  } else {
    embed.setDescription(
      auctions
        .slice(0, 15)
        .map(
          (auction) =>
            `**#${auction.id} · ${escapeMarkdown(auction.title.slice(0, 100))}** — ${auction.spots} ${escapeMarkdown(auction.spotType)} spot(s), ends <t:${Math.floor(auction.endsAt.getTime() / 1000)}:R>`,
        )
        .join("\n"),
    );
  }
  return embed;
}

export function buildAuctionResultsMessage(
  auction: AlphaAuction,
  bids: AuctionBidDisplay[],
  totalEntries?: number,
) {
  return buildAuctionMessage(auction, bids, totalEntries).embeds[0]!;
}

export function buildWinningBidDetails(auction: AlphaAuction, bid: AuctionBidDisplay) {
  const embed = new EmbedBuilder().setColor(embedBorderColor)
    .setTitle("Your Winning Bid")
    .setDescription(`**${escapeMarkdown(auction.title)}**\n<@${bid.userId}> — **${bid.amount.toLocaleString()} Alpha$**`)
    .addFields({ name: "Spot Type", value: auction.spotType },
      { name: "Settlement", value: `${auction.burnPercentage}% burned · ${auction.treasuryPercentage}% Treasury` })
    .setFooter({ text: `AlphaCollective · Auction #${auction.id}` });
  const image = savedAuctionImageUrl(auction.imageUrl);
  if (image) embed.setImage(image);
  return embed;
}

export function buildTreasuryMessage(
  balance: number,
  transactions: Array<
    Pick<
      AlphaTreasuryTransaction,
      "auctionId" | "userId" | "winningBid" | "burned" | "treasuryAmount" | "createdAt"
    > & { auctionTitle: string }
  >,
) {
  const embed = new EmbedBuilder()
    .setTitle("AlphaCollective Treasury")
    .setColor(embedBorderColor)
    .setDescription(`Current balance: **${balance.toLocaleString()} Alpha$**`);

  if (transactions.length > 0) {
    embed.addFields({
      name: "Recent Treasury transactions",
      value: transactions
        .slice(0, 4)
        .map(
          (transaction) =>
            `#${transaction.auctionId} · ${escapeMarkdown(transaction.auctionTitle.slice(0, 24))} — +${transaction.treasuryAmount.toLocaleString()} Alpha$ (bid ${transaction.winningBid.toLocaleString()}, burn ${transaction.burned.toLocaleString()}) · <t:${Math.floor(transaction.createdAt.getTime() / 1000)}:R>`,
        )
        .join("\n"),
    });
  } else {
    embed.addFields({
      name: "Recent history",
      value: "No winning bids have credited the Treasury yet.",
    });
  }

  return embed;
}
