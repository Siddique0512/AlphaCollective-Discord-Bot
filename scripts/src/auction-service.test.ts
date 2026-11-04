import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  alphaAuctionBidsTable,
  alphaAuctionsTable,
  alphaBalancesTable,
  alphaTreasuriesTable,
  alphaTreasuryTransactionsTable,
  db,
  pool,
} from "@workspace/db";
import {
  cancelAuction,
  cancelAuctionBid,
  createAuction,
  editAuction,
  getNextOpenAuctionDeadline,
  getOpenAuctionsDue,
  getTreasuryBalance,
  getTreasuryHistory,
  placeAuctionBid,
  settleAuction,
} from "./auction-service";
import { buildAuctionResultsMessage } from "./auction-view";

test("auction workflow reserves bids, refunds losers, and settles winners once", async () => {
  const guildId = `auction-test-${randomUUID()}`;
  const winnerId = "winner-test-user";
  const loserId = "loser-test-user";
  const cancellerId = "cancel-test-user";
  const poorBidderId = "poor-test-user";
  let auctionId: number | undefined;
  let cancelledAuctionId: number | undefined;
  let expiredCancelAuctionId: number | undefined;

  try {
    await db.insert(alphaBalancesTable).values([
      { guildId, userId: winnerId, balance: 500 },
      { guildId, userId: loserId, balance: 500 },
      { guildId, userId: cancellerId, balance: 500 },
      { guildId, userId: poorBidderId, balance: 100 },
    ]);

    const auction = await createAuction({
      guildId,
      creatorId: "staff-test-user",
      title: "Test whitelist auction",
      projectX: "Test Project",
      description: "Test-only auction",
      spots: 1,
      spotType: "WL",
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
      minBid: 100,
      minIncrement: 5,
      imageUrl: null,
      rules: null,
      channelId: "test-channel",
    });
    auctionId = auction.id;
    assert.equal(auction.burnPercentage, 40);
    assert.equal(auction.treasuryPercentage, 60);
    const editedAuction = await editAuction(guildId, auction.id, {
      title: "Edited test auction",
    });
    assert.equal(editedAuction.title, "Edited test auction");
    const customSplit = await editAuction(guildId, auction.id, {
      burnPercentage: 35,
    });
    assert.equal(customSplit.burnPercentage, 35);
    assert.equal(customSplit.treasuryPercentage, 65);
    await editAuction(guildId, auction.id, { burnPercentage: 40 });

    await placeAuctionBid(guildId, auction.id, winnerId, 150);
    await assert.rejects(
      placeAuctionBid(guildId, auction.id, loserId, 154),
      /at least 155/,
    );
    await placeAuctionBid(guildId, auction.id, loserId, 155);
    await placeAuctionBid(guildId, auction.id, cancellerId, 160);
    await assert.rejects(
      placeAuctionBid(guildId, auction.id, poorBidderId, 1_000),
      /enough available Alpha\$/,
    );

    const cancelledBid = await cancelAuctionBid(
      guildId,
      auction.id,
      cancellerId,
    );
    assert.equal(cancelledBid.amount, 160);
    await placeAuctionBid(guildId, auction.id, winnerId, 160);

    const beforeSettlement = await db
      .select({ userId: alphaBalancesTable.userId, balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    assert.equal(beforeSettlement.find((row) => row.userId === winnerId)?.balance, 340);
    assert.equal(beforeSettlement.find((row) => row.userId === loserId)?.balance, 345);
    assert.equal(beforeSettlement.find((row) => row.userId === cancellerId)?.balance, 500);

    const scheduledEnd = new Date(Date.now() - 1_000);
    await db
      .update(alphaAuctionsTable)
      .set({ endsAt: scheduledEnd })
      .where(eq(alphaAuctionsTable.id, auction.id));
    const dueAuctions = await getOpenAuctionsDue(guildId);
    assert.ok(dueAuctions.some((due) => due.auctionId === auction.id));
    assert.equal(
      (await getNextOpenAuctionDeadline(guildId))?.getTime(),
      scheduledEnd.getTime(),
    );
    const settlement = await settleAuction(guildId, auction.id);
    assert.equal(settlement.settled, true);
    assert.equal(settlement.winners.length, 1);
    assert.equal(settlement.winners[0]?.userId, winnerId);
    const resultsEmbed = buildAuctionResultsMessage(
      settlement.auction,
      settlement.winners.map((winner) => ({
        userId: winner.userId,
        amount: winner.amount,
        status: winner.status,
        username: "Winner",
      })),
      2,
    );
    const winnersField = resultsEmbed.data.fields?.find(
      (field) => field.name === "Final Winners",
    );
    assert.match(winnersField?.value ?? "", /🔥 64/);
    assert.match(winnersField?.value ?? "", /🏦 96/);
    assert.match(winnersField?.value ?? "", /<@winner-test-user>/);

    const afterSettlement = await db
      .select({ userId: alphaBalancesTable.userId, balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    assert.equal(afterSettlement.find((row) => row.userId === winnerId)?.balance, 340);
    assert.equal(afterSettlement.find((row) => row.userId === loserId)?.balance, 500);
    assert.equal(afterSettlement.find((row) => row.userId === cancellerId)?.balance, 500);
    assert.equal(await getTreasuryBalance(guildId), 96);

    const history = await getTreasuryHistory(guildId);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.winningBid, 160);
    assert.equal(history[0]?.burned, 64);
    assert.equal(history[0]?.treasuryAmount, 96);

    const repeatedSettlement = await settleAuction(guildId, auction.id, true);
    assert.equal(repeatedSettlement.settled, false);
    assert.equal(await getTreasuryBalance(guildId), 96);

    const cancelledAuction = await createAuction({
      guildId,
      creatorId: "staff-test-user",
      title: "Cancellation test",
      projectX: "Test Project",
      description: "Test-only cancellation",
      spots: 1,
      spotType: "WL",
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
      minBid: 100,
      minIncrement: 5,
      imageUrl: null,
      rules: null,
      channelId: "test-channel",
    });
    cancelledAuctionId = cancelledAuction.id;
    await placeAuctionBid(guildId, cancelledAuction.id, winnerId, 100);
    const cancelled = await cancelAuction(guildId, cancelledAuction.id);
    assert.equal(cancelled.refundedBids, 1);

    const finalWinnerBalance = await db
      .select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(
        and(
          eq(alphaBalancesTable.guildId, guildId),
          eq(alphaBalancesTable.userId, winnerId),
        ),
      )
      .limit(1);
    assert.equal(finalWinnerBalance[0]?.balance, 340);
    const cancelledBidRows = await db
      .select({ status: alphaAuctionBidsTable.status })
      .from(alphaAuctionBidsTable)
      .where(eq(alphaAuctionBidsTable.auctionId, cancelledAuction.id));
    assert.equal(cancelledBidRows[0]?.status, "cancelled");

    const expiredAuction = await createAuction({
      guildId,
      creatorId: "staff-test-user",
      title: "Expired cancellation regression",
      projectX: "Test Project",
      description: "A bid cannot be withdrawn after the deadline.",
      spots: 1,
      spotType: "WL",
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
      minBid: 100,
      minIncrement: 5,
      imageUrl: null,
      rules: null,
      channelId: "test-channel",
    });
    expiredCancelAuctionId = expiredAuction.id;
    await placeAuctionBid(guildId, expiredAuction.id, winnerId, 100);
    await db
      .update(alphaAuctionsTable)
      .set({ endsAt: new Date(Date.now() - 1_000) })
      .where(eq(alphaAuctionsTable.id, expiredAuction.id));

    await assert.rejects(
      cancelAuctionBid(guildId, expiredAuction.id, winnerId),
      /reached its end time/,
    );
    const [expiredBidderBalance] = await db
      .select({ balance: alphaBalancesTable.balance })
      .from(alphaBalancesTable)
      .where(and(
        eq(alphaBalancesTable.guildId, guildId),
        eq(alphaBalancesTable.userId, winnerId),
      ));
    assert.equal(expiredBidderBalance?.balance, 240);
    const expiredSettlement = await settleAuction(guildId, expiredAuction.id);
    assert.equal(expiredSettlement.settled, true);
    assert.equal(expiredSettlement.winners[0]?.userId, winnerId);
  } finally {
    if (auctionId) {
      await db
        .delete(alphaAuctionsTable)
        .where(eq(alphaAuctionsTable.id, auctionId));
    }
    if (cancelledAuctionId) {
      await db
        .delete(alphaAuctionsTable)
        .where(eq(alphaAuctionsTable.id, cancelledAuctionId));
    }
    if (expiredCancelAuctionId) {
      await db
        .delete(alphaAuctionsTable)
        .where(eq(alphaAuctionsTable.id, expiredCancelAuctionId));
    }
    await db
      .delete(alphaTreasuryTransactionsTable)
      .where(eq(alphaTreasuryTransactionsTable.guildId, guildId));
    await db
      .delete(alphaTreasuriesTable)
      .where(eq(alphaTreasuriesTable.guildId, guildId));
    await db
      .delete(alphaBalancesTable)
      .where(eq(alphaBalancesTable.guildId, guildId));
    await pool.end();
  }
});
