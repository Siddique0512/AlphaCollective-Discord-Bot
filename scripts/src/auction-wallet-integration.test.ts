import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { db, pool, alphaAuctionsTable, alphaAuctionBidsTable, alphaBalancesTable,
  alphaTreasuriesTable, alphaTreasuryTransactionsTable, alphaAuctionAnnouncementsTable } from "@workspace/db";
import { placeAuctionBid, settleAuction } from "./auction-service";
import { decryptAuctionWallet, walletContext } from "./auction-wallet";
import { PostgresAuctionOutbox } from "./auction-announcements";

after(() => pool.end());
const wallet = { network: "evm" as const, address: "0x52908400098527886E0F7030069857D2E4169EE7" };
const rollback = new Error("Intentional test rollback");

test("temporary PostgreSQL tables verify encrypted bidding, balances, settlement and persistent outbox atomically", async () => {
  const original = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "isolated-test-only-session-encryption-key";
  try {
    await assert.rejects(db.transaction(async tx => {
      const tables = ["alpha_auctions", "alpha_auction_bids", "alpha_auction_bid_events",
        "alpha_balances", "alpha_treasuries", "alpha_treasury_transactions"];
      for (const [index, table] of tables.entries()) {
        await tx.execute(sql.raw(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL) ON COMMIT DROP`));
        if (!["alpha_balances", "alpha_treasuries"].includes(table)) {
          await tx.execute(sql.raw(`CREATE TEMP SEQUENCE wallet_test_${index}`));
          await tx.execute(sql.raw(`ALTER TABLE ${table} ALTER COLUMN id SET DEFAULT nextval('pg_temp.wallet_test_${index}')`));
        }
      }
      await tx.execute(sql.raw(`ALTER TABLE alpha_auction_bids
        ADD COLUMN IF NOT EXISTS wallet_network text, ADD COLUMN IF NOT EXISTS wallet_ciphertext text;
        ALTER TABLE alpha_auction_bids ADD FOREIGN KEY (auction_id) REFERENCES alpha_auctions(id);
        CREATE TEMP TABLE alpha_auction_announcements (
          auction_id integer PRIMARY KEY REFERENCES alpha_auctions(id),
          guild_id text NOT NULL, channel_id text NOT NULL, status text NOT NULL DEFAULT 'pending',
          next_page integer NOT NULL DEFAULT 0, message_ids jsonb NOT NULL DEFAULT '[]',
          attempted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
        ) ON COMMIT DROP`));
      const [auction] = await tx.insert(alphaAuctionsTable).values({
        guildId: "isolated", creatorId: "staff", title: "Test", projectX: "@test", description: "Test",
        spots: 1, spotType: "WL", endsAt: new Date(Date.now() + 60000), minBid: 100, minIncrement: 5,
        channelId: "origin",
      }).returning();
      assert.ok(auction);
      await tx.insert(alphaBalancesTable).values([
        { guildId: "isolated", userId: "winner", balance: 500 },
        { guildId: "isolated", userId: "loser", balance: 500 },
      ]);
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 100, undefined, tx), /wallet is required/);
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 100,
        { network: "solana", address: wallet.address }, tx));
      const first = await placeAuctionBid("isolated", auction.id, "loser", 100, wallet, tx);
      assert.ok(first.walletCiphertext && !first.walletCiphertext.includes(wallet.address));
      assert.equal(first.walletNetwork, "evm");
      assert.deepEqual(decryptAuctionWallet(first.walletCiphertext,
        walletContext("isolated", auction.id, "loser")), wallet);
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 104, wallet, tx), /at least 105/);
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 501, wallet, tx), /enough available/);
      await placeAuctionBid("isolated", auction.id, "winner", 200, wallet, tx);
      await assert.rejects(placeAuctionBid("other", auction.id, "winner", 205, wallet, tx), /not found/);
      const settled = await settleAuction("isolated", auction.id, true, tx);
      assert.equal(settled.winners[0]?.userId, "winner");
      assert.equal((await settleAuction("isolated", auction.id, true, tx)).settled, false);
      const balances = await tx.select().from(alphaBalancesTable);
      assert.equal(balances.find(row => row.userId === "winner")?.balance, 300);
      assert.equal(balances.find(row => row.userId === "loser")?.balance, 500);
      assert.equal((await tx.select().from(alphaTreasuriesTable))[0]?.balance, 120);
      const transactions = await tx.select().from(alphaTreasuryTransactionsTable);
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0]?.burned, 80);
      assert.equal((await tx.select().from(alphaAuctionBidsTable).where(
        eq(alphaAuctionBidsTable.userId, "winner")))[0]?.status, "won");
      const rows = await tx.select().from(alphaAuctionAnnouncementsTable);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.channelId, "1563771405957337198");
      const outbox = new PostgresAuctionOutbox(tx);
      const [pending] = await outbox.pending("isolated"); assert.ok(pending);
      assert.equal(await outbox.claim(pending), true);
      assert.equal(await new PostgresAuctionOutbox(tx).claim(pending), false);
      await outbox.delivered(pending, "mock-discord-message", true);
      assert.deepEqual(await new PostgresAuctionOutbox(tx).pending("isolated"), []);
      assert.deepEqual((await tx.select().from(alphaAuctionAnnouncementsTable))[0]?.messageIds, ["mock-discord-message"]);
      throw rollback;
    }), error => error === rollback);
  } finally {
    if (original === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = original;
  }
});
