import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  alphaBalanceTransactionsTable,
  alphaBalancesTable,
  alphaRaidRewardsTable,
  alphaRaidsTable,
  alphaRaidSubmissionEventsTable,
  alphaRaidSubmissionsTable,
  db,
  pool,
} from "@workspace/db";
import { raidCommand } from "./raid-command";
import {
  approveRaidSubmission,
  createRaid,
  editRaid,
  endRaid,
  parseXStatusLink,
  RaidError,
  rejectRaidSubmission,
  submitRaidProof,
} from "./raid-service";

test("X post links are constrained to direct HTTPS X status URLs", () => {
  assert.deepEqual(
    parseXStatusLink("https://www.x.com/brand/status/12345?s=20"),
    { url: "https://x.com/brand/status/12345", postId: "12345" },
  );
  assert.throws(
    () => parseXStatusLink("https://example.com/status/12345"),
    RaidError,
  );
  assert.throws(
    () => parseXStatusLink("https://x.com/brand/status/not-a-post"),
    RaidError,
  );
});

test("raid slash command includes public raids, private status, and staff review actions", () => {
  const command = raidCommand();
  const subcommands = command.options?.map((option) => option.name) ?? [];
  assert.deepEqual(subcommands, [
    "create",
    "edit",
    "end",
    "active",
    "status",
    "review",
    "approve",
    "reject",
  ]);
});

test("raid proof remains pending until staff approval; rewards are minted once within pool", async () => {
  const guildId = `raid-test-${randomUUID()}`;
  const memberA = "raid-test-member-a";
  const memberB = "raid-test-member-b";
  const memberC = "raid-test-member-c";
  let raidId: number | undefined;

  try {
    const raid = await createRaid({
      guildId,
      creatorId: "raid-test-staff",
      postUrl: "https://x.com/brand/status/123456789",
      task: "LIKE+COMMENT",
      reward: 60,
      totalPool: 100,
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    raidId = raid.id;
    assert.equal(raid.remainingPool, 100);

    const edited = await editRaid(guildId, raid.id, { totalPool: 120 });
    assert.equal(edited.totalPool, 120);
    assert.equal(edited.remainingPool, 120);
    await editRaid(guildId, raid.id, { totalPool: 100 });

    const proofA = await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: memberA,
      proofUrl: "https://twitter.com/member-a/status/111111111?s=20",
    });
    assert.equal(proofA.status, "pending");
    assert.equal(proofA.proofUrl, "https://twitter.com/member-a/status/111111111");
    await assert.rejects(
      submitRaidProof({
        guildId,
        raidId: raid.id,
        userId: memberA,
        proofUrl: "https://x.com/member-a/status/111111111",
      }),
      /already submitted/,
    );
    await assert.rejects(
      submitRaidProof({
        guildId,
        raidId: raid.id,
        userId: memberC,
        proofUrl: "https://x.com/brand/status/123456789",
      }),
      /comment/,
    );

    const payment = await approveRaidSubmission(guildId, proofA.id, "staff-a");
    assert.equal(payment.amount, 60);
    assert.equal(payment.balanceAfter, 60);
    assert.equal(payment.submission.status, "reward_paid");
    await assert.rejects(
      approveRaidSubmission(guildId, proofA.id, "staff-a"),
      /already been reviewed/,
    );

    const proofB = await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: memberB,
      proofUrl: "https://x.com/member-b/status/222222222",
    });
    await assert.rejects(
      approveRaidSubmission(guildId, proofB.id, "staff-a"),
      /cannot cover this reward/,
    );
    const [stillPending] = await db
      .select({ status: alphaRaidSubmissionsTable.status })
      .from(alphaRaidSubmissionsTable)
      .where(eq(alphaRaidSubmissionsTable.id, proofB.id));
    assert.equal(stillPending?.status, "pending");

    const proofC = await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: memberC,
      proofUrl: "https://x.com/member-c/status/333333333",
    });
    const rejected = await rejectRaidSubmission(
      guildId,
      proofC.id,
      "staff-a",
      "The reply did not match the task.",
    );
    assert.equal(rejected.status, "rejected");

    const [raidAfter] = await db
      .select()
      .from(alphaRaidsTable)
      .where(eq(alphaRaidsTable.id, raid.id));
    assert.equal(raidAfter?.remainingPool, 40);

    const [memberBalance] = await db
      .select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, memberA),
        ),
      );
    assert.equal(memberBalance?.balance, 60);
    const [unpaidMemberBalance] = await db
      .select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, memberB),
        ),
      );
    assert.equal(unpaidMemberBalance, undefined);

    const rewardRows = await db
      .select()
      .from(alphaRaidRewardsTable)
      .where(eq(alphaRaidRewardsTable.raidId, raid.id));
    assert.equal(rewardRows.length, 1);
    assert.equal(rewardRows[0]?.submissionId, proofA.id);

    const accountLogs = await db
      .select()
      .from(alphaBalanceTransactionsTable)
      .where(
        and(
          eq(alphaBalanceTransactionsTable.guildId, guildId),
          eq(alphaBalanceTransactionsTable.userId, memberA),
        ),
      );
    assert.equal(accountLogs.length, 1);
    assert.match(accountLogs[0]?.reason ?? "", /Raid #/);

    const eventStatuses = await db
      .select({ status: alphaRaidSubmissionEventsTable.status })
      .from(alphaRaidSubmissionEventsTable)
      .where(eq(alphaRaidSubmissionEventsTable.raidId, raid.id));
    assert.deepEqual(
      eventStatuses.map((event) => event.status),
      ["pending", "approved", "reward_paid", "pending", "pending", "rejected"],
    );

    const ended = await endRaid(guildId, raid.id);
    assert.equal(ended.status, "ended");
    await assert.rejects(
      submitRaidProof({
        guildId,
        raidId: raid.id,
        userId: "after-deadline-member",
        proofUrl: "https://x.com/another/status/444444444",
      }),
      /no longer accepting/,
    );
  } finally {
    if (raidId !== undefined) {
      await db
        .delete(alphaRaidsTable)
        .where(eq(alphaRaidsTable.id, raidId));
    }
    await db
      .delete(alphaRaidRewardsTable)
      .where(eq(alphaRaidRewardsTable.guildId, guildId));
    await db
      .delete(alphaRaidSubmissionEventsTable)
      .where(eq(alphaRaidSubmissionEventsTable.guildId, guildId));
    await db
      .delete(alphaRaidSubmissionsTable)
      .where(eq(alphaRaidSubmissionsTable.guildId, guildId));
    await db
      .delete(alphaBalanceTransactionsTable)
      .where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    await db
      .delete(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    await pool.end();
  }
});
