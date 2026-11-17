import { and, eq, sql, sum } from "drizzle-orm";
import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Logger } from "pino";
import {
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalanceTransactionsTable,
  alphaBalancesTable,
  db,
} from "@workspace/db";
import {
  hasAuthorizedStaffPermissions,
  staffDefaultMemberPermissions,
} from "./staff-permissions";
import { embedBorderColor } from "./embed-theme";

export const maxAlphaBalance = 2_147_483_647;
const ownerIdPattern = /^\d{17,20}$/;

export type BalanceAdjustmentDirection = "add" | "remove";

export class BalanceAdjustmentError extends Error {
  constructor(
    message: string,
    readonly code: "invalid_amount" | "insufficient_balance" | "balance_limit",
  ) {
    super(message);
    this.name = "BalanceAdjustmentError";
  }
}

export function buildUserBalanceEmbed(balance: number, username: string) {
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("👑 Your Alpha$ Balance")
    .addFields({ name: "Balance", value: `${balance.toLocaleString()} Alpha$` })
    .setFooter({ text: `AlphaCollective Economy • ${username}` });
}

export function buildBalanceGrantEmbed(input: {
  recipientId: string;
  amount: number;
  newBalance: number;
  reason?: string | null;
}) {
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("👑 Alpha$ Granted")
    .addFields(
      { name: "Recipient", value: `<@${input.recipientId}>` },
      { name: "Amount", value: `+${input.amount.toLocaleString()} Alpha$` },
      { name: "New Balance", value: `${input.newBalance.toLocaleString()} Alpha$` },
    );
  const reason = input.reason?.trim();
  if (reason) embed.addFields({ name: "Reason", value: reason });
  return embed.setFooter({ text: "AlphaCollective Economy" });
}

export function buildBalanceAdjustmentFailureEmbed(message: string) {
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("👑 Alpha$ Adjustment Failed")
    .setDescription(message)
    .setFooter({ text: "AlphaCollective Economy" });
}

export function getConfiguredBotOwnerId(): string | undefined {
  const ownerId = process.env["BOT_OWNER_ID"]?.trim();
  return ownerId && ownerIdPattern.test(ownerId) ? ownerId : undefined;
}

export function isBalanceCommandOwner(
  userId: string,
  configuredOwnerId: string | undefined = getConfiguredBotOwnerId(),
): boolean {
  return Boolean(
    configuredOwnerId &&
      ownerIdPattern.test(configuredOwnerId) &&
      userId === configuredOwnerId,
  );
}

export function isBalanceAdjustmentCommand(
  commandName: string,
  subcommand?: string | null,
) {
  return (
    commandName === "addbalance" ||
    commandName === "removebalance" ||
    (commandName === "remove" && subcommand === "balance")
  );
}

function makeBalanceAdjustmentCommand(
  name: "addbalance" | "removebalance",
  description: string,
) {
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setDefaultMemberPermissions(staffDefaultMemberPermissions)
    .addUserOption((option) =>
      option
        .setName("member")
        .setDescription("Server member whose Alpha$ balance to adjust")
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("amount")
        .setDescription("Positive whole number of Alpha$")
        .setMinValue(1)
        .setMaxValue(maxAlphaBalance)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("reason")
        .setDescription("Optional note saved to the transaction history")
        .setMaxLength(500)
        .setRequired(false),
    )
    .toJSON();
}

export function ownerBalanceCommands() {
  const removeBalanceGroup = new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Remove Alpha$ from a server member.")
    .setDefaultMemberPermissions(staffDefaultMemberPermissions)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("balance")
        .setDescription("Remove Alpha$ from a server member.")
        .addUserOption((option) =>
          option
            .setName("member")
            .setDescription("Server member whose Alpha$ balance to adjust")
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("amount")
            .setDescription("Positive whole number of Alpha$")
            .setMinValue(1)
            .setMaxValue(maxAlphaBalance)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("reason")
            .setDescription("Optional note saved to the transaction history")
            .setMaxLength(500)
            .setRequired(false),
        ),
    )
    .toJSON();
  return [
    makeBalanceAdjustmentCommand(
      "addbalance",
      "Add Alpha$ to a server member (staff only).",
    ),
    makeBalanceAdjustmentCommand(
      "removebalance",
      "Remove Alpha$ from a server member (staff only).",
    ),
    removeBalanceGroup,
  ];
}

export function mergeRemoveBalanceOptions<T extends {
  name: string;
  type: number;
}>(current: T[] | undefined, balanceOption: T): T[] {
  const options = current ?? [];
  const collision = options.find(
    (option) => option.name === "balance" && option.type !== 1,
  );
  if (collision) {
    throw new Error("The existing /remove balance option conflicts with a command group.");
  }
  const index = options.findIndex(
    (option) => option.name === "balance" && option.type === 1,
  );
  if (index < 0) return [...options, balanceOption];
  return options.map((option, optionIndex) =>
    optionIndex === index ? balanceOption : option,
  );
}

export async function adjustAlphaBalance(input: {
  guildId: string;
  userId: string;
  actorId: string;
  direction: BalanceAdjustmentDirection;
  amount: number;
  reason?: string | null;
}) {
  if (
    !Number.isSafeInteger(input.amount) ||
    input.amount <= 0 ||
    input.amount > maxAlphaBalance
  ) {
    throw new BalanceAdjustmentError(
      "Amount must be a positive whole number of Alpha$.",
      "invalid_amount",
    );
  }

  const reason = input.reason?.trim() || null;
  if (reason && reason.length > 500) {
    throw new BalanceAdjustmentError(
      "The reason must be 500 characters or fewer.",
      "invalid_amount",
    );
  }

  return db.transaction(async (tx) => {
    await tx
      .insert(alphaBalancesTable)
      .values({ guildId: input.guildId, userId: input.userId, balance: 0 })
      .onConflictDoNothing();

    const [balanceRow] = await tx
      .select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, input.guildId),
          eq(alphaBalancesTable.userId, input.userId),
        ),
      )
      .for("update");

    if (!balanceRow) {
      throw new Error("Could not initialize the member's Alpha$ balance.");
    }

    const balanceBefore = balanceRow.balance;
    if (
      input.direction === "remove" &&
      balanceBefore < input.amount
    ) {
      throw new BalanceAdjustmentError(
        "The member does not have enough available Alpha$ to remove that amount.",
        "insufficient_balance",
      );
    }

    const balanceAfter =
      input.direction === "add"
        ? balanceBefore + input.amount
        : balanceBefore - input.amount;
    const [reservedRecord] = await tx
      .select({ amount: sum(alphaAuctionBidsTable.amount) })
      .from(alphaAuctionBidsTable)
      .innerJoin(alphaAuctionsTable, eq(alphaAuctionBidsTable.auctionId, alphaAuctionsTable.id))
      .where(and(
        eq(alphaAuctionsTable.guildId, input.guildId),
        eq(alphaAuctionBidsTable.userId, input.userId),
        eq(alphaAuctionBidsTable.status, "active"),
      ));
    const reservedBalance = Number(reservedRecord?.amount ?? 0);
    if (balanceAfter + reservedBalance > maxAlphaBalance) {
      throw new BalanceAdjustmentError(
        "That addition would exceed the maximum supported Alpha$ balance.",
        "balance_limit",
      );
    }

    await tx
      .update(alphaBalancesTable)
      .set({ balance: balanceAfter })
      .where(
        and(
          eq(alphaBalancesTable.guildId, input.guildId),
          eq(alphaBalancesTable.userId, input.userId),
        ),
      );

    await tx.insert(alphaBalanceTransactionsTable).values({
      guildId: input.guildId,
      userId: input.userId,
      actorId: input.actorId,
      direction: input.direction,
      amount: input.amount,
      balanceBefore,
      balanceAfter,
      reason,
    });

    return { balanceBefore, balanceAfter, reservedBalance };
  });
}

export async function handleOwnerBalanceCommand(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  dependencies: {
    adjust?: typeof adjustAlphaBalance;
    logger?: Pick<Logger, "error">;
  } = {},
) {
  if (!hasAuthorizedStaffPermissions(interaction.memberPermissions)) {
    await interaction.reply({
      content: "Only authorized staff with moderation permissions can use this command.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Balance adjustments are only available in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const direction: BalanceAdjustmentDirection =
    interaction.commandName === "addbalance" ? "add" : "remove";
  if (direction === "add") await interaction.deferReply();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const memberUser = interaction.options.getUser("member", true);
  const member = await interaction.guild?.members
    .fetch(memberUser.id)
    .catch(() => null);
  if (!member) {
    const message = "Choose a member who is currently in the configured server.";
    await interaction.editReply(direction === "add"
      ? { embeds: [buildBalanceAdjustmentFailureEmbed(message)] }
      : message);
    return;
  }

  const amount = interaction.options.getInteger("amount", true);
  const reason = interaction.options.getString("reason")?.trim() || null;

  let adjustment: Awaited<ReturnType<typeof adjustAlphaBalance>>;
  try {
    adjustment = await (dependencies.adjust ?? adjustAlphaBalance)({
      guildId,
      userId: member.id,
      actorId: interaction.user.id,
      direction,
      amount,
      reason,
    });
  } catch (error) {
    if (!(error instanceof BalanceAdjustmentError)) {
      dependencies.logger?.error(
        { err: error, guildId, userId: interaction.user.id },
        "Alpha$ balance adjustment failed.",
      );
    }
    const message = error instanceof BalanceAdjustmentError
      ? error.message
      : "The balance adjustment could not be completed. Check its current status before retrying.";
    await interaction.editReply(direction === "add"
      ? { embeds: [buildBalanceAdjustmentFailureEmbed(message)] }
      : message);
    return;
  }

  const totalBalance = adjustment.balanceAfter + adjustment.reservedBalance;
  if (direction === "add") {
    await interaction.editReply({
      embeds: [buildBalanceGrantEmbed({
        recipientId: member.id,
        amount,
        newBalance: totalBalance,
        reason,
      })],
      allowedMentions: { parse: [] },
    });
  } else {
    await interaction.editReply(
      `Removed **${amount.toLocaleString()} Alpha$** from <@${member.id}>. Updated total balance: **${totalBalance.toLocaleString()} Alpha$**.`,
    );
  }
}
