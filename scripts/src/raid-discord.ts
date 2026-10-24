import {
  ActionRowBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  TextInputBuilder,
  TextInputStyle,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type PermissionsBitField,
} from "discord.js";
import type { Logger } from "pino";
import { raidCommand } from "./raid-command";
import { parseAuctionEndTime } from "./auction-domain";
import {
  approveRaidSubmission,
  createRaid,
  editRaid,
  endRaid,
  getRaid,
  listRaidEntries,
  listActiveRaids,
  listMemberRaidSubmissions,
  listPendingRaidSubmissions,
  RaidError,
  rejectRaidSubmission,
  setRaidPublishedMessage,
  submitRaidProof,
} from "./raid-service";
import {
  buildActiveRaidsMessage,
  buildProofPrompt,
  buildRaidEmbed,
  buildRaidApprovalDm,
  buildRaidEntriesMessage,
  buildRaidProofModal,
  buildRaidRejectionDm,
  buildSubmissionReceipt,
  raidButtonPrefix,
} from "./raid-view";

export async function registerRaidCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === "raid" && command.type === 1,
  );
  const body = raidCommand();

  if (existing) {
    await rest.patch(Routes.applicationGuildCommand(clientId, guildId, existing.id), {
      body,
    });
  } else {
    await rest.post(route, { body });
  }
}

function isStaff(interaction: ChatInputCommandInteraction) {
  return Boolean(
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild),
  );
}

function hasModerationPermission(
  interaction: ButtonInteraction | ModalSubmitInteraction,
) {
  return hasRaidModerationPermissions(interaction.memberPermissions);
}

export function hasRaidModerationPermissions(
  permissions: Readonly<PermissionsBitField> | null,
) {
  return Boolean(
    permissions?.has(PermissionFlagsBits.Administrator) ||
      permissions?.has(PermissionFlagsBits.ManageGuild) ||
      permissions?.has(PermissionFlagsBits.ManageMessages) ||
      permissions?.has(PermissionFlagsBits.ModerateMembers),
  );
}

async function respondError(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction
    | ModalSubmitInteraction,
  error: unknown,
  logger: Logger,
) {
  if (!(error instanceof RaidError)) {
    logger.error(
      { err: error, userId: interaction.user.id },
      "Could not process an AlphaCollective raid interaction.",
    );
  }
  const content =
    error instanceof RaidError
      ? error.message
      : "The raid action failed. No reward was paid.";
  if (interaction.deferred) {
    await interaction.editReply({ content }).catch(() => undefined);
  } else if (interaction.replied) {
    await interaction.followUp({ content, ephemeral: true }).catch(() => undefined);
  } else {
    await interaction.reply({ content, ephemeral: true }).catch(() => undefined);
  }
}

function raidIdFromCustomId(customId: string) {
  const value = Number(customId.split(":").at(-1));
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RaidError("That raid button is no longer valid.");
  }
  return value;
}

function raidEntriesPageFromCustomId(customId: string) {
  const [, , raidIdText, pageText] = customId.split(":");
  const raidId = Number(raidIdText);
  const page = Number(pageText);
  if (!Number.isSafeInteger(raidId) || raidId < 1 ||
      !Number.isSafeInteger(page) || page < 0) {
    throw new RaidError("That raid entries button is no longer valid.");
  }
  return { raidId, page };
}

function raidDecisionFromCustomId(customId: string) {
  const [, action, raidIdText, submissionIdText, pageText] = customId.split(":");
  const raidId = Number(raidIdText);
  const submissionId = Number(submissionIdText);
  const page = Number(pageText);
  if (
    !["approve", "reject", "reject-reason"].includes(action ?? "") ||
    !Number.isSafeInteger(raidId) ||
    raidId < 1 ||
    !Number.isSafeInteger(submissionId) ||
    submissionId < 1 ||
    !Number.isSafeInteger(page) ||
    page < 0
  ) {
    throw new RaidError("That submission button is no longer valid.");
  }
  return { action, raidId, submissionId, page };
}

export async function handleRaidCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  const staffActions = new Set([
    "create",
    "edit",
    "end",
  ]);
  if (staffActions.has(subcommand) && !isStaff(interaction)) {
    await interaction.reply({
      content: "This raid command is restricted to staff with Manage Server.",
      ephemeral: true,
    });
    return;
  }

  try {
    if (subcommand === "create") {
      await interaction.deferReply({ ephemeral: true });
      const targetChannelId =
        interaction.options.getChannel("channel")?.id ?? interaction.channelId;
      const targetChannel =
        await interaction.guild?.channels.fetch(targetChannelId);
      if (
        !targetChannel ||
        !targetChannel.isTextBased() ||
        !("send" in targetChannel)
      ) {
        throw new RaidError("Choose a server text channel where the bot can post.");
      }
      const raid = await createRaid({
        guildId,
        creatorId: interaction.user.id,
        channelId: targetChannel.id,
        postUrl: interaction.options.getString("post_url", true),
        task: interaction.options.getString("task", true) as
          | "LIKE"
          | "LIKE+COMMENT"
          | "LIKE+REPOST"
          | "LIKE+COMMENT+REPOST",
        reward: interaction.options.getInteger("reward", true),
        totalPool: interaction.options.getInteger("pool", true),
        endsAt: parseAuctionEndTime(
          interaction.options.getString("deadline", true),
        ),
      });
      try {
        const message = await targetChannel.send(buildActiveRaidsMessage([raid]));
        await setRaidPublishedMessage(
          guildId,
          raid.id,
          targetChannel.id,
          message.id,
        );
        await interaction.editReply(
          `Created and published Raid #${raid.id} in <#${targetChannel.id}>.`,
        );
      } catch (error) {
        await endRaid(guildId, raid.id).catch(() => undefined);
        throw new RaidError(
          `Raid #${raid.id} could not be published. It has been closed; check that the bot can send messages in <#${targetChannel.id}>.`,
        );
      }
      return;
    }

    if (subcommand === "edit") {
      await interaction.deferReply({ ephemeral: true });
      const changes: Parameters<typeof editRaid>[2] = {};
      const postUrl = interaction.options.getString("post_url");
      const reward = interaction.options.getInteger("reward");
      const totalPool = interaction.options.getInteger("pool");
      const deadline = interaction.options.getString("deadline");
      if (
        postUrl === null &&
        reward === null &&
        totalPool === null &&
        deadline === null
      ) {
        throw new RaidError("Provide at least one raid field to edit.");
      }
      if (postUrl !== null) changes.postUrl = postUrl;
      if (reward !== null) changes.reward = reward;
      if (totalPool !== null) changes.totalPool = totalPool;
      if (deadline !== null) changes.endsAt = parseAuctionEndTime(deadline);
      const raid = await editRaid(
        guildId,
        interaction.options.getInteger("raid_id", true),
        changes,
      );
      await interaction.editReply({
        content: `Updated Raid #${raid.id}.`,
        embeds: [buildRaidEmbed(raid)],
      });
      return;
    }

    if (subcommand === "end") {
      await interaction.deferReply({ ephemeral: true });
      const raid = await endRaid(
        guildId,
        interaction.options.getInteger("raid_id", true),
      );
      await interaction.editReply(`Ended Raid #${raid.id}. Existing pending proofs can still be reviewed.`);
      return;
    }

  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidButton(
  interaction: ButtonInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  try {
    const raidId = raidIdFromCustomId(interaction.customId);
    const raid = await getRaid(guildId, raidId);
    if (
      !raid ||
      raid.status !== "active" ||
      raid.endsAt.getTime() <= Date.now()
    ) {
      throw new RaidError("This raid is closed and no longer accepting proof.");
    }
    await interaction.reply({
      ...buildProofPrompt(raid),
      ephemeral: true,
    });
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidEntriesButton(
  interaction: ButtonInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  try {
    const isPage = interaction.customId.startsWith(
      `${raidButtonPrefix}:entries-page:`,
    );
    const canViewProofs = hasModerationPermission(interaction);
    if (!canViewProofs) {
      await interaction.reply({
        content:
          "Proof entries and comment links are private to staff with moderation permissions. You will receive a private message when your submission is reviewed.",
        ephemeral: true,
      });
      return;
    }
    const { raidId, page } = raidEntriesPageFromCustomId(interaction.customId);
    const raid = await getRaid(guildId, raidId);
    if (!raid) throw new RaidError("Raid was not found.");
    const result = await listRaidEntries(guildId, raidId, page);
    const view = buildRaidEntriesMessage(raid, result);
    if (isPage) {
      await interaction.update(view);
    } else {
      await interaction.reply({ ...view, ephemeral: true });
    }
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidDecisionButton(
  interaction: ButtonInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  if (!hasModerationPermission(interaction)) {
    await interaction.reply({
      content: "Only staff with Discord moderation permissions can review raid proofs.",
      ephemeral: true,
    });
    return;
  }
  try {
    const decision = raidDecisionFromCustomId(interaction.customId);
    if (decision.action !== "approve" && decision.action !== "reject") {
      throw new RaidError("That decision button is no longer valid.");
    }
    if (decision.action === "reject") {
      const modal = new ModalBuilder()
        .setCustomId(
          `${raidButtonPrefix}:reject-reason:${decision.raidId}:${decision.submissionId}:${decision.page}`,
        )
        .setTitle("Reject Raid Proof")
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId("reason")
              .setLabel("Reason (optional)")
              .setStyle(TextInputStyle.Paragraph)
              .setMaxLength(500)
              .setRequired(false),
          ),
        );
      await interaction.showModal(modal);
      return;
    }

    await interaction.deferUpdate();
    let payment: Awaited<ReturnType<typeof approveRaidSubmission>>;
    try {
      payment = await approveRaidSubmission(
        guildId,
        decision.submissionId,
        interaction.user.id,
        decision.raidId,
      );
    } catch (error) {
      await interaction.followUp({
        content:
          error instanceof RaidError
            ? error.message
            : "Approval failed. No reward was paid.",
        ephemeral: true,
      });
      return;
    }

    let dmDelivered = true;
    try {
      const user = await interaction.client.users.fetch(payment.submission.userId);
      await user.send({
        embeds: [
          buildRaidApprovalDm(payment.amount, payment.balanceAfter),
        ],
      });
    } catch (error) {
      dmDelivered = false;
      logger.info(
        {
          err: error,
          guildId,
          userId: payment.submission.userId,
          raidId: decision.raidId,
        },
        "Raid reward was paid, but the member DM could not be delivered.",
      );
    }

    try {
      const raid = await getRaid(guildId, decision.raidId);
      if (raid) {
        const entries = await listRaidEntries(
          guildId,
          decision.raidId,
          decision.page,
        );
        await interaction.editReply(buildRaidEntriesMessage(raid, entries));
      }
    } catch (error) {
      logger.warn(
        { err: error, raidId: decision.raidId },
        "Payment succeeded, but the entries view could not be refreshed.",
      );
    }
    await interaction.followUp({
      content: `Approved Raid #${decision.raidId}; paid **${payment.amount.toLocaleString()} Alpha$** to <@${payment.submission.userId}>. ${
        dmDelivered
          ? "A confirmation DM was sent."
          : "The reward was paid, but the member's DM is blocked or unavailable."
      }`,
      ephemeral: true,
    });
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidRejectModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  if (!hasModerationPermission(interaction)) {
    await interaction.reply({
      content: "Only staff with Discord moderation permissions can review raid proofs.",
      ephemeral: true,
    });
    return;
  }
  const fromEntriesMessage = interaction.isFromMessage();
  if (!fromEntriesMessage) await interaction.deferReply({ ephemeral: true });
  try {
    const decision = raidDecisionFromCustomId(interaction.customId);
    if (decision.action !== "reject-reason") {
      throw new RaidError("That rejection form is no longer valid.");
    }
    const reason = interaction.fields.getTextInputValue("reason").trim();
    const submission = await rejectRaidSubmission(
      guildId,
      decision.submissionId,
      interaction.user.id,
      reason,
      decision.raidId,
    );
    if (interaction.isFromMessage()) {
      const raid = await getRaid(guildId, decision.raidId);
      if (raid) {
        const entries = await listRaidEntries(
          guildId,
          decision.raidId,
          decision.page,
        );
        await interaction.update(buildRaidEntriesMessage(raid, entries));
      }
    }
    let dmDelivered = true;
    try {
      const user = await interaction.client.users.fetch(submission.userId);
      await user.send({ embeds: [buildRaidRejectionDm(reason)] });
    } catch (error) {
      dmDelivered = false;
      logger.info(
        {
          err: error,
          guildId,
          userId: submission.userId,
          raidId: decision.raidId,
        },
        "Raid rejection was saved, but the member DM could not be delivered.",
      );
    }
    const resultMessage =
      `Rejected Submission #${submission.id}; no Alpha$ was paid. ${
        dmDelivered
          ? "A rejection DM was sent."
          : "The decision was saved, but the member's DM is blocked or unavailable."
      }`;
    if (interaction.replied) {
      await interaction.followUp({ content: resultMessage, ephemeral: true });
    } else {
      await interaction.editReply(resultMessage);
    }
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidSubmitButton(
  interaction: ButtonInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  try {
    const raidId = raidIdFromCustomId(interaction.customId);
    const raid = await getRaid(guildId, raidId);
    if (
      !raid ||
      raid.status !== "active" ||
      raid.endsAt.getTime() <= Date.now()
    ) {
      throw new RaidError("This raid is closed and no longer accepting proof.");
    }
    await interaction.showModal(buildRaidProofModal(raid));
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}

export async function handleRaidModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "AlphaCollective raids are only available in the configured server.",
      ephemeral: true,
    });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const raidId = raidIdFromCustomId(interaction.customId);
    const raid = await getRaid(guildId, raidId);
    if (!raid) throw new RaidError("Raid was not found.");
    const submission = await submitRaidProof({
      guildId,
      raidId,
      userId: interaction.user.id,
      proofUrl: raid.task.includes("COMMENT")
        ? interaction.fields.getTextInputValue("proof_url")
        : undefined,
      repostUrl: raid.task.includes("REPOST")
        ? interaction.fields.getTextInputValue("repost_url")
        : undefined,
      likeProof: raid.task === "LIKE"
        ? interaction.fields.getTextInputValue("like_proof")
        : undefined,
    });
    await interaction.editReply({
      embeds: [buildSubmissionReceipt(submission, raid)],
    });
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}
