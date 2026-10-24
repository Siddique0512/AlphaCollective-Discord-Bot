import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  alphaBalanceTransactionsTable,
  alphaBalancesTable,
  db,
  pool,
} from "@workspace/db";
import {
  adjustAlphaBalance,
  BalanceAdjustmentError,
  isBalanceCommandOwner,
  maxAlphaBalance,
  ownerBalanceCommands,
} from "./owner-balance-commands";

const ownerId = "123456789012345678";

test("owner checks allow only the exact configured ID, regardless of permissions", () => {
  assert.equal(isBalanceCommandOwner(ownerId, ownerId), true);
  assert.equal(isBalanceCommandOwner("223456789012345678", ownerId), false);
  assert.equal(isBalanceCommandOwner(ownerId, undefined), false);
  assert.equal(isBalanceCommandOwner(ownerId, "invalid-owner-id"), false);
});

test("owner balance slash commands require a member and positive integer amount", () => {
  const commands = ownerBalanceCommands() as unknown as Array<{
    name: string;
    options: Array<Record<string, unknown>>;
  }>;
  assert.deepEqual(
    commands.map((command) => command.name),
    ["addbalance", "removebalance"],
  );

  for (const command of commands) {
    assert.equal(
      command.options.find((option) => option.name === "member")?.required,
      true,
    );
    const amount = command.options.find((option) => option.name === "amount");
    assert.equal(amount?.required, true);
    assert.equal(amount?.min_value, 1);
    assert.equal(amount?.max_value, maxAlphaBalance);
    assert.equal(
      command.options.find((option) => option.name === "reason")?.required,
      false,
    );
  }
});

test("balance adjustments are atomic, logged, and cannot make a balance negative", async () => {
  const guildId = `owner-balance-test-${randomUUID()}`;
  const userId = "balance-adjustment-test-member";

  try {
    await db
      .insert(alphaBalancesTable)
      .values({ guildId, userId, balance: 100 });

    const added = await adjustAlphaBalance({
      guildId,
      userId,
      actorId: ownerId,
      direction: "add",
      amount: 25,
      reason: "Test grant",
    });
    assert.deepEqual(added, { balanceBefore: 100, balanceAfter: 125, reservedBalance: 0 });

    const removed = await adjustAlphaBalance({
      guildId,
      userId,
      actorId: ownerId,
      direction: "remove",
      amount: 30,
    });
    assert.deepEqual(removed, { balanceBefore: 125, balanceAfter: 95, reservedBalance: 0 });

    await assert.rejects(
      adjustAlphaBalance({
        guildId,
        userId,
        actorId: ownerId,
        direction: "remove",
        amount: 96,
      }),
      (error: unknown) =>
        error instanceof BalanceAdjustmentError &&
        error.code === "insufficient_balance",
    );
    await assert.rejects(
      adjustAlphaBalance({
        guildId,
        userId,
        actorId: ownerId,
        direction: "add",
        amount: maxAlphaBalance,
      }),
      (error: unknown) =>
        error instanceof BalanceAdjustmentError &&
        error.code === "balance_limit",
    );
    await assert.rejects(
      adjustAlphaBalance({
        guildId,
        userId,
        actorId: ownerId,
        direction: "add",
        amount: 0,
      }),
      (error: unknown) =>
        error instanceof BalanceAdjustmentError &&
        error.code === "invalid_amount",
    );

    const [balance] = await db
      .select({ amount: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, userId),
        ),
      );
    assert.equal(balance?.amount, 95);

    const transactions = await db
      .select()
      .from(alphaBalanceTransactionsTable)
      .where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    assert.equal(transactions.length, 2);
    assert.deepEqual(
      transactions.map((transaction) => ({
        direction: transaction.direction,
        amount: transaction.amount,
        balanceBefore: transaction.balanceBefore,
        balanceAfter: transaction.balanceAfter,
        actorId: transaction.actorId,
      })),
      [
        {
          direction: "add",
          amount: 25,
          balanceBefore: 100,
          balanceAfter: 125,
          actorId: ownerId,
        },
        {
          direction: "remove",
          amount: 30,
          balanceBefore: 125,
          balanceAfter: 95,
          actorId: ownerId,
        },
      ],
    );
    assert.equal(transactions[0]?.reason, "Test grant");
    assert.equal(transactions[1]?.reason, null);
  } finally {
    await db
      .delete(alphaBalanceTransactionsTable)
      .where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    await db
      .delete(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    await pool.end();
  }
});
