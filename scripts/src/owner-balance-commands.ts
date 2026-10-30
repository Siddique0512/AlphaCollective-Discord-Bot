import { and, eq, sql, sum } from "drizzle-orm";
import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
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
        "The member does not have enough available Alpha$ to remove that amount. Active auction bids remain reserved.",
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
        "That addition would exceed the maximum supported Alpha$ balance, including reserved bids.",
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

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const memberUser = interaction.options.getUser("member", true);
  const member = await interaction.guild?.members
    .fetch(memberUser.id)
    .catch(() => null);
  if (!member) {
    await interaction.editReply(
      "Choose a member who is currently in the configured server.",
    );
    return;
  }

  const direction: BalanceAdjustmentDirection =
    interaction.commandName === "addbalance" ? "add" : "remove";
  const amount = interaction.options.getInteger("amount", true);
  const reason = interaction.options.getString("reason")?.trim() || null;

  try {
    const adjustment = await adjustAlphaBalance({
      guildId,
      userId: member.id,
      actorId: interaction.user.id,
      direction,
      amount,
      reason,
    });

    const reservedBalance = adjustment.reservedBalance;
    const actionPastTense = direction === "add" ? "Added" : "Removed";

    await interaction.editReply(
      `${actionPastTense} **${amount.toLocaleString()} Alpha$** ${
        direction === "add" ? "to" : "from"
      } <@${member.id}>. Updated total balance: **${(
        adjustment.balanceAfter + reservedBalance
      ).toLocaleString()} Alpha$** (${adjustment.balanceAfter.toLocaleString()} available, ${reservedBalance.toLocaleString()} reserved by active auction bids).`,
    );
  } catch (error) {
    if (error instanceof BalanceAdjustmentError) {
      await interaction.editReply(error.message);
      return;
    }
    throw error;
  }
}
