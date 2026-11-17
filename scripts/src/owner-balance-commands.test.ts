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
  buildBalanceGrantEmbed,
  buildUserBalanceEmbed,
  handleOwnerBalanceCommand,
  isBalanceAdjustmentCommand,
  isBalanceCommandOwner,
  mergeRemoveBalanceOptions,
  maxAlphaBalance,
  ownerBalanceCommands,
} from "./owner-balance-commands";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { staffDefaultMemberPermissions } from "./staff-permissions";

const ownerId = "123456789012345678";

test("owner checks allow only the exact configured ID, regardless of permissions", () => {
  assert.equal(isBalanceCommandOwner(ownerId, ownerId), true);
  assert.equal(isBalanceCommandOwner("223456789012345678", ownerId), false);
  assert.equal(isBalanceCommandOwner(ownerId, undefined), false);
  assert.equal(isBalanceCommandOwner(ownerId, "invalid-owner-id"), false);
});

test("staff balance slash commands require a member and positive integer amount", () => {
  const commands = ownerBalanceCommands() as unknown as Array<{
    name: string;
    default_member_permissions?: string;
    options: Array<Record<string, unknown>>;
  }>;
  assert.deepEqual(commands.map((command) => command.name), [
    "addbalance",
    "removebalance",
    "remove",
  ]);

  for (const command of commands.slice(0, 2)) {
    assert.equal(command.default_member_permissions, String(staffDefaultMemberPermissions));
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

  const removeBalance = commands[2]!;
  assert.equal(removeBalance.default_member_permissions, String(staffDefaultMemberPermissions));
  const balanceSubcommand = removeBalance.options.find(
    (option) => (option as { name?: string }).name === "balance",
  ) as { options?: Array<{ name: string; required?: boolean }> } | undefined;
  assert.ok(balanceSubcommand);
  assert.deepEqual(
    balanceSubcommand.options?.map(({ name, required }) => [name, required]),
    [["member", true], ["amount", true], ["reason", false]],
  );
});

test("restoring /remove balance preserves any unrelated /remove subcommands", () => {
  const balance = { name: "balance", type: 1, description: "restored" };
  const other = { name: "other", type: 1, description: "unrelated" };
  assert.deepEqual(
    mergeRemoveBalanceOptions([other, { ...balance, description: "old" }], balance),
    [other, balance],
  );
  assert.deepEqual(mergeRemoveBalanceOptions([other], balance), [other, balance]);
  assert.throws(
    () => mergeRemoveBalanceOptions(
      [{ name: "balance", type: 2, description: "wrong command type" }],
      balance,
    ),
    /conflicts/,
  );
});

test("balance command routing does not capture unrelated /remove subcommands", () => {
  assert.equal(isBalanceAdjustmentCommand("addbalance"), true);
  assert.equal(isBalanceAdjustmentCommand("removebalance"), true);
  assert.equal(isBalanceAdjustmentCommand("remove", "balance"), true);
  assert.equal(isBalanceAdjustmentCommand("remove", "other"), false);
  assert.equal(isBalanceAdjustmentCommand("collect", "wallet"), false);
});

test("only staff permissions can execute balance adjustment commands", async () => {
  const replies: Array<Record<string, unknown>> = [];
  const interaction = {
    guildId: "guild",
    commandName: "addbalance",
    user: { id: "nonstaff" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    async reply(payload: Record<string, unknown>) {
      replies.push(payload);
    },
    options: {
      getUser() {
        throw new Error("unauthorized caller must be rejected before reading options");
      },
    },
  };
  await handleOwnerBalanceCommand(interaction as never, "guild");
  assert.equal(replies.length, 1);
  assert.equal(replies[0]?.flags, 64);
  assert.match(String(replies[0]?.content), /authorized staff/i);

  const staff = {
    ...interaction,
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
  };
  assert.equal(staff.memberPermissions.has(PermissionFlagsBits.ManageMessages), true);
});

test("/remove balance reuses the existing atomic removal handler", async () => {
  const replies: unknown[] = [];
  let direction = "";
  const interaction = {
    guildId: "guild",
    commandName: "remove",
    user: { id: "staff" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
    guild: { members: { async fetch() { return { id: "recipient" }; } } },
    options: {
      getUser() { return { id: "recipient" }; },
      getInteger() { return 15; },
      getString() { return "correction"; },
    },
    async deferReply() {},
    async editReply(payload: unknown) { replies.push(payload); },
  };
  await handleOwnerBalanceCommand(interaction as never, "guild", {
    async adjust(input) {
      direction = input.direction;
      return { balanceBefore: 40, balanceAfter: 25, reservedBalance: 0 };
    },
  });
  assert.equal(direction, "remove");
  assert.match(String(replies[0]), /Removed \*\*15 Alpha\$\*\*/);
});

test("balance displays use economy embeds without exposing reserved-bid details", () => {
  const own = buildUserBalanceEmbed(1_050, "guro").toJSON();
  assert.equal(own.title, "👑 Your Alpha$ Balance");
  assert.deepEqual(own.fields, [{ name: "Balance", value: "1,050 Alpha$" }]);
  assert.equal(own.footer?.text, "AlphaCollective Economy • guro");
  assert.doesNotMatch(JSON.stringify(own), /reserved|auction bid/i);

  const grant = buildBalanceGrantEmbed({
    recipientId: ownerId,
    amount: 1_000,
    newBalance: 1_050,
    reason: "Admin grant",
  }).toJSON();
  assert.equal(grant.title, "👑 Alpha$ Granted");
  assert.deepEqual(grant.fields?.map(({ name, value }) => [name, value]), [
    ["Recipient", `<@${ownerId}>`],
    ["Amount", "+1,000 Alpha$"],
    ["New Balance", "1,050 Alpha$"],
    ["Reason", "Admin grant"],
  ]);
  assert.equal(grant.footer?.text, "AlphaCollective Economy");
  assert.doesNotMatch(JSON.stringify(grant), /reserved|auction bid/i);

  const withoutReason = buildBalanceGrantEmbed({
    recipientId: ownerId,
    amount: 1,
    newBalance: 1,
  }).toJSON();
  assert.equal(withoutReason.fields?.some(({ name }) => name === "Reason"), false);
});

test("/addbalance returns a public grant embed and keeps its balance adjustment unchanged", async () => {
  const replies: unknown[] = [];
  let deferredArgs: unknown[] = [];
  const interaction = {
    guildId: "guild",
    commandName: "addbalance",
    user: { id: "staff" },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
    guild: { members: { async fetch(id: string) { return { id }; } } },
    options: {
      getUser() { return { id: ownerId }; },
      getInteger() { return 1_000; },
      getString() { return "Admin grant"; },
    },
    async deferReply(...args: unknown[]) { deferredArgs = args; },
    async editReply(payload: unknown) { replies.push(payload); },
  };
  let adjustmentInput: unknown;
  await handleOwnerBalanceCommand(interaction as never, "guild", {
    adjust: async (input) => {
      adjustmentInput = input;
      return { balanceBefore: 50, balanceAfter: 1_050, reservedBalance: 0 };
    },
  });
  assert.deepEqual(deferredArgs, []);
  assert.deepEqual(adjustmentInput, {
    guildId: "guild",
    userId: ownerId,
    actorId: "staff",
    direction: "add",
    amount: 1_000,
    reason: "Admin grant",
  });
  const payload = replies[0] as { embeds?: Array<{ data?: { title?: string } }>; flags?: number };
  assert.equal(payload.flags, undefined);
  assert.equal(payload.embeds?.[0]?.data?.title, "👑 Alpha$ Granted");
  assert.match(JSON.stringify(payload), /1,050 Alpha\$/);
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
