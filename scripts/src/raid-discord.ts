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
  submitRaidProof,
} from "./raid-service";
import {
  buildActiveRaidsMessage,
  buildPendingReviewMessage,
  buildProofPrompt,
  buildRaidEmbed,
  buildRaidEntriesMessage,
  buildRaidStatusMessage,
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
    "review",
    "approve",
    "reject",
  ]);
  if (staffActions.has(subcommand) && !isStaff(interaction)) {
    await interaction.reply({
      content: "This raid command is restricted to staff with Manage Server.",
      ephemeral: true,
    });
    return;
  }

  try {
    if (subcommand === "active") {
      await interaction.reply(buildActiveRaidsMessage(await listActiveRaids(guildId)));
      return;
    }

    if (subcommand === "status") {
      await interaction.deferReply({ ephemeral: true });
      const raidId = interaction.options.getInteger("raid_id") ?? undefined;
      const submissions = await listMemberRaidSubmissions(
        guildId,
        interaction.user.id,
        raidId,
      );
      await interaction.editReply(buildRaidStatusMessage(submissions));
      return;
    }

    if (subcommand === "create") {
      await interaction.deferReply({ ephemeral: true });
      const raid = await createRaid({
        guildId,
        creatorId: interaction.user.id,
        postUrl: interaction.options.getString("post_url", true),
        task: "LIKE+COMMENT",
        reward: interaction.options.getInteger("reward", true),
        totalPool: interaction.options.getInteger("pool", true),
        endsAt: parseAuctionEndTime(
          interaction.options.getString("deadline", true),
        ),
      });
      await interaction.editReply({
        embeds: [buildRaidEmbed(raid)],
        content: `Created Raid #${raid.id}. Members can find it with /raid active.`,
        components: [],
      });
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

    if (subcommand === "review") {
      await interaction.deferReply({ ephemeral: true });
      const submissions = await listPendingRaidSubmissions(
        guildId,
        interaction.options.getInteger("raid_id") ?? undefined,
      );
      await interaction.editReply(buildPendingReviewMessage(submissions));
      return;
    }

    if (subcommand === "approve") {
      await interaction.deferReply({ ephemeral: true });
      const result = await approveRaidSubmission(
        guildId,
        interaction.options.getInteger("submission_id", true),
        interaction.user.id,
      );
      await interaction.editReply(
        `Approved and paid Submission #${result.submission.id}: **${result.amount.toLocaleString()} Alpha$** to <@${result.submission.userId}>. Updated available balance: **${result.balanceAfter.toLocaleString()} Alpha$**.`,
      );
      return;
    }

    if (subcommand === "reject") {
      await interaction.deferReply({ ephemeral: true });
      const submission = await rejectRaidSubmission(
        guildId,
        interaction.options.getInteger("submission_id", true),
        interaction.user.id,
        interaction.options.getString("reason", true),
      );
      await interaction.editReply(
        `Rejected Submission #${submission.id}. No Alpha$ was paid.`,
      );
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
    const canViewProofs = Boolean(
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild),
    );
    if (!canViewProofs) {
      await interaction.reply({
        content:
          "Proof entries and comment links are private to staff with Manage Server. Use /raid status to privately view your own submission.",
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
    const modal = new ModalBuilder()
      .setCustomId(`${raidButtonPrefix}:proof:${raid.id}`)
      .setTitle("Submit Your X Comment Link")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId("proof_url")
            .setLabel("Direct link to your comment on X")
            .setStyle(TextInputStyle.Short)
            .setPlaceholder("https://x.com/username/status/123456")
            .setMaxLength(500)
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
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
      proofUrl: interaction.fields.getTextInputValue("proof_url"),
    });
    await interaction.editReply({
      embeds: [buildSubmissionReceipt(submission, raid)],
    });
  } catch (error) {
    await respondError(interaction, error, logger);
  }
}
