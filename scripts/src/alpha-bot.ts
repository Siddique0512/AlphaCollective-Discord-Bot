import { and, eq, inArray, sum } from "drizzle-orm";
import {
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import {
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalancesTable,
  db,
  pool,
} from "@workspace/db";
import pino from "pino";
import {
  buildLeaderboardMessage,
  leaderboardButtonPrefix,
} from "./alpha-leaderboard-view";
import {
  buildEmbedTitleMessage,
  embedTitleCommand,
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
  getConfiguredBotOwnerId,
  handleOwnerBalanceCommand,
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
} from "./raid-discord";
import { raidButtonPrefix } from "./raid-view";

const logger = pino({ level: process.env["LOG_LEVEL"] ?? "info" });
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
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});
let stopAuctionMaintenance: (() => void) | undefined;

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
    logger.info({ guildId, commandName: body.name }, "Registered owner-only balance command.");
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

async function seedGuildBalances() {
  const guild = await client.guilds.fetch(guildId);
  const members = await guild.members.fetch();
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
      ephemeral: true,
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
    content: `Your total balance is **${(record.balance + reservedBalance).toLocaleString()} Alpha$** (${record.balance.toLocaleString()} available, ${reservedBalance.toLocaleString()} reserved by active auction bids).`,
  });
}

async function handleEmbedTitleCommand(
  interaction: ChatInputCommandInteraction,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Embeds can only be sent in the configured server.",
      ephemeral: true,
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

async function leaderboardMessage(ownerId: string, requestedPage: number) {
  const guild = await client.guilds.fetch(guildId);
  const members = await guild.members.fetch();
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
  const ready = new Promise<void>((resolve) => {
    client.once(Events.ClientReady, () => resolve());
  });

  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id !== guildId) return;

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
      interaction.commandName === "raid"
    ) {
      void handleRaidCommand(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:verify:`)
    ) {
      void handleRaidButton(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId.startsWith(`${raidButtonPrefix}:entries:`) ||
        interaction.customId.startsWith(`${raidButtonPrefix}:entries-page:`))
    ) {
      void handleRaidEntriesButton(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isButton() &&
      (interaction.customId.startsWith(`${raidButtonPrefix}:approve:`) ||
        interaction.customId.startsWith(`${raidButtonPrefix}:reject:`))
    ) {
      void handleRaidDecisionButton(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:submit:`)
    ) {
      void handleRaidSubmitButton(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:proof:`)
    ) {
      void handleRaidModal(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${raidButtonPrefix}:reject-reason:`)
    ) {
      void handleRaidRejectModal(interaction, guildId, logger);
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "auction"
    ) {
      void handleAuctionCommand(interaction, client, guildId, logger);
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith(`${auctionButtonPrefix}:`)
    ) {
      void handleAuctionButton(interaction, client, guildId, logger);
      return;
    }

    if (
      interaction.isModalSubmit() &&
      interaction.customId.startsWith(`${auctionButtonPrefix}:submit:`)
    ) {
      void handleAuctionModal(interaction, client, guildId, logger);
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
                    ephemeral: true,
                  });
                  return;
                }

                await commandInteraction.deferReply();
                await commandInteraction.editReply(
                  await leaderboardMessage(commandInteraction.user.id, 0),
                );
              }
            : interaction.commandName === "embedtitle"
              ? handleEmbedTitleCommand
              : interaction.commandName === "addbalance" ||
                  interaction.commandName === "removebalance"
                ? (commandInteraction: ChatInputCommandInteraction) =>
                    handleOwnerBalanceCommand(commandInteraction, guildId)
              : undefined;

      if (!commandHandler) return;

      void commandHandler(interaction).catch(async (error: unknown) => {
        logger.error(
          { err: error, userId: interaction.user.id },
          "Could not process an Alpha$ command.",
        );

        const reply = {
          content: "I couldn't load that Alpha$ information. Please try again.",
          ephemeral: true,
        };

        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(reply).catch(() => undefined);
        } else {
          await interaction.reply(reply).catch(() => undefined);
        }
      });
      return;
    }

    if (
      !interaction.isButton() ||
      !interaction.customId.startsWith(`${leaderboardButtonPrefix}:`)
    ) {
      return;
    }

    void (async (buttonInteraction: ButtonInteraction) => {
      if (buttonInteraction.guildId !== guildId) {
        await buttonInteraction.reply({
          content:
            "The Alpha$ leaderboard is only available in the configured server.",
          ephemeral: true,
        });
        return;
      }

      const [, ownerId, requestedPageText] =
        buttonInteraction.customId.split(":");

      if (ownerId !== buttonInteraction.user.id) {
        await buttonInteraction.reply({
          content: "Only the person who opened this leaderboard can change pages.",
          ephemeral: true,
        });
        return;
      }

      const requestedPage = Number(requestedPageText);
      if (!Number.isInteger(requestedPage)) {
        await buttonInteraction.reply({
          content: "That leaderboard page is no longer valid. Run /leaderboard again.",
          ephemeral: true,
        });
        return;
      }

      await buttonInteraction.deferUpdate();
      await buttonInteraction.editReply(
        await leaderboardMessage(ownerId, requestedPage),
      );
    })(interaction).catch(async (error: unknown) => {
      logger.error(
        { err: error, userId: interaction.user.id },
        "Could not update the Alpha$ leaderboard.",
      );

      const reply = {
        content: "I couldn't update the leaderboard. Please try again.",
        ephemeral: true,
      };

      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply).catch(() => undefined);
      } else {
        await interaction.reply(reply).catch(() => undefined);
      }
    });
  });

  await client.login(token);
  await ready;
  await registerBalanceCommand();
  await registerLeaderboardCommand();
  await registerOwnerBalanceCommands();
  await reconcileEmbedCommands();
  await registerAuctionCommand(token, clientId, guildId);
  logger.info({ guildId }, "Registered the /auction command.");
  await registerRaidCommand(token, clientId, guildId);
  logger.info({ guildId }, "Registered the /raid command.");
  await seedGuildBalances();
  if (!getConfiguredBotOwnerId()) {
    logger.warn(
      "BOT_OWNER_ID is missing or invalid; owner-only balance commands will deny all users until configured.",
    );
  }
  stopAuctionMaintenance = startAuctionMaintenance(client, guildId, logger);
  logger.info({ guildId }, "AlphaCollective bot is ready.");
}

async function shutdown(signal: string) {
  logger.info({ signal }, "Stopping AlphaCollective bot.");
  stopAuctionMaintenance?.();
  client.destroy();
  await pool.end();
}

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void main().catch(async (error: unknown) => {
  logger.fatal(
    { err: error, guildId },
    "AlphaCollective bot failed to start. Check the token, database, and Server Members intent.",
  );
  client.destroy();
  await pool.end().catch((closeError: unknown) => {
    logger.error({ err: closeError }, "Could not close the database pool.");
  });
  process.exitCode = 1;
});
