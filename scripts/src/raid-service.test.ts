import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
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
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { Guild } from "discord.js";
import {
  newRaidMention,
  assignApprovedRaidRole,
  hasRaidModerationPermissions,
  validateAssignableRaidRole,
} from "./raid-discord";
import {
  approveRaidSubmission,
  createRaid,
  editRaid,
  endRaid,
  getRaid,
  listRaidEntries,
  parseXStatusLink,
  RaidError,
  rejectRaidSubmission,
  submitRaidProof,
  setRaidPublishedMessage,
} from "./raid-service";
import {
  buildRaidApprovalDm,
  buildActiveRaidsMessage,
  buildRaidEntriesMessage,
  buildRaidProofModal,
  buildRaidRejectionDm,
} from "./raid-view";

after(async () => {
  await pool.end();
});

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

test("raid slash command keeps the singular review command while keeping retired entries removed", () => {
  const command = raidCommand();
  const subcommands = command.options?.map((option) => option.name) ?? [];
  assert.deepEqual(subcommands, ["create", "edit", "end", "submission"]);
  assert.equal(subcommands.includes("entries"), false);
  assert.equal(subcommands.includes("submition"), false);
  assert.equal(subcommands.includes("submission"), true);
  assert.equal(command.default_member_permissions, String(
    PermissionFlagsBits.Administrator |
      PermissionFlagsBits.ManageGuild |
      PermissionFlagsBits.ManageMessages |
      PermissionFlagsBits.ModerateMembers,
  ));
  const subcommandsWithOptions = command.options as unknown as Array<{
    name: string;
    options?: Array<{ name: string }>;
  }>;
  const optionNames = (name: string) =>
    subcommandsWithOptions.find(option => option.name === name)?.options?.map(option => option.name) ?? [];
  assert.ok(optionNames("create").includes("assign_role"));
  assert.ok(optionNames("edit").includes("assign_role"));
  assert.ok(optionNames("edit").includes("clear_assign_role"));
});

test("approved raid role assignment targets only the selected member and role", async () => {
  const calls: unknown[][] = [];
  const role = { id: "raid-role" };
  const member = { roles: { async add(roleToAdd: unknown, reason: string) {
    calls.push([roleToAdd, reason]);
  } } };
  const guild = {
    roles: { async fetch(id: string) { assert.equal(id, "raid-role"); return role; } },
    members: { async fetch(id: string) { assert.equal(id, "approved-member"); return member; } },
  };
  await assignApprovedRaidRole(guild as never, "approved-member", "raid-role", "approved");
  assert.deepEqual(calls, [[role, "approved"]]);
});

test("missing raid role or role assignment permission failures are surfaced to caller", async () => {
  const missingRoleGuild = {
    roles: { async fetch() { return null; } },
    members: { async fetch() { throw new Error("must not fetch a member"); } },
  };
  await assert.rejects(
    assignApprovedRaidRole(missingRoleGuild as never, "member", "removed-role", "approved"),
    /no longer exists/,
  );
  const deniedGuild = {
    roles: { async fetch() { return { id: "role" }; } },
    members: { async fetch() {
      return { roles: { async add() { throw new Error("Missing Manage Roles"); } } };
    } },
  };
  await assert.rejects(
    assignApprovedRaidRole(deniedGuild as never, "member", "role", "approved"),
    /Missing Manage Roles/,
  );
});

test("raid role selection checks bot permissions and role hierarchy", async () => {
  const role = { id: "role", managed: false };
  const guild = {
    id: "guild",
    roles: { async fetch(id: string) { assert.equal(id, "role"); return role; } },
    members: { async fetchMe() {
      return {
        permissions: { has: (permission: bigint) => permission === PermissionFlagsBits.ManageRoles },
        roles: { highest: { comparePositionTo: () => 1 } },
      };
    } },
  } as unknown as Guild;
  assert.equal(await validateAssignableRaidRole(guild, "role"), "role");
  assert.equal(await validateAssignableRaidRole(guild, null), null);
  await assert.rejects(validateAssignableRaidRole(guild, "guild"), /standard role/);

  const noPermission = {
    ...guild,
    members: { async fetchMe() {
      return {
        permissions: { has: () => false },
        roles: { highest: { comparePositionTo: () => 1 } },
      };
    } },
  } as unknown as Guild;
  await assert.rejects(validateAssignableRaidRole(noPermission, "role"), /Manage Roles/);
  const roleTooHigh = {
    ...guild,
    members: { async fetchMe() {
      return {
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: () => 0 } },
      };
    } },
  } as unknown as Guild;
  await assert.rejects(validateAssignableRaidRole(roleTooHigh, "role"), /highest role above/);
});

test("raid moderation controls require a moderation permission", () => {
  assert.equal(
    hasRaidModerationPermissions(new PermissionsBitField(PermissionFlagsBits.ManageMessages)),
    true,
  );
  assert.equal(
    hasRaidModerationPermissions(new PermissionsBitField(PermissionFlagsBits.ModerateMembers)),
    true,
  );
  assert.equal(
    hasRaidModerationPermissions(new PermissionsBitField(PermissionFlagsBits.ViewChannel)),
    false,
  );
  assert.equal(hasRaidModerationPermissions(null), false);
});

test("raid decision DMs include the reward balance and rejection guidance", () => {
  const approval = buildRaidApprovalDm(20, 80).toJSON();
  assert.match(JSON.stringify(approval), /20 Alpha\$/);
  assert.match(JSON.stringify(approval), /80 Alpha\$/);
  const rejection = buildRaidRejectionDm().toJSON();
  assert.match(
    rejection.description ?? "",
    /no Alpha\$ reward was issued/,
  );
});

test("raid proof modals request only fields required by the selected X tasks", () => {
  const collectCustomIds = (value: unknown): string[] => {
    if (value === null || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    return [
      ...(typeof record["custom_id"] === "string"
        ? [record["custom_id"]]
        : []),
      ...Object.values(record).flatMap(collectCustomIds),
    ];
  };
  const fieldIds = (task: "LIKE" | "LIKE+REPOST" | "LIKE+COMMENT+REPOST") =>
    collectCustomIds(buildRaidProofModal({ id: 55, task }).toJSON()).filter(
      (id) => id !== "alpha-raid:proof:55",
    );
  assert.deepEqual(fieldIds("LIKE"), ["like_proof"]);
  assert.deepEqual(fieldIds("LIKE+REPOST"), ["like_proof"]);
  assert.deepEqual(fieldIds("LIKE+COMMENT+REPOST"), ["proof_url"]);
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
      assignRoleId: "123456789012345678",
      reward: 60,
      totalPool: 100,
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    raidId = raid.id;
    assert.equal(raid.remainingPool, 100);
    assert.equal(raid.assignRoleId, "123456789012345678");

    const edited = await editRaid(guildId, raid.id, {
      totalPool: 120,
      assignRoleId: "223456789012345678",
    });
    assert.equal(edited.totalPool, 120);
    assert.equal(edited.remainingPool, 120);
    assert.equal(edited.assignRoleId, "223456789012345678");
    const resetPool = await editRaid(guildId, raid.id, { totalPool: 100 });
    assert.equal(resetPool.assignRoleId, "223456789012345678");

    const proofA = await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: memberA,
      proofUrl: "https://twitter.com/member-a/status/111111111?s=20",
    });
    assert.equal(proofA.status, "pending");
    const originalParticipationTime = proofA.submittedAt.getTime();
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
    assert.equal(
      (await listRaidEntries(guildId, raid.id, 0)).entries[0]?.submittedAt.getTime(),
      originalParticipationTime,
      "a resubmission attempt must not replace the original participation timestamp",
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
    assert.equal(payment.assignRoleId, "223456789012345678");
    assert.equal(payment.submission.status, "reward_paid");
    const clearedRole = await editRaid(guildId, raid.id, { assignRoleId: null });
    assert.equal(clearedRole.assignRoleId, null);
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
  }
});

test("each raid has isolated entries and entry views paginate without crossing raid IDs", async () => {
  const guildId = `raid-test-${randomUUID()}`;
  const memberId = "raid-isolation-member";
  const raidIds: number[] = [];

  try {
    const raidOne = await createRaid({
      guildId,
      creatorId: "raid-test-staff",
      channelId: "raid-test-channel",
      postUrl: "https://x.com/brand/status/101010101",
      task: "LIKE+COMMENT",
      reward: 10,
      totalPool: 200,
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    raidIds.push(raidOne.id);
    await setRaidPublishedMessage(
      guildId,
      raidOne.id,
      "raid-test-channel",
      "raid-test-message",
    );
    const publishedRaid = await getRaid(guildId, raidOne.id);
    assert.equal(publishedRaid?.channelId, "raid-test-channel");
    assert.equal(publishedRaid?.messageId, "raid-test-message");
    const raidTwo = await createRaid({
      guildId,
      creatorId: "raid-test-staff",
      postUrl: "https://x.com/brand/status/202020202",
      task: "LIKE+REPOST",
      reward: 10,
      totalPool: 100,
      endsAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    });
    raidIds.push(raidTwo.id);

    for (let index = 0; index < 11; index += 1) {
      await submitRaidProof({
        guildId,
        raidId: raidOne.id,
        userId: `${memberId}-${index}`,
        proofUrl: `https://x.com/member${index}/status/${303030300 + index}`,
      });
    }
    const raidTwoSubmission = await submitRaidProof({
      guildId,
      raidId: raidTwo.id,
      userId: memberId,
      repostUrl: "https://x.com/member/status/404040404",
    });

    const raidOnePageOne = await listRaidEntries(guildId, raidOne.id, 0);
    const raidOnePageTwo = await listRaidEntries(guildId, raidOne.id, 1);
    const raidOnePageThree = await listRaidEntries(guildId, raidOne.id, 2);
    const raidTwoEntries = await listRaidEntries(guildId, raidTwo.id, 0);
    assert.equal(raidOnePageOne.total, 11);
    assert.equal(raidOnePageOne.entries.length, 4);
    assert.equal(raidOnePageTwo.entries.length, 4);
    assert.equal(raidOnePageThree.entries.length, 3);
    assert.equal(raidTwoEntries.total, 1);
    assert.deepEqual(
      raidTwoEntries.entries.map((entry) => entry.id),
      [raidTwoSubmission.id],
    );
    assert.equal(
      raidTwoEntries.entries[0]?.repostUrl,
      "https://x.com/member/status/404040404",
    );
    assert.ok(
      raidOnePageOne.entries.every((entry) => entry.raidId === raidOne.id),
    );
    assert.ok(raidTwoEntries.entries.every((entry) => entry.raidId === raidTwo.id));

    const publicRaids = buildActiveRaidsMessage([raidOne, raidTwo]);
    assert.equal(publicRaids.embeds.length, 2);
    assert.equal(publicRaids.components.length, 2);
    assert.deepEqual(
      publicRaids.components.map((row) =>
        row
          .toJSON()
          .components.filter(button => "custom_id" in button).map((button) =>
            "custom_id" in button ? button.custom_id : undefined,
          ),
      ),
      [
        [`alpha-raid:verify:${raidOne.id}`],
        [`alpha-raid:verify:${raidTwo.id}`],
      ],
    );
    const pageView = buildRaidEntriesMessage(raidOne, raidOnePageOne);
    assert.match(
      pageView.embeds[0]?.toJSON().footer?.text ?? "",
      /Raid #\d+ · Page 1\/3 · 11 entries/,
    );
  assert.equal(pageView.components.length, 5);
  } finally {
    for (const raidId of raidIds) {
      await db.delete(alphaRaidsTable).where(eq(alphaRaidsTable.id, raidId));
    }
    await db
      .delete(alphaBalanceTransactionsTable)
      .where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    await db
      .delete(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
  }
});

test("three pending entries change individually: one paid, one rejected, one remains pending", async () => {
  const guildId = `raid-test-${randomUUID()}`;
  let raidId: number | undefined;
  const userIds = ["member-approve", "member-reject", "member-pending"];
  try {
    const raid = await createRaid({
      guildId,
      creatorId: "raid-test-staff",
      postUrl: "https://x.com/brand/status/505050505",
      task: "LIKE+COMMENT",
      reward: 20,
      totalPool: 100,
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    raidId = raid.id;
    const submissions = await Promise.all(
      userIds.map((userId, index) =>
        submitRaidProof({
          guildId,
          raidId: raid.id,
          userId,
          proofUrl: `https://x.com/member${index}/status/${606060600 + index}`,
        }),
      ),
    );
    assert.deepEqual(submissions.map((entry) => entry.status), [
      "pending",
      "pending",
      "pending",
    ]);

    await approveRaidSubmission(guildId, submissions[0]!.id, "staff", raid.id);
    await rejectRaidSubmission(
      guildId,
      submissions[1]!.id,
      "staff",
      "Proof did not meet the task.",
      raid.id,
    );
    const entries = await listRaidEntries(guildId, raid.id, 0);
    const statusByMember = Object.fromEntries(
      entries.entries.map((entry) => [entry.userId, entry.status]),
    );
    assert.deepEqual(statusByMember, {
      "member-approve": "reward_paid",
      "member-reject": "rejected",
      "member-pending": "pending",
    });
    const balances = await db
      .select({ userId: alphaBalancesTable.userId, balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    assert.deepEqual(
      balances.map((row) => [row.userId, row.balance]),
      [["member-approve", 20]],
    );
  } finally {
    if (raidId !== undefined) {
      await db.delete(alphaRaidsTable).where(eq(alphaRaidsTable.id, raidId));
    }
    await db
      .delete(alphaBalanceTransactionsTable)
      .where(eq(alphaBalanceTransactionsTable.guildId, guildId));
    await db
      .delete(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
  }
});

test("comment proof is sufficient for a repost raid and legacy repost proof is retained", async () => {
  const guildId = `raid-test-${randomUUID()}`;
  const raidIds: number[] = [];
  try {
    const raid = await createRaid({
      guildId,
      creatorId: "raid-test-staff",
      postUrl: "https://x.com/brand/status/707070707",
      task: "LIKE+COMMENT+REPOST",
      reward: 10,
      totalPool: 30,
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    raidIds.push(raid.id);
    await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: "member-with-both-proofs",
      proofUrl: "https://x.com/member/status/808080808",
      repostUrl: "https://x.com/member/status/909090909",
    });
    const commentOnly = await submitRaidProof({
      guildId,
      raidId: raid.id,
      userId: "member-with-comment-only",
      proofUrl: "https://x.com/member/status/818181818",
    });
    assert.equal(commentOnly.repostUrl, null);
    const entries = await listRaidEntries(guildId, raid.id, 0);
    const legacyEntry = entries.entries.find(entry => entry.userId === "member-with-both-proofs");
    assert.equal(legacyEntry?.proofUrl, "https://x.com/member/status/808080808");
    assert.equal(legacyEntry?.repostUrl, "https://x.com/member/status/909090909");
    assert.equal(legacyEntry?.status, "pending");
  } finally {
    for (const raidId of raidIds) {
      await db.delete(alphaRaidsTable).where(eq(alphaRaidsTable.id, raidId));
    }
  }
});

test("public raid cards keep the X link, task order and verification action", () => {
  const raid = {
    id: 111, postUrl: "https://x.com/brand/status/12345", task: "LIKE+COMMENT+REPOST",
    status: "active", endsAt: new Date(Date.now() + 60_000),
    reward: 50, remainingPool: 9800, totalPool: 10000, assignRoleId: null,
  } as Parameters<typeof buildActiveRaidsMessage>[0][number];
  const active = buildActiveRaidsMessage([raid]);
  const card = active.embeds[0]!.toJSON();
  assert.equal(card.url, raid.postUrl);
  assert.match(card.title!, /@brand/);
  assert.match(card.description!, /❤️  Like.*🔁  Repost.*💬  Comment/s);
  assert.equal(card.fields?.some(field => field.name === "Approval role"), false);
  assert.equal(card.footer, undefined);
  const withRole = buildActiveRaidsMessage([{ ...raid, assignRoleId: "123456789012345678" }]).embeds[0]!.toJSON();
  assert.equal(withRole.fields?.find(field => field.name === "Approval role")?.value, "<@&123456789012345678>");
  assert.match(card.fields![0]!.value, /9,800.*10,000/);
  const buttons = active.components[0]!.toJSON().components;
  assert.deepEqual(buttons.slice(0, -1).map(b => "url" in b && b.url), [
    "https://twitter.com/intent/like?tweet_id=12345",
    "https://twitter.com/intent/retweet?tweet_id=12345",
    "https://twitter.com/intent/tweet?in_reply_to=12345",
  ]);
  assert.deepEqual(buttons.slice(0, -1).map(b => "label" in b && b.label), ["Like", "Repost", "Comment"]);
  const button = buttons.at(-1)!;
  assert.equal("custom_id" in button && button.custom_id, "alpha-raid:verify:111");
  assert.equal(button.disabled, false);
  const closed = buildActiveRaidsMessage([{ ...raid, endsAt: new Date(0) }]);
  assert.equal(closed.components[0]!.toJSON().components[0]!.disabled, true);
  assert.match(closed.embeds[0]!.toJSON().footer!.text, /closed/);
});

test("new raids ping only Citizens", () => {
  assert.deepEqual(newRaidMention(), {
    content: "<@&1566191312984739980>",
    allowedMentions: { parse: [], roles: ["1566191312984739980"] },
  });
});

