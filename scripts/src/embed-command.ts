import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { embedBorderColor } from "./embed-theme";
import {
  hasAuthorizedStaffPermissions,
  staffDefaultMemberPermissions,
} from "./staff-permissions";

export function embedTitleCommand() {
  return new SlashCommandBuilder()
    .setName("embedtitle")
    .setDescription("Send an embed with an optional title and text.")
    .setDefaultMemberPermissions(staffDefaultMemberPermissions)
    .addStringOption((option) =>
      option
        .setName("title")
        .setDescription("Optional title for the embed.")
        .setMaxLength(256)
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("text")
        .setDescription("Optional text for the embed.")
        .setMaxLength(4000)
        .setRequired(false),
    );
}

export async function handleEmbedTitleCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Embeds can only be sent in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!hasAuthorizedStaffPermissions(interaction.memberPermissions)) {
    await interaction.reply({
      content: "Only authorized staff with moderation permissions can send embeds.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const title = interaction.options.getString("title");
  const text = interaction.options.getString("text");
  await interaction.reply({
    embeds: [buildEmbedTitleMessage(title, text)],
    allowedMentions: { parse: [] },
  });
}

export function buildEmbedTitleMessage(
  title: string | null,
  text: string | null,
) {
  const embed = new EmbedBuilder().setColor(embedBorderColor);
  const normalizedTitle = title?.trim();
  const normalizedText = text?.trim();

  if (normalizedTitle) {
    embed.setTitle(normalizedTitle);
  }

  if (normalizedText) {
    embed.setDescription(normalizedText);
  }

  if (!normalizedTitle && !normalizedText) {
    // Discord requires at least one visible field on an embed. A zero-width
    // description lets both slash options remain optional.
    embed.setDescription("\u200b");
  }

  return embed;
}
