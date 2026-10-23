import { and, eq } from "drizzle-orm";
import {
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type ChatInputCommandInteraction,
} from "discord.js";
import { alphaBalancesTable, db, pool } from "@workspace/db";
import pino from "pino";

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

function balanceCommand() {
  return new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Show your current Alpha$ balance.")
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

async function ensureBalance(userId: string) {
  await db
    .insert(alphaBalancesTable)
    .values({ guildId, userId, balance: 0 })
    .onConflictDoNothing();
}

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

  await interaction.reply({
    content: `Your balance is **${record.balance.toLocaleString()} Alpha$**.`,
  });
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
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName !== "balance") return;

    void handleBalanceCommand(interaction).catch(async (error: unknown) => {
      logger.error(
        { err: error, userId: interaction.user.id },
        "Could not load an Alpha$ balance.",
      );

      const reply = {
        content: "I couldn't load your Alpha$ balance. Please try again.",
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
  await seedGuildBalances();
  logger.info({ guildId }, "AlphaCollective bot is ready.");
}

async function shutdown(signal: string) {
  logger.info({ signal }, "Stopping AlphaCollective bot.");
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
