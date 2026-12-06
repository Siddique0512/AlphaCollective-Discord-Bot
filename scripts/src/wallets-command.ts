import ExcelJS from "exceljs";
import {
  AttachmentBuilder,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
  escapeMarkdown,
  type APIApplicationCommand,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
} from "discord.js";
import { decryptLinkedAccountField, LinkedAccountsEncryptionError } from "./linked-accounts-crypto";
import { collabManagerRoleId } from "./collab-discord";
import { hasAuthorizedStaffPermissions } from "./staff-permissions";
import type { EncryptedWalletAccount, WalletsStore } from "./wallets-store";

export const walletsCommandName = "wallets";
export const walletsMaximumMembers = 200;

export type WalletsNetwork = "evm" | "sol" | "btc";
export type WalletsOutputFormat = "copiable" | "spreadsheet";

export type WalletsOptions = {
  includeUsername: boolean;
  includeUserId: boolean;
  includeXHandle: boolean;
};

export type WalletsOutputRecord = {
  userId: string;
  username: string;
  wallet: string | null;
  xHandle: string | null;
};

export class WalletsInputError extends Error {}

export function walletsCommand() {
  return new SlashCommandBuilder()
    .setName(walletsCommandName)
    .setDescription("Privately view selected members' saved wallet details.")
    .setDefaultMemberPermissions(null)
    .addStringOption((option) =>
      option
        .setName("wallet_type")
        .setDescription("Choose which saved wallet address to retrieve")
        .setRequired(true)
        .addChoices(
          { name: "EVM", value: "evm" },
          { name: "SOL", value: "sol" },
          { name: "BTC", value: "btc" },
        ),
    )
    .addStringOption((option) =>
      option
        .setName("members")
        .setDescription("Space-separated Discord member mentions (up to 200)")
        .setMaxLength(6_000)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("format")
        .setDescription("Choose copyable text or an Excel spreadsheet")
        .setRequired(true)
        .addChoices(
          { name: "Copiable", value: "copiable" },
          { name: "Spreadsheet", value: "spreadsheet" },
        ),
    )
    .addBooleanOption((option) =>
      option.setName("username").setDescription("Include the Discord username"),
    )
    .addBooleanOption((option) =>
      option.setName("user_id").setDescription("Include the Discord user ID"),
    )
    .addBooleanOption((option) =>
      option.setName("x_handle").setDescription("Include the saved X handle"),
    )
    .toJSON();
}

export async function registerWalletsCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === walletsCommandName && command.type === 1,
  );
  const body = walletsCommand();
  if (!existing) {
    await rest.post(route, { body });
    return;
  }
  await rest.patch(
    Routes.applicationGuildCommand(clientId, guildId, existing.id),
    { body },
  );
}

export function parseWalletMemberMentions(raw: string | null | undefined) {
  if (!raw?.trim()) {
    throw new WalletsInputError("Select at least one Discord member.");
  }
  const mentions = [...raw.matchAll(/<@!?(\d{15,22})>/g)].map((match) => match[1]!);
  const remainder = raw
    .replace(/<@!?\d{15,22}>/g, "")
    .replace(/[\s,|]/g, "");
  if (remainder || mentions.length === 0) {
    throw new WalletsInputError(
      "Use actual Discord member mentions separated by spaces.",
    );
  }
  const unique = [...new Set(mentions)];
  if (unique.length > walletsMaximumMembers) {
    throw new WalletsInputError(
      `Select no more than ${walletsMaximumMembers} members.`,
    );
  }
  return unique;
}

function memberRoleIds(member: ChatInputCommandInteraction["member"]) {
  if (!member || !("roles" in member)) return [];
  return Array.isArray(member.roles)
    ? member.roles
    : [...member.roles.cache.keys()];
}

export function hasWalletsCommandAccess(
  interaction: Pick<
    ChatInputCommandInteraction,
    "member" | "memberPermissions"
  >,
) {
  return (
    hasAuthorizedStaffPermissions(interaction.memberPermissions) ||
    memberRoleIds(interaction.member).includes(collabManagerRoleId)
  );
}

function isWalletNetwork(value: string | null): value is WalletsNetwork {
  return value === "evm" || value === "sol" || value === "btc";
}

function walletCiphertextFor(
  account: EncryptedWalletAccount | undefined,
  network: WalletsNetwork,
) {
  if (!account) return null;
  if (network === "evm") return account.ethereumAddressCiphertext;
  if (network === "sol") return account.solanaAddressCiphertext;
  return account.bitcoinAddressCiphertext;
}

function xHandleCiphertextFor(account: EncryptedWalletAccount | undefined) {
  return account?.xUsernameCiphertext ?? null;
}

function safeUsername(value: string) {
  return escapeMarkdown(value).replace(/@/g, "@\u200b");
}

function buildCopiableOutput(
  rows: WalletsOutputRecord[],
  options: WalletsOptions,
) {
  return rows.map((row) => {
    const wallet = row.wallet ? `\`${row.wallet}\`` : "Not Submitted";
    const lines = [`<@${row.userId}> - ${wallet}`];
    const details = [
      options.includeUsername
        ? `Username: \`${safeUsername(row.username)}\``
        : null,
      options.includeUserId ? `ID: \`${row.userId}\`` : null,
      options.includeXHandle
        ? `X Handle: \`${row.xHandle ?? "Not Submitted"}\``
        : null,
    ].filter((value): value is string => value !== null);
    if (details.length > 0) lines.push(details.join(" · "));
    return lines.join("\n");
  });
}

function splitPrivateOutput(lines: string[], maximumLength = 1_850) {
  const chunks: string[] = [];
  let current = "";
  for (const line of lines) {
    const candidate = current ? `${current}\n\n${line}` : line;
    if (candidate.length > maximumLength && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function spreadsheetColumns(options: WalletsOptions) {
  return [
    ...(options.includeUsername
      ? [{ header: "discord_username", key: "username", width: 24 }]
      : []),
    ...(options.includeUserId
      ? [{ header: "discord_id", key: "userId", width: 24 }]
      : []),
    { header: "wallet", key: "wallet", width: 64 },
    ...(options.includeXHandle
      ? [{ header: "x_username", key: "xHandle", width: 22 }]
      : []),
  ];
}

export async function buildWalletsSpreadsheet(
  rows: WalletsOutputRecord[],
  options: WalletsOptions,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AlphaCollective";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Wallets");
  sheet.columns = spreadsheetColumns(options);
  for (const entry of rows) {
    sheet.addRow({
      username: options.includeUsername ? entry.username : undefined,
      userId: options.includeUserId ? entry.userId : undefined,
      wallet: entry.wallet ?? "Not Submitted",
      xHandle: options.includeXHandle
        ? entry.xHandle ?? "Not Submitted"
        : undefined,
    });
  }
  const output = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(output) ? output : Buffer.from(output);
}

function getOptions(interaction: ChatInputCommandInteraction): WalletsOptions {
  return {
    includeUsername: interaction.options.getBoolean("username") ?? false,
    includeUserId: interaction.options.getBoolean("user_id") ?? false,
    includeXHandle: interaction.options.getBoolean("x_handle") ?? false,
  };
}

async function fetchSelectedMembers(
  client: Client,
  guildId: string,
  userIds: string[],
) {
  const guild = await client.guilds.fetch(guildId);
  const members = await Promise.all(
    userIds.map((userId) => guild.members.fetch(userId).catch(() => null)),
  );
  if (members.some((member) => !member || member.user.bot)) {
    throw new WalletsInputError(
      "Every selection must be a current, non-bot member of this server.",
    );
  }
  return members as GuildMember[];
}

async function resolveWalletRows(
  userIds: string[],
  members: GuildMember[],
  accounts: EncryptedWalletAccount[],
  network: WalletsNetwork,
  options: WalletsOptions,
  secret?: string,
): Promise<WalletsOutputRecord[]> {
  const byUserId = new Map<string, EncryptedWalletAccount>();
  for (const account of accounts) {
    if (!byUserId.has(account.userId)) byUserId.set(account.userId, account);
  }

  return userIds.map((userId) => {
    const account = byUserId.get(userId);
    const encryptedWallet = walletCiphertextFor(account, network);
    const encryptedXHandle = options.includeXHandle
      ? xHandleCiphertextFor(account)
      : null;
    return {
      userId,
      username: members.find((member) => member.id === userId)!.user.username,
      wallet: encryptedWallet
        ? decryptLinkedAccountField(
            encryptedWallet,
            userId,
            network === "evm"
              ? "ethereumAddress"
              : network === "sol"
                ? "solanaAddress"
                : "bitcoinAddress",
            secret,
          )
        : null,
      xHandle: encryptedXHandle
        ? decryptLinkedAccountField(
            encryptedXHandle,
            userId,
            "xUsername",
            secret,
          )
        : null,
    };
  });
}

async function privateReply(
  interaction: ChatInputCommandInteraction,
  content: string,
) {
  if (interaction.deferred) {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  } else if (interaction.replied) {
    await interaction.followUp({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } else {
    await interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }
}

export async function handleWalletsCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  store: WalletsStore,
  secret?: string,
) {
  if (interaction.guildId !== guildId) {
    await privateReply(interaction, "This command is only available in the configured server.");
    return;
  }
  if (!hasWalletsCommandAccess(interaction)) {
    await privateReply(
      interaction,
      "Only Collab Managers or members with moderation permissions can use this command.",
    );
    return;
  }

  let userIds: string[];
  let network: WalletsNetwork;
  let format: WalletsOutputFormat;
  try {
    userIds = parseWalletMemberMentions(
      interaction.options.getString("members", true),
    );
    const selectedNetwork = interaction.options.getString("wallet_type", true);
    const selectedFormat = interaction.options.getString("format", true);
    if (!isWalletNetwork(selectedNetwork)) {
      throw new WalletsInputError("Choose EVM, SOL, or BTC.");
    }
    if (
      selectedFormat !== "copiable" &&
      selectedFormat !== "spreadsheet"
    ) {
      throw new WalletsInputError("Choose Copiable or Spreadsheet.");
    }
    network = selectedNetwork;
    format = selectedFormat;
  } catch (error) {
    await privateReply(
      interaction,
      error instanceof WalletsInputError
        ? error.message
        : "The selected wallet options are invalid.",
    );
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const options = getOptions(interaction);
    const members = await fetchSelectedMembers(client, guildId, userIds);
    const accounts = await store.getLatestForUsers(userIds);
    const rows = await resolveWalletRows(
      userIds,
      members,
      accounts,
      network,
      options,
      secret,
    );

    if (format === "spreadsheet") {
      const file = await buildWalletsSpreadsheet(rows, options);
      const attachment = new AttachmentBuilder(file, {
        name: `wallets-${network}.xlsx`,
      });
      await interaction.editReply({
        content: `Private ${network.toUpperCase()} wallet spreadsheet (${rows.length} member${rows.length === 1 ? "" : "s"}).`,
        files: [attachment],
        allowedMentions: { parse: [] },
      });
      return;
    }

    const chunks = splitPrivateOutput(buildCopiableOutput(rows, options));
    await interaction.editReply({
      content: chunks[0] ?? "No member details were selected.",
      allowedMentions: { parse: [] },
    });
    for (const chunk of chunks.slice(1)) {
      await interaction.followUp({
        content: chunk,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
  } catch (error) {
    const message = error instanceof WalletsInputError
      ? error.message
      : error instanceof LinkedAccountsEncryptionError
        ? "Secure wallet lookup is not configured. Contact an administrator."
        : "Wallet records could not be read safely. No wallet details were returned.";
    try {
      await interaction.editReply({
        content: message,
        files: [],
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
    } catch {
      // Never pass private wallet-query or attachment errors to shared bot logs.
    }
  }
}
