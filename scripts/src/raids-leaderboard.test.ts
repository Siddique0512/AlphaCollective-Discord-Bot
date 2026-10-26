import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { inArray } from "drizzle-orm";
import {
  alphaBalanceTransactionsTable,
  alphaChatRewardMessagesTable,
  alphaRaidRewardsTable,
  alphaRaidSubmissionsTable,
  alphaRaidsTable,
  db,
  pool,
} from "@workspace/db";
import {
  buildRaidsLeaderboardMessage,
  getRaidsLeaderboard,
  getRollingThreeMonthWindow,
  mergeRaidsLeaderboardOptions,
  raidsLeaderboardCommand,
  raidsLeaderboardEntryLimit,
  raidsLeaderboardPageSize,
} from "./raids-leaderboard";

after(async () => pool.end());

test("rolling three-month window uses UTC calendar-month subtraction and clamps month ends", () => {
  const checks = [
    ["2026-10-26T17:00:00.000Z", "2026-07-26T17:00:00.000Z"],
    ["2025-05-31T23:59:59.123Z", "2025-02-28T23:59:59.123Z"],
    ["2024-05-31T12:00:00.000Z", "2024-02-29T12:00:00.000Z"],
    ["2025-03-31T02:30:00.000Z", "2024-12-31T02:30:00.000Z"],
    ["2024-02-29T00:00:00.000Z", "2023-11-29T00:00:00.000Z"],
  ] as const;
  for (const [end, start] of checks) {
    const window = getRollingThreeMonthWindow(new Date(end));
    assert.equal(window.end.toISOString(), end);
    assert.equal(window.start.toISOString(), start);
  }
  assert.throws(() => getRollingThreeMonthWindow(new Date(Number.NaN)), /valid UTC/);
});

test("raids leaderboard command is guild slash command with leaderboard subcommand", () => {
  const command = raidsLeaderboardCommand();
  assert.equal(command.name, "raids");
  assert.equal(command.options?.[0]?.name, "leaderboard");
});

test("command registration merge preserves existing raids subcommands and refuses incompatible definitions", () => {
  const existing: Array<{ name: string; type: number; description: string }> = [
    { name: "active", type: 1, description: "Existing active command" },
  ];
  const leaderboard = { name: "leaderboard", type: 1, description: "Top raiders" };
  assert.deepEqual(
    mergeRaidsLeaderboardOptions(existing, leaderboard),
    [...existing, leaderboard],
  );
  assert.deepEqual(
    mergeRaidsLeaderboardOptions([...existing, leaderboard], leaderboard),
    [...existing, leaderboard],
  );
  assert.throws(
    () =>
      mergeRaidsLeaderboardOptions(
        [{ name: "filter", type: 3, description: "Standalone option" }],
        leaderboard,
      ),
    /refusing to replace/,
  );
});

test("leaderboard pages preserve all columns, mentions, top-100 cap, and Discord limits", () => {
  const entries = Array.from({ length: 108 }, (_, index) => ({
    userId: `member-${index + 1}`,
    participated: 100 - index,
    approved: 20,
    rejected: 3,
    totalEarned: BigInt(index * 12),
  }));
  const window = getRollingThreeMonthWindow(new Date("2026-10-26T17:00:00Z"));
  const first = buildRaidsLeaderboardMessage("invoker", entries, window, 0);
  const firstEmbed = first.embeds[0]!.toJSON();
  assert.match(firstEmbed.title ?? "", /Top|Leaderboard|Raid/i);
  assert.match(firstEmbed.description ?? "", /Reporting window \(UTC, start inclusive · end exclusive\)/);
  assert.match(firstEmbed.description ?? "", /`2026-07-26` → `2026-10-26`/);
  assert.match(firstEmbed.description ?? "", /\*\*Generated \(UTC\):\*\* 2026-10-26/);
  assert.doesNotMatch(firstEmbed.description ?? "", /Rank · Discord Mention · Participated · Approved · Rejected · Alpha\$ earned/);
  assert.match(firstEmbed.description ?? "", /`1\.` <@member-1> · 100 · 20 · 3 · 0 Alpha\$/);
  assert.doesNotMatch(firstEmbed.description ?? "", /\d{4}-\d{2}-\d{2}T|<t:\d+:/);
  assert.ok(firstEmbed.description!.length <= 4096);
  assert.equal(first.components.length, 1);
  assert.equal(first.components[0]!.toJSON().components.length, 2);
  assert.equal(raidsLeaderboardPageSize, 10);
  assert.equal(raidsLeaderboardEntryLimit, 100);

  const tenth = buildRaidsLeaderboardMessage("invoker", entries, window, 9);
  const tenthEmbed = tenth.embeds[0]!.toJSON();
  assert.match(tenthEmbed.footer?.text ?? "", /Page 10\/10 · Top 100 Raiders/);
  assert.match(tenthEmbed.description ?? "", /<@member-100>/);
  assert.doesNotMatch(tenthEmbed.description ?? "", /<@member-101>/);
  assert.ok(tenthEmbed.description!.length <= 4096);

  const empty = buildRaidsLeaderboardMessage("invoker", [], window, 0);
  assert.match(empty.embeds[0]?.toJSON().description ?? "", /No raid participation/);
  assert.equal(empty.components.length, 0);
});

test("database aggregation is server-scoped, idempotent, status-aware, windowed, and uses earned-source records only", async () => {
  const guildId = `raid-lb-${randomUUID()}`;
  const otherGuildId = `${guildId}-other`;
  const bulkGuildId = `${guildId}-bulk`;
  const window = {
    start: new Date("2026-07-26T12:00:00.000Z"),
    end: new Date("2026-10-26T12:00:00.000Z"),
  };
  const raidIds: number[] = [];
  const insertRaid = async (guild: string) => {
    const [raid] = await db
      .insert(alphaRaidsTable)
      .values({
        guildId: guild,
        creatorId: "test-staff",
        postUrl: "https://x.com/project/status/123456",
        postId: "123456",
        task: "LIKE+COMMENT",
        reward: 10,
        totalPool: 100,
        remainingPool: 100,
        endsAt: new Date("2027-01-01T00:00:00.000Z"),
        status: "active",
      })
      .returning();
    assert.ok(raid);
    if (guild === guildId) raidIds.push(raid.id);
    return raid;
  };
  const insertSubmission = async (
    raidId: number,
    guild: string,
    userId: string,
    status: "pending" | "approved" | "rejected" | "reward_paid",
    submittedAt: Date,
  ) => {
    const [submission] = await db
      .insert(alphaRaidSubmissionsTable)
      .values({ raidId, guildId: guild, userId, status, submittedAt })
      .returning();
    assert.ok(submission);
    return submission;
  };

  try {
    const [a1, a2, b1, b2, c1, e1, e2, oldRaid, endRaid, otherRaid] =
      await Promise.all(Array.from({ length: 10 }, (_, index) =>
        insertRaid(index === 9 ? otherGuildId : guildId),
      ));
    assert.ok(a1 && a2 && b1 && b2 && c1 && e1 && e2 && oldRaid && endRaid && otherRaid);

    const startIncluded = await insertSubmission(
      a1.id, guildId, "member-a", "pending", window.start,
    );
    const rejectedA = await insertSubmission(
      a2.id, guildId, "member-a", "rejected", new Date("2026-08-01T00:00:00Z"),
    );
    const approvedB = await insertSubmission(
      b1.id, guildId, "member-b", "reward_paid", new Date("2026-08-02T00:00:00Z"),
    );
    await insertSubmission(
      b2.id, guildId, "member-b", "pending", new Date("2026-08-03T00:00:00Z"),
    );
    await insertSubmission(
      c1.id, guildId, "member-c", "rejected", new Date("2026-08-04T00:00:00Z"),
    );
    await insertSubmission(
      e1.id, guildId, "member-e", "pending", new Date("2026-08-05T00:00:00Z"),
    );
    await insertSubmission(
      e2.id, guildId, "member-e", "pending", new Date("2026-08-06T00:00:00Z"),
    );
    await insertSubmission(
      oldRaid.id, guildId, "member-old", "reward_paid",
      new Date(window.start.getTime() - 1),
    );
    await insertSubmission(
      endRaid.id, guildId, "member-end", "pending", window.end,
    );
    await insertSubmission(
      otherRaid.id, otherGuildId, "member-a", "reward_paid",
      new Date("2026-08-07T00:00:00Z"),
    );

    // The unique raid/member key rejects resubmission, preserving the first timestamp.
    await assert.rejects(
      db.insert(alphaRaidSubmissionsTable).values({
        raidId: a1.id,
        guildId,
        userId: "member-a",
        status: "pending",
        submittedAt: new Date("2026-09-01T00:00:00Z"),
      }),
    );

    await db.insert(alphaChatRewardMessagesTable).values([
      {
        guildId,
        messageId: "credited-chat-a",
        userId: "member-a",
        channelId: "chat",
        reward: 20,
        createdAt: new Date("2026-08-08T00:00:00Z"),
      },
      {
        guildId,
        messageId: "pending-no-credit",
        userId: "member-a",
        channelId: "chat",
        reward: 0,
        createdAt: new Date("2026-08-08T00:01:00Z"),
      },
      {
        guildId,
        messageId: "credited-chat-e",
        userId: "member-e",
        channelId: "chat",
        reward: 25,
        createdAt: new Date("2026-08-08T00:02:00Z"),
      },
      {
        guildId: otherGuildId,
        messageId: "other-guild-chat",
        userId: "member-a",
        channelId: "chat",
        reward: 700,
        createdAt: new Date("2026-08-08T00:03:00Z"),
      },
    ]);
    await db.insert(alphaRaidRewardsTable).values({
      raidId: b1.id,
      submissionId: approvedB.id,
      guildId,
      userId: "member-b",
      approvedBy: "staff",
      amount: 15,
      createdAt: new Date("2026-08-09T00:00:00Z"),
    });
    await assert.rejects(
      db.insert(alphaRaidRewardsTable).values({
        raidId: b1.id,
        submissionId: approvedB.id,
        guildId,
        userId: "member-b",
        approvedBy: "staff",
        amount: 15,
        createdAt: new Date("2026-08-09T00:00:00Z"),
      }),
    );
    await db.insert(alphaBalanceTransactionsTable).values([
      {
        guildId,
        userId: "member-a",
        actorId: "owner-adjustment",
        direction: "add",
        amount: 999,
        balanceBefore: 0,
        balanceAfter: 999,
        reason: "manual adjustment",
        createdAt: new Date("2026-08-10T00:00:00Z"),
      },
      {
        guildId,
        userId: "member-a",
        actorId: "system:chat-rewards",
        direction: "add",
        amount: 20,
        balanceBefore: 999,
        balanceAfter: 1019,
        reason: "duplicate ledger-only event",
        createdAt: new Date("2026-08-08T00:00:00Z"),
      },
    ]);

    const entries = await getRaidsLeaderboard(guildId, window);
    assert.deepEqual(
      entries.map((entry) => [
        entry.userId,
        entry.participated,
        entry.approved,
        entry.rejected,
        entry.totalEarned,
      ]),
      [
        ["member-b", 2, 1, 0, 15n],
        ["member-e", 2, 0, 0, 25n],
        ["member-a", 2, 0, 1, 20n],
        ["member-c", 1, 0, 1, 0n],
      ],
    );
    assert.ok(entries.every((entry) => entry.userId !== "member-old"));
    assert.ok(entries.every((entry) => entry.userId !== "member-end"));
    assert.equal(entries.filter((entry) => entry.userId === "member-a").length, 1);
    assert.equal(entries.find((entry) => entry.userId === "member-c")?.totalEarned, 0n);
    assert.equal(startIncluded.submittedAt.toISOString(), window.start.toISOString());
    assert.equal(rejectedA.status, "rejected");

    // A bounded, tied dataset verifies the SQL stable user-ID tie break and hard cap.
    const bulkRaid = await insertRaid(bulkGuildId);
    await db.insert(alphaRaidSubmissionsTable).values(
      Array.from({ length: 105 }, (_, index) => ({
        raidId: bulkRaid.id,
        guildId: bulkGuildId,
        userId: `bulk-${String(index).padStart(3, "0")}`,
        status: "pending" as const,
        submittedAt: new Date("2026-09-01T00:00:00Z"),
      })),
    );
    const bulk = await getRaidsLeaderboard(bulkGuildId, window);
    assert.equal(bulk.length, 100);
    assert.deepEqual(
      bulk.slice(0, 3).map((entry) => entry.userId),
      ["bulk-000", "bulk-001", "bulk-002"],
    );
    assert.ok(!bulk.some((entry) => entry.userId === "bulk-104"));
  } finally {
    await db.delete(alphaRaidSubmissionsTable).where(inArray(
      alphaRaidSubmissionsTable.guildId,
      [guildId, otherGuildId, bulkGuildId],
    ));
    await db.delete(alphaRaidRewardsTable).where(inArray(
      alphaRaidRewardsTable.guildId,
      [guildId, otherGuildId, bulkGuildId],
    ));
    await db.delete(alphaRaidsTable).where(inArray(
      alphaRaidsTable.guildId,
      [guildId, otherGuildId, bulkGuildId],
    ));
    await db.delete(alphaChatRewardMessagesTable).where(inArray(
      alphaChatRewardMessagesTable.guildId,
      [guildId, otherGuildId, bulkGuildId],
    ));
    await db.delete(alphaBalanceTransactionsTable).where(inArray(
      alphaBalanceTransactionsTable.guildId,
      [guildId, otherGuildId, bulkGuildId],
    ));
  }
});
