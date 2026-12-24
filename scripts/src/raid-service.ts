import { and, asc, count, desc, eq, sql, sum } from "drizzle-orm";
import {
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalanceTransactionsTable,
  alphaBalancesTable,
  alphaRaidRewardsTable,
  alphaRaidsTable,
  alphaRaidSubmissionEventsTable,
  alphaRaidSubmissionsTable,
  db,
  type AlphaRaid,
  type AlphaRaidSubmission,
} from "@workspace/db";

const maximumBalance = 2_147_483_647;

export class RaidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RaidError";
  }
}

export type RaidTask =
  | "LIKE"
  | "LIKE+COMMENT"
  | "LIKE+REPOST"
  | "LIKE+COMMENT+REPOST";
const supportedRaidTasks = new Set<RaidTask>([
  "LIKE",
  "LIKE+COMMENT",
  "LIKE+REPOST",
  "LIKE+COMMENT+REPOST",
]);

function hasRaidTask(task: string, requested: "COMMENT" | "REPOST") {
  return task.split("+").includes(requested);
}

export function parseXStatusLink(value: string) {
  const normalized = value.trim();
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new RaidError(
      "Use a direct X post link in the form https://x.com/username/status/123456.",
    );
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const segments = url.pathname.split("/").filter(Boolean);
  if (
    url.protocol !== "https:" ||
    !["x.com", "twitter.com"].includes(host) ||
    segments.length < 3 ||
    segments[1]?.toLowerCase() !== "status" ||
    !/^\d+$/.test(segments[2] ?? "")
  ) {
    throw new RaidError(
      "Use a direct X post link in the form https://x.com/username/status/123456.",
    );
  }
  return {
    url: `https://${host}/${segments.slice(0, 3).join("/")}`,
    postId: segments[2]!,
  };
}

function assertPositiveInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximumBalance) {
    throw new RaidError(
      `${label} must be a positive whole number no greater than ${maximumBalance.toLocaleString()}.`,
    );
  }
}

export async function createRaid(input: {
  guildId: string;
  creatorId: string;
  channelId?: string;
  postUrl: string;
  task: RaidTask;
  assignRoleId?: string | null;
  reward: number;
  totalPool: number;
  endsAt: Date;
}) {
  if (!supportedRaidTasks.has(input.task)) {
    throw new RaidError("Choose a supported Like, Comment, and/or Repost task.");
  }
  const post = parseXStatusLink(input.postUrl);
  assertPositiveInteger(input.reward, "Reward");
  assertPositiveInteger(input.totalPool, "Reward pool");
  if (input.reward > input.totalPool) {
    throw new RaidError("Per-member reward cannot exceed the total reward pool.");
  }
  if (!Number.isFinite(input.endsAt.getTime()) || input.endsAt.getTime() <= Date.now()) {
    throw new RaidError("Raid deadline must be in the future.");
  }

  const [raid] = await db
    .insert(alphaRaidsTable)
    .values({
      guildId: input.guildId,
      creatorId: input.creatorId,
      channelId: input.channelId,
      postUrl: post.url,
      postId: post.postId,
      task: input.task,
      assignRoleId: input.assignRoleId ?? null,
      reward: input.reward,
      totalPool: input.totalPool,
      remainingPool: input.totalPool,
      endsAt: input.endsAt,
      status: "active",
    })
    .returning();
  if (!raid) throw new RaidError("Raid could not be created.");
  return raid;
}

export async function setRaidPublishedMessage(
  guildId: string,
  raidId: number,
  channelId: string,
  messageId: string,
) {
  const [raid] = await db
    .update(alphaRaidsTable)
    .set({ channelId, messageId })
    .where(
      and(
        eq(alphaRaidsTable.guildId, guildId),
        eq(alphaRaidsTable.id, raidId),
      ),
    )
    .returning();
  if (!raid) throw new RaidError("Raid was not found after publishing.");
  return raid;
}

export async function getRaid(guildId: string, raidId: number) {
  const [raid] = await db
    .select()
    .from(alphaRaidsTable)
    .where(
      and(eq(alphaRaidsTable.guildId, guildId), eq(alphaRaidsTable.id, raidId)),
    )
    .limit(1);
  return raid;
}

export async function listActiveRaids(guildId: string) {
  const now = new Date();
  await db
    .update(alphaRaidsTable)
    .set({ status: "ended", endedAt: now })
    .where(
      and(
        eq(alphaRaidsTable.guildId, guildId),
        eq(alphaRaidsTable.status, "active"),
        sql`${alphaRaidsTable.endsAt} <= ${now}`,
      ),
    );
  return db
    .select()
    .from(alphaRaidsTable)
    .where(
      and(
        eq(alphaRaidsTable.guildId, guildId),
        eq(alphaRaidsTable.status, "active"),
      ),
    )
    .orderBy(asc(alphaRaidsTable.endsAt))
    .limit(5);
}

export async function editRaid(
  guildId: string,
  raidId: number,
  changes: Partial<{
    postUrl: string;
    reward: number;
    totalPool: number;
    endsAt: Date;
    assignRoleId: string | null;
  }>,
) {
  return db.transaction(async (tx) => {
    const [raid] = await tx
      .select()
      .from(alphaRaidsTable)
      .where(
        and(
          eq(alphaRaidsTable.guildId, guildId),
          eq(alphaRaidsTable.id, raidId),
        ),
      )
      .for("update")
      .limit(1);
    if (!raid) throw new RaidError("Raid was not found.");
    if (raid.status !== "active") throw new RaidError("Only active raids can be edited.");
    if (changes.postUrl !== undefined) {
      const [existingSubmission] = await tx
        .select({ id: alphaRaidSubmissionsTable.id })
        .from(alphaRaidSubmissionsTable)
        .where(eq(alphaRaidSubmissionsTable.raidId, raidId))
        .limit(1);
      if (existingSubmission) {
        throw new RaidError("The X post cannot be changed after members have submitted proof.");
      }
    }

    const changesToApply: Partial<AlphaRaid> = {};
    if (changes.postUrl !== undefined) {
      const post = parseXStatusLink(changes.postUrl);
      changesToApply.postUrl = post.url;
      changesToApply.postId = post.postId;
    }
    const reward = changes.reward ?? raid.reward;
    const totalPool = changes.totalPool ?? raid.totalPool;
    assertPositiveInteger(reward, "Reward");
    assertPositiveInteger(totalPool, "Reward pool");
    if (reward > totalPool) {
      throw new RaidError("Per-member reward cannot exceed the total reward pool.");
    }
    const paid = raid.totalPool - raid.remainingPool;
    if (totalPool < paid) {
      throw new RaidError("Reward pool cannot be less than the amount already paid.");
    }
    if (changes.endsAt && (!Number.isFinite(changes.endsAt.getTime()) || changes.endsAt.getTime() <= Date.now())) {
      throw new RaidError("Raid deadline must be in the future.");
    }
    if (changes.reward !== undefined) changesToApply.reward = reward;
    if (changes.totalPool !== undefined) {
      changesToApply.totalPool = totalPool;
      changesToApply.remainingPool = totalPool - paid;
    }
    if (changes.endsAt !== undefined) changesToApply.endsAt = changes.endsAt;
    if (changes.assignRoleId !== undefined) {
      changesToApply.assignRoleId = changes.assignRoleId;
    }

    const [updated] = await tx
      .update(alphaRaidsTable)
      .set(changesToApply)
      .where(eq(alphaRaidsTable.id, raidId))
      .returning();
    if (!updated) throw new RaidError("Raid could not be updated.");
    return updated;
  });
}

export async function endRaid(guildId: string, raidId: number) {
  const now = new Date();
  const [raid] = await db
    .update(alphaRaidsTable)
    .set({ status: "ended", endedAt: now })
    .where(
      and(
        eq(alphaRaidsTable.guildId, guildId),
        eq(alphaRaidsTable.id, raidId),
        eq(alphaRaidsTable.status, "active"),
      ),
    )
    .returning();
  if (!raid) throw new RaidError("Raid was not found or has already ended.");
  return raid;
}

export async function endExpiredRaids(guildId: string, now = new Date()) {
  const due = await db
    .select({ id: alphaRaidsTable.id })
    .from(alphaRaidsTable)
    .where(
      and(
        eq(alphaRaidsTable.guildId, guildId),
        eq(alphaRaidsTable.status, "active"),
        sql`${alphaRaidsTable.endsAt} <= ${now}`,
      ),
    )
    .orderBy(asc(alphaRaidsTable.endsAt))
    .limit(100);
  const ended = [];
  for (const item of due) {
    const [raid] = await db
      .update(alphaRaidsTable)
      .set({ status: "ended", endedAt: now })
      .where(
        and(
          eq(alphaRaidsTable.guildId, guildId),
          eq(alphaRaidsTable.id, item.id),
          eq(alphaRaidsTable.status, "active"),
          sql`${alphaRaidsTable.endsAt} <= ${now}`,
        ),
      )
      .returning();
    if (raid) ended.push(raid);
  }
  return ended;
}

export async function getNextActiveRaidDeadline(guildId: string) {
  const [raid] = await db
    .select({ endsAt: alphaRaidsTable.endsAt })
    .from(alphaRaidsTable)
    .where(and(
      eq(alphaRaidsTable.guildId, guildId),
      eq(alphaRaidsTable.status, "active"),
    ))
    .orderBy(asc(alphaRaidsTable.endsAt))
    .limit(1);
  return raid?.endsAt;
}

export async function submitRaidProof(input: {
  guildId: string;
  raidId: number;
  userId: string;
  proofUrl?: string;
  repostUrl?: string;
  likeProof?: string;
}) {
  return db.transaction(async (tx) => {
    const [raid] = await tx
      .select()
      .from(alphaRaidsTable)
      .where(
        and(
          eq(alphaRaidsTable.guildId, input.guildId),
          eq(alphaRaidsTable.id, input.raidId),
        ),
      )
      .for("update")
      .limit(1);
    if (!raid || raid.status !== "active" || raid.endsAt.getTime() <= Date.now()) {
      throw new RaidError("This raid is no longer accepting proof.");
    }
    const requiresComment = hasRaidTask(raid.task, "COMMENT");
    const requiresRepost = hasRaidTask(raid.task, "REPOST");
    const comment = input.proofUrl ? parseXStatusLink(input.proofUrl) : null;
    const repost = input.repostUrl ? parseXStatusLink(input.repostUrl) : null;
    if (requiresComment && !comment) {
      throw new RaidError("A direct link to your X comment is required for this raid.");
    }
    if (!requiresComment && comment) {
      throw new RaidError("This raid does not request a comment link.");
    }
    if (!requiresRepost && repost) {
      throw new RaidError("This raid does not request a repost link.");
    }
    if (comment && comment.postId === raid.postId) {
      throw new RaidError("Submit a direct link to your comment, not the original raid post.");
    }
    if (repost && repost.postId === raid.postId) {
      throw new RaidError("Submit a direct link to your repost, not the original raid post.");
    }
    const likeProof = input.likeProof?.trim().replace(/^@/, "");
    if (!requiresComment && !likeProof && !repost) {
      throw new RaidError("Enter the X username you used to like the post.");
    }
    if (requiresComment && input.likeProof) {
      throw new RaidError("This raid does not request an X username field.");
    }
    if (likeProof && !/^[A-Za-z0-9_]{1,15}$/.test(likeProof)) {
      throw new RaidError("Enter a valid X username (up to 15 letters, numbers, or underscores).");
    }

    const [submission] = await tx
      .insert(alphaRaidSubmissionsTable)
      .values({
        raidId: raid.id,
        guildId: input.guildId,
        userId: input.userId,
        proofUrl: comment?.url ?? null,
        repostUrl: repost?.url ?? null,
        likeProof: likeProof ? `@${likeProof}` : null,
        status: "pending",
      })
      .onConflictDoNothing()
      .returning();
    if (!submission) {
      throw new RaidError("You already submitted proof for this raid.");
    }
    await tx.insert(alphaRaidSubmissionEventsTable).values({
      raidId: raid.id,
      submissionId: submission.id,
      guildId: input.guildId,
      userId: input.userId,
      status: "pending",
    });
    return submission;
  });
}

export async function getRaidSubmission(guildId: string, submissionId: number) {
  const [submission] = await db
    .select()
    .from(alphaRaidSubmissionsTable)
    .where(
      and(
        eq(alphaRaidSubmissionsTable.guildId, guildId),
        eq(alphaRaidSubmissionsTable.id, submissionId),
      ),
    )
    .limit(1);
  return submission;
}

export async function listPendingRaidSubmissions(
  guildId: string,
  raidId?: number,
) {
  const filters = [
    eq(alphaRaidSubmissionsTable.guildId, guildId),
    eq(alphaRaidSubmissionsTable.status, "pending"),
  ];
  if (raidId !== undefined) filters.push(eq(alphaRaidSubmissionsTable.raidId, raidId));
  return db
    .select({
      id: alphaRaidSubmissionsTable.id,
      raidId: alphaRaidSubmissionsTable.raidId,
      userId: alphaRaidSubmissionsTable.userId,
      proofUrl: alphaRaidSubmissionsTable.proofUrl,
      repostUrl: alphaRaidSubmissionsTable.repostUrl,
      likeProof: alphaRaidSubmissionsTable.likeProof,
      submittedAt: alphaRaidSubmissionsTable.submittedAt,
      postUrl: alphaRaidsTable.postUrl,
      reward: alphaRaidsTable.reward,
      task: alphaRaidsTable.task,
    })
    .from(alphaRaidSubmissionsTable)
    .innerJoin(
      alphaRaidsTable,
      eq(alphaRaidSubmissionsTable.raidId, alphaRaidsTable.id),
    )
    .where(and(...filters))
    .orderBy(asc(alphaRaidSubmissionsTable.submittedAt))
    .limit(10);
}

export async function listRaidEntries(
  guildId: string,
  raidId: number,
  page: number,
  pageSize = 4,
) {
  if (
    !Number.isSafeInteger(page) ||
    page < 0 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 4
  ) {
    throw new RaidError("That entries page is invalid.");
  }
  const filter = and(
    eq(alphaRaidSubmissionsTable.guildId, guildId),
    eq(alphaRaidSubmissionsTable.raidId, raidId),
  );
  const [countResult] = await db
    .select({ total: count() })
    .from(alphaRaidSubmissionsTable)
    .where(filter);
  const total = countResult?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const entries = await db
    .select({
      id: alphaRaidSubmissionsTable.id,
      raidId: alphaRaidSubmissionsTable.raidId,
      userId: alphaRaidSubmissionsTable.userId,
      proofUrl: alphaRaidSubmissionsTable.proofUrl,
      repostUrl: alphaRaidSubmissionsTable.repostUrl,
      likeProof: alphaRaidSubmissionsTable.likeProof,
      status: alphaRaidSubmissionsTable.status,
      submittedAt: alphaRaidSubmissionsTable.submittedAt,
    })
    .from(alphaRaidSubmissionsTable)
    .where(filter)
    .orderBy(asc(alphaRaidSubmissionsTable.id))
    .limit(pageSize)
    .offset(currentPage * pageSize);
  return { entries, total, page: currentPage, pageCount };
}

export async function listMemberRaidSubmissions(
  guildId: string,
  userId: string,
  raidId?: number,
) {
  const filters = [
    eq(alphaRaidSubmissionsTable.guildId, guildId),
    eq(alphaRaidSubmissionsTable.userId, userId),
  ];
  if (raidId !== undefined) filters.push(eq(alphaRaidSubmissionsTable.raidId, raidId));
  return db
    .select({
      id: alphaRaidSubmissionsTable.id,
      raidId: alphaRaidSubmissionsTable.raidId,
      status: alphaRaidSubmissionsTable.status,
      proofUrl: alphaRaidSubmissionsTable.proofUrl,
      submittedAt: alphaRaidSubmissionsTable.submittedAt,
      reviewedAt: alphaRaidSubmissionsTable.reviewedAt,
      reviewReason: alphaRaidSubmissionsTable.reviewReason,
      paidAt: alphaRaidSubmissionsTable.paidAt,
      reward: alphaRaidsTable.reward,
    })
    .from(alphaRaidSubmissionsTable)
    .innerJoin(
      alphaRaidsTable,
      eq(alphaRaidSubmissionsTable.raidId, alphaRaidsTable.id),
    )
    .where(and(...filters))
    .orderBy(desc(alphaRaidSubmissionsTable.submittedAt))
    .limit(10);
}

export async function approveRaidSubmission(
  guildId: string,
  submissionId: number,
  staffId: string,
  expectedRaidId?: number,
) {
  return db.transaction(async (tx) => {
    const [submission] = await tx
      .select()
      .from(alphaRaidSubmissionsTable)
      .where(
        and(
          eq(alphaRaidSubmissionsTable.guildId, guildId),
          eq(alphaRaidSubmissionsTable.id, submissionId),
          ...(expectedRaidId === undefined
            ? []
            : [eq(alphaRaidSubmissionsTable.raidId, expectedRaidId)]),
        ),
      )
      .for("update")
      .limit(1);
    if (!submission) throw new RaidError("Submission was not found.");
    if (submission.status !== "pending") {
      throw new RaidError("This submission has already been reviewed.");
    }

    const [raid] = await tx
      .select()
      .from(alphaRaidsTable)
      .where(eq(alphaRaidsTable.id, submission.raidId))
      .for("update")
      .limit(1);
    if (!raid || raid.guildId !== guildId) throw new RaidError("Raid was not found.");
    if (raid.remainingPool < raid.reward) {
      throw new RaidError("The raid pool cannot cover this reward. No payment was made.");
    }

    await tx
      .insert(alphaBalancesTable)
      .values({ guildId, userId: submission.userId, balance: 0 })
      .onConflictDoNothing();
    const [balance] = await tx
      .select({ amount: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, submission.userId),
        ),
      )
      .for("update");
    if (!balance) throw new RaidError("Member balance could not be loaded.");
    const balanceAfter = balance.amount + raid.reward;
    const [reserved] = await tx
      .select({ amount: sum(alphaAuctionBidsTable.amount) })
      .from(alphaAuctionBidsTable)
      .innerJoin(alphaAuctionsTable, eq(alphaAuctionBidsTable.auctionId, alphaAuctionsTable.id))
      .where(and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionBidsTable.userId, submission.userId),
        eq(alphaAuctionBidsTable.status, "active"),
      ));
    if (balanceAfter + Number(reserved?.amount ?? 0) > maximumBalance) {
      throw new RaidError("Reward would exceed the maximum supported Alpha$ balance, including reserved bids.");
    }

    const now = new Date();
    await tx
      .update(alphaBalancesTable)
      .set({ balance: balanceAfter, updatedAt: now })
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, submission.userId),
        ),
      );
    await tx.insert(alphaBalanceTransactionsTable).values({
      guildId,
      userId: submission.userId,
      actorId: staffId,
      direction: "add",
      amount: raid.reward,
      balanceBefore: balance.amount,
      balanceAfter,
      reason: `Raid #${raid.id} reward (submission #${submission.id})`,
      createdAt: now,
    });
    await tx.insert(alphaRaidRewardsTable).values({
      raidId: raid.id,
      submissionId: submission.id,
      guildId,
      userId: submission.userId,
      approvedBy: staffId,
      amount: raid.reward,
      createdAt: now,
    });
    await tx.insert(alphaRaidSubmissionEventsTable).values([
      {
        raidId: raid.id,
        submissionId: submission.id,
        guildId,
        userId: submission.userId,
        actorId: staffId,
        status: "approved",
        createdAt: now,
      },
      {
        raidId: raid.id,
        submissionId: submission.id,
        guildId,
        userId: submission.userId,
        actorId: staffId,
        status: "reward_paid",
        amount: raid.reward,
        createdAt: now,
      },
    ]);
    await tx
      .update(alphaRaidsTable)
      .set({
        remainingPool: sql`${alphaRaidsTable.remainingPool} - ${raid.reward}`,
      })
      .where(eq(alphaRaidsTable.id, raid.id));
    const [updated] = await tx
      .update(alphaRaidSubmissionsTable)
      .set({
        status: "reward_paid",
        reviewedBy: staffId,
        reviewedAt: now,
        paidAt: now,
        reviewReason: "Manually verified and approved by staff.",
      })
      .where(eq(alphaRaidSubmissionsTable.id, submission.id))
      .returning();
    if (!updated) throw new RaidError("Submission could not be marked as paid.");
    return {
      submission: updated,
      amount: raid.reward,
      balanceAfter,
      assignRoleId: raid.assignRoleId,
    };
  });
}

export async function rejectRaidSubmission(
  guildId: string,
  submissionId: number,
  staffId: string,
  reason: string,
  expectedRaidId?: number,
) {
  return db.transaction(async (tx) => {
    const [submission] = await tx
      .select()
      .from(alphaRaidSubmissionsTable)
      .where(
        and(
          eq(alphaRaidSubmissionsTable.guildId, guildId),
          eq(alphaRaidSubmissionsTable.id, submissionId),
          ...(expectedRaidId === undefined
            ? []
            : [eq(alphaRaidSubmissionsTable.raidId, expectedRaidId)]),
        ),
      )
      .for("update")
      .limit(1);
    if (!submission) throw new RaidError("Submission was not found.");
    if (submission.status !== "pending") {
      throw new RaidError("This submission has already been reviewed.");
    }
    const now = new Date();
    const [updated] = await tx
      .update(alphaRaidSubmissionsTable)
      .set({
        status: "rejected",
        reviewedBy: staffId,
        reviewedAt: now,
        reviewReason: reason.trim().slice(0, 500) || "Rejected by staff.",
      })
      .where(eq(alphaRaidSubmissionsTable.id, submission.id))
      .returning();
    if (!updated) throw new RaidError("Submission could not be rejected.");
    await tx.insert(alphaRaidSubmissionEventsTable).values({
      raidId: submission.raidId,
      submissionId: submission.id,
      guildId,
      userId: submission.userId,
      actorId: staffId,
      status: "rejected",
      detail: reason.trim().slice(0, 500) || null,
      createdAt: now,
    });
    return updated;
  });
}

export type RaidSubmissionDisplay = Pick<
  AlphaRaidSubmission,
  "id" | "raidId" | "userId" | "proofUrl" | "submittedAt"
>;

