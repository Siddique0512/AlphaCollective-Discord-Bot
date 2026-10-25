import { and, asc, desc, eq } from "drizzle-orm";
import { alphaAuctionBidsTable as bids, alphaAuctionsTable as auctions,
  alphaAuctionBidEventsTable as events, db } from "@workspace/db";
import { AuctionError, AuctionWalletStorageError, missingWalletColumns } from "./auction-service";
import { decryptAuctionWallet, encryptAuctionWallet, validateAuctionWallet, walletContext, type AuctionWallet } from "./auction-wallet";

type WalletDatabase = Pick<typeof db, "select" | "transaction">;

function validAuctionId(id: number) {
  if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new AuctionError("Auction ID is invalid.");
}

export async function getOwnWinningBid(guildId: string, auctionId: number, userId: string,
  database: Pick<typeof db, "select"> = db) {
  validAuctionId(auctionId);
  let record;
  try {
    [record] = await database.select({ auction: auctions, bid: bids }).from(bids)
      .innerJoin(auctions, eq(auctions.id, bids.auctionId)).where(and(
        eq(auctions.guildId, guildId), eq(auctions.id, auctionId),
        eq(auctions.status, "completed"), eq(bids.userId, userId), eq(bids.status, "won"),
      )).limit(1);
  } catch (error) {
    if (missingWalletColumns(error)) throw new AuctionWalletStorageError();
    throw error;
  }
  if (!record) throw new AuctionError("Only a winner of this completed auction can submit a wallet or view their winning bid.");
  return record;
}

export async function saveWinnerWallet(guildId: string, auctionId: number, userId: string,
  wallet: AuctionWallet, database: WalletDatabase = db) {
  validAuctionId(auctionId);
  return database.transaction(async tx => {
    // Same auction-first lock order as bidding/settlement. Recheck eligibility
    // inside the write transaction; never trust button IDs or an earlier form.
    const [auction] = await tx.select().from(auctions).where(and(
      eq(auctions.id, auctionId), eq(auctions.guildId, guildId),
    )).for("update").limit(1);
    if (!auction || auction.status !== "completed") {
      throw new AuctionError("Wallets can only be submitted for completed auctions you won.");
    }
    const [bid] = await tx.select().from(bids).where(and(
      eq(bids.auctionId, auctionId), eq(bids.userId, userId), eq(bids.status, "won"),
    )).for("update").limit(1);
    if (!bid) throw new AuctionError("Only this auction's winner can submit their wallet.");
    if (bid.walletCiphertext) throw new AuctionError("Your wallet has already been submitted. Contact authorized staff if it needs correcting.");
    const valid = validateAuctionWallet(wallet.network, wallet.address);
    const ciphertext = encryptAuctionWallet(valid, walletContext(guildId, auctionId, userId));
    await tx.update(bids).set({
      walletNetwork: valid.network, walletCiphertext: ciphertext, updatedAt: new Date(),
    }).where(eq(bids.id, bid.id));
    await tx.insert(events).values({
      auctionId, userId, action: "wallet_submitted", amount: bid.amount,
    });
  }).catch(error => {
    if (missingWalletColumns(error)) throw new AuctionWalletStorageError();
    throw error;
  });
}

export async function getWinnerWallets(guildId: string, auctionId: number, authorizedStaff: boolean,
  database: Pick<typeof db, "select"> = db) {
  // Permission denial must occur before any read or decryption.
  if (!authorizedStaff) throw new AuctionError("Only authorized staff with Manage Server permission can view winner wallets.");
  validAuctionId(auctionId);
  const [auction] = await database.select().from(auctions).where(and(
    eq(auctions.id, auctionId), eq(auctions.guildId, guildId),
  )).limit(1);
  if (!auction || auction.status !== "completed") throw new AuctionError("Completed auction was not found.");
  let winners;
  try {
    winners = await database.select().from(bids).where(and(
      eq(bids.auctionId, auctionId), eq(bids.status, "won"),
    )).orderBy(desc(bids.amount), asc(bids.userId));
  } catch (error) {
    if (missingWalletColumns(error)) throw new AuctionWalletStorageError();
    throw error;
  }
  return { auction, winners: winners.map(bid => {
    if (!bid.walletCiphertext) return { userId: bid.userId, wallet: null, unavailable: false };
    try {
      return { userId: bid.userId, wallet: decryptAuctionWallet(bid.walletCiphertext,
        walletContext(guildId, auctionId, bid.userId)), unavailable: false };
    } catch {
      return { userId: bid.userId, wallet: null, unavailable: true };
    }
  }) };
}
