import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from "discord.js";
import { embedBorderColor } from "./embed-theme";

// Discord limits full member requests. Startup and concurrent page clicks share
// one fetch. The GuildMembers intent keeps this guild's member cache current.
export function createLeaderboardMemberLoader<T>(
  getGuild: () => Promise<{ members: { fetch(): Promise<unknown>; cache: T } }>,
) {
  let loading: Promise<T> | undefined;
  return function loadMembers() {
    loading ??= getGuild().then(async guild => {
      await guild.members.fetch();
      return guild.members.cache;
    }).catch(error => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
}

export type LeaderboardEntry = {
  userId: string;
  username: string;
  balance: number;
};

const pageSize = 25;
const entryLimit = 100;
const buttonPrefix = "alpha-leaderboard";

function escapeMarkdown(value: string): string {
  return value.replace(/[\\*_~`|]/g, "\\$&");
}

function leaderboardButtons(
  ownerId: string,
  page: number,
  pageCount: number,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${buttonPrefix}:${ownerId}:${page - 1}`)
      .setLabel("Prev")
      .setEmoji("◀")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId(`${buttonPrefix}:${ownerId}:${page + 1}`)
      .setLabel("Next")
      .setEmoji("▶")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= pageCount - 1),
  );
}

export function buildLeaderboardMessage(
  ownerId: string,
  rankedEntries: LeaderboardEntry[],
  requestedPage: number,
) {
  const entries = rankedEntries.slice(0, entryLimit);
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize));
  const page = Math.min(Math.max(requestedPage, 0), pageCount - 1);
  const embed = new EmbedBuilder()
    .setTitle("🏆 Alpha$ Leaderboard")
    .setColor(embedBorderColor)
    .setFooter({
      text: `Page ${page + 1}/${pageCount} · Top 100 holders`,
    });

  if (entries.length === 0) {
    embed.setDescription(
      "No members have earned Alpha$ yet. Balances will appear here when members start earning points.",
    );
    return { embeds: [embed], components: [] };
  }

  const firstRank = page * pageSize;
  const pageEntries = entries.slice(firstRank, firstRank + pageSize);
  const description = pageEntries
    .map((entry, index) => {
      return `\`${firstRank + index + 1}.\` **${escapeMarkdown(entry.username)}** — 🪙 **${entry.balance.toLocaleString()} Alpha$**`;
    })
    .join("\n");

  embed.setDescription(description);

  return {
    embeds: [embed],
    components: [leaderboardButtons(ownerId, page, pageCount)],
  };
}

export { buttonPrefix as leaderboardButtonPrefix };
