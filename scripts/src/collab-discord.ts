import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  REST,
  Routes,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { Logger } from "pino";
import { collabCommands } from "./collab-command";
import { hasAuthorizedStaffPermissions } from "./staff-permissions";
import {
  buildCollabOutreachCheck,
  buildCollabStatusResults,
  buildCollabSubmissionMessage,
  collabDeleteOwnerId,
  collabStatuses,
  collabSubmissionChannelEnv,
  isValidCollabChannelId,
  normalizeXProject,
  shouldWarnAboutExistingCollabSubmitters,
  type CollabStatus,
} from "./collab-domain";
import type { CollabStore, CollabSubmission } from "./collab-store";

export const collabButtonPrefix = "alpha-collab";
export const collabManagerRoleId = "1510022601261711440";
export const collabDeleteConfirmId = `${collabButtonPrefix}:delete:confirm`;
export const collabDeleteCancelId = `${collabButtonPrefix}:delete:cancel`;

type CollabTextChannel = {
  guildId: string;
  isTextBased(): boolean;
  messages?: {
    fetch(messageId: string): Promise<unknown>;
  };
  send(options: {
    content: string;
    components: ActionRowBuilder<ButtonBuilder>[];
    allowedMentions: { parse: [] };
    nonce: string;
    enforceNonce: true;
  }): Promise<{ id: string }>;
};

type EphemeralInteraction = Pick<
  ChatInputCommandInteraction,
  "deferReply" | "editReply" | "followUp"
>;

export function buildCollabStatusButton(submissionId: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${collabButtonPrefix}:status:${submissionId}`)
      .setLabel("🔃 Update Status")
      .setStyle(ButtonStyle.Secondary),
  );
}

function buildCollabStatusMenu(submissionId: number) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${collabButtonPrefix}:status-select:${submissionId}`)
    .setPlaceholder("Choose your Collab status")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      collabStatuses.map((status) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(status.label)
          .setValue(status.value),
      ),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function buildDeleteConfirmation() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(collabDeleteConfirmId)
      .setLabel("Delete all Collab data")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(collabDeleteCancelId)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}

async function replyEphemeralChunks(
  interaction: EphemeralInteraction,
  content: string,
  alreadyDeferred = false,
) {
  if (!alreadyDeferred) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const chunks: string[] = [];
  let current = "";
  for (const line of content.split("\n")) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > 1850 && current) {
      chunks.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  await interaction.editReply({ content: chunks[0] ?? "" });
  for (const chunk of chunks.slice(1)) {
    await interaction.followUp({
      content: chunk,
      flags: MessageFlags.Ephemeral,
    });
  }
}

function validGuild(interaction: { guildId: string | null }, guildId: string) {
  return interaction.guildId === guildId;
}

function memberRoleIds(
  member: ChatInputCommandInteraction["member"],
): string[] {
  if (!member) return [];
  return Array.isArray(member.roles)
    ? member.roles
    : [...member.roles.cache.keys()];
}

export function hasCollabCommandAccess(input: {
  roleIds: readonly string[];
  permissions: ChatInputCommandInteraction["memberPermissions"];
}) {
  return input.roleIds.includes(collabManagerRoleId) ||
    hasAuthorizedStaffPermissions(input.permissions);
}

function hasCollabInteractionAccess(
  interaction: ChatInputCommandInteraction,
) {
  return hasCollabCommandAccess({
    roleIds: memberRoleIds(interaction.member),
    permissions: interaction.memberPermissions,
  });
}

function submitterDisplayName(interaction: ChatInputCommandInteraction) {
  const member = interaction.member as
    | { displayName?: unknown; nick?: unknown }
    | null;
  if (typeof member?.displayName === "string" && member.displayName.trim()) {
    return member.displayName.trim();
  }
  if (typeof member?.nick === "string" && member.nick.trim()) {
    return member.nick.trim();
  }
  return interaction.user.globalName?.trim() || interaction.user.username;
}

function discordErrorCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = Number(error.code);
  return Number.isSafeInteger(code) ? code : undefined;
}

export async function registerCollabCommands(
  token: string,
  clientId: string,
  guildId: string,
  restClient?: REST,
) {
  const rest = restClient ?? new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const existing = (await rest.get(route)) as APIApplicationCommand[];
  for (const body of collabCommands()) {
    const current = existing.find(
      (command) => command.name === body.name && command.type === 1,
    );
    if (current) {
      await rest.patch(
        Routes.applicationGuildCommand(clientId, guildId, current.id),
        { body },
      );
    } else {
      await rest.post(route, { body });
    }
  }
}

export async function handleSubmitCollabCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  store: CollabStore,
  logger: Logger,
  configuredChannelId = process.env[collabSubmissionChannelEnv],
  onSubmissionSaved?: (submission: CollabSubmission) => Promise<void>,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!hasCollabInteractionAccess(interaction)) {
    await interaction.editReply(
      "Only Collab Managers or members with moderation permissions can use this command.",
    );
    return;
  }
  if (!validGuild(interaction, guildId)) {
    await interaction.editReply("Collab submissions are only available in the configured server.");
    return;
  }
  const project = normalizeXProject(interaction.options.getString("project", true));
  if (!project) {
    await interaction.editReply("Enter a valid X profile URL or handle.");
    return;
  }
  if (!isValidCollabChannelId(configuredChannelId)) {
    await interaction.editReply(
      "Collab submissions are not configured yet. Please contact a server administrator.",
    );
    return;
  }

  let channel: CollabTextChannel | null;
  try {
    channel = await client.channels.fetch(configuredChannelId) as unknown as CollabTextChannel | null;
  } catch {
    await interaction.editReply(
      "The configured Collab submissions channel is unavailable. Please contact a server administrator.",
    );
    return;
  }
  if (
    !channel ||
    channel.guildId !== guildId ||
    !channel.isTextBased() ||
    typeof channel.send !== "function"
  ) {
    await interaction.editReply(
      "The configured Collab submissions channel is unavailable. Please contact a server administrator.",
    );
    return;
  }

  let result: Awaited<ReturnType<CollabStore["createSubmission"]>>;
  try {
    result = await store.createSubmission({
      guildId,
      submitterUserId: interaction.user.id,
      submitterUsername: submitterDisplayName(interaction),
      projectIdentity: project.identity,
      projectUrl: project.url,
    });
  } catch {
    throw new Error("Collab submission storage failed.");
  }
  if (onSubmissionSaved) {
    try {
      await onSubmissionSaved(result.submission);
    } catch {
      logger.warn(
        { guildId, submissionId: result.submission.id },
        "The Collab target embed could not be refreshed after a submission.",
      );
    }
  }

  if (result.duplicate && result.submission.messageId) {
    const { messageId, messageChannelId } = result.submission;
    if (
      messageChannelId !== configuredChannelId ||
      !channel.messages ||
      typeof channel.messages.fetch !== "function"
    ) {
      await interaction.editReply(
        "You already submitted this project. Your existing submission was kept; no duplicate was created.",
      );
      return;
    }
    try {
      await channel.messages.fetch(messageId);
      await interaction.editReply(
        "You already submitted this project. Your existing submission is still active; no duplicate was created.",
      );
      return;
    } catch (error) {
      if (discordErrorCode(error) !== 10008) {
        await interaction.editReply(
          "Your existing submission is saved, but I could not verify its channel post. Please contact a server administrator; no duplicate was created.",
        );
        return;
      }
      try {
        const cleared = await store.clearMessageReference(
          result.submission.id,
          messageChannelId,
          messageId,
        );
        if (!cleared) {
          const current = await store.getById(result.submission.id, guildId);
          if (current?.messageId) {
            await interaction.editReply(
              "You already submitted this project. Its channel post was updated by another request; no duplicate was created.",
            );
            return;
          }
        }
        result.submission.messageChannelId = null;
        result.submission.messageId = null;
      } catch {
        await interaction.editReply(
          "Your existing submission is saved, but its channel post could not be repaired. Please contact a server administrator.",
        );
        return;
      }
    }
  }

  if (!result.submission.messageId) {
    try {
      const message = await channel.send({
        content: buildCollabSubmissionMessage({
          projectUrl: result.submission.projectUrl,
          submitterUsername: result.submission.submitterUsername,
        }),
        components: [buildCollabStatusButton(result.submission.id)],
        allowedMentions: { parse: [] },
        nonce: `collab-${result.submission.id}`,
        enforceNonce: true,
      });
      await store.setMessageReference(
        result.submission.id,
        configuredChannelId,
        message.id,
      );
    } catch {
      logger.error(
        {
          guildId,
          channelId: configuredChannelId,
          submissionId: result.submission.id,
        },
        "Could not publish a Collab submission message.",
      );
      await interaction.editReply(
        "Your submission is saved, but the channel post could not be confirmed. Please contact a server administrator; do not submit it again.",
      );
      return;
    }
  }

  if (result.duplicate) {
    await interaction.editReply(
      "You already submitted this project. The saved submission has now been posted; no duplicate record was created.",
    );
    return;
  }
  const warning = shouldWarnAboutExistingCollabSubmitters(
    result.existingDistinctSubmitters,
  )
    ? "\nWarning: more than two distinct CMs have already submitted this project."
    : "";
  await interaction.editReply(`Your Collab submission was posted.${warning}`);
}

export async function handleCollabStatusCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  store: CollabStore,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!hasCollabInteractionAccess(interaction)) {
    await replyEphemeralChunks(
      interaction,
      "Only Collab Managers or members with moderation permissions can use this command.",
      true,
    );
    return;
  }
  if (!validGuild(interaction, guildId)) {
    await replyEphemeralChunks(
      interaction,
      "Collab status is only available in the configured server.",
      true,
    );
    return;
  }
  const project = normalizeXProject(interaction.options.getString("project", true));
  if (!project) {
    await replyEphemeralChunks(
      interaction,
      "Enter a valid X profile URL or handle.",
      true,
    );
    return;
  }
  let submissions;
  try {
    submissions = await store.findByProject(guildId, project.identity);
  } catch {
    throw new Error("Collab lookup failed.");
  }
  if (submissions.length === 0) {
    await replyEphemeralChunks(
      interaction,
      "No Collab submissions match that X project.",
      true,
    );
    return;
  }
  await replyEphemeralChunks(
    interaction,
    buildCollabStatusResults(submissions),
    true,
  );
}

export async function handleCheckIfCmReachedOutCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  store: CollabStore,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!hasCollabInteractionAccess(interaction)) {
    await replyEphemeralChunks(
      interaction,
      "Only Collab Managers or members with moderation permissions can use this command.",
      true,
    );
    return;
  }
  if (!validGuild(interaction, guildId)) {
    await replyEphemeralChunks(
      interaction,
      "Collab status is only available in the configured server.",
      true,
    );
    return;
  }
  const project = normalizeXProject(interaction.options.getString("project", true));
  if (!project) {
    await replyEphemeralChunks(
      interaction,
      "Enter a valid X profile URL or handle.",
      true,
    );
    return;
  }
  let submissions;
  try {
    submissions = await store.findByProject(guildId, project.identity);
  } catch {
    throw new Error("Collab lookup failed.");
  }
  await replyEphemeralChunks(
    interaction,
    buildCollabOutreachCheck(submissions),
    true,
  );
}

export async function handleCollabStatusButton(
  interaction: ButtonInteraction,
  guildId: string,
  store: CollabStore,
) {
  if (!validGuild(interaction, guildId)) {
    await interaction.reply({
      content: "This Collab submission is not available in this server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const submissionId = Number(interaction.customId.split(":").at(-1));
  if (!Number.isSafeInteger(submissionId) || submissionId < 1) {
    await interaction.reply({
      content: "This Collab submission is no longer available.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const submission = await store.getById(submissionId, guildId);
  if (!submission) {
    await interaction.editReply("This Collab submission is no longer available.");
    return;
  }
  if (submission.submitterUserId !== interaction.user.id) {
    await interaction.editReply(
      "Only the original submitter can update this Collab status.",
    );
    return;
  }
  await interaction.editReply({
    content: "Choose the current status for your Collab submission.",
    components: [buildCollabStatusMenu(submissionId)],
  });
}

export async function handleCollabStatusSelect(
  interaction: StringSelectMenuInteraction,
  guildId: string,
  store: CollabStore,
  onStatusUpdated?: (
    submission: CollabSubmission,
    status: CollabStatus,
  ) => Promise<void>,
) {
  if (!validGuild(interaction, guildId)) {
    await interaction.reply({
      content: "This Collab submission is not available in this server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const submissionId = Number(interaction.customId.split(":").at(-1));
  const selectedStatus = interaction.values[0];
  if (
    !Number.isSafeInteger(submissionId) ||
    submissionId < 1 ||
    !collabStatuses.some((status) => status.value === selectedStatus)
  ) {
    await interaction.reply({
      content: "That Collab status selection is no longer available.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferUpdate();
  const submission = await store.getById(submissionId, guildId);
  if (!submission) {
    await interaction.editReply("This Collab submission is no longer available.");
    return;
  }
  if (submission.submitterUserId !== interaction.user.id) {
    await interaction.editReply(
      "Only the original submitter can update this Collab status.",
    );
    return;
  }
  const updated = await store.updateStatus(
    submissionId,
    guildId,
    interaction.user.id,
    selectedStatus as CollabStatus,
  );
  if (!updated) {
    await interaction.editReply("This Collab submission is no longer available.");
    return;
  }
  if (onStatusUpdated) {
    try {
      await onStatusUpdated(submission, selectedStatus as CollabStatus);
    } catch {
      await interaction.editReply({
        content:
          "Your Collab status was updated, but the target embed could not refresh. The owner can retry with Update Targets.",
        components: [],
      });
      return;
    }
  }
  await interaction.editReply({
    content: "Your Collab status was updated privately.",
    components: [],
  });
}

export async function handleDeleteCollabsInformationCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
) {
  if (!validGuild(interaction, guildId)) {
    await interaction.reply({
      content: "Collab data can only be managed in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.user.id !== collabDeleteOwnerId) {
    await interaction.reply({
      content: "Only the configured owner can delete Collab submission data.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.reply({
    content:
      "Confirm deletion of all Collab submission records and their associated status history. This will not delete any other bot data.",
    components: [buildDeleteConfirmation()],
    flags: MessageFlags.Ephemeral,
  });
}

export async function handleDeleteCollabsInformationButton(
  interaction: ButtonInteraction,
  store: CollabStore,
  guildId: string,
) {
  if (!validGuild(interaction, guildId)) {
    await interaction.reply({
      content: "Collab data can only be managed in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.user.id !== collabDeleteOwnerId) {
    await interaction.reply({
      content: "Only the configured owner can delete Collab submission data.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.customId === collabDeleteCancelId) {
    await interaction.update({
      content: "Collab data deletion was cancelled. No records were deleted.",
      components: [],
    });
    return;
  }
  if (interaction.customId !== collabDeleteConfirmId) {
    await interaction.reply({
      content: "That Collab deletion action is no longer available.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferUpdate();
  let deletedCount: number;
  try {
    deletedCount = await store.deleteAll();
  } catch {
    throw new Error("Collab deletion failed.");
  }
  await interaction.editReply({
    content:
      `Deleted ${deletedCount} Collab submission record${deletedCount === 1 ? "" : "s"} and their associated status history. No other bot data was deleted.`,
    components: [],
  });
}
