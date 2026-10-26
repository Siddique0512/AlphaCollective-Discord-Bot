import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { embedBorderColor } from "./embed-theme";

export type RaidsLeaderboardEntry = {
  userId: string;
  participated: number;
  approved: number;
  rejected: number;
  totalEarned: bigint;
};

export type RaidsLeaderboardWindow = {
  start: Date;
  end: Date;
};

const buttonPrefix = "alpha-raids-leaderboard";
const pageSize = 10;
const maxEntries = 100;

type ExistingCommandOption = {
  name: string;
  type: number;
  [key: string]: unknown;
};

export function mergeRaidsLeaderboardOptions(
  current: ExistingCommandOption[] | undefined,
  leaderboard: ExistingCommandOption,
) {
  const options = current ?? [];
  if (options.some((option) => option.type !== 1 && option.type !== 2)) {
    throw new Error(
      "The existing /raids command has standalone options; refusing to replace its command definition.",
    );
  }
  if (options.some((option) => option.name === leaderboard.name && option.type === 1)) {
    return options;
  }
  return [...options, leaderboard];
}

function daysInUtcMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Subtract calendar months in UTC, clamping to the target month's final day. */
export function getRollingThreeMonthWindow(now: Date): RaidsLeaderboardWindow {
  const end = new Date(now);
  if (!Number.isFinite(end.getTime())) {
    throw new Error("A valid UTC timestamp is required for the reporting window.");
  }
  const absoluteMonth = end.getUTCFullYear() * 12 + end.getUTCMonth() - 3;
  const year = Math.floor(absoluteMonth / 12);
  const month = ((absoluteMonth % 12) + 12) % 12;
  const day = Math.min(end.getUTCDate(), daysInUtcMonth(year, month));
  const start = new Date(
    Date.UTC(
      year,
      month,
      day,
      end.getUTCHours(),
      end.getUTCMinutes(),
      end.getUTCSeconds(),
      end.getUTCMilliseconds(),
    ),
  );
  return { start, end };
}

export async function getRaidsLeaderboard(
  guildId: string,
  window: RaidsLeaderboardWindow,
): Promise<RaidsLeaderboardEntry[]> {
  if (!guildId || window.start.getTime() >= window.end.getTime()) {
    throw new Error("A valid server and reporting window are required.");
  }

  const result = await db.execute(sql`
    WITH participation AS (
      SELECT
        guild_id,
        user_id,
        COUNT(DISTINCT raid_id)::int AS participated,
        COUNT(DISTINCT raid_id) FILTER (
          WHERE status IN ('approved', 'reward_paid')
        )::int AS approved,
        COUNT(DISTINCT raid_id) FILTER (
          WHERE status = 'rejected'
        )::int AS rejected
      FROM alpha_raid_submissions
      WHERE guild_id = ${guildId}
        AND submitted_at >= ${window.start}
        AND submitted_at < ${window.end}
      GROUP BY guild_id, user_id
    ),
    earning_events AS (
      SELECT guild_id, user_id, reward::bigint AS amount
      FROM alpha_chat_reward_messages
      WHERE guild_id = ${guildId}
        AND created_at >= ${window.start}
        AND created_at < ${window.end}
        AND reward > 0
      UNION ALL
      SELECT guild_id, user_id, amount::bigint AS amount
      FROM alpha_raid_rewards
      WHERE guild_id = ${guildId}
        AND created_at >= ${window.start}
        AND created_at < ${window.end}
    ),
    earnings AS (
      SELECT guild_id, user_id, SUM(amount)::text AS total_earned
      FROM earning_events
      GROUP BY guild_id, user_id
    ),
    ranked AS (
      SELECT
        p.user_id,
        p.participated,
        p.approved,
        p.rejected,
        COALESCE(e.total_earned, '0') AS total_earned,
        ROW_NUMBER() OVER (
          ORDER BY
            p.participated DESC,
            p.approved DESC,
            COALESCE(e.total_earned, '0')::numeric DESC,
            p.user_id ASC
        ) AS rank
      FROM participation p
      LEFT JOIN earnings e
        ON e.guild_id = p.guild_id AND e.user_id = p.user_id
    )
    SELECT
      user_id AS "userId",
      participated,
      approved,
      rejected,
      total_earned AS "totalEarned"
    FROM ranked
    WHERE rank <= ${maxEntries}
    ORDER BY rank
  `);

  return result.rows.map((row) => {
    const value = row as Record<string, unknown>;
    const totalEarned = BigInt(String(value.totalEarned));
    const participated = Number(value.participated);
    const approved = Number(value.approved);
    const rejected = Number(value.rejected);
    if (
      !Number.isSafeInteger(participated) ||
      !Number.isSafeInteger(approved) ||
      !Number.isSafeInteger(rejected) ||
      totalEarned < 0n
    ) {
      throw new Error("The raids leaderboard query returned invalid aggregate data.");
    }
    return {
      userId: String(value.userId),
      participated,
      approved,
      rejected,
      totalEarned,
    };
  });
}

function pageButtons(ownerId: string, page: number, pageCount: number) {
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

export function buildRaidsLeaderboardMessage(
  ownerId: string,
  entries: RaidsLeaderboardEntry[],
  window: RaidsLeaderboardWindow,
  requestedPage: number,
) {
  const topEntries = entries.slice(0, maxEntries);
  const pageCount = Math.max(1, Math.ceil(topEntries.length / pageSize));
  const page = Math.min(Math.max(requestedPage, 0), pageCount - 1);
  const firstIndex = page * pageSize;
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("🏆 AlphaCollective Raids Leaderboard")
    .setDescription(
      [
        `**Reporting window (UTC, start inclusive · end exclusive):**`,
        `\`${window.start.toISOString()}\` → \`${window.end.toISOString()}\``,
        `**Generated:** <t:${Math.floor(window.end.getTime() / 1000)}:f>`,
        "",
        "`Rank · Discord Mention · Participated · Approved · Rejected · Alpha$ earned`",
        ...(topEntries.length
          ? topEntries
              .slice(firstIndex, firstIndex + pageSize)
              .map(
                (entry, index) =>
                  `\`${firstIndex + index + 1}.\` <@${entry.userId}> · ${entry.participated} · ${entry.approved} · ${entry.rejected} · ${new Intl.NumberFormat("en-US").format(entry.totalEarned)} Alpha$`,
              )
          : ["No raid participation was recorded during this reporting window."]),
      ].join("\n"),
    )
    .setFooter({ text: `Page ${page + 1}/${pageCount} · Top 100 Raiders` });

  return {
    embeds: [embed],
    components: topEntries.length
      ? [pageButtons(ownerId, page, pageCount)]
      : [],
    allowedMentions: { users: [] },
  };
}

export function raidsLeaderboardCommand() {
  return new SlashCommandBuilder()
    .setName("raids")
    .setDescription("View AlphaCollective raid participation.")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("leaderboard")
        .setDescription("Show the Top 100 raiders from the last three months"),
    )
    .toJSON();
}

export async function registerRaidsLeaderboardCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === "raids" && command.type === 1,
  );
  const body = raidsLeaderboardCommand();
  const leaderboardOption = body.options?.[0] as ExistingCommandOption | undefined;
  if (!leaderboardOption) throw new Error("The raids leaderboard subcommand is missing.");
  if (existing) {
    const options = mergeRaidsLeaderboardOptions(
      existing.options as ExistingCommandOption[] | undefined,
      leaderboardOption,
    );
    await rest.patch(
      Routes.applicationGuildCommand(clientId, guildId, existing.id),
      { body: { options } as never },
    );
  } else {
    await rest.post(route, { body });
  }
}

export async function handleRaidsLeaderboardCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  if (
    interaction.guildId !== guildId ||
    interaction.options.getSubcommand() !== "leaderboard"
  ) {
    await interaction.reply({
      content: "The raids leaderboard is only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const window = getRollingThreeMonthWindow(new Date());
  await interaction.deferReply();
  const entries = await getRaidsLeaderboard(guildId, window);
  await interaction.editReply(
    buildRaidsLeaderboardMessage(interaction.user.id, entries, window, 0),
  );
}

export async function handleRaidsLeaderboardButton(
  interaction: ButtonInteraction,
  guildId: string,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "The raids leaderboard is only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const [, ownerId, pageText] = interaction.customId.split(":");
  const page = Number(pageText);
  if (ownerId !== interaction.user.id) {
    await interaction.reply({
      content: "Only the person who opened this leaderboard can change pages.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!Number.isSafeInteger(page) || page < 0 || page >= 10) {
    await interaction.reply({
      content: "That leaderboard page is no longer valid. Run /raids leaderboard again.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferUpdate();
  const window = getRollingThreeMonthWindow(new Date());
  const entries = await getRaidsLeaderboard(guildId, window);
  await interaction.editReply(
    buildRaidsLeaderboardMessage(ownerId, entries, window, page),
  );
}

export const raidsLeaderboardButtonPrefix = buttonPrefix;
export const raidsLeaderboardPageSize = pageSize;
export const raidsLeaderboardEntryLimit = maxEntries;
