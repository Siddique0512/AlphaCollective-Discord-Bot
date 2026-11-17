import ExcelJS from "exceljs";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
  type MessageCreateOptions,
  type TextChannel,
} from "discord.js";
import type { Logger } from "pino";
import { pool } from "@workspace/db";
import { embedBorderColor } from "./embed-theme";
import {
  hasAuthorizedStaffPermissions,
  staffDefaultMemberPermissions,
} from "./staff-permissions";
import {
  assertCollectWalletEncryptionReady,
  CollectWalletValidationError,
  collectWalletContext,
  decryptCollectedWallet,
  encryptCollectedWallet,
  validateCollectedWallet,
} from "./collect-wallet-crypto";
import {
  PostgresCollectWalletStore,
  type CollectWalletRequest,
  type CollectWalletStore,
} from "./collect-wallet-service";
import { startDeadlineMaintenance } from "./deadline-maintenance";

export const collectWalletPrefix = "alpha-collect-wallet";
const walletModalPrefix = `${collectWalletPrefix}:form`;
const walletInputId = "wallet_address";
const walletPageSize = 10;
type CollectWalletMessagePayload = {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions: MessageCreateOptions["allowedMentions"];
};

const chainLabels = {
  evm: "EVM / ETH",
  solana: "Solana (SOL)",
  btc: "Bitcoin (BTC)",
} as const;

export class CollectWalletInputError extends Error {}

export function isCollectWalletSubcommand(subcommand?: string | null) {
  return subcommand === "wallet";
}

export function collectWalletCommand() {
  return new SlashCommandBuilder()
    .setName("collect")
    .setDescription("Collect project information and member wallets.")
    .setDefaultMemberPermissions(staffDefaultMemberPermissions)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("wallet")
        .setDescription("Request private wallet submissions from selected members.")
        .addStringOption((option) =>
          option
            .setName("project_name")
            .setDescription("Project or collection name")
            .setMinLength(1)
            .setMaxLength(100)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("members")
            .setDescription("Optional space-separated Discord member mentions (up to 25)")
            .setMaxLength(1_000),
        )
        .addStringOption((option) =>
          option
            .setName("deadline")
            .setDescription("30m • 1h • 1h 30m • 2d")
            .setMaxLength(40),
        )
        .addStringOption((option) =>
          option
            .setName("chain")
            .setDescription("Optional wallet network validation")
            .addChoices(
              { name: "EVM / ETH", value: "evm" },
              { name: "Solana / SOL", value: "solana" },
              { name: "Bitcoin / BTC", value: "btc" },
            ),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Optional destination; defaults to this channel")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .toJSON();
}

type ExistingCollectOption = {
  name: string;
  type: number;
  [key: string]: unknown;
};

export function mergeCollectWalletOptions(
  current: ExistingCollectOption[] | undefined,
  walletOption: ExistingCollectOption,
): ExistingCollectOption[] {
  const options = current ?? [];
  const collision = options.find(
    (option) => option.name === "wallet" && option.type !== 1,
  );
  if (collision) {
    throw new Error("The existing /collect wallet option conflicts with a command group.");
  }
  const index = options.findIndex(
    (option) => option.name === "wallet" && option.type === 1,
  );
  if (index < 0) return [...options, walletOption];
  return options.map((option, optionIndex) =>
    optionIndex === index ? walletOption : option,
  );
}

export async function registerCollectWalletCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === "collect" && command.type === 1,
  );
  const body = collectWalletCommand();
  const walletOption = body.options?.[0] as ExistingCollectOption | undefined;
  if (!walletOption) throw new Error("The /collect wallet definition is missing.");
  if (!existing) {
    await rest.post(route, { body });
    return;
  }
  const options = mergeCollectWalletOptions(
    existing.options as ExistingCollectOption[] | undefined,
    walletOption,
  );
  await rest.patch(
    Routes.applicationGuildCommand(clientId, guildId, existing.id),
    {
      body: {
        options,
        default_member_permissions: body.default_member_permissions,
      },
    },
  );
}

export function parseCollectMemberMentions(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  const matches = [...raw.matchAll(/<@!?(\d{15,22})>/g)].map((match) => match[1]!);
  const remainder = raw.replace(/<@!?\d{15,22}>/g, "").replace(/[\s,|]/g, "");
  if (remainder || matches.length === 0) {
    throw new CollectWalletInputError("Use actual Discord member mentions separated by spaces.");
  }
  const unique = [...new Set(matches)];
  if (unique.length > 25) throw new CollectWalletInputError("Select no more than 25 members.");
  return unique;
}

export function parseCollectDeadline(raw: string | null, now = Date.now()): Date | null {
  if (!raw?.trim()) return null;
  if (!Number.isFinite(now)) {
    throw new CollectWalletInputError("The request creation time is invalid.");
  }
  const units: Record<string, { order: number; milliseconds: bigint }> = {
    d: { order: 0, milliseconds: 86_400_000n },
    h: { order: 1, milliseconds: 3_600_000n },
    m: { order: 2, milliseconds: 60_000n },
  };
  const tokens = raw.trim().split(/\s+/);
  let previousOrder = -1;
  let duration = 0n;
  for (const token of tokens) {
    const match = /^(\d+)([dhm])$/i.exec(token);
    if (!match) {
      throw new CollectWalletInputError(
        "Enter a positive duration such as 30m, 1h, 1h 30m, or 2d.",
      );
    }
    const unit = units[match[2]!.toLowerCase()]!;
    const amount = BigInt(match[1]!);
    if (amount <= 0n || unit.order <= previousOrder) {
      throw new CollectWalletInputError(
        "Use positive day, hour, and minute values once each, in that order.",
      );
    }
    previousOrder = unit.order;
    duration += amount * unit.milliseconds;
  }
  if (duration <= 0n) {
    throw new CollectWalletInputError(
      "Enter a positive duration such as 30m, 1h, 1h 30m, or 2d.",
    );
  }
  const expiry = BigInt(Math.trunc(now)) + duration;
  if (expiry > 8_640_000_000_000_000n) {
    throw new CollectWalletInputError("The deadline duration is too long.");
  }
  return new Date(Number(expiry));
}

export function buildCollectWalletAnnouncement(
  request: CollectWalletRequest,
  submittedCount: number,
  closed = false,
): CollectWalletMessagePayload {
  const chain = request.chain ? chainLabels[request.chain] : undefined;
  const deadline = request.deadline
    ? `⏰ Deadline: <t:${Math.floor(request.deadline.getTime() / 1000)}:F>`
    : undefined;
  const description = [
    `📊 Submission Progress: ${submittedCount}/${request.eligibleUserIds.length} submitted`,
    ...(chain ? [`⛓️ Chain: ${chain}`] : []),
    ...(deadline ? [deadline] : []),
    closed ? "🔒 Submissions closed" : "🟢 Submissions open",
  ].join("\n");
  const submit = new ButtonBuilder()
    .setCustomId(`${collectWalletPrefix}:submit:${request.id}`)
    .setLabel("👛 Submit Wallet")
    .setStyle(ButtonStyle.Primary)
    .setDisabled(closed);
  const wallets = new ButtonBuilder()
    .setCustomId(`${collectWalletPrefix}:view:${request.id}`)
    .setLabel("💼 Wallets")
    .setStyle(ButtonStyle.Secondary);
  const exportButton = new ButtonBuilder()
    .setCustomId(`${collectWalletPrefix}:export:${request.id}`)
    .setLabel("📦 Export")
    .setStyle(ButtonStyle.Secondary);
  const mentions = request.eligibleUserIds.map((id) => `<@${id}>`);
  const content = mentions.length
    ? `${mentions.join(" | ")} submit your wallet for ${escapeMarkdown(request.projectName)}`
    : `Submit your wallet for ${escapeMarkdown(request.projectName)}`;
  return {
    content,
    embeds: [
      new EmbedBuilder()
        .setColor(embedBorderColor)
        .setTitle(escapeMarkdown(request.projectName).slice(0, 256))
        .setDescription(description)
        .setFooter({ text: `AlphaCollective • Wallet Request #${request.id}` }),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        submit,
        wallets,
        exportButton,
      ),
    ],
    allowedMentions: {
      parse: [],
      users: request.eligibleUserIds,
      roles: [],
      repliedUser: false,
    },
  };
}

export interface CollectWalletDisplayRow {
  address: string;
  username: string;
  userId: string;
}

export async function buildCollectWalletWorkbook(
  rows: CollectWalletDisplayRow[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AlphaCollective";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Wallets");
  sheet.columns = [{ header: "Wallet Address / Discord Username", key: "member", width: 64 }];
  for (const entry of rows) {
    const row = sheet.addRow([`${entry.address}\n@${entry.username}`]);
    row.height = 32;
    row.getCell(1).alignment = { vertical: "middle", wrapText: true };
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

function safeFilename(projectName: string, requestId: number) {
  const slug = projectName
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "project";
  return `wallets-${slug}-${requestId}.xlsx`;
}

function isStaff(interaction: {
  memberPermissions: ChatInputCommandInteraction["memberPermissions"];
}) {
  return hasAuthorizedStaffPermissions(interaction.memberPermissions);
}

async function privateReply(
  interaction: ButtonInteraction | ModalSubmitInteraction | ChatInputCommandInteraction,
  content: string,
) {
  if (interaction.deferred) {
    await interaction.editReply({ content, embeds: [], components: [] });
  } else if (interaction.replied) {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  } else {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
}

function isMissingSchema(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "42703";
}

function safeFailureMessage(error: unknown) {
  if (error instanceof CollectWalletInputError ||
      error instanceof CollectWalletValidationError) {
    return error.message;
  }
  return isMissingSchema(error)
    ? "Wallet collection storage is not installed. Apply the additive schema in docs/sql/alpha-collect-wallets.sql."
    : "Wallet collection could not be completed. No wallet address was sent publicly.";
}

function getTextChannel(channel: unknown): channel is TextChannel {
  if (!channel || typeof channel !== "object") return false;
  const candidate = channel as { isTextBased?: () => boolean; messages?: unknown };
  return Boolean(candidate.isTextBased?.() && candidate.messages);
}

async function publishProgress(
  client: Client,
  store: CollectWalletStore,
  request: CollectWalletRequest,
  guildId: string,
  logger: Logger,
) {
  if (!request.messageId) return false;
  const count = await store.submissionCount(guildId, request.id);
  const expired = request.deadline !== null && request.deadline.getTime() <= Date.now();
  const channel = await client.channels.fetch(request.channelId);
  if (!getTextChannel(channel)) return false;
  const message = await channel.messages.fetch(request.messageId).catch(() => null);
  if (!message) {
    await store.syncDisplayed(guildId, request.id, count, expired);
    return false;
  }
  await message.edit(buildCollectWalletAnnouncement(request, count, expired));
  await store.syncDisplayed(guildId, request.id, count, expired);
  logger.info(
    { guildId, requestId: request.id, submittedCount: count, expired },
    "Wallet collection announcement synchronized.",
  );
  return true;
}

const progressQueues = new Map<string, Promise<boolean>>();

function queueProgress(
  client: Client,
  store: CollectWalletStore,
  guildId: string,
  requestId: number,
  logger: Logger,
) {
  const key = `${guildId}:${requestId}`;
  const previous = progressQueues.get(key) ?? Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(async () => {
      const request = await store.getRequest(guildId, requestId);
      if (!request || request.status !== "open") return false;
      return publishProgress(client, store, request, guildId, logger);
    });
  progressQueues.set(key, next);
  void next.finally(() => {
    if (progressQueues.get(key) === next) progressQueues.delete(key);
  });
  return next;
}

export async function synchronizeCollectWalletProgress(
  client: Client,
  store: CollectWalletStore,
  guildId: string,
  logger: Logger,
): Promise<number | undefined> {
  let retryNeeded = false;
  try {
    const pending = await store.listNeedsSync(guildId);
    if (pending.length === 100) retryNeeded = true;
    for (const request of pending) {
      try {
        await queueProgress(client, store, guildId, request.id, logger);
      } catch (error) {
        retryNeeded = true;
        logger.warn(
          { err: error, guildId, requestId: request.id },
          "Wallet collection progress sync failed; it will retry.",
        );
      }
    }
    return retryNeeded ? 60_000 : undefined;
  } catch (error) {
    logger.warn({ err: error, guildId }, "Wallet collection maintenance failed; it will retry.");
    return 60_000;
  }
}

export function startCollectWalletMaintenance(
  client: Client,
  store: CollectWalletStore,
  guildId: string,
  logger: Logger,
) {
  return startDeadlineMaintenance({
    runDue: () => synchronizeCollectWalletProgress(client, store, guildId, logger),
    nextDeadline: () => store.nextDeadline(guildId),
    onError(error) {
      logger.warn(
        { err: error, guildId },
        "Wallet collection deadline lookup failed; retry scheduled.",
      );
    },
    retryAfterMs: 60_000,
  });
}

export async function handleCollectWalletCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  store: CollectWalletStore,
  logger: Logger,
) {
  if (interaction.guildId !== guildId ||
      interaction.options.getSubcommand() !== "wallet") {
    await privateReply(interaction, "Wallet collection is only available in the configured server.");
    return;
  }
  if (!isStaff(interaction)) {
    await privateReply(interaction, "Only authorized staff with moderation permissions can create wallet requests.");
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    assertCollectWalletEncryptionReady();
    const projectName = interaction.options.getString("project_name", true).trim();
    if (!projectName || projectName.length > 100) {
      throw new CollectWalletInputError("Project name must contain 1–100 characters.");
    }
    const eligibleUserIds = parseCollectMemberMentions(
      interaction.options.getString("members", false),
    );
    const deadlineInput = interaction.options.getString("deadline", false);
    const rawChain = interaction.options.getString("chain", false);
    if (rawChain !== null && rawChain !== "evm" &&
        rawChain !== "solana" && rawChain !== "btc") {
      throw new CollectWalletInputError("Choose EVM / ETH, Solana / SOL, or Bitcoin / BTC.");
    }
    const chain = rawChain;
    const selectedChannel = interaction.options.getChannel("channel", false);
    const channel = selectedChannel ?? interaction.channel;
    if (!getTextChannel(channel) ||
        !("guildId" in channel) || channel.guildId !== guildId) {
      throw new CollectWalletInputError("Choose a text channel in the configured server.");
    }
    const guild = await client.guilds.fetch(guildId);
    const members = await Promise.all(
      eligibleUserIds.map((userId) => guild.members.fetch(userId).catch(() => null)),
    );
    if (members.some((member) => !member || member.user.bot)) {
      throw new CollectWalletInputError("Every member mention must refer to a non-bot member of this server.");
    }
    const botMember = await guild.members.fetchMe();
    const permissions = channel.permissionsFor(botMember);
    if (!permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) {
      throw new CollectWalletInputError("The bot needs View Channel, Read Message History, Send Messages, and Embed Links in the destination.");
    }

    const deadline = parseCollectDeadline(deadlineInput);
    const request = await store.createRequest({
      guildId,
      projectName,
      eligibleUserIds,
      chain,
      deadline,
      channelId: channel.id,
      createdBy: interaction.user.id,
    });
    let message;
    try {
      message = await channel.send(buildCollectWalletAnnouncement(request, 0, false));
    } catch (error) {
      await store.failDraft(guildId, request.id);
      throw error;
    }
    if (!await store.activateRequest(guildId, request.id, message.id)) {
      await message.edit({
        components: buildCollectWalletAnnouncement(request, 0, true).components,
      }).catch(() => undefined);
      await store.failDraft(guildId, request.id);
      throw new Error("The wallet request could not be activated; its buttons were disabled.");
    }
    await interaction.editReply(
      `Wallet request #${request.id} posted in <#${channel.id}> for ${eligibleUserIds.length} eligible member(s).`,
    );
  } catch (error) {
    logger.error(
      { err: error, guildId, userId: interaction.user.id },
      "Could not create a wallet collection request.",
    );
    await interaction.editReply(safeFailureMessage(error));
  }
}

function buildWalletModal(request: CollectWalletRequest) {
  const input = new TextInputBuilder()
    .setCustomId(walletInputId)
    .setLabel("Wallet address")
    .setPlaceholder(request.chain ? `Enter your ${chainLabels[request.chain]} address` : "Enter your wallet address")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(128);
  return new ModalBuilder()
    .setCustomId(`${walletModalPrefix}:${request.id}`)
    .setTitle(`Wallet · ${request.projectName.slice(0, 35)}`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

function validateRequestAccess(
  request: CollectWalletRequest | null,
  userId: string,
): "not_found" | "not_eligible" | "closed" | null {
  if (!request) return "not_found";
  if (!request.eligibleUserIds.includes(userId)) return "not_eligible";
  if (request.status !== "open" ||
      (request.deadline !== null && request.deadline.getTime() <= Date.now())) {
    return "closed";
  }
  return null;
}

function accessErrorMessage(state: "not_found" | "not_eligible" | "closed") {
  if (state === "not_found") return "This wallet request was not found.";
  if (state === "not_eligible") return "Only members mentioned in this wallet request can submit a wallet.";
  return "This wallet request is closed or its deadline has passed.";
}

function decryptedRows(
  request: CollectWalletRequest,
  submissions: Awaited<ReturnType<CollectWalletStore["listSubmissions"]>>,
) {
  return submissions.map((submission) => ({
    userId: submission.userId,
    address: decryptCollectedWallet(
      submission.walletCiphertext,
      collectWalletContext(request.guildId, request.id, submission.userId),
    ).address,
    username: submission.username,
  }));
}

function buildPrivateWalletsReply(
  request: CollectWalletRequest,
  rows: CollectWalletDisplayRow[],
  page: number,
  total: number,
  openerId: string,
) {
  const pageCount = Math.max(1, Math.ceil(total / walletPageSize));
  const content = rows.length
    ? rows.map((row) => `<@${row.userId}> • \`${row.address}\``).join("\n")
    : "No wallets have been submitted for this request.";
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle(`${request.projectName} — Wallet Submissions`)
    .setDescription(content.slice(0, 3900))
    .setFooter({ text: `Request #${request.id} · Page ${page + 1}/${pageCount}` });
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (total > walletPageSize) {
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${collectWalletPrefix}:view-page:${request.id}:${openerId}:${page - 1}`)
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 0),
      new ButtonBuilder()
        .setCustomId(`${collectWalletPrefix}:view-page:${request.id}:${openerId}:${page + 1}`)
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page + 1 >= pageCount),
    ));
  }
  return { embeds: [embed], components, allowedMentions: { parse: [], users: [], roles: [] } };
}

async function handlePrivateWalletList(
  interaction: ButtonInteraction,
  requestId: number,
  page: number,
  openerId: string,
  guildId: string,
  store: CollectWalletStore,
) {
  if (!interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await privateReply(interaction, "Open the private wallet list from the request's Wallets button.");
    return;
  }
  if (interaction.guildId !== guildId) {
    await privateReply(interaction, "Wallet data is only available in the configured server.");
    return;
  }
  if (!isStaff(interaction)) {
    await privateReply(interaction, "Only authorized staff with moderation permissions can view wallets.");
    return;
  }
  if (openerId !== interaction.user.id) {
    await privateReply(interaction, "Only the staff member who opened this wallet list can change its page.");
    return;
  }
  await interaction.deferUpdate();
  const request = await store.getRequest(guildId, requestId);
  if (!request) {
    await interaction.editReply({ content: "This wallet request was not found.", embeds: [], components: [] });
    return;
  }
  const total = await store.submissionCount(guildId, requestId);
  const safePage = Math.max(0, Math.min(Math.floor(page), Math.max(0, Math.ceil(total / walletPageSize) - 1)));
  const records = await store.listSubmissions(
    guildId,
    requestId,
    walletPageSize,
    safePage * walletPageSize,
  );
  const rows = decryptedRows(request, records);
  await interaction.editReply(
    buildPrivateWalletsReply(request, rows, safePage, total, openerId),
  );
}

export async function handleCollectWalletButton(
  interaction: ButtonInteraction,
  client: Client,
  guildId: string,
  store: CollectWalletStore,
  logger: Logger,
) {
  if (interaction.guildId !== guildId) {
    await privateReply(interaction, "Wallet collection is only available in the configured server.");
    return;
  }
  const pageMatch = new RegExp(
    `^${collectWalletPrefix}:view-page:(\\d+):(\\d{15,22}):(\\d+)$`,
  ).exec(interaction.customId);
  if (pageMatch) {
    await handlePrivateWalletList(
      interaction,
      Number(pageMatch[1]),
      Number(pageMatch[3]),
      pageMatch[2]!,
      guildId,
      store,
    );
    return;
  }
  const match = new RegExp(
    `^${collectWalletPrefix}:(submit|view|export):(\\d+)$`,
  ).exec(interaction.customId);
  if (!match) return;
  const action = match[1]!;
  const requestId = Number(match[2]);
  if (!Number.isSafeInteger(requestId) || requestId <= 0) {
    await privateReply(interaction, "This wallet request button is invalid.");
    return;
  }

  try {
    if (action === "submit") {
      const access = await store.getSubmissionAccess(
        guildId,
        requestId,
        interaction.user.id,
      );
      if (access.state !== "ready") {
        const message = access.state === "duplicate"
          ? "Your wallet has already been submitted for this request."
          : accessErrorMessage(access.state);
        await privateReply(interaction, message);
        return;
      }
      await interaction.showModal(buildWalletModal(access.request!));
      return;
    }

    if (!isStaff(interaction)) {
      await privateReply(interaction, "Only authorized staff with moderation permissions can access wallet data.");
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const request = await store.getRequest(guildId, requestId);
    if (!request) {
      await interaction.editReply("This wallet request was not found.");
      return;
    }
    if (action === "view") {
      const total = await store.submissionCount(guildId, requestId);
      const rows = decryptedRows(
        request,
        await store.listSubmissions(guildId, requestId, walletPageSize, 0),
      );
      await interaction.editReply(
        buildPrivateWalletsReply(request, rows, 0, total, interaction.user.id),
      );
      return;
    }
    const records = await store.listSubmissions(guildId, requestId, 100, 0);
    if (!records.length) {
      await interaction.editReply("No wallets have been submitted for this request; no spreadsheet was created.");
      return;
    }
    const rows = decryptedRows(request, records);
    const workbook = await buildCollectWalletWorkbook(rows);
    await interaction.editReply({
      content: `${request.projectName} wallet export · ${rows.length} submission(s)`,
      files: [new AttachmentBuilder(workbook, { name: safeFilename(request.projectName, request.id) })],
      allowedMentions: { parse: [], users: [], roles: [] },
    });
  } catch (error) {
    logger.error(
      { err: error, guildId, requestId, userId: interaction.user.id, action },
      "Wallet collection button failed.",
    );
    await privateReply(interaction, safeFailureMessage(error));
  }
}

export async function handleCollectWalletModal(
  interaction: ModalSubmitInteraction,
  client: Client,
  guildId: string,
  store: CollectWalletStore,
  logger: Logger,
) {
  const match = new RegExp(`^${walletModalPrefix}:(\\d+)$`).exec(interaction.customId);
  if (!match) return;
  const requestId = Number(match[1]);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (interaction.guildId !== guildId || !Number.isSafeInteger(requestId) || requestId <= 0) {
    await interaction.editReply("This wallet request is invalid or unavailable.");
    return;
  }
  try {
    const request = await store.getRequest(guildId, requestId);
    const access = validateRequestAccess(request, interaction.user.id);
    if (access) {
      await interaction.editReply(accessErrorMessage(access));
      return;
    }
    if (await store.hasSubmission(guildId, requestId, interaction.user.id)) {
      await interaction.editReply("Your wallet has already been submitted for this request. It cannot be replaced.");
      return;
    }
    const wallet = validateCollectedWallet(
      request!.chain,
      interaction.fields.getTextInputValue(walletInputId),
    );
    const ciphertext = encryptCollectedWallet(
      wallet,
      collectWalletContext(guildId, requestId, interaction.user.id),
    );
    const result = await store.insertSubmission(
      guildId,
      requestId,
      interaction.user.id,
      interaction.user.username,
      ciphertext,
    );
    if (result !== "submitted") {
      const messages = {
        duplicate: "Your wallet has already been submitted for this request. It cannot be replaced.",
        closed: "This wallet request is closed or its deadline has passed.",
        not_eligible: "Only members mentioned in this wallet request can submit a wallet.",
        not_found: "This wallet request was not found.",
        submitted: "",
      } as const;
      await interaction.editReply(messages[result]);
      return;
    }
    const progressUpdated = await queueProgress(
      client,
      store,
      guildId,
      requestId,
      logger,
    ).catch(() => false);
    await interaction.editReply(
      progressUpdated
        ? `Your wallet was saved privately for ${request!.projectName}. You cannot replace it.`
        : `Your wallet was saved privately for ${request!.projectName}. The public progress update will retry automatically.`,
    );
  } catch (error) {
    logger.warn(
      { err: error, guildId, requestId, userId: interaction.user.id },
      "Private wallet submission failed.",
    );
    await interaction.editReply(
      safeFailureMessage(error),
    );
  }
}

export function createCollectWalletStore(sql: typeof pool): CollectWalletStore {
  return new PostgresCollectWalletStore(sql);
}
