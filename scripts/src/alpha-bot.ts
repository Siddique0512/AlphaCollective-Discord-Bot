import { and, eq, inArray, sum } from "drizzle-orm";
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
} from "discord.js";
import {
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalancesTable,
  db,
  pool,
} from "@workspace/db";
import { selectMarketplaceSettingsItem, saveMarketplaceSettings } from "./marketplace-settings";
import {
  buildLeaderboardMessage,
  createLeaderboardMemberLoader,
  leaderboardButtonPrefix,
} from "./alpha-leaderboard-view";
import {
  embedTitleCommand,
  handleEmbedTitleCommand,
} from "./embed-command";
import {
  handleAuctionButton,
  handleAuctionCommand,
  handleAuctionModal,
  registerAuctionCommand,
  startAuctionMaintenance,
} from "./auction-discord";
import { auctionButtonPrefix } from "./auction-view";
import {
  buildUserBalanceEmbed,
  getConfiguredBotOwnerId,
  handleOwnerBalanceCommand,
  isBalanceAdjustmentCommand,
  ownerBalanceCommands,
} from "./owner-balance-commands";
import {
  handleRaidButton,
  handleRaidCommand,
  handleRaidDecisionButton,
  handleRaidEntriesButton,
  handleRaidModal,
  handleRaidRejectModal,
  handleRaidSubmitButton,
  registerRaidCommand,
  startRaidMaintenance,
} from "./raid-discord";
import { raidButtonPrefix } from "./raid-view";

import { createBotLogger } from "./bot-logging";
import { acquireBotInstanceLock } from "./bot-instance-lock";
import { inspectProductionDatabase } from "./production-preflight";
import { startMintAlerts } from "./mint-worker";
import {
  syncRetiredCommands,
  syncStaffCommandPermissions,
} from "./command-retirement";
import { chatRewardIntents, startChatRewards } from "./chat-reward-listener";
import { startTesseraDailyMints } from "./tessera-daily-mints";
import {
  createTesseraMintStore,
  handleMintsAutocomplete,
  handleMintsEditCommand,
  handleMintsEditModal,
  registerMintsCommand,
} from "./tessera-mints-command";
import {
  handleRaidsLeaderboardButton,
  handleRaidsLeaderboardCommand,
  raidsLeaderboardButtonPrefix,
  registerRaidsLeaderboardCommand,
} from "./raids-leaderboard";
import {
  handleMarketplaceAutocomplete,
  handleMarketplaceItemSelect,
  handleMarketplaceButton,
  handleMarketplaceCommand,
  handleMarketplaceModal,
  handleMarketplaceRemoveSelect,
  marketplaceButtonPrefix,
  routeMarketplaceItemsSelect,
  registerMarketplaceCommand,
  startMarketplaceMaintenance,
} from "./marketplace-discord";
import {
  collectWalletPrefix,
  createCollectWalletStore,
  handleCollectWalletButton,
  handleCollectWalletModal,
  startCollectWalletMaintenance,
} from "./collect-wallet";
import { assertCollectWalletEncryptionReady } from "./collect-wallet-crypto";
import { assertLinkedAccountsEncryptionReady } from "./linked-accounts-crypto";
import {
  collabButtonPrefix,
  collabDeleteCancelId,
  collabDeleteConfirmId,
  handleCheckIfCmReachedOutCommand,
  handleCollabStatusButton,
  handleCollabStatusCommand,
  handleCollabStatusSelect,
  handleDeleteCollabsInformationButton,
  handleDeleteCollabsInformationCommand,
  handleSubmitCollabCommand,
  registerCollabCommands,
} from "./collab-discord";
import {
  collabTargetPrefix,
  handleCollabTargetButton,
  handleCollabTargetModal,
  handleCollabTargetSetupCommand,
  reconcileCollabTargetEmbed,
  refreshCollabTargetEmbedAfterStatus,
  syncCollabTargetEmbed,
} from "./collab-targets-discord";
import { PostgresCollabTargetStore } from "./collab-targets-store";
import { PostgresCollabStore } from "./collab-store";
import { collabTargetDatabaseDiagnostic } from "./collab-targets-diagnostics";
import {
  collabSubmissionChannelEnv,
  isValidCollabChannelId,
} from "./collab-domain";
import { handleWalletsCommand, registerWalletsCommand } from "./wallets-command";
import { PostgresWalletsStore } from "./wallets-store";
import {
  memberWelcomeDestinationChannelId,
  sendHumanMemberWelcome,
} from "./member-welcome";
import {
  handleLinkedAccountsButton,
  handleLinkedAccountsModal,
  linkedAccountsEditButtonId,
  linkedAccountsInformationButtonId,
  linkedAccountsModalId,
} from "./linked-accounts-interactions";

const logger = createBotLogger();
const insertBatchSize = 500;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be configured.`);
  }
  return value;
}

const token = requiredEnv("DISCORD_BOT_TOKEN");
const clientId = requiredEnv("DISCORD_CLIENT_ID");
const guildId = requiredEnv("DISCORD_GUILD_ID");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, ...chatRewardIntents],
});
let stopAuctionMaintenance: (() => void) | undefined;
let stopRaidMaintenance: (() => void) | undefined;
let stopMintAlerts: (() => Promise<void>) | undefined;
let stopChatRewards: (() => Promise<void>) | undefined;
let stopTesseraDailyMints: (() => Promise<void>) | undefined;
let stopMarketplaceMaintenance: (() => void) | undefined;
let stopCollectWalletMaintenance: (() => void) | undefined;
let wakeAuctionMaintenance: () => void = () => {};
let wakeRaidMaintenance: () => void = () => {};
let wakeMarketplaceMaintenance: () => void = () => {};
let wakeCollectWalletMaintenance: () => void = () => {};
let releaseInstanceLock: (() => void) | undefined;
const gatewayStartupAbort = new AbortController();
let startupStage = "module initialization";

function dispatchInteraction(
  interaction: Interaction,
  action: () => Promise<unknown>,
) {
  void action().catch(async (error: unknown) => {
    logger.error(
      { err: error, userId: interaction.user.id },
      "Unhandled interaction handler failure.",
    );
    if (!interaction.isRepliable()) return;
    const payload = {
      content: "That action could not be completed. Check its current status before retrying.",
      flags: MessageFlags.Ephemeral as const,
    };
    try {
      if (interaction.deferred) {
        await interaction.editReply({ content: payload.content });
      }
      else if (interaction.replied) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch {
      // Discord may have expired the interaction token; the failure is already logged.
    }
  });
}

function balanceCommand() {
  return new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Show your current Alpha$ balance.")
    .toJSON();
}

function leaderboardCommand() {
  return new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("Show the top Alpha$ balances in this server.")
    .toJSON();
}

async function registerBalanceCommand() {
  const rest = new REST({ version: "10" }).setToken(token);
  const collectionRoute = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(
    collectionRoute,
  )) as APIApplicationCommand[];
  const existingBalanceCommand = commands.find(
    (command) => command.name === "balance",
  );
  const body = balanceCommand();

  if (existingBalanceCommand) {
    await rest.patch(
      Routes.applicationGuildCommand(
        clientId,
        guildId,
        existingBalanceCommand.id,
      ),
      { body },
    );
    logger.info({ guildId }, "Updated the /balance command.");
    return;
  }

  await rest.post(collectionRoute, { body });
  logger.info({ guildId }, "Added the /balance command.");
}

async function registerLeaderboardCommand() {
  const rest = new REST({ version: "10" }).setToken(token);
  const collectionRoute = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(
    collectionRoute,
  )) as APIApplicationCommand[];
  const existingLeaderboardCommand = commands.find(
    (command) => command.name === "leaderboard",
  );
  const body = leaderboardCommand();

  if (existingLeaderboardCommand) {
    await rest.patch(
      Routes.applicationGuildCommand(
        clientId,
        guildId,
        existingLeaderboardCommand.id,
      ),
      { body },
    );
    logger.info({ guildId }, "Updated the /leaderboard command.");
    return;
  }

  await rest.post(collectionRoute, { body });
  logger.info({ guildId }, "Added the /leaderboard command.");
}

async function registerOwnerBalanceCommands() {
  const rest = new REST({ version: "10" }).setToken(token);
  const collectionRoute = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(
    collectionRoute,
  )) as APIApplicationCommand[];

  for (const body of ownerBalanceCommands()) {
    const existingCommand = commands.find(
      (command) => command.name === body.name,
    );
    if (existingCommand) {
      await rest.patch(
        Routes.applicationGuildCommand(
          clientId,
          guildId,
          existingCommand.id,
        ),
        { body },
      );
    } else {
      await rest.post(collectionRoute, { body });
    }
    logger.info({ guildId, commandName: body.name }, "Registered staff-only balance command.");
  }
}

async function reconcileEmbedCommands() {
  const rest = new REST({ version: "10" }).setToken(token);
  const guildRoute = Routes.applicationGuildCommands(clientId, guildId);
  const scopes = [
    {
      name: "server",
      collectionRoute: guildRoute,
      commandRoute: (commandId: string) =>
        Routes.applicationGuildCommand(clientId, guildId, commandId),
    },
    {
      name: "global",
      collectionRoute: Routes.applicationCommands(clientId),
      commandRoute: (commandId: string) =>
        Routes.applicationCommand(clientId, commandId),
    },
  ];
  const embedTitleBody = embedTitleCommand().toJSON();
  let serverEmbedTitleExists = false;

  for (const scope of scopes) {
    const commands = (await rest.get(
      scope.collectionRoute,
    )) as APIApplicationCommand[];

    for (const command of commands.filter(
      (item) => item.name === "embed" && item.type === 1,
    )) {
      await rest.delete(scope.commandRoute(command.id));
      logger.info({ scope: scope.name }, "Removed the /embed command.");
    }

    if (scope.name === "global") {
      for (const command of commands.filter(
        (item) => item.name === "embedtitle" && item.type === 1,
      )) {
        await rest.delete(scope.commandRoute(command.id));
        logger.info(
          { scope: scope.name },
          "Removed the duplicate global /embedtitle command.",
        );
      }
      continue;
    }

    const existingEmbedTitle = commands.find(
      (item) => item.name === "embedtitle" && item.type === 1,
    );
    for (const duplicate of commands.filter(
      (item) =>
        item.name === "embedtitle" &&
        item.type === 1 &&
        item.id !== existingEmbedTitle?.id,
    )) {
      await rest.delete(scope.commandRoute(duplicate.id));
      logger.info({ scope: scope.name }, "Removed a duplicate server /embedtitle command.");
    }

    if (existingEmbedTitle) {
      await rest.patch(scope.commandRoute(existingEmbedTitle.id), {
        body: embedTitleBody,
      });
      logger.info(
        { scope: scope.name },
        "Updated /embedtitle with optional title and text fields.",
      );
      if (scope.name === "server") {
        serverEmbedTitleExists = true;
      }
    }
  }

  if (!serverEmbedTitleExists) {
    await rest.post(guildRoute, { body: embedTitleBody });
    logger.info(
      { guildId },
      "Added the server /embedtitle command with optional title and text fields.",
    );
  }
}

async function ensureBalance(userId: string) {
  await db
    .insert(alphaBalancesTable)
    .values({ guildId, userId, balance: 0 })
    .onConflictDoNothing()}

const guildMembers = createLeaderboardMemberLoader(() => client.guilds.fetch(guildId));

async function seedGuildBalances() {
  const members = await guildMembers();
  const memberIds = [...members.keys()];

  for (let offset = 0; offset < memberIds.length; offset += insertBatchSize) {
    const rows = memberIds
      .slice(offset, offset + insertBatchSize)
      .map((userId) => ({ guildId, userId, balance: 0 }));

    await db.insert(alphaBalancesTable).values(rows).onConflictDoNothing();
  }

  logger.info(
    { guildId, memberCount: memberIds.length },
    "Initialized missing Alpha$ balances for server members.",
  );
}

async function handleBalanceCommand(
  interaction: ChatInputCommandInteraction,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Alpha$ balances are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await ensureBalance(interaction.user.id);
  const [record] = await db
    .select({ balance: alphaBalancesTable.balance })
    .from(alphaBalancesTable)
    .where(
      and(
        eq(alphaBalancesTable.guildId, guildId),
        eq(alphaBalancesTable.userId, interaction.user.id),
      ),
    )
    .limit(1);

  if (!record) {
    throw new Error("Balance row was not available after initialization.");
  }

  const [reservedRecord] = await db
    .select({ amount: sum(alphaAuctionBidsTable.amount) })
    .from(alphaAuctionBidsTable)
    .innerJoin(
      alphaAuctionsTable,
      eq(alphaAuctionBidsTable.auctionId, alphaAuctionsTable.id),
    )
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionsTable.status, "active"),
        eq(alphaAuctionBidsTable.userId, interaction.user.id),
        eq(alphaAuctionBidsTable.status, "active"),
      ),
    );
  const reservedBalance = Number(reservedRecord?.amount ?? 0);

  await interaction.reply({
    embeds: [
      buildUserBalanceEmbed(
        record.balance + reservedBalance,
        interaction.user.username,
      ),
    ],
  });
}

async function leaderboardMessage(ownerId: string, requestedPage: number) {
  const members = await guildMembers();
  const eligibleMemberIds = [...members.values()]
    .filter((member) => !member.user.bot)
    .map((member) => member.id);

  const rankedEntries =
    eligibleMemberIds.length === 0
      ? []
      : await (async () => {
          const [balances, reservedRows] = await Promise.all([
            db
              .select({
                userId: alphaBalancesTable.userId,
                balance: alphaBalancesTable.balance,
              })
              .from(alphaBalancesTable)
              .where(
                and(
                  eq(alphaBalancesTable.guildId, guildId),
                  inArray(alphaBalancesTable.userId, eligibleMemberIds),
                ),
              ),
            db
              .select({
                userId: alphaAuctionBidsTable.userId,
                amount: sum(alphaAuctionBidsTable.amount),
              })
              .from(alphaAuctionBidsTable)
              .innerJoin(
                alphaAuctionsTable,
                eq(alphaAuctionBidsTable.auctionId, alphaAuctionsTable.id),
              )
              .where(
                and(
                  eq(alphaAuctionsTable.guildId, guildId),
                  eq(alphaAuctionsTable.status, "active"),
                  eq(alphaAuctionBidsTable.status, "active"),
                  inArray(alphaAuctionBidsTable.userId, eligibleMemberIds),
                ),
              )
              .groupBy(alphaAuctionBidsTable.userId),
          ]);
          const totalByUser = new Map(
            balances.map((entry) => [entry.userId, entry.balance]),
          );
          for (const entry of reservedRows) {
            totalByUser.set(
              entry.userId,
              (totalByUser.get(entry.userId) ?? 0) + Number(entry.amount ?? 0),
            );
          }
          return [...members.values()]
            .filter((member) => !member.user.bot)
            .map((member) => ({
              userId: member.id,
              username: member.user.username,
              balance: totalByUser.get(member.id) ?? 0,
            }))
            .filter((entry) => entry.balance > 0)
            .sort(
              (a, b) =>
                b.balance - a.balance || a.userId.localeCompare(b.userId),
            )
            .slice(0, 100);
        })();

  return buildLeaderboardMessage(ownerId, rankedEntries, requestedPage);
}

async function main() {
  startupStage = "wallet encryption validation";
  assertCollectWalletEncryptionReady();
  assertLinkedAccountsEncryptionReady();
  if (process.env.NODE_ENV === "production") {
    if (!getConfiguredBotOwnerId()) throw new Error("A valid BOT_OWNER_ID is required in production.");
    startupStage = "read-only PostgreSQL production preflight";
    await inspectProductionDatabase(pool, guildId);
  }
  startupStage = "PostgreSQL single-instance lock";
  releaseInstanceLock = await acquireBotInstanceLock(
    await pool.connect(),
    clientId,
    () => {
      logger.fatal("Bot instance lock connection lost; stopping to prevent duplicate processing.");
      // Fail closed immediately: the database may grant the lock to a new process.
      process.exit(1);
    },
    {
      waitForRelease: process.env.ALPHA_WAIT_FOR_GATEWAY_LOCK === "true",
      signal: gatewayStartupAbort.signal,
      onWaiting: () => logger.info(
        "Waiting for the previous production gateway to release its database lock. No Discord connection or maintenance tasks have started.",
      ),
    },
  );
  gatewayStartupAbort.signal.throwIfAborted();
  const ready = new Promise<void>((resolve) => {
    client.once(Events.ClientReady, () => resolve());
  });

  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id !== guildId) return;

    void sendHumanMemberWelcome(member, async (payload) => {
      const channel = await client.channels.fetch(memberWelcomeDestinationChannelId);
      if (!channel?.isSendable()) {
        logger.error(
          { guildId, channelId: memberWelcomeDestinationChannelId },
          "Could not send a member welcome because the configured channel is unavailable or not sendable.",
        );
        return;
      }
      await channel.send(payload);
    }).catch((error: unknown) => {
      logger.error(
        { err: error, guildId, channelId: memberWelcomeDestinationChannelId, userId: member.id },
        "Could not send the new member welcome message.",
      );
    });

    void ensureBalance(member.id).catch((error: unknown) => {
      logger.error(
        { err: error, guildId, userId: member.id },
        "Could not initialize a new member's Alpha$ balance.",
      );
    });
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "wallets"
    ) {
      dispatchInteraction(interaction, () =>
        handleWalletsCommand(
          interaction,
          client,
          guildId,
          new PostgresWalletsStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId === linkedAccountsEditButtonId ||
        interaction.customId === linkedAccountsInformationButtonId)
    ) {
      dispatchInteraction(interaction, () =>
        handleLinkedAccountsButton(
          interaction,
          guildId,
          new PostgresWalletsStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId === linkedAccountsModalId
    ) {
      dispatchInteraction(interaction, () =>
        handleLinkedAccountsModal(
          interaction,
          guildId,
          new PostgresWalletsStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "collab" &&
      interaction.options.getSubcommandGroup(false) === "target" &&
      interaction.options.getSubcommand(false) === "setup"
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabTargetSetupCommand(
          interaction,
          client,
          guildId,
          new PostgresCollabTargetStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "submitcollab"
    ) {
      dispatchInteraction(interaction, () =>
        handleSubmitCollabCommand(
          interaction,
          client,
          guildId,
          new PostgresCollabStore(pool),
          logger,
          undefined,
          async () => {
            await syncCollabTargetEmbed(
              client,
              new PostgresCollabTargetStore(pool),
              guildId,
            );
          },
        ),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "collabstatus"
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabStatusCommand(
          interaction,
          guildId,
          new PostgresCollabStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "checkifcmreachedout"
    ) {
      dispatchInteraction(interaction, () =>
        handleCheckIfCmReachedOutCommand(
          interaction,
          guildId,
          new PostgresCollabStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "deletecollabsinformation"
    ) {
      dispatchInteraction(interaction, () =>
        handleDeleteCollabsInformationCommand(interaction, guildId),
      );
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${collabButtonPrefix}:status:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabStatusButton(
          interaction,
          guildId,
          new PostgresCollabStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId.startsWith(`${collabButtonPrefix}:status-select:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabStatusSelect(
          interaction,
          guildId,
          new PostgresCollabStore(pool),
          async () => {
            await refreshCollabTargetEmbedAfterStatus(
              client,
              new PostgresCollabTargetStore(pool),
              guildId,
              logger,
            );
          },
        ),
      );
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${collabTargetPrefix}:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabTargetButton(
          interaction,
          client,
          guildId,
          new PostgresCollabTargetStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId === `${collabTargetPrefix}:add-modal`
    ) {
      dispatchInteraction(interaction, () =>
        handleCollabTargetModal(
          interaction,
          client,
          guildId,
          new PostgresCollabTargetStore(pool),
        ),
      );
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId === collabDeleteConfirmId ||
        interaction.customId === collabDeleteCancelId)
    ) {
      dispatchInteraction(interaction, () =>
        handleDeleteCollabsInformationButton(
          interaction,
          new PostgresCollabStore(pool),
          guildId,
        ),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${collectWalletPrefix}:form:`)
    ) {
      dispatchInteraction(interaction, async () => {
        try {
          await handleCollectWalletModal(
            interaction,
            client,
            guildId,
            createCollectWalletStore(pool),
            logger,
          );
        } finally {
          wakeCollectWalletMaintenance();
        }
      });
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${collectWalletPrefix}:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleCollectWalletButton(
          interaction,
          client,
          guildId,
          createCollectWalletStore(pool),
          logger,
        ),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith("tessera-daily-edit:")
    ) {
      dispatchInteraction(interaction, () =>
        handleMintsEditModal(
          interaction,
          client,
          guildId,
          createTesseraMintStore(pool),
          logger,
        ),
      );
      return;
    }

    if (interaction.isAutocomplete() && interaction.commandName === "mints") {
      dispatchInteraction(interaction, () =>
        handleMintsAutocomplete(interaction, guildId, createTesseraMintStore(pool)),
      );
      return;
    }

    if (interaction.isAutocomplete() && interaction.commandName === "marketplace") {
      dispatchInteraction(interaction, () =>
        handleMarketplaceAutocomplete(interaction, guildId),
      );
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === "mints") {
      dispatchInteraction(interaction, () =>
        handleMintsEditCommand(interaction, guildId),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "marketplace"
    ) {
      dispatchInteraction(interaction, () =>
        handleMarketplaceCommand(interaction, client, guildId, logger));
      return;
    }

    if (routeMarketplaceItemsSelect(interaction, (selection) => {
      dispatchInteraction(selection, async () => {
        try {
          await handleMarketplaceItemSelect(selection, guildId);
        } finally {
          wakeMarketplaceMaintenance();
        }
      });
    })) {
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith(`${marketplaceButtonPrefix}:settings:select:`)) {
      dispatchInteraction(interaction, () => selectMarketplaceSettingsItem(interaction, guildId));
      return;
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId.startsWith(`${marketplaceButtonPrefix}:remove-select:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleMarketplaceRemoveSelect(interaction, guildId),
      );
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${marketplaceButtonPrefix}:`)
    ) {
      dispatchInteraction(interaction, async () => {
        try {
          await handleMarketplaceButton(interaction, client, guildId, logger);
        } finally {
          wakeMarketplaceMaintenance();
        }
      });
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(`${marketplaceButtonPrefix}:settings:save:`)) {
      dispatchInteraction(interaction, () => saveMarketplaceSettings(interaction, client, guildId, logger));
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${marketplaceButtonPrefix}:form:`)
    ) {
      dispatchInteraction(interaction, async () => {
        try {
          await handleMarketplaceModal(interaction, guildId);
        } finally {
          wakeMarketplaceMaintenance();
        }
      });
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "raid"
    ) {
      dispatchInteraction(interaction, async () => {
        try {
          await handleRaidCommand(interaction, guildId, logger);
        } finally {
          wakeRaidMaintenance();
        }
      });
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${raidsLeaderboardButtonPrefix}:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidsLeaderboardButton(interaction, guildId),
      );
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:verify:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidButton(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId.startsWith(`${raidButtonPrefix}:entries:`) ||
        interaction.customId.startsWith(`${raidButtonPrefix}:entries-page:`))
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidEntriesButton(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId.startsWith(`${raidButtonPrefix}:approve:`) ||
        interaction.customId.startsWith(`${raidButtonPrefix}:reject:`))
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidDecisionButton(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:submit:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidSubmitButton(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:proof:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidModal(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:reject-reason:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleRaidRejectModal(interaction, guildId, logger),
      );
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "auction"
    ) {
      dispatchInteraction(interaction, async () => {
        try {
          await handleAuctionCommand(interaction, client, guildId, logger);
        } finally {
          wakeAuctionMaintenance();
        }
      });
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${auctionButtonPrefix}:`)
    ) {
      dispatchInteraction(interaction, () =>
        handleAuctionButton(interaction, client, guildId, logger),
      );
      return;
    }

    if (
      interaction.isModalSubmit() &&
      (interaction.customId.startsWith(`${auctionButtonPrefix}:submit:`) ||
        // Winner-only wallet forms recheck the settled winner before saving.
        interaction.customId.startsWith(`${auctionButtonPrefix}:winner-submit:`))
    ) {
      dispatchInteraction(interaction, () =>
        handleAuctionModal(interaction, client, guildId, logger),
      );
      return;
    }

    if (interaction.isChatInputCommand()) {
      const commandHandler =
        interaction.commandName === "balance"
          ? handleBalanceCommand
          : interaction.commandName === "leaderboard"
            ? async (commandInteraction: ChatInputCommandInteraction) => {
                if (commandInteraction.guildId !== guildId) {
                  await commandInteraction.reply({
                    content:
                      "The Alpha$ leaderboard is only available in the configured server.",
                    flags: MessageFlags.Ephemeral,
                  });
                  return;
                }

                await commandInteraction.deferReply();
                await commandInteraction.editReply(
                  await leaderboardMessage(commandInteraction.user.id, 0),
                );
              }
            : interaction.commandName === "raids"
              ? (commandInteraction: ChatInputCommandInteraction) =>
                  handleRaidsLeaderboardCommand(commandInteraction, guildId)
            : interaction.commandName === "embedtitle"
              ? (commandInteraction: ChatInputCommandInteraction) =>
                  handleEmbedTitleCommand(commandInteraction, guildId)
              : isBalanceAdjustmentCommand(
                    interaction.commandName,
                    interaction.options.getSubcommand(false),
                  )
                ? (commandInteraction: ChatInputCommandInteraction) =>
                    handleOwnerBalanceCommand(commandInteraction, guildId, { logger })
              : undefined;

      if (!commandHandler) return;

      dispatchInteraction(interaction, () => commandHandler(interaction));
      return;
    }

    if (
      !interaction.isButton() ||
      !interaction.customId.startsWith(`${leaderboardButtonPrefix}:`)
    ) {
      return;
    }

    dispatchInteraction(interaction, () =>
      (async (buttonInteraction: ButtonInteraction) => {
      if (buttonInteraction.guildId !== guildId) {
        await buttonInteraction.reply({
          content:
            "The Alpha$ leaderboard is only available in the configured server.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const [, ownerId, requestedPageText] =
        buttonInteraction.customId.split(":");

      if (ownerId !== buttonInteraction.user.id) {
        await buttonInteraction.reply({
          content: "Only the person who opened this leaderboard can change pages.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const requestedPage = Number(requestedPageText);
      if (!Number.isInteger(requestedPage)) {
        await buttonInteraction.reply({
          content: "That leaderboard page is no longer valid. Run /leaderboard again.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await buttonInteraction.deferUpdate();
      try {
        const page = await leaderboardMessage(ownerId, requestedPage);
        await buttonInteraction.editReply({ ...page, content: null });
      } catch (error) {
        logger.error({ err: error, requestedPage }, "Leaderboard page update failed.");
        await buttonInteraction.followUp({
          content: "Couldn't load this page. Try again or run /leaderboard.",
          flags: MessageFlags.Ephemeral,
        }).catch(() => undefined);
      }
      })(interaction),
    );
  });

  startupStage = "chat-reward listener startup";
  stopChatRewards = await startChatRewards(client, guildId, logger);
  gatewayStartupAbort.signal.throwIfAborted();
  startupStage = "Discord Gateway login";
  await client.login(token);
  startupStage = "Discord Gateway ready event";
  await ready;
  startupStage = "post-login workers and command registration";
  try {
    await reconcileCollabTargetEmbed(
      client,
      new PostgresCollabTargetStore(pool),
      guildId,
    );
  } catch (error) {
    logger.error(
      { err: error, guildId, ...collabTargetDatabaseDiagnostic(error) },
      "Collab target reconciliation failed; existing bot features remain available.",
    );
  }
  try {
    stopTesseraDailyMints = await startTesseraDailyMints(client, pool, guildId, logger);
  } catch {
    logger.error("Tessera daily mints could not initialize; existing bot features remain available.");
  }
  await registerBalanceCommand();
  await registerLeaderboardCommand();
  await registerOwnerBalanceCommands();
  await reconcileEmbedCommands();
  await registerAuctionCommand(token, clientId, guildId);
  logger.info({ guildId }, "Registered the /auction command.");
  try {
    await registerMarketplaceCommand(token, clientId, guildId);
    logger.info({ guildId }, "Registered the /marketplace command.");
  } catch (error) {
    logger.error(
      { err: error, guildId },
      "Could not register /marketplace; other command definitions were preserved.",
    );
  }
  try {
    await registerCollabCommands(token, clientId, guildId);
    logger.info({ guildId }, "Registered the Collab workflow commands.");
  } catch (error) {
    logger.error(
      { err: error, guildId },
      "Could not register Collab commands; existing command definitions were preserved.",
    );
  }
  try {
    await registerWalletsCommand(token, clientId, guildId);
    logger.info({ guildId }, "Registered the /wallets command.");
  } catch {
    logger.error(
      { guildId },
      "Could not register /wallets; existing command definitions were preserved.",
    );
  }
  await registerRaidCommand(token, clientId, guildId);
  logger.info({ guildId }, "Registered the /raid command.");
  try {
    await registerMintsCommand(token, clientId, guildId);
    logger.info({ guildId }, "Registered the /mints edit command.");
  } catch (error) {
    logger.error({ err: error, guildId }, "Could not register the /mints command.");
  }
  try {
    await registerRaidsLeaderboardCommand(token, clientId, guildId);
    logger.info({ guildId }, "Registered the /raids leaderboard command.");
  } catch (error) {
    logger.error(
      { err: error, guildId },
      "Could not safely register /raids leaderboard; existing /raids command definitions were preserved.",
    );
  }
  try {
    await syncRetiredCommands(new REST({ version: "10" }).setToken(token), clientId, guildId, true);
  } catch {
    logger.error("Could not clean up retired commands; retry command synchronization without restarting another gateway.");
  }
  try {
    const staffCommandUpdates = await syncStaffCommandPermissions(
      new REST({ version: "10" }).setToken(token),
      clientId,
      guildId,
      true,
    );
    logger.info(
      { updatedCount: staffCommandUpdates.length },
      "Applied staff-only visibility to retained privileged commands.",
    );
  } catch (error) {
    logger.error({ err: error }, "Could not apply staff-only slash-command permissions.");
  }
  await seedGuildBalances();
  if (!getConfiguredBotOwnerId()) {
    logger.warn(
      "BOT_OWNER_ID is missing or invalid; production startup and preflight require a valid configured owner ID.",
    );
  }
  const auctionMaintenance = startAuctionMaintenance(client, guildId, logger);
  stopAuctionMaintenance = auctionMaintenance.stop;
  wakeAuctionMaintenance = auctionMaintenance.wake;
  const raidMaintenance = startRaidMaintenance(client, guildId, logger);
  stopRaidMaintenance = raidMaintenance.stop;
  wakeRaidMaintenance = raidMaintenance.wake;
  const marketplaceMaintenance = startMarketplaceMaintenance(client, guildId, logger);
  stopMarketplaceMaintenance = marketplaceMaintenance.stop;
  wakeMarketplaceMaintenance = marketplaceMaintenance.wake;
  const collectWalletMaintenance = startCollectWalletMaintenance(
    client,
    createCollectWalletStore(pool),
    guildId,
    logger,
  );
  stopCollectWalletMaintenance = collectWalletMaintenance.stop;
  wakeCollectWalletMaintenance = collectWalletMaintenance.wake;
  // Optional provider failures must not take balances, auctions, or raids offline.
  try {
    stopMintAlerts = await startMintAlerts(client, pool, guildId, logger);
  } catch {
    logger.error("Mint alerts could not initialize; existing bot features remain available. Check OpenSea key, network access, and alert tables.");
  }
  logger.info({ guildId }, "AlphaCollective bot is ready.");
  startupStage = "ready";
  process.send?.({ type: "alpha-bot-ready" });
}

let shutdownPromise: Promise<void> | undefined;
function shutdown(signal: string): Promise<void> {
  shutdownPromise ??= (async () => {
    logger.info({ signal }, "Stopping AlphaCollective bot.");
    gatewayStartupAbort.abort();
    stopAuctionMaintenance?.();
    stopRaidMaintenance?.();
    stopMarketplaceMaintenance?.();
    stopCollectWalletMaintenance?.();
    await stopMintAlerts?.();
    await stopTesseraDailyMints?.();
    await client.destroy();
    await stopChatRewards?.();
    releaseInstanceLock?.();
    await pool.end();
  })();
  return shutdownPromise;
}

process.once("SIGINT", () => {
  void shutdown("SIGINT").catch((err: unknown) => logger.error({ err }, "Bot shutdown failed."));
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM").catch((err: unknown) => logger.error({ err }, "Bot shutdown failed."));
});
if (process.send) {
  process.once("disconnect", () => {
    process.exitCode = 1;
    void shutdown("supervisor_disconnected").catch((err: unknown) =>
      logger.error({ err }, "Bot shutdown after supervisor loss failed."),
    );
  });
}

async function productionPreflight() {
  if (!getConfiguredBotOwnerId()) throw new Error("A valid BOT_OWNER_ID is required.");
  if (!isValidCollabChannelId(process.env[collabSubmissionChannelEnv])) {
    throw new Error("A valid COLLAB_SUBMISSIONS_CHANNEL_ID is required.");
  }
  assertCollectWalletEncryptionReady();
  assertLinkedAccountsEncryptionReady();
  const inspection = await inspectProductionDatabase(pool, guildId);
  const rest = new REST({ version: "10" }).setToken(token);
  const application = await rest.get(Routes.oauth2CurrentApplication()) as { id: string };
  if (application.id !== clientId) throw new Error("The Discord token does not match the configured application.");
  await rest.get(Routes.guild(guildId));
  logger.info(
    { ...inspection, discordCredentialsVerified: true, gatewayStarted: false, databaseWrites: false },
    "Production preflight passed against the supplied database. No gateway login or rewards were performed.",
  );
}

if (process.argv.includes("--preflight")) {
  try {
    await productionPreflight();
  } catch (err) {
    logger.error({ err }, "Production preflight failed; check credentials, copied economy tables, and connectivity.");
    process.exitCode = 1;
  } finally {
    await shutdown("preflight_complete");
  }
} else if (process.env.ALPHA_BOT_ENABLED === "false") {
  logger.info("Discord Gateway is disabled by ALPHA_BOT_ENABLED.");
  await pool.end();
} else void main().catch(async (error: unknown) => {
  if (gatewayStartupAbort.signal.aborted) return;
  logger.fatal(
    { err: error, guildId, startupStage },
    "AlphaCollective bot failed to start. Check the token, database, and Server Members / Message Content intents.",
  );
  await shutdown("startup_failure").catch((closeError: unknown) => {
    logger.error({ err: closeError }, "Could not close the database pool.");
  });
  process.exitCode = 1;
});
