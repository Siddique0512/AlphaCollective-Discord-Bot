import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type APIApplicationCommand,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import type { Logger } from "pino";
import {
  buildTesseraDailyMessages,
  hashTesseraDailyMessages,
  PostgresTesseraDailyMintStore,
  tesseraDailyMintConfig,
  type TesseraDailyMintStore,
} from "./tessera-daily-mints";
import type { pool } from "@workspace/db";

const modalPrefix = "tessera-daily-edit:";
const textInputId = "announcement_text";

export function mintsCommand() {
  return new SlashCommandBuilder()
    .setName("mints")
    .setDescription("Manage AlphaCollective daily mint announcements.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("edit")
        .setDescription("Edit the complete text of a daily mint announcement.")
        .addStringOption((option) =>
          option
            .setName("mint_id")
            .setDescription("Select the daily announcement to edit.")
            .setAutocomplete(true)
            .setRequired(true),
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

function respondPrivately(
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  content: string,
) {
  if (interaction.deferred || interaction.replied) {
    return interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

function readMintId(raw: string): number {
  if (!/^[1-9]\d{0,9}$/.test(raw)) throw new Error("Mint ID must be a positive whole number.");
  const mintId = Number(raw);
  if (!Number.isSafeInteger(mintId) || mintId > 2_147_483_647) {
    throw new Error("Mint ID is outside the supported range.");
  }
  return mintId;
}

export async function handleMintsEditCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  if (interaction.guildId !== guildId) {
    await respondPrivately(interaction, "Tessera mint management is only available in the configured server.");
    return;
  }
  if (!canManageMints(interaction)) {
    await respondPrivately(interaction, "Only staff with Manage Server permission can edit daily mints.");
    return;
  }

  let mintId: number;
  try {
    mintId = readMintId(interaction.options.getString("mint_id", true));
  } catch (error) {
    await respondPrivately(interaction, error instanceof Error ? error.message : "Check the Mint ID.");
    return;
  }

  try {
    const input = new TextInputBuilder()
      .setCustomId(textInputId)
      .setLabel("Complete daily announcement text")
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(4000)
      .setPlaceholder("Paste the complete announcement. Separate each project with a blank line.");
    const modal = new ModalBuilder()
      .setCustomId(`${modalPrefix}${mintId}`)
      .setTitle(`Edit Daily Mints #${mintId}`)
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
    await interaction.showModal(modal);
  } catch {
    await respondPrivately(interaction, "The daily announcement could not be loaded. Try again.");
  }
}

export async function handleMintsEditModal(
  interaction: ModalSubmitInteraction,
  client: Client,
  guildId: string,
  store: TesseraDailyMintStore,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await respondPrivately(interaction, "Tessera mint management is only available in the configured server.");
    return;
  }
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await respondPrivately(interaction, "Only staff with Manage Server permission can edit daily mints.");
    return;
  }

  let mintId: number;
  let announcementText: string;
  try {
    const match = new RegExp(`^${modalPrefix}(\\d{1,10})$`).exec(interaction.customId);
    if (!match) throw new Error("This daily mint edit form is invalid or expired.");
    mintId = readMintId(match[1]!);
    announcementText = interaction.fields.getTextInputValue(textInputId).replace(/\r\n?/g, "\n").trim();
    if (!announcementText) throw new Error("Announcement text cannot be empty.");
    if (announcementText.length > 4000) {
      throw new Error("Announcement text exceeds Discord's 4096-character embed limit.");
    }
    if (/tesserapp\.org\/calendar/i.test(announcementText)) {
      throw new Error("Remove Tessera calendar URLs from the announcement text.");
    }
  } catch (error) {
    await respondPrivately(interaction, error instanceof Error ? error.message : "Check the announcement text.");
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const post = await store.getDailyPostByMintId(guildId, mintId);
    const messageId = post?.state.messageIds[0];
    if (!post || !messageId) {
      await interaction.editReply("No announced daily mint with that Mint ID was found.");
      return;
    }

    const channel = await client.channels.fetch(tesseraDailyMintConfig.destinationChannelId);
    if (!channel?.isTextBased() || !("messages" in channel)) {
      await interaction.editReply("The daily-mints channel is unavailable; nothing was changed.");
      return;
    }
    const announcement = await channel.messages.fetch(messageId).catch(() => null);
    if (!announcement || announcement.author.id !== client.user?.id || !announcement.embeds.length) {
      await interaction.editReply("The existing announcement could not be verified; nothing was changed.");
      return;
    }

    const saved = await store.saveAnnouncementText(guildId, mintId, announcementText);
    if (!saved) {
      await interaction.editReply("The daily mint record could not be saved.");
      return;
    }
    const payload = buildTesseraDailyMessages(post.launchDate, [], mintId, announcementText)[0]!;
    try {
      await announcement.edit({
        content: payload.content,
        embeds: payload.embeds,
        allowedMentions: { parse: [], users: [], roles: [] },
      });
      saved.state.messageIds = [announcement.id];
      saved.state.payloadHash = hashTesseraDailyMessages([payload]);
      await store.savePost(guildId, post.launchDate, saved.state);
    } catch (error) {
      logger.error({ err: error, guildId, mintId }, "Saved daily mint text, but Discord could not update its message.");
      await interaction.editReply("The text was saved. Discord could not update the existing message yet; the tracker will retry on reconciliation.");
      return;
    }
    await interaction.editReply(`Updated the complete daily announcement for Mint ID ${mintId}.`);
  } catch (error) {
    logger.error({ err: error, guildId, mintId }, "Could not edit a Tessera daily announcement.");
    await interaction.editReply("The daily announcement could not be edited. Check the record and try again.");
  }
}

export async function handleMintsAutocomplete(
  interaction: AutocompleteInteraction,
  guildId: string,
  store: TesseraDailyMintStore,
) {
  if (
    interaction.guildId !== guildId ||
    !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  ) {
    await interaction.respond([]);
    return;
  }
  try {
    const matches = await store.searchDailyPosts(guildId, interaction.options.getFocused());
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
