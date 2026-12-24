import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  TextInputBuilder,
  TextInputStyle,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type ModalSubmitInteraction,
  type PermissionsBitField,
} from "discord.js";
import type { Logger } from "pino";
import { raidCommand } from "./raid-command";
import {
  hasAuthorizedStaffPermissions,
} from "./staff-permissions";
import { parseAuctionEndTime } from "./auction-domain";
import {
  approveRaidSubmission,
  createRaid,
  endExpiredRaids,
  editRaid,
  endRaid,
  getRaid,
  getNextActiveRaidDeadline,
  listRaidEntries,
  RaidError,
  rejectRaidSubmission,
  setRaidPublishedMessage,
  submitRaidProof,
} from "./raid-service";
import { startDeadlineMaintenance } from "./deadline-maintenance";
import {
  buildRaidAnnouncement,
  buildProofPrompt,
  buildRaidEmbed,
  buildRaidApprovalDm,
  buildRaidEntriesMessage,
  buildRaidProofModal,
  buildRaidRejectionDm,
  buildSubmissionReceipt,
  raidButtonPrefix,
} from "./raid-view";

const raidEngagementLogsChannelId = "1578721146122149988";

export function raidDmErrorCode(error: unknown): number | string {
  if (error === null || typeof error !== "object") return "unknown";
  const code = (error as Record<string, unknown>).code;
  if (typeof code === "number" && Number.isSafeInteger(code) && code >= 0) return code;
  if (typeof code === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(code)) return code;
  return "unknown";
}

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

const raidCitizenRoleId = "1566191312984739980";

export function newRaidMention() {
  return {
    content: `<@&${raidCitizenRoleId}>`,
    allowedMentions: { parse: [], roles: [raidCitizenRoleId] },
  };
}

async function refreshRaidAnnouncement(
  client: Client,
  guildId: string,
  raidId: number,
  logger: Logger,
) {
  try {
    const raid = await getRaid(guildId, raidId);
    if (!raid?.channelId || !raid.messageId) return;
    const channel = await client.channels.fetch(raid.channelId);
    if (!channel?.isTextBased() || !("messages" in channel)) return;
    const message = await channel.messages.fetch(raid.messageId).catch(() => null);
    if (!message) {
      logger.warn({ guildId, raidId }, "Raid announcement message is missing.");
      return;
    }
    await message.edit(await buildRaidAnnouncement(raid));
  } catch (error) {
    logger.warn({ err: error, guildId, raidId }, "Could not refresh raid announcement.");
  }
}

async function sendRaidDecisionEngagementLog(
  client: Pick<Client, "channels">,
  input: {
    decision: "approved" | "rejected";
    guildId: string;
    submissionId: number;
    userId: string;
    commentUrl: string | null;
    amount?: number;
    reason?: string;
  },
  logger: Logger,
) {
  const commentLink = input.commentUrl ?? "Not provided";
  const content = input.decision === "approved"
    ? `✓ <@${input.userId}> earned ${input.amount ?? 0} Alpha for New Raid\n\n(comment link: ${commentLink})`
    : `✓ <@${input.userId}> your raid has been rejected\n\nReason: ${input.reason ?? "Rejected by staff."}\n\n(comment link: ${commentLink})`;
  try {
    const channel = await client.channels.fetch(raidEngagementLogsChannelId);
    if (!channel?.isSendable()) {
      throw new Error("Raid engagement log channel is unavailable.");
    }
    await channel.send({
      content,
      allowedMentions: { parse: [], users: [input.userId], roles: [] },
      nonce: `rd-${input.decision === "approved" ? "a" : "r"}-${input.submissionId}`,
      enforceNonce: true,
    });
    return true;
  } catch {
    logger.warn(
      {
        guildId: input.guildId,
        submissionId: input.submissionId,
        decision: input.decision,
      },
      "A raid decision was saved, but its engagement log could not be delivered.",
    );
    return false;
  }
}

export function startRaidMaintenance(
  client: Client,
  guildId: string,
  logger: Logger,
) {
  return startDeadlineMaintenance({
    async runDue() {
      const expired = await endExpiredRaids(guildId);
      for (const raid of expired) {
        await refreshRaidAnnouncement(client, guildId, raid.id, logger);
        logger.info({ guildId, raidId: raid.id }, "Closed an expired raid.");
      }
    },
    nextDeadline: () => getNextActiveRaidDeadline(guildId),
    onError(error) {
      logger.error({ err: error, guildId }, "Raid expiry maintenance failed; retry scheduled.");
    },
    retryAfterMs: 60_000,
    pollEveryMs: raidMaintenanceIntervalMs,
  });
}

export const raidMaintenanceIntervalMs = 30 * 60 * 1000;

export async function validateAssignableRaidRole(
  guild: Guild | null,
  roleId: string | null,
) {
  if (!roleId) return null;
  if (!guild || roleId === guild.id) {
    throw new RaidError("Choose a standard role from this server.");
  }
  const role = await guild.roles.fetch(roleId);
  if (!role || role.managed) {
    throw new RaidError("Choose a standard role from this server.");
  }
  const botMember = await guild.members.fetchMe();
  if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new RaidError("The bot needs Manage Roles permission before this raid can assign a role.");
  }
  if (botMember.roles.highest.comparePositionTo(role) <= 0) {
    throw new RaidError("Move the bot's highest role above the selected raid role.");
  }
  return role.id;
}

export async function assignApprovedRaidRole(
  guild: Guild,
  memberId: string,
  roleId: string,
  reason: string,
) {
  const role = await guild.roles.fetch(roleId);
  if (!role) throw new Error("The configured raid role no longer exists.");
  const member = await guild.members.fetch(memberId);
  await member.roles.add(role, reason);
}

function hasModerationPermission(
  interaction: ButtonInteraction | ModalSubmitInteraction,
) {
  return hasRaidModerationPermissions(interaction.memberPermissions);
}

function isEphemeralButtonSource(interaction: ButtonInteraction) {
  return interaction.message.flags.has(MessageFlags.Ephemeral);
}

function isEphemeralModalSource(interaction: ModalSubmitInteraction) {
  return interaction.isFromMessage() &&
    interaction.message.flags.has(MessageFlags.Ephemeral);
}

export function hasRaidModerationPermissions(
  permissions: Readonly<PermissionsBitField> | null,
) {
  return hasAuthorizedStaffPermissions(permissions);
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
      : "The action could not be confirmed. Check the entry status before trying again.";
  if (interaction.deferred) {
    await interaction.editReply({ content }).catch(() => undefined);
  } else if (interaction.replied) {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
  } else {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  const staffActions = new Set([
    "create",
    "edit",
    "end",
    "submission",
  ]);
  if (subcommand === "submissions" || subcommand === "entries" || subcommand === "submition") {
    await interaction.reply({
      content: "That raid command is retired. Use /raid submission to review entries.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (
    subcommand === "submission" &&
    !hasRaidModerationPermissions(interaction.memberPermissions)
  ) {
    await interaction.reply({
      content: "Only staff with Discord moderation permissions can view raid entries.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (
    staffActions.has(subcommand) &&
    !hasRaidModerationPermissions(interaction.memberPermissions)
  ) {
    await interaction.reply({
      content: "This raid command is restricted to authorized staff.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  try {
    if (subcommand === "create") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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
        assignRoleId: await validateAssignableRaidRole(
          interaction.guild,
          interaction.options.getRole("assign_role")?.id ?? null,
        ),
        reward: interaction.options.getInteger("reward", true),
        totalPool: interaction.options.getInteger("pool", true),
        endsAt: parseAuctionEndTime(
          interaction.options.getString("deadline", true),
        ),
      });
      try {
        const message = await targetChannel.send({
          ...await buildRaidAnnouncement(raid),
          ...newRaidMention(),
        });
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
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const changes: Parameters<typeof editRaid>[2] = {};
      const postUrl = interaction.options.getString("post_url");
      const reward = interaction.options.getInteger("reward");
      const totalPool = interaction.options.getInteger("pool");
      const deadline = interaction.options.getString("deadline");
      const assignRole = interaction.options.getRole("assign_role");
      const clearAssignRole =
        interaction.options.getBoolean("clear_assign_role") ?? false;
      if (
        postUrl === null &&
        reward === null &&
        totalPool === null &&
        deadline === null &&
        assignRole === null &&
        !clearAssignRole
      ) {
        throw new RaidError("Provide at least one raid field to edit.");
      }
      if (assignRole && clearAssignRole) {
        throw new RaidError("Choose a role or clear the current role, not both.");
      }
      if (postUrl !== null) changes.postUrl = postUrl;
      if (reward !== null) changes.reward = reward;
      if (totalPool !== null) changes.totalPool = totalPool;
      if (deadline !== null) changes.endsAt = parseAuctionEndTime(deadline);
      if (assignRole) {
        changes.assignRoleId = await validateAssignableRaidRole(interaction.guild, assignRole.id);
      } else if (clearAssignRole) {
        changes.assignRoleId = null;
      }
      const raid = await editRaid(
        guildId,
        interaction.options.getInteger("raid_id", true),
        changes,
      );
      await interaction.editReply({
        content: `Updated Raid #${raid.id}.`,
        embeds: [buildRaidEmbed(raid)],
      });
      await refreshRaidAnnouncement(interaction.client, guildId, raid.id, logger);
      return;
    }

    if (subcommand === "end") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const raid = await endRaid(
        guildId,
        interaction.options.getInteger("raid_id", true),
      );
      await interaction.editReply(`Ended Raid #${raid.id}. Existing pending proofs can still be reviewed.`);
      await refreshRaidAnnouncement(interaction.client, guildId, raid.id, logger);
      return;
    }

    if (subcommand === "submission") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const raidId = interaction.options.getInteger("raid_id", true);
      const raid = await getRaid(guildId, raidId);
      if (!raid) throw new RaidError("Raid was not found.");
      const entries = await listRaidEntries(guildId, raidId, 0);
      await interaction.editReply(buildRaidEntriesMessage(raid, entries));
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  try {
    const raidId = raidIdFromCustomId(interaction.customId);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const raid = await getRaid(guildId, raidId);
    if (
      !raid ||
      raid.status !== "active" ||
      raid.endsAt.getTime() <= Date.now()
    ) {
      throw new RaidError("This raid is closed and no longer accepting proof.");
    }
    await interaction.editReply(buildProofPrompt(raid));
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  try {
    const canViewProofs = hasModerationPermission(interaction);
    if (!canViewProofs) {
      await interaction.reply({
        content:
          "Proof entries and comment links are private to staff with moderation permissions. You will receive a private message when your submission is reviewed.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const { raidId, page } = raidEntriesPageFromCustomId(interaction.customId);
    const isPrivatePage =
      interaction.customId.startsWith(`${raidButtonPrefix}:entries-page:`) &&
      isEphemeralButtonSource(interaction);
    // Legacy public raid messages may still contain the old button. Never
    // edit one with proof data; answer privately instead.
    if (isPrivatePage) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const raid = await getRaid(guildId, raidId);
    if (!raid) throw new RaidError("Raid was not found.");
    const result = await listRaidEntries(guildId, raidId, page);
    const view = buildRaidEntriesMessage(raid, result);
    await interaction.editReply(view);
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!hasModerationPermission(interaction)) {
    await interaction.reply({
      content: "Only staff with Discord moderation permissions can review raid proofs.",
      flags: MessageFlags.Ephemeral,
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

    const privateSource = isEphemeralButtonSource(interaction);
    if (privateSource) {
      await interaction.deferUpdate();
    } else {
      // Old raid posts may still have the retired public entries button.
      // Never edit one with proof data; answer privately instead.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }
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
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const engagementLogDelivered = await sendRaidDecisionEngagementLog(
      interaction.client,
      {
        decision: "approved",
        guildId,
        submissionId: payment.submission.id,
        userId: payment.submission.userId,
        amount: payment.amount,
        commentUrl: payment.submission.proofUrl,
      },
      logger,
    );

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
      logger.warn(
        {
          payoutStatus: "paid",
          confirmationDmStatus: "failed",
          discordErrorCode: raidDmErrorCode(error),
          guildId,
          userId: payment.submission.userId,
          raidId: decision.raidId,
        },
        "Raid payout succeeded; confirmation DM delivery failed.",
      );
    }

    let roleStatus = "No role assignment is configured.";
    if (payment.assignRoleId) {
      try {
        const guild = await interaction.client.guilds.fetch(guildId);
        await assignApprovedRaidRole(
          guild,
          payment.submission.userId,
          payment.assignRoleId,
          `Approved Raid #${decision.raidId}`,
        );
        roleStatus = "The configured role was assigned.";
      } catch (error) {
        roleStatus = "The reward was paid, but the configured role could not be assigned; check the bot's Manage Roles permission, role hierarchy, and member availability.";
        logger.warn(
          {
            err: error,
            guildId,
            raidId: decision.raidId,
            userId: payment.submission.userId,
            roleId: payment.assignRoleId,
          },
          "Raid reward was paid, but role assignment failed.",
        );
      }
    }

    try {
      const raid = await getRaid(guildId, decision.raidId);
      if (raid && privateSource) {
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
    await refreshRaidAnnouncement(
      interaction.client,
      guildId,
      decision.raidId,
      logger,
    );
    const resultMessage =
      `Approved Raid #${decision.raidId}; paid **${payment.amount.toLocaleString()} Alpha$** to <@${payment.submission.userId}>. ${
        dmDelivered
          ? "A confirmation DM was sent."
          : "The reward was paid, but the member's DM is blocked or unavailable."
      } ${roleStatus}${
        engagementLogDelivered
          ? ""
          : " The engagement log could not be sent; check the configured log channel and bot permissions."
      }`;
    if (privateSource) {
      await interaction.followUp({
        content: resultMessage,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await interaction.editReply({
        content: resultMessage,
        allowedMentions: { users: [] },
      });
    }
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!hasModerationPermission(interaction)) {
    await interaction.reply({
      content: "Only staff with Discord moderation permissions can review raid proofs.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const privateSource = isEphemeralModalSource(interaction);
  if (privateSource) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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
    const engagementLogDelivered = await sendRaidDecisionEngagementLog(
      interaction.client,
      {
        decision: "rejected",
        guildId,
        submissionId: submission.id,
        userId: submission.userId,
        reason: submission.reviewReason ?? (reason || "Rejected by staff."),
        commentUrl: submission.proofUrl,
      },
      logger,
    );
    if (privateSource) {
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
          "Rejection was saved, but the staff entries view could not be refreshed.",
        );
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
      }${
        engagementLogDelivered
          ? ""
          : " The engagement log could not be sent; check the configured log channel and bot permissions."
      }`;
    if (privateSource) {
      await interaction.followUp({ content: resultMessage, flags: MessageFlags.Ephemeral });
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
      flags: MessageFlags.Ephemeral,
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
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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
      likeProof: !raid.task.includes("COMMENT")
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

