import {
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Client,
} from "discord.js";
import type { Logger } from "pino";
import type { AlphaTesseraMintOverrides } from "@workspace/db";
import {
  buildTesseraMintAnnouncement,
  PostgresTesseraDailyMintStore,
  tesseraDailyMintConfig,
  type TesseraDailyMintStore,
} from "./tessera-daily-mints";
import type { pool } from "@workspace/db";

export function mintsCommand() {
  return new SlashCommandBuilder()
    .setName("mints")
    .setDescription("Manage AlphaCollective daily mint announcements.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("edit")
        .setDescription("Edit a previously announced Tessera mint.")
        .addStringOption((option) =>
          option
            .setName("mint_id")
            .setDescription("Select the mint record to edit.")
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option.setName("project_name").setDescription("Updated project name.").setMaxLength(100),
        )
        .addStringOption((option) =>
          option.setName("mint_date").setDescription("Launch date in YYYY-MM-DD format.").setMaxLength(10),
        )
        .addStringOption((option) =>
          option.setName("mint_time").setDescription("Mint time in 24-hour HH:mm format; use - to clear.").setMaxLength(5),
        )
        .addStringOption((option) =>
          option.setName("supply").setDescription("Updated supply; use - to clear.").setMaxLength(100),
        )
        .addStringOption((option) =>
          option.setName("price").setDescription("Updated price; use - to clear.").setMaxLength(100),
        )
        .addStringOption((option) =>
          option.setName("chain").setDescription("Updated chain; use - to clear.").setMaxLength(60),
        )
        .addStringOption((option) =>
          option.setName("twitter_link").setDescription("HTTPS X/Twitter URL; use - to clear.").setMaxLength(500),
        )
        .addStringOption((option) =>
          option.setName("opensea_link").setDescription("HTTPS OpenSea mint URL; use - to clear.").setMaxLength(500),
        ),
    )
    .toJSON();
}

export async function registerMintsCommand(token: string, clientId: string, guildId: string) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find((command) => command.name === "mints" && command.type === 1);
  const body = mintsCommand();
  if (existing) {
    await rest.patch(Routes.applicationGuildCommand(clientId, guildId, existing.id), { body });
  } else {
    await rest.post(route, { body });
  }
}

function canManageMints(interaction: {
  memberPermissions: ChatInputCommandInteraction["memberPermissions"];
}): boolean {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

function validateDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Mint date must use YYYY-MM-DD.");
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(0);
  parsed.setUTCHours(0, 0, 0, 0);
  parsed.setUTCFullYear(year!, month! - 1, day);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month! - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error("Mint date is not a valid calendar date.");
  }
  return value;
}

function optionalText(
  interaction: ChatInputCommandInteraction,
  optionName: string,
  maxLength: number,
  canClear = true,
): string | null | undefined {
  const raw = interaction.options.getString(optionName);
  if (raw === null) return undefined;
  const value = raw.trim();
  if (canClear && value === "-") return null;
  if (!value || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${optionName.replaceAll("_", " ")} must not be empty and must be at most ${maxLength} characters.`);
  }
  return value;
}

function validateMintTime(value: string | null | undefined) {
  if (value === undefined || value === null) return value;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error("Mint time must use 24-hour HH:mm format.");
  return value;
}

function validateHttpsLink(value: string | null | undefined, allowedHosts: string[], label: string) {
  if (value === undefined || value === null) return value;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid HTTPS URL.`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    !allowedHosts.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
  ) {
    throw new Error(`${label} must use a supported ${label === "Twitter link" ? "X/Twitter" : "OpenSea"} HTTPS domain.`);
  }
  return parsed.toString();
}

export function parseMintEditUpdates(
  interaction: ChatInputCommandInteraction,
): AlphaTesseraMintOverrides {
  const updates: AlphaTesseraMintOverrides = {};
  const name = optionalText(interaction, "project_name", 100, false);
  const date = interaction.options.getString("mint_date");
  const time = validateMintTime(optionalText(interaction, "mint_time", 5));
  const supply = optionalText(interaction, "supply", 100);
  const price = optionalText(interaction, "price", 100);
  const chain = optionalText(interaction, "chain", 60);
  const twitter = validateHttpsLink(
    optionalText(interaction, "twitter_link", 500),
    ["x.com", "twitter.com"],
    "Twitter link",
  );
  const opensea = validateHttpsLink(
    optionalText(interaction, "opensea_link", 500),
    ["opensea.io", "opensea.com"],
    "OpenSea link",
  );
  if (name !== undefined && name !== null) updates.name = name;
  if (date !== null) updates.launchDate = validateDate(date);
  if (time !== undefined) updates.mintTime = time;
  if (supply !== undefined) updates.supply = supply;
  if (price !== undefined) updates.price = price;
  if (chain !== undefined) updates.chain = chain;
  if (twitter !== undefined) updates.twitterUrl = twitter;
  if (opensea !== undefined) updates.mintUrl = opensea;
  if (!Object.keys(updates).length) throw new Error("Provide at least one mint field to update.");
  return updates;
}

async function respondPrivately(
  interaction: ChatInputCommandInteraction,
  content: string,
) {
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  } else {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
}

export async function handleMintsEditCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  store: TesseraDailyMintStore,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await respondPrivately(interaction, "Tessera mint management is only available in the configured server.");
    return;
  }
  if (!canManageMints(interaction)) {
    await respondPrivately(interaction, "Only staff with Manage Server permission can edit daily mints.");
    return;
  }

  let updates: AlphaTesseraMintOverrides;
  let mintId: number;
  try {
    const rawId = interaction.options.getString("mint_id", true);
    if (!/^[1-9]\d{0,9}$/.test(rawId)) throw new Error("Mint ID must be a positive whole number.");
    mintId = Number(rawId);
    if (!Number.isSafeInteger(mintId) || mintId > 2_147_483_647) {
      throw new Error("Mint ID is outside the supported range.");
    }
    updates = parseMintEditUpdates(interaction);
  } catch (error) {
    await respondPrivately(
      interaction,
      error instanceof Error ? error.message : "Check the mint ID and edit fields.",
    );
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const current = await store.getMint(guildId, mintId);
    if (!current?.announcementMessageId) {
      await interaction.editReply("No previously announced mint with that ID was found.");
      return;
    }
    const channel = await client.channels.fetch(tesseraDailyMintConfig.destinationChannelId);
    if (!channel?.isTextBased() || !("messages" in channel)) {
      await interaction.editReply("The daily-mints channel is unavailable; no changes were saved.");
      return;
    }
    const announcement = await channel.messages.fetch(current.announcementMessageId).catch(() => null);
    const footer = `AlphaCollective Daily Mints • Mint ID: ${mintId}`;
    if (!announcement || !announcement.embeds.some((embed) => embed.footer?.text === footer)) {
      await interaction.editReply("The existing announcement could not be verified; no changes were saved.");
      return;
    }

    const updated = await store.editMint(guildId, mintId, updates);
    if (!updated) {
      await interaction.editReply("The mint record disappeared before it could be edited.");
      return;
    }
    const mention = `<@&${tesseraDailyMintConfig.alphaArmyRoleId}>`;
    const payload = buildTesseraMintAnnouncement(
      { mintId, launchDate: updated.launchDate, project: updated.project },
      announcement.content.includes(mention),
    );
    try {
      await announcement.edit({
        content: payload.content,
        embeds: payload.embeds,
        allowedMentions: { parse: [], users: [], roles: [] },
      });
    } catch (error) {
      logger.error({ err: error, guildId, mintId }, "Mint edit saved, but its Discord announcement could not be refreshed.");
      await interaction.editReply("Mint details were saved, but Discord could not update the existing announcement. It will be retried on the next tracker refresh.");
      return;
    }
    await interaction.editReply(`Updated Mint ID ${mintId}; the existing announcement was edited.`);
  } catch (error) {
    logger.error({ err: error, guildId, mintId }, "Could not edit a Tessera daily mint.");
    await interaction.editReply("The mint could not be edited. Check the current record and try again.");
  }
}

export async function handleMintsAutocomplete(
  interaction: AutocompleteInteraction,
  guildId: string,
  store: TesseraDailyMintStore,
) {
  if (interaction.guildId !== guildId || !canManageMints(interaction)) {
    await interaction.respond([]);
    return;
  }
  const query = interaction.options.getFocused();
  try {
    const matches = await store.searchMints(guildId, query);
    await interaction.respond(matches.map((match) => ({
      name: match.label,
      value: String(match.mintId),
    })));
  } catch {
    await interaction.respond([]);
  }
}

export function createTesseraMintStore(sql: typeof pool): TesseraDailyMintStore {
  return new PostgresTesseraDailyMintStore(sql);
}
