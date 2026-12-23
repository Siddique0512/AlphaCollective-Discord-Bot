import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { MessageFlags, PermissionsBitField, PermissionFlagsBits, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import pino from "pino";
import {
  alphaAuctionBidsTable, alphaAuctionsTable, alphaBalancesTable,
  alphaBalanceTransactionsTable, alphaRaidRewardsTable, alphaRaidsTable, alphaTreasuriesTable,
  alphaTreasuryTransactionsTable, db, pool,
} from "@workspace/db";
import { createAuction, placeAuctionBid, cancelAuctionBid, settleAuction } from "./auction-service";
import { approveRaidSubmission, createRaid, editRaid, endExpiredRaids, getNextActiveRaidDeadline, getRaid, listRaidEntries, submitRaidProof, type RaidTask } from "./raid-service";
import {
  adjustAlphaBalance,
  BalanceAdjustmentError,
  handleOwnerBalanceCommand,
  maxAlphaBalance,
} from "./owner-balance-commands";
import {
  handleRaidCommand,
  handleRaidDecisionButton,
  handleRaidEntriesButton,
  handleRaidRejectModal,
  raidDmErrorCode,
} from "./raid-discord";
import { buildActiveRaidsMessage, raidButtonPrefix } from "./raid-view";
import { serializeBotError } from "./bot-logging";

after(async () => pool.end());

async function fixture(run: (guildId: string) => Promise<void>) {
  const guildId = `audit-test-${randomUUID()}`;
  try {
    await run(guildId);
  } finally {
    await db.delete(alphaRaidsTable).where(eq(alphaRaidsTable.guildId, guildId));
    await db.delete(alphaTreasuryTransactionsTable).where(eq(alphaTreasuryTransactionsTable.guildId, guildId));
    await db.delete(alphaAuctionsTable).where(eq(alphaAuctionsTable.guildId, guildId));
    await db.delete(alphaTreasuriesTable).where(eq(alphaTreasuriesTable.guildId, guildId));
    await db.delete(alphaBalanceTransactionsTable).where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    await db.delete(alphaBalancesTable).where(eq(alphaBalancesTable.guildId, guildId));
  }
}

const raidInput = (guildId: string) => ({
  guildId, creatorId: "test-staff", postUrl: "https://x.com/project/status/123456789",
  task: "LIKE+COMMENT" as RaidTask, reward: 10, totalPool: 30,
  endsAt: new Date(Date.now() + 3_600_000),
});
const auctionInput = (guildId: string) => ({
  guildId, creatorId: "test-staff", title: "Audit test", projectX: "Test",
  description: "Isolated automated test", spots: 1, spotType: "WL",
  endsAt: new Date(Date.now() + 3_600_000),
  imageUrl: null, rules: null, channelId: "test-channel",
});

test("raid expiry is idempotent, scoped, persistent, and disables proof buttons", async () => {
  await fixture(async (guildId) => {
    const due = await createRaid(raidInput(guildId));
    const future = await createRaid(raidInput(guildId));
    const overdueAt = new Date(Date.now() - 1_000);
    await db.update(alphaRaidsTable).set({ endsAt: overdueAt })
      .where(eq(alphaRaidsTable.id, due.id));
    assert.equal(
      (await getNextActiveRaidDeadline(guildId))?.getTime(),
      overdueAt.getTime(),
    );
    assert.deepEqual(await endExpiredRaids(`${guildId}-other`), []);
    const ended = await endExpiredRaids(guildId);
    assert.equal(ended.length, 1);
    assert.equal(ended[0]?.id, due.id);
    assert.equal((await getRaid(guildId, due.id))?.status, "ended");
    assert.equal((await getRaid(guildId, future.id))?.status, "active");
    assert.equal(
      (await getNextActiveRaidDeadline(guildId))?.getTime(),
      future.endsAt.getTime(),
    );
    assert.deepEqual(await endExpiredRaids(guildId), []);
    const view = JSON.stringify(buildActiveRaidsMessage(ended));
    assert.match(view, /ENDED/);
    const row = buildActiveRaidsMessage(ended).components[0]?.toJSON();
    assert.equal(row?.components[0]?.disabled, true);
    assert.equal(row?.components.length, 1);
    await assert.rejects(submitRaidProof({
      guildId, raidId: due.id, userId: "member",
      proofUrl: "https://x.com/member/status/222222222",
    }), /ended|accepting|expired|closed/i);
  });
});

test("raid submission command and legacy button deny unauthorized users before reading proof data", async () => {
  const guildId = `raid-private-${randomUUID()}`;
  const logger = pino({ enabled: false });
  const replies: Array<Record<string, unknown>> = [];
  const permissions = new PermissionsBitField(PermissionFlagsBits.ViewChannel);
  const button = {
    guildId,
    user: { id: "unauthorized-member" },
    memberPermissions: permissions,
    customId: "",
    async reply(payload: Record<string, unknown>) { replies.push(payload); },
  };
  for (const customId of [
    `${raidButtonPrefix}:entries:1:0`,
    `${raidButtonPrefix}:entries-page:1:0`,
  ]) {
    button.customId = customId;
    await handleRaidEntriesButton(button as never, guildId, logger);
  }

  let requestedSubcommand = "";
  const command = {
    guildId,
    user: { id: "unauthorized-member" },
    memberPermissions: permissions,
    options: {
      getSubcommand: () => requestedSubcommand,
      getInteger: () => { throw new Error("unauthorized path must not query the raid"); },
    },
    async reply(payload: Record<string, unknown>) { replies.push(payload); },
  };
  for (const subcommand of [
    "create",
    "edit",
    "end",
    "submission",
    "submissions",
    "submition",
    "entries",
  ]) {
    requestedSubcommand = subcommand;
    await handleRaidCommand(command as never, guildId, logger);
  }

  assert.equal(replies.length, 9);
  assert.ok(replies.every((reply) => reply.flags === MessageFlags.Ephemeral));
  assert.ok(replies.every((reply) => !("embeds" in reply)));
});

test("authorized moderation staff can review privately through both raid submission aliases", async () => {
  await fixture(async (guildId) => {
    const raid = await createRaid(raidInput(guildId));
    await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: "reviewed-member",
      proofUrl: "https://x.com/reviewer/status/987654321",
    });
    const replies: Array<Record<string, unknown>> = [];
    for (const subcommand of ["submissions", "submission"]) {
      const command = {
        guildId,
        user: { id: "moderator" },
        memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
        options: {
          getSubcommand: () => subcommand,
          getInteger: () => raid.id,
        },
        async deferReply(payload: Record<string, unknown>) { replies.push(payload); },
        async editReply(payload: Record<string, unknown>) { replies.push(payload); },
      };
      await handleRaidCommand(command as never, guildId, pino({ enabled: false }));
    }
    assert.deepEqual(replies.filter((reply) => reply.flags === MessageFlags.Ephemeral).length, 2);
    assert.match(JSON.stringify(replies), /reviewed-member/);
    assert.match(JSON.stringify(replies), /987654321/);
  });
});

test("raid task values are validated and proof cannot be moved to another X post", async () => {
  await fixture(async (guildId) => {
    await assert.rejects(createRaid({
      ...raidInput(guildId), task: "UNSUPPORTED" as RaidTask,
    }), /supported/);
    const raid = await createRaid(raidInput(guildId));
    const proof = await submitRaidProof({
      guildId, raidId: raid.id, userId: "member",
      proofUrl: "https://x.com/member/status/222222222",
    });
    await assert.rejects(editRaid(guildId, raid.id, {
      postUrl: "https://x.com/other/status/333333333",
    }), /cannot be changed/);
    const results = await Promise.allSettled([
      approveRaidSubmission(guildId, proof.id, "staff-a", raid.id),
      approveRaidSubmission(guildId, proof.id, "staff-b", raid.id),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    assert.equal((await getRaid(guildId, raid.id))?.remainingPool, 20);
    assert.equal((await listRaidEntries(guildId, raid.id, 0)).entries[0]?.status, "reward_paid");
    await assert.rejects(listRaidEntries(guildId, raid.id, 0, 0), /valid/);
  });
});

test("new credits include reserved bids in the balance cap and preserve refundable funds", async () => {
  await fixture(async (guildId) => {
    await db.insert(alphaBalancesTable).values({ guildId, userId: "member", balance: maxAlphaBalance });
    const auction = await createAuction(auctionInput(guildId));
    await placeAuctionBid(guildId, auction.id, "member", 100);
    await assert.rejects(
      adjustAlphaBalance({
        guildId, userId: "member", actorId: "owner", direction: "add", amount: 1,
      }),
      (error: unknown) =>
        error instanceof BalanceAdjustmentError && error.code === "balance_limit",
    );
    const raid = await createRaid(raidInput(guildId));
    const proof = await submitRaidProof({
      guildId, raidId: raid.id, userId: "member", proofUrl: "https://x.com/member/status/222222222",
    });
    await assert.rejects(approveRaidSubmission(guildId, proof.id, "staff", raid.id), /including reserved/);
    assert.equal((await listRaidEntries(guildId, raid.id, 0)).entries[0]?.status, "pending");
    assert.equal((await getRaid(guildId, raid.id))?.remainingPool, 30);
    // Simulate legacy inconsistent cap data, without touching a real member.
    await db.update(alphaBalancesTable).set({ balance: maxAlphaBalance })
      .where(and(eq(alphaBalancesTable.guildId, guildId), eq(alphaBalancesTable.userId, "member")));
    await assert.rejects(cancelAuctionBid(guildId, auction.id, "member"), /refund would exceed/);
    await db.update(alphaBalancesTable).set({ balance: maxAlphaBalance - 100 })
      .where(and(eq(alphaBalancesTable.guildId, guildId), eq(alphaBalancesTable.userId, "member")));
    await cancelAuctionBid(guildId, auction.id, "member");
    const [account] = await db.select().from(alphaBalancesTable).where(and(
      eq(alphaBalancesTable.guildId, guildId), eq(alphaBalancesTable.userId, "member"),
    ));
    assert.equal(account?.balance, maxAlphaBalance);
  });
});

test("Treasury overflow rolls back settlement and a later valid settlement is exactly once", async () => {
  await fixture(async (guildId) => {
    await db.insert(alphaBalancesTable).values({ guildId, userId: "member", balance: 200 });
    await db.insert(alphaTreasuriesTable).values({ guildId, balance: maxAlphaBalance });
    const auction = await createAuction(auctionInput(guildId));
    await placeAuctionBid(guildId, auction.id, "member", 100);
    await assert.rejects(settleAuction(guildId, auction.id, true), /Treasury balance limit/);
    const [bid] = await db.select({ status: alphaAuctionBidsTable.status })
      .from(alphaAuctionBidsTable).where(eq(alphaAuctionBidsTable.auctionId, auction.id));
    assert.equal(bid?.status, "active");
    assert.equal((await db.select().from(alphaTreasuryTransactionsTable).where(eq(alphaTreasuryTransactionsTable.guildId, guildId))).length, 0);
    await db.update(alphaTreasuriesTable).set({ balance: maxAlphaBalance - 60 }).where(eq(alphaTreasuriesTable.guildId, guildId));
    assert.equal((await settleAuction(guildId, auction.id, true)).settled, true);
    assert.equal((await settleAuction(guildId, auction.id, true)).settled, false);
    const [treasury] = await db.select().from(alphaTreasuriesTable).where(eq(alphaTreasuriesTable.guildId, guildId));
    assert.equal(treasury?.balance, maxAlphaBalance);
  });
});

test("privileged interaction handlers deny nonstaff and nonowners before database actions", async () => {
  const replies: { content: string; flags: number }[] = [];
  const reply = async (payload: { content: string; flags: number }) => { replies.push(payload); };
  await handleRaidDecisionButton({
    guildId: "test-guild", memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    reply, user: { id: "not-staff" },
  } as unknown as ButtonInteraction, "test-guild", pino({ enabled: false }));
  await handleOwnerBalanceCommand({
    guildId: "test-guild", user: { id: "not-an-owner-id" }, reply,
  } as unknown as ChatInputCommandInteraction, "test-guild");
  assert.equal(replies.length, 2);
  assert.ok(replies.every((r) => r.flags === MessageFlags.Ephemeral));
  assert.match(replies[0]!.content, /Only staff/);
  assert.match(replies[1]!.content, /authorized staff/i);
});

test("error logs exclude Discord tokens, private request bodies, and SQL parameters", () => {
  const error = Object.assign(new Error("sensitive example payload"), {
    code: 50013, url: "https://discord.com/api/interactions/private-token",
    requestBody: { content: "private message" }, cause: { params: ["private proof"] },
  });
  assert.deepEqual(serializeBotError(error), { type: "Error", code: 50013 });
});

test("raid DM error codes retain safe Discord identifiers only", () => {
  assert.equal(raidDmErrorCode(Object.assign(new Error("private body"), { code: 50007 })), 50007);
  assert.equal(raidDmErrorCode(Object.assign(new Error("private body"), { code: "ECONNRESET" })),
    "ECONNRESET");
  assert.equal(raidDmErrorCode(Object.assign(new Error("private body"), {
    code: "https://discord.test/private-token",
  })), "unknown");
  assert.equal(raidDmErrorCode(new Error("private body")), "unknown");
});

test("raid handlers acknowledge early, isolate decisions, and preserve payment when DMs or view updates fail", async () => {
  await fixture(async (guildId) => {
    const raid = await createRaid(raidInput(guildId));
    const submissions = [];
    for (const [index, userId] of ["member-a", "member-b", "member-c"].entries()) {
      submissions.push(await submitRaidProof({
        guildId, raidId: raid.id, userId,
        proofUrl: `https://x.com/member/status/${222222220 + index}`,
      }));
    }
    const notices: string[] = [];
    const dmAttempts: string[] = [];
    const engagementLogs: Array<Record<string, unknown>> = [];
    const logEntries: Array<{ level: string; fields: unknown; message: string }> = [];
    let acknowledgments = 0;
    const mock = (action: string, submissionId: number, failView = false) => {
      let deferred = false;
      return {
        guildId, customId: `${raidButtonPrefix}:${action}:${raid.id}:${submissionId}:0`,
        user: { id: "staff" },
        message: { flags: { has: () => true } },
        memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
        get deferred() { return deferred; }, replied: false,
        deferUpdate: async () => { deferred = true; acknowledgments++; },
        editReply: async () => { if (failView) throw new Error("test view failure"); },
        followUp: async (payload: { content: string }) => { notices.push(payload.content); },
        isFromMessage: () => true,
        fields: { getTextInputValue: () => "Task requirements not met" },
         client: {
          users: { fetch: async (userId: string) => ({
            send: async () => {
              dmAttempts.push(userId);
               if (userId === "member-a") {
                 throw Object.assign(new Error("private DM details"), { code: 50007 });
               }
            },
          }) },
          channels: {
            fetch: async (channelId: string) => {
              assert.equal(channelId, "1578721146122149988");
              return {
                isSendable: () => true,
                isTextBased: () => false,
                send: async (payload: Record<string, unknown>) => {
                  engagementLogs.push(payload);
                },
              };
            },
          },
        },
      };
    };
    const logger = {
      info(fields: unknown, message?: string) {
        logEntries.push({ level: "info", fields, message: message ?? "" });
      },
      warn(fields: unknown, message?: string) {
        logEntries.push({ level: "warn", fields, message: message ?? "" });
      },
      error(fields: unknown, message?: string) {
        logEntries.push({ level: "error", fields, message: message ?? "" });
      },
    } as never;
    await handleRaidDecisionButton(mock("approve", submissions[0]!.id) as unknown as ButtonInteraction, guildId, logger);
    await handleRaidRejectModal(mock("reject-reason", submissions[1]!.id, true) as unknown as ModalSubmitInteraction, guildId, logger);
    await handleRaidDecisionButton(mock("approve", submissions[0]!.id) as unknown as ButtonInteraction, guildId, logger);
    await handleRaidDecisionButton(mock("approve", 999_999) as unknown as ButtonInteraction, guildId, logger);
    assert.equal(acknowledgments, 4);
    assert.deepEqual(dmAttempts, ["member-a", "member-b"]);
    assert.ok(notices.some((notice) => /DM is blocked/.test(notice)));
    assert.ok(notices.some((notice) => /already been reviewed/.test(notice)));
    assert.equal(engagementLogs.length, 2);
    assert.equal(
      engagementLogs[0]?.content,
      `✓ <@member-a> earned ${raid.reward} Alpha for New Raid\n\n(comment link: ${submissions[0]!.proofUrl})`,
    );
    assert.equal(
      engagementLogs[1]?.content,
      `✓ <@member-b> your raid has been rejected\n\nReason: Task requirements not met\n\n(comment link: ${submissions[1]!.proofUrl})`,
    );
    assert.deepEqual(engagementLogs[0]?.allowedMentions, {
      parse: [],
      users: ["member-a"],
      roles: [],
    });
    assert.equal(engagementLogs[0]?.nonce, `rd-a-${submissions[0]!.id}`);
    assert.equal(engagementLogs[1]?.nonce, `rd-r-${submissions[1]!.id}`);
    const entries = (await listRaidEntries(guildId, raid.id, 0)).entries;
    const status = (userId: string) => entries.find((entry) => entry.userId === userId)?.status;
    assert.equal(status("member-a"), "reward_paid");
    assert.equal(status("member-b"), "rejected");
    assert.equal(status("member-c"), "pending");
    assert.equal((await getRaid(guildId, raid.id))?.remainingPool, 20);
    assert.deepEqual(dmAttempts, ["member-a", "member-b"],
      "a failed confirmation DM must not be retried when staff repeats approval");
    const dmFailureLog = logEntries.find((entry) =>
      entry.message === "Raid payout succeeded; confirmation DM delivery failed.");
    assert.ok(dmFailureLog);
    assert.deepEqual(dmFailureLog.fields, {
      payoutStatus: "paid",
      confirmationDmStatus: "failed",
      discordErrorCode: 50007,
      guildId,
      userId: "member-a",
      raidId: raid.id,
    });
    assert.ok(!JSON.stringify(dmFailureLog).includes("private DM details"));
    const [paidBalance] = await db.select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(and(eq(alphaBalancesTable.guildId, guildId), eq(alphaBalancesTable.userId, "member-a")));
    assert.equal(paidBalance?.balance, raid.reward);
    const paidTransactions = await db.select()
      .from(alphaBalanceTransactionsTable)
      .where(and(eq(alphaBalanceTransactionsTable.guildId, guildId),
        eq(alphaBalanceTransactionsTable.userId, "member-a")));
    assert.equal(paidTransactions.length, 1);
    const paidRewards = await db.select()
      .from(alphaRaidRewardsTable)
      .where(eq(alphaRaidRewardsTable.submissionId, submissions[0]!.id));
    assert.equal(paidRewards.length, 1);
  });
});
