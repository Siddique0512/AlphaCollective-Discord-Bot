import {
  and,
  asc,
  desc,
  eq,
  gte,
  ne,
  sql,
} from "drizzle-orm";
import {
  alphaAuctionBidEventsTable,
  alphaAuctionAnnouncementsTable,
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalancesTable,
  alphaTreasuriesTable,
  alphaTreasuryTransactionsTable,
  db,
  type AlphaAuction,
  type AlphaAuctionBid,
} from "@workspace/db";
import { splitWinningBid } from "./auction-domain";

export const auctionWinnersChannelId = "1563771405957337198";

export class AuctionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuctionError";
  }
}

export class AuctionWalletStorageError extends AuctionError {
  readonly code = "AUCTION_WALLET_SCHEMA_REQUIRED";
  constructor() {
    super("Private auction wallet storage is not ready. The approved wallet schema update is required. No wallet was read or saved.");
    this.name = "AuctionWalletStorageError";
  }
}

export function missingWalletColumns(error: unknown) {
  let cause = error;
  for (let depth = 0; depth < 5 && cause && typeof cause === "object"; depth++) {
    const detail = cause as { code?: unknown; message?: unknown; cause?: unknown };
    if (detail.code === "42703" && typeof detail.message === "string" &&
      /\bwallet_(?:network|ciphertext)\b/.test(detail.message)) return true;
    cause = detail.cause;
  }
  return false;
}

export type CreateAuctionInput = {
  guildId: string;
  creatorId: string;
  title: string;
  projectX: string;
  description: string;
  spots: number;
  spotType: string;
  endsAt: Date;
  minBid: number;
  minIncrement: number;
  burnPercentage?: number;
  imageUrl: string | null;
  rules: string | null;
  channelId: string;
};

export type AuctionEditInput = Partial<
  Pick<
    AlphaAuction,
    | "title"
    | "projectX"
    | "description"
    | "spots"
    | "spotType"
    | "endsAt"
    | "minBid"
    | "minIncrement"
    | "burnPercentage"
    | "imageUrl"
    | "rules"
  >
>;

export type AuctionSettlement = {
  auction: AlphaAuction;
  settled: boolean;
  winners: AlphaAuctionBid[];
};

// Core auction operations must remain usable on databases that have not yet
// received the optional wallet columns. Keep wallet reads isolated in the
// winner-wallet service.
const auctionBidCoreColumns = {
  id: alphaAuctionBidsTable.id,
  auctionId: alphaAuctionBidsTable.auctionId,
  userId: alphaAuctionBidsTable.userId,
  amount: alphaAuctionBidsTable.amount,
  status: alphaAuctionBidsTable.status,
  createdAt: alphaAuctionBidsTable.createdAt,
  updatedAt: alphaAuctionBidsTable.updatedAt,
  settledAt: alphaAuctionBidsTable.settledAt,
};

function asCoreAuctionBid(bid: Omit<AlphaAuctionBid, "walletNetwork" | "walletCiphertext">): AlphaAuctionBid {
  return { ...bid, walletNetwork: null, walletCiphertext: null };
}

const maximumAlphaBalance = 2_147_483_647;

function assertWholePositive(value: number, label: string) {
  if (
    !Number.isInteger(value) ||
    value < 1 ||
    value > maximumAlphaBalance
  ) {
    throw new AuctionError(
      `${label} must be a positive whole number no greater than ${maximumAlphaBalance.toLocaleString()}.`,
    );
  }
}

function assertBurnPercentage(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new AuctionError("Burn percentage must be a whole number from 0 to 100.");
  }
}

export async function createAuction(input: CreateAuctionInput) {
  assertWholePositive(input.spots, "Spots");
  assertWholePositive(input.minBid, "Minimum bid");
  assertWholePositive(input.minIncrement, "Minimum increment");
  if (input.spots > 100) {
    throw new AuctionError("Spots cannot be greater than 100.");
  }
  assertBurnPercentage(input.burnPercentage ?? 40);
  if (!Number.isFinite(input.endsAt.getTime()) || input.endsAt.getTime() <= Date.now()) {
    throw new AuctionError("Auction end time must be in the future.");
  }
  if (
    !input.title.trim() ||
    !input.projectX.trim() ||
    !input.description.trim() ||
    !input.spotType.trim()
  ) {
    throw new AuctionError(
      "Title, project/X, description, and spot type cannot be blank.",
    );
  }

  const burnPercentage = input.burnPercentage ?? 40;
  const [auction] = await db
    .insert(alphaAuctionsTable)
    .values({
      guildId: input.guildId,
      creatorId: input.creatorId,
      title: input.title,
      projectX: input.projectX,
      description: input.description,
      spots: input.spots,
      spotType: input.spotType,
      endsAt: input.endsAt,
      minBid: input.minBid,
      minIncrement: input.minIncrement,
      burnPercentage,
      treasuryPercentage: 100 - burnPercentage,
      imageUrl: input.imageUrl,
      rules: input.rules,
      channelId: input.channelId,
      status: "active",
    })
    .returning();

  if (!auction) throw new AuctionError("Auction could not be created.");
  return auction;
}

export async function saveAuctionMessage(
  guildId: string,
  auctionId: number,
  messageId: string,
) {
  await db
    .update(alphaAuctionsTable)
    .set({ messageId })
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionsTable.id, auctionId),
      ),
    );
}

export async function getAuction(
  guildId: string,
  auctionId: number,
): Promise<AlphaAuction | undefined> {
  const [auction] = await db
    .select()
    .from(alphaAuctionsTable)
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionsTable.id, auctionId),
      ),
    )
    .limit(1);
  return auction;
}

export async function listActiveAuctions(guildId: string) {
  return db
    .select()
    .from(alphaAuctionsTable)
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionsTable.status, "active"),
      ),
    )
    .orderBy(asc(alphaAuctionsTable.endsAt))
    .limit(20);
}

export async function listRecentAuctions(guildId: string) {
  return db
    .select()
    .from(alphaAuctionsTable)
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        ne(alphaAuctionsTable.status, "active"),
      ),
    )
    .orderBy(desc(alphaAuctionsTable.createdAt))
    .limit(20);
}

export async function getAuctionBids(auctionId: number, database: Pick<typeof db, "select"> = db) {
  const bids = await database
    .select(auctionBidCoreColumns)
    .from(alphaAuctionBidsTable)
    .where(eq(alphaAuctionBidsTable.auctionId, auctionId))
    .orderBy(desc(alphaAuctionBidsTable.amount), asc(alphaAuctionBidsTable.userId));
  return bids.map(asCoreAuctionBid);
}

async function addBalance(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  guildId: string,
  userId: string,
  amount: number,
) {
  if (amount <= 0) return;
  const [credited] = await tx
    .insert(alphaBalancesTable)
    .values({ guildId, userId, balance: amount })
    .onConflictDoUpdate({
      target: [alphaBalancesTable.guildId, alphaBalancesTable.userId],
      set: {
        balance: sql`${alphaBalancesTable.balance} + ${amount}`,
        updatedAt: new Date(),
      },
      setWhere: sql`${alphaBalancesTable.balance} <= ${2_147_483_647 - amount}`,
    })
    .returning({ balance: alphaBalancesTable.balance });
  if (!credited) {
    throw new AuctionError("The refund would exceed the member's supported balance limit. No auction changes were saved.");
  }
}

export async function placeAuctionBid(
  guildId: string,
  auctionId: number,
  userId: string,
  amount: number,
  database: Pick<typeof db, "transaction"> = db,
) {
  assertWholePositive(amount, "Bid");

  return database.transaction(async (tx) => {
    const [auction] = await tx
      .select()
      .from(alphaAuctionsTable)
      .where(
        and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionsTable.id, auctionId),
        ),
      )
      .for("update")
      .limit(1);

    if (!auction) throw new AuctionError("Auction was not found.");
    if (auction.status !== "active") {
      throw new AuctionError("This auction is no longer accepting bids.");
    }
    if (auction.endsAt.getTime() <= Date.now()) {
      throw new AuctionError("This auction has reached its end time.");
    }

    const [currentBid] = await tx
      .select(auctionBidCoreColumns)
      .from(alphaAuctionBidsTable)
      .where(
        and(
          eq(alphaAuctionBidsTable.auctionId, auctionId),
          eq(alphaAuctionBidsTable.userId, userId),
        ),
      )
      .for("update")
      .limit(1);
    const [highestBid] = await tx
      .select({ amount: alphaAuctionBidsTable.amount })
      .from(alphaAuctionBidsTable)
      .where(
        and(
          eq(alphaAuctionBidsTable.auctionId, auctionId),
          eq(alphaAuctionBidsTable.status, "active"),
        ),
      )
      .orderBy(
        desc(alphaAuctionBidsTable.amount),
        asc(alphaAuctionBidsTable.userId),
      )
      .limit(1);
    const minimumAllowed = highestBid
      ? highestBid.amount + auction.minIncrement
      : auction.minBid;

    if (amount < minimumAllowed) {
      throw new AuctionError(
        `Your bid must be at least ${minimumAllowed.toLocaleString()} Alpha$.`,
      );
    }
    if (currentBid?.status === "active" && amount <= currentBid.amount) {
      throw new AuctionError("Your new bid must be higher than your current bid.");
    }

    const amountToReserve = amount - (currentBid?.status === "active" ? currentBid.amount : 0);
    await tx
      .insert(alphaBalancesTable)
      .values({ guildId, userId, balance: 0 })
      .onConflictDoNothing();
    const [debited] =
      amountToReserve === 0
        ? [{ userId }]
        : await tx
            .update(alphaBalancesTable)
            .set({
              balance: sql`${alphaBalancesTable.balance} - ${amountToReserve}`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(alphaBalancesTable.guildId, guildId),
                eq(alphaBalancesTable.userId, userId),
                gte(alphaBalancesTable.balance, amountToReserve),
              ),
            )
            .returning({ userId: alphaBalancesTable.userId });

    if (!debited) {
      throw new AuctionError(
        "You do not have enough available Alpha$ for that bid.",
      );
    }

    // Drizzle's table insert includes wallet columns as DEFAULT even when no
    // wallet value is supplied. Use an explicit core-column insert for legacy
    // databases where the optional wallet migration is not installed.
    const [bid] = (await tx.execute(sql`
      INSERT INTO alpha_auction_bids (
        auction_id, user_id, amount, status
      )
      VALUES (${auctionId}, ${userId}, ${amount}, 'active')
      ON CONFLICT (auction_id, user_id)
      DO UPDATE SET
        amount = EXCLUDED.amount,
        status = 'active',
        settled_at = NULL,
        updated_at = NOW()
      RETURNING
        id, auction_id AS "auctionId", user_id AS "userId", amount, status,
        created_at AS "createdAt", updated_at AS "updatedAt", settled_at AS "settledAt"
    `)).rows as Array<Omit<AlphaAuctionBid, "walletNetwork" | "walletCiphertext">>;

    if (!bid) throw new AuctionError("Your bid could not be saved.");
    await tx.insert(alphaAuctionBidEventsTable).values({
      auctionId,
      userId,
      action: currentBid?.status === "active" ? "raised" : "placed",
      amount,
    });
    return asCoreAuctionBid(bid);
  });
}

export async function cancelAuctionBid(
  guildId: string,
  auctionId: number,
  userId: string,
  database: Pick<typeof db, "transaction"> = db,
) {
  return database.transaction(async (tx) => {
    const [auction] = await tx
      .select()
      .from(alphaAuctionsTable)
      .where(
        and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionsTable.id, auctionId),
        ),
      )
      .for("update")
      .limit(1);
    if (!auction) throw new AuctionError("Auction was not found.");
    if (auction.status !== "active") {
      throw new AuctionError("Bids can only be cancelled while the auction is active.");
    }
    if (auction.endsAt.getTime() <= Date.now()) {
      throw new AuctionError("This auction has reached its end time; bids can no longer be cancelled.");
    }

    const [bid] = await tx
      .select(auctionBidCoreColumns)
      .from(alphaAuctionBidsTable)
      .where(
        and(
          eq(alphaAuctionBidsTable.auctionId, auctionId),
          eq(alphaAuctionBidsTable.userId, userId),
          eq(alphaAuctionBidsTable.status, "active"),
        ),
      )
      .for("update")
      .limit(1);
    if (!bid) throw new AuctionError("You do not have an active bid to cancel.");

    await addBalance(tx, guildId, userId, bid.amount);
    await tx
      .update(alphaAuctionBidsTable)
      .set({ status: "cancelled", settledAt: new Date(), updatedAt: new Date() })
      .where(eq(alphaAuctionBidsTable.id, bid.id));
    await tx.insert(alphaAuctionBidEventsTable).values({
      auctionId,
      userId,
      action: "cancelled",
      amount: bid.amount,
    });
    return asCoreAuctionBid(bid);
  });
}

export async function editAuction(
  guildId: string,
  auctionId: number,
  changes: AuctionEditInput,
) {
  return db.transaction(async (tx) => {
    const [auction] = await tx
      .select()
      .from(alphaAuctionsTable)
      .where(
        and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionsTable.id, auctionId),
        ),
      )
      .for("update")
      .limit(1);
    if (!auction) throw new AuctionError("Auction was not found.");
    if (auction.status !== "active") {
      throw new AuctionError("Only active auctions can be edited.");
    }
    if (auction.endsAt.getTime() <= Date.now()) {
      throw new AuctionError("This auction has ended and can no longer be edited.");
    }
    if (Object.keys(changes).length === 0) {
      throw new AuctionError("Provide at least one field to edit.");
    }
    if (
      changes.minBid !== undefined &&
      changes.minBid !== auction.minBid
    ) {
      const [existingBid] = await tx
        .select({ id: alphaAuctionBidsTable.id })
        .from(alphaAuctionBidsTable)
        .where(
          and(
            eq(alphaAuctionBidsTable.auctionId, auctionId),
            eq(alphaAuctionBidsTable.status, "active"),
          ),
        )
        .limit(1);
      if (existingBid) {
        throw new AuctionError(
          "Starting bid cannot be changed after the first active bid.",
        );
      }
    }
    if (changes.endsAt && (!Number.isFinite(changes.endsAt.getTime()) || changes.endsAt.getTime() <= Date.now())) {
      throw new AuctionError("New end time must be in the future.");
    }
    if (changes.minBid !== undefined) assertWholePositive(changes.minBid, "Minimum bid");
    if (changes.minIncrement !== undefined) {
      assertWholePositive(changes.minIncrement, "Minimum increment");
    }
    if (changes.spots !== undefined) assertWholePositive(changes.spots, "Spots");
    if (changes.spots !== undefined && changes.spots > 100) {
      throw new AuctionError("Spots cannot be greater than 100.");
    }
    if (changes.burnPercentage !== undefined) {
      assertBurnPercentage(changes.burnPercentage);
    }
    for (const [label, value] of [
      ["Title", changes.title],
      ["Project / X", changes.projectX],
      ["Description", changes.description],
      ["Spot type", changes.spotType],
    ] as const) {
      if (value !== undefined && !value.trim()) {
        throw new AuctionError(`${label} cannot be blank.`);
      }
    }

    const [updated] = await tx
      .update(alphaAuctionsTable)
      .set({
        ...changes,
        ...(changes.burnPercentage !== undefined
          ? { treasuryPercentage: 100 - changes.burnPercentage }
          : {}),
      })
      .where(eq(alphaAuctionsTable.id, auctionId))
      .returning();
    if (!updated) throw new AuctionError("Auction could not be updated.");
    return updated;
  });
}

export async function settleAuction(
  guildId: string,
  auctionId: number,
  force = false,
  database: Pick<typeof db, "transaction"> = db,
): Promise<AuctionSettlement> {
  return database.transaction(async (tx) => {
    const [auction] = await tx
      .select()
      .from(alphaAuctionsTable)
      .where(
        and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionsTable.id, auctionId),
        ),
      )
      .for("update")
      .limit(1);
    if (!auction) throw new AuctionError("Auction was not found.");
    if (auction.status !== "active") {
      return { auction, settled: false, winners: [] };
    }
    if (!force && auction.endsAt.getTime() > Date.now()) {
      return { auction, settled: false, winners: [] };
    }

    const bids = await tx
      .select(auctionBidCoreColumns)
      .from(alphaAuctionBidsTable)
      .where(
        and(
          eq(alphaAuctionBidsTable.auctionId, auctionId),
          eq(alphaAuctionBidsTable.status, "active"),
        ),
      )
      .orderBy(
        desc(alphaAuctionBidsTable.amount),
        asc(alphaAuctionBidsTable.createdAt),
        asc(alphaAuctionBidsTable.userId),
      )
      .for("update");
    const winners: AlphaAuctionBid[] = [];
    const winnerIds = new Set<string>();
    const settledAt = new Date();

    for (const [index, bid] of bids.entries()) {
      if (index < auction.spots) {
        const split = splitWinningBid(bid.amount, auction.burnPercentage);
        const [treasury] = await tx
          .insert(alphaTreasuriesTable)
          .values({ guildId, balance: split.treasury })
          .onConflictDoUpdate({
            target: alphaTreasuriesTable.guildId,
            set: {
              balance: sql`${alphaTreasuriesTable.balance} + ${split.treasury}`,
              updatedAt: settledAt,
            },
            setWhere: sql`${alphaTreasuriesTable.balance} <= ${2_147_483_647 - split.treasury}`,
          })
          .returning({ balance: alphaTreasuriesTable.balance });
        if (!treasury) {
          throw new AuctionError("Treasury balance limit reached. Settlement was not applied.");
        }
        await tx.insert(alphaTreasuryTransactionsTable).values({
          guildId,
          auctionId,
          userId: bid.userId,
          winningBid: bid.amount,
          burned: split.burned,
          treasuryAmount: split.treasury,
          createdAt: settledAt,
        });
        await tx.insert(alphaAuctionBidEventsTable).values({
          auctionId,
          userId: bid.userId,
          action: "won",
          amount: bid.amount,
          burned: split.burned,
          treasuryAmount: split.treasury,
          createdAt: settledAt,
        });
        const [winner] = await tx
          .update(alphaAuctionBidsTable)
          .set({ status: "won", settledAt, updatedAt: settledAt })
          .where(eq(alphaAuctionBidsTable.id, bid.id))
          .returning(auctionBidCoreColumns);
        if (winner) {
          winners.push(asCoreAuctionBid(winner));
          winnerIds.add(winner.userId);
        }
      } else {
        await addBalance(tx, guildId, bid.userId, bid.amount);
        await tx
          .update(alphaAuctionBidsTable)
          .set({ status: "lost", settledAt, updatedAt: settledAt })
          .where(eq(alphaAuctionBidsTable.id, bid.id));
        await tx.insert(alphaAuctionBidEventsTable).values({
          auctionId,
          userId: bid.userId,
          action: "refunded",
          amount: bid.amount,
          createdAt: settledAt,
        });
      }
    }

    const [completedAuction] = await tx
      .update(alphaAuctionsTable)
      .set({ status: "completed", settledAt })
      .where(eq(alphaAuctionsTable.id, auctionId))
      .returning();
    if (!completedAuction) {
      throw new AuctionError("Auction settlement could not be completed.");
    }
    if (winners.length > 0) {
      await tx.insert(alphaAuctionAnnouncementsTable).values({
        auctionId, guildId, channelId: auctionWinnersChannelId,
      }).onConflictDoNothing();
    }

    return {
      auction: completedAuction,
      settled: true,
      winners: winners.filter((winner) => winnerIds.has(winner.userId)),
    };
  });
}

export async function cancelAuction(guildId: string, auctionId: number) {
  return db.transaction(async (tx) => {
    const [auction] = await tx
      .select()
      .from(alphaAuctionsTable)
      .where(
        and(
          eq(alphaAuctionsTable.guildId, guildId),
          eq(alphaAuctionsTable.id, auctionId),
        ),
      )
      .for("update")
      .limit(1);
    if (!auction) throw new AuctionError("Auction was not found.");
    if (auction.status !== "active") {
      throw new AuctionError("Only active auctions can be cancelled.");
    }

    const bids = await tx
      .select(auctionBidCoreColumns)
      .from(alphaAuctionBidsTable)
      .where(
        and(
          eq(alphaAuctionBidsTable.auctionId, auctionId),
          eq(alphaAuctionBidsTable.status, "active"),
        ),
      )
      .for("update");
    const now = new Date();
    for (const bid of bids) {
      await addBalance(tx, guildId, bid.userId, bid.amount);
      await tx
        .update(alphaAuctionBidsTable)
        .set({ status: "cancelled", settledAt: now, updatedAt: now })
        .where(eq(alphaAuctionBidsTable.id, bid.id));
      await tx.insert(alphaAuctionBidEventsTable).values({
        auctionId,
        userId: bid.userId,
        action: "auction_cancelled_refund",
        amount: bid.amount,
        createdAt: now,
      });
    }
    const [cancelled] = await tx
      .update(alphaAuctionsTable)
      .set({ status: "cancelled", settledAt: now })
      .where(eq(alphaAuctionsTable.id, auctionId))
      .returning();
    if (!cancelled) throw new AuctionError("Auction could not be cancelled.");
    return { auction: cancelled, refundedBids: bids.length };
  });
}

export async function getTreasuryBalance(guildId: string) {
  const [treasury] = await db
    .select({ balance: alphaTreasuriesTable.balance })
    .from(alphaTreasuriesTable)
    .where(eq(alphaTreasuriesTable.guildId, guildId))
    .limit(1);
  return treasury?.balance ?? 0;
}

export async function getTreasuryHistory(guildId: string) {
  return db
    .select({
      auctionId: alphaTreasuryTransactionsTable.auctionId,
      userId: alphaTreasuryTransactionsTable.userId,
      winningBid: alphaTreasuryTransactionsTable.winningBid,
      burned: alphaTreasuryTransactionsTable.burned,
      treasuryAmount: alphaTreasuryTransactionsTable.treasuryAmount,
      createdAt: alphaTreasuryTransactionsTable.createdAt,
      auctionTitle: alphaAuctionsTable.title,
    })
    .from(alphaTreasuryTransactionsTable)
    .innerJoin(
      alphaAuctionsTable,
      eq(alphaTreasuryTransactionsTable.auctionId, alphaAuctionsTable.id),
    )
    .where(eq(alphaTreasuryTransactionsTable.guildId, guildId))
    .orderBy(desc(alphaTreasuryTransactionsTable.createdAt))
    .limit(10);
}

export async function getOpenAuctionsDue(
  guildId: string, now = new Date(), database: Pick<typeof db, "select"> = db,
) {
  return database
    .select({
      guildId: alphaAuctionsTable.guildId,
      auctionId: alphaAuctionsTable.id,
    })
    .from(alphaAuctionsTable)
    .where(
      and(
        eq(alphaAuctionsTable.guildId, guildId),
        eq(alphaAuctionsTable.status, "active"),
        sql`${alphaAuctionsTable.endsAt} <= ${now}`,
      ),
    )
    .orderBy(asc(alphaAuctionsTable.endsAt))
    .limit(50);
}

export async function getNextOpenAuctionDeadline(
  guildId: string,
  database: Pick<typeof db, "select"> = db,
) {
  const [auction] = await database
    .select({ endsAt: alphaAuctionsTable.endsAt })
    .from(alphaAuctionsTable)
    .where(and(
      eq(alphaAuctionsTable.guildId, guildId),
      eq(alphaAuctionsTable.status, "active"),
    ))
    .orderBy(asc(alphaAuctionsTable.endsAt))
    .limit(1);
  return auction?.endsAt;
}
