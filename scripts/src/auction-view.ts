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
              return `${index + 1}. **${escapeMarkdown(bid.username ?? "Member")}** — 🪙 **${bid.amount.toLocaleString()} Alpha$** · 🔥 ${split.burned.toLocaleString()} burned · 🏦 ${split.treasury.toLocaleString()} Treasury · ✅ **${escapeMarkdown(auction.spotType)} awarded**`;
            }
            return `${index + 1}. **${escapeMarkdown(bid.username ?? "Member")}** — 🪙 **${bid.amount.toLocaleString()} Alpha$**`;
          })
          .join("\n")
      : "No bids yet.";
  const entryCount =
    auction.status === "active"
      ? activeBids.length
      : auction.status === "completed"
        ? bids.filter((bid) => bid.status === "won" || bid.status === "lost").length
        : 0;
  const filled = Math.min(10, Math.floor((entryCount / auction.spots) * 10));
  const participation =
    "🟨".repeat(filled) + "⬛".repeat(Math.max(0, 10 - filled));
  const statusLabel =
    auction.status === "active"
      ? "Active"
      : auction.status === "completed"
        ? "Completed"
        : "Cancelled";
  const displayTitle = Array.from(`🎟️ ${auction.title}`).slice(0, 256).join("");
  const embed = new EmbedBuilder()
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
      {
        name: "Spots",
        value: `${auction.spots} × ${auction.spotType}`,
        inline: true,
      },
      {
        name: "Minimum Bid",
        value: `${auction.minBid.toLocaleString()} Alpha$`,
        inline: true,
      },
      {
        name: "Entries",
        value: `${entryCount} · ${participation}`,
        inline: true,
      },
      {
        name: "Winning Bid Split",
        value: `**${auction.burnPercentage}% burned** · **${auction.treasuryPercentage}% to Treasury**`,
        inline: true,
      },
      {
        name: auction.status === "active" ? "Current Highest Bidders" : "Final Winners",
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
  if (auction.imageUrl) embed.setImage(auction.imageUrl);

  return {
    embeds: [embed],
    components: [auctionButtons(auction)],
    allowedMentions: { parse: [] as const },
  };
}

export function buildEntriesMessage(
  auction: AlphaAuction,
  bids: AuctionBidDisplay[],
) {
  const sorted = [...bids]
    .filter((bid) =>
      auction.status === "active"
        ? bid.status === "active"
        : bid.status === "won" || bid.status === "lost",
    )
    .sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
  const lines = sorted
    .slice(0, 25)
    .map(
      (bid, index) =>
        `\`${index + 1}.\` **${escapeMarkdown(bid.username ?? "Member")}** — 🪙 ${bid.amount.toLocaleString()} Alpha$${bid.status === "won" ? ` · ✅ ${escapeMarkdown(auction.spotType)} awarded` : bid.status === "lost" ? " · refunded" : ""}`,
    );
  const omitted = sorted.length - lines.length;
  return new EmbedBuilder()
    .setTitle(`Entries · Auction #${auction.id}`)
    .setColor(embedBorderColor)
    .setDescription(
      lines.length > 0
        ? `${lines.join("\n")}${omitted > 0 ? `\n…and ${omitted} more entries.` : ""}`
        : "There are no active bids yet.",
    )
    .setFooter({ text: `${sorted.length} total entries` });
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
        .map(
          (auction) =>
            `**#${auction.id} · ${escapeMarkdown(auction.title)}** — ${auction.spots} ${escapeMarkdown(auction.spotType)} spot(s), ends <t:${Math.floor(auction.endsAt.getTime() / 1000)}:R>`,
        )
        .join("\n"),
    );
  }
  return embed;
}

export function buildAuctionResultsMessage(
  auction: AlphaAuction,
  bids: AuctionBidDisplay[],
) {
  return buildAuctionMessage(auction, bids).embeds[0]!;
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
      name: "Recent winning-bid credits",
      value: transactions
        .slice(0, 10)
        .map(
          (transaction) =>
            `Auction #${transaction.auctionId} · ${escapeMarkdown(transaction.auctionTitle)} — ${transaction.treasuryAmount.toLocaleString()} Alpha$ from a ${transaction.winningBid.toLocaleString()} bid (${transaction.burned.toLocaleString()} burned)`,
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
