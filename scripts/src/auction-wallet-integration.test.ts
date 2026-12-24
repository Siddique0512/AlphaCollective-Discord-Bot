import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { db, pool, alphaAuctionsTable, alphaAuctionBidsTable, alphaBalancesTable,
  alphaTreasuriesTable, alphaTreasuryTransactionsTable, alphaAuctionAnnouncementsTable } from "@workspace/db";
import { cancelAuctionBid, getAuctionBids, placeAuctionBid, settleAuction, getOpenAuctionsDue } from "./auction-service";
import { decryptAuctionWallet, walletContext } from "./auction-wallet";
import { PostgresAuctionOutbox, dispatchAuctionAnnouncements } from "./auction-announcements";
import { resolveSavedAuctionImage } from "./auction-image";
import { buildAuctionWinnerPages } from "./auction-view";
import { handleAuctionModal } from "./auction-discord";
import { getOwnWinningBid, getWinnerWallets, saveWinnerWallet } from "./auction-winner-wallets";
import { handleWinnerWalletModal } from "./auction-winner-wallet-discord";
import { MessageFlags, type Client, type ModalSubmitInteraction } from "discord.js";
import pino from "pino";

after(() => pool.end());
const wallet = { network: "evm" as const, address: "0x52908400098527886E0F7030069857D2E4169EE7" };
const rollback = new Error("Intentional test rollback");

test("temporary PostgreSQL tables verify wallet-free bidding, winner-only encrypted wallets and persistent announcements", async () => {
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
        imageUrl: "https://images.example.org/project-one.png",
      }).returning();
      assert.ok(auction);
      await tx.insert(alphaBalancesTable).values([
        { guildId: "isolated", userId: "winner", balance: 500 },
        { guildId: "isolated", userId: "loser", balance: 500 },
      ]);
      const validWallets = [
        wallet, { network: "solana" as const, address: "So11111111111111111111111111111111111111112" },
        { network: "btc" as const, address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" },
      ];
      // Reproduce the schema mismatch in TEMP tables. Core bidding, refunds,
      // settlement, and ordinary results must work without the optional wallet
      // columns; only wallet reads/submissions should require them.
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bids
        DROP COLUMN wallet_network, DROP COLUMN wallet_ciphertext`));
      const legacyBid = await placeAuctionBid("isolated", auction.id, "winner", 100, tx);
      assert.equal(legacyBid.walletCiphertext, null);
      assert.equal((await getAuctionBids(auction.id, tx))[0]?.amount, 100);
      assert.equal((await tx.select().from(alphaBalancesTable)
        .where(eq(alphaBalancesTable.userId, "winner")))[0]?.balance, 400);
      await assert.rejects(cancelAuctionBid("isolated", auction.id, "winner", tx), /cannot be cancelled/);
      assert.equal((await tx.select().from(alphaBalancesTable)
        .where(eq(alphaBalancesTable.userId, "winner")))[0]?.balance, 400);
      const [legacyAuction] = await tx.insert(alphaAuctionsTable).values({
        guildId: "isolated", creatorId: "staff", title: "Legacy schema settlement",
        projectX: "@test", description: "No wallet columns", spots: 1, spotType: "WL",
        endsAt: new Date(Date.now() + 60000), minBid: 100, minIncrement: 5, channelId: "origin",
      }).returning();
      assert.ok(legacyAuction);
      await tx.insert(alphaBalancesTable).values({
        guildId: "isolated", userId: "legacy-schema-winner", balance: 500,
      });
      await placeAuctionBid("isolated", legacyAuction.id, "legacy-schema-winner", 100, tx);
      const legacySettlement = await settleAuction("isolated", legacyAuction.id, true, tx);
      assert.equal(legacySettlement.winners[0]?.userId, "legacy-schema-winner");
      await assert.rejects(tx.transaction(nested => getOwnWinningBid(
        "isolated", legacyAuction.id, "legacy-schema-winner", nested,
      )), /private auction wallet storage is not ready/i);
      await assert.rejects(tx.transaction(nested => getWinnerWallets(
        "isolated", legacyAuction.id, true, nested,
      )), /private auction wallet storage is not ready/i);
      await assert.rejects(tx.transaction(nested => saveWinnerWallet(
        "isolated", legacyAuction.id, "legacy-schema-winner", wallet, nested,
      )), /private auction wallet storage is not ready/i);
      // Keep this auxiliary migration-compatibility fixture out of the later
      // announcement-delivery assertions; all tables are temporary.
      await tx.delete(alphaAuctionAnnouncementsTable)
        .where(eq(alphaAuctionAnnouncementsTable.auctionId, legacyAuction.id));
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bids
        ADD COLUMN wallet_network text, ADD COLUMN wallet_ciphertext text`));

      // Fail the journal insert AFTER the balance debit and wallet-free bid insert.
      await tx.insert(alphaBalancesTable).values({
        guildId: "isolated", userId: "rollback-user", balance: 500,
      });
      const balancesBeforeRollback = await tx.select().from(alphaBalancesTable);
      const baseAuctionBidCount = (await tx.select().from(alphaAuctionBidsTable)
        .where(eq(alphaAuctionBidsTable.auctionId, auction.id))).length;
      const eventsBeforeRollback = Number((await tx.execute(sql.raw(
        `SELECT count(*)::int AS count FROM pg_temp.alpha_auction_bid_events WHERE auction_id = ${auction.id}`,
      ))).rows[0]?.count ?? 0);
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events
        ADD CONSTRAINT test_reject_event CHECK (user_id <> 'rollback-user' OR action <> 'placed')`));
      await assert.rejects(placeAuctionBid("isolated", auction.id, "rollback-user", 101, tx),
        error => (error as { cause?: { code?: string } }).cause?.code === "23514");
      assert.deepEqual(await tx.select().from(alphaBalancesTable), balancesBeforeRollback);
      assert.equal((await tx.select().from(alphaAuctionBidsTable)
        .where(eq(alphaAuctionBidsTable.auctionId, auction.id))).length, baseAuctionBidCount);
      assert.equal(Number((await tx.execute(sql.raw(
        `SELECT count(*)::int AS count FROM pg_temp.alpha_auction_bid_events WHERE auction_id = ${auction.id}`,
      ))).rows[0]?.count ?? 0), eventsBeforeRollback);
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events DROP CONSTRAINT test_reject_event`));

      // Current and already-open legacy forms now save only the amount. Only
      // Discord transport is mocked; bid reservation uses real PostgreSQL.
      for (const [index, valid] of validWallets.entries()) {
        const member = `form-member-${index}`;
        await tx.insert(alphaBalancesTable).values({ guildId: "isolated", userId: member, balance: 500 });
        const [formAuction] = await tx.insert(alphaAuctionsTable).values({
          guildId: "isolated", creatorId: "staff", title: `Form ${valid.network}`,
          projectX: "No X", description: "Isolated form", spots: 1, spotType: "WL",
          endsAt: new Date(Date.now() + 60000), minBid: 100, minIncrement: 5, channelId: "origin",
        }).returning();
        assert.ok(formAuction);
        const replies: Array<{ content?: string }> = [];
        let confirmations = 0;
        const form = {
          customId: `alpha-auction:submit:${valid.network}:${formAuction.id}`, guildId: "isolated",
          user: { id: member, bot: false }, deferred: false, replied: false,
          isChatInputCommand: () => false,
          fields: { getTextInputValue: (name: string) => {
            assert.equal(name, "amount"); return "100";
          } },
          async deferReply(options: { flags: number }) {
            assert.equal(options.flags, MessageFlags.Ephemeral); form.deferred = true;
          },
          async editReply(value: { content?: string }) {
            confirmations++;
            if (index === 2 && confirmations === 1) throw new Error("Simulated confirmation transport failure");
            replies.push(value);
          },
        };
        await handleAuctionModal(form as unknown as ModalSubmitInteraction, {} as Client, "isolated",
          pino({ level: "silent" }), {
            expired: async () => false,
            place: (g, a, u, amount) => placeAuctionBid(g, a, u, amount, tx),
            refresh: async () => { if (index === 1) throw new Error("Simulated Discord refresh failure"); },
          });
        assert.match(replies.at(-1)?.content ?? "", /bid was saved/);
        assert.ok(!JSON.stringify(replies).includes("No partial balance"));
        if (index === 1) assert.match(replies.at(-1)?.content ?? "", /could not refresh/);
        if (index === 2) assert.equal(confirmations, 2);
        const [stored] = await tx.select().from(alphaAuctionBidsTable)
          .where(eq(alphaAuctionBidsTable.auctionId, formAuction.id));
        assert.ok(stored);
        assert.equal(stored.walletCiphertext, null);
        assert.equal(stored.userId, member);
        assert.equal(stored.walletNetwork, null);
        assert.equal((await tx.select().from(alphaBalancesTable)
          .where(eq(alphaBalancesTable.userId, member)))[0]?.balance, 400);
        // Completed fixtures must not be selected by the later deadline scan.
        await tx.update(alphaAuctionsTable).set({ status: "cancelled" })
          .where(eq(alphaAuctionsTable.id, formAuction.id));
      }
      const first = await placeAuctionBid("isolated", auction.id, "loser", 101, tx);
      assert.equal(first.amount, 101);
      assert.equal(first.walletCiphertext, null);
      assert.equal(first.walletNetwork, null);
      await assert.rejects(saveWinnerWallet("isolated", auction.id, "loser", wallet, tx), /completed/);
      await assert.rejects(
        placeAuctionBid("isolated", auction.id, "winner", 101, tx),
        /higher than the current highest bid/,
      );
      await placeAuctionBid("isolated", auction.id, "winner", 102, tx);
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 501, tx), /enough available/);
      await placeAuctionBid("isolated", auction.id, "winner", 200, tx);
      await assert.rejects(placeAuctionBid("other", auction.id, "winner", 205, tx), /not found/);
      const settled = await settleAuction("isolated", auction.id, true, tx);
      assert.equal(settled.winners[0]?.userId, "winner");
      assert.equal((await settleAuction("isolated", auction.id, true, tx)).settled, false);
      const balances = await tx.select().from(alphaBalancesTable);
      assert.equal(balances.find(row => row.userId === "winner")?.balance, 300);
      assert.equal(balances.find(row => row.userId === "loser")?.balance, 500);
      assert.equal((await tx.select().from(alphaTreasuriesTable))[0]?.balance, 300);
      const transactions = await tx.select().from(alphaTreasuryTransactionsTable);
      assert.equal(transactions.length, 2);
      const originalAuctionTransaction = transactions.find(item => item.auctionId === auction.id);
      assert.equal(originalAuctionTransaction?.burned, 0);
      assert.equal((await tx.select().from(alphaAuctionBidsTable).where(
        eq(alphaAuctionBidsTable.userId, "winner")))[0]?.status, "won");
      await assert.rejects(getOwnWinningBid("isolated", auction.id, "loser", tx), /Only a winner/);
      await assert.rejects(saveWinnerWallet("isolated", auction.id, "loser", wallet, tx), /Only this auction/);
      await assert.rejects(saveWinnerWallet("other", auction.id, "winner", wallet, tx), /completed/);
      await assert.rejects(getWinnerWallets("isolated", auction.id, false, tx), /Only authorized staff/);
      assert.equal((await getWinnerWallets("isolated", auction.id, true, tx)).winners[0]?.wallet, null);
      const balancesBeforeWallet = await tx.select().from(alphaBalancesTable);
      for (const invalid of [
        { network: "evm", address: "" }, { network: "solana", address: "" },
        { network: "btc", address: "" }, { network: "evm", address: "0x123" },
        { network: "solana", address: "not-a-solana-wallet" }, { network: "btc", address: wallet.address },
      ] as const) {
        await assert.rejects(saveWinnerWallet("isolated", auction.id, "winner", invalid, tx), /wallet|address/i);
      }
      // Wallet + audit event must also be atomic, with no financial mutations.
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events
        ADD CONSTRAINT reject_wallet_event CHECK (action <> 'wallet_submitted')`));
      await assert.rejects(saveWinnerWallet("isolated", auction.id, "winner", wallet, tx));
      assert.equal((await getOwnWinningBid("isolated", auction.id, "winner", tx)).bid.walletCiphertext, null);
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events DROP CONSTRAINT reject_wallet_event`));
      const submitWinner = async (id: number, address: typeof validWallets[number]) => {
        const form = {
          customId: `alpha-auction:winner-submit:${address.network}:${id}`,
          guildId: "isolated", user: { id: "winner" },
          fields: { getTextInputValue: (field: string) => { assert.equal(field, "wallet"); return address.address; } },
          async deferReply(options: { flags: number }) { assert.equal(options.flags, MessageFlags.Ephemeral); },
          async editReply(payload: unknown) { assert.ok(!JSON.stringify(payload).includes(address.address)); },
        };
        assert.equal(await handleWinnerWalletModal(form as unknown as ModalSubmitInteraction, "isolated", {
          own: (g, a, u) => getOwnWinningBid(g, a, u, tx),
          wallets: (g, a, staff) => getWinnerWallets(g, a, staff, tx),
          save: (g, a, u, value) => saveWinnerWallet(g, a, u, value, tx),
          image: async () => undefined,
        }), true);
      };
      await submitWinner(auction.id, wallet);
      await assert.rejects(saveWinnerWallet("isolated", auction.id, "winner", wallet, tx), /already been submitted/);
      assert.deepEqual((await getWinnerWallets("isolated", auction.id, true, tx)).winners[0]?.wallet, wallet);
      assert.ok(!JSON.stringify((await tx.execute(sql.raw(
        `SELECT * FROM pg_temp.alpha_auction_bid_events`,
      ))).rows).includes(wallet.address));
      assert.deepEqual(await tx.select().from(alphaBalancesTable), balancesBeforeWallet);
      assert.deepEqual(await tx.select().from(alphaTreasuryTransactionsTable), transactions);
      const rows = await tx.select().from(alphaAuctionAnnouncementsTable);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.channelId, "1563771405957337198");
      const outbox = new PostgresAuctionOutbox(tx);
      const [pending] = await outbox.pending("isolated"); assert.ok(pending);
      assert.equal(await outbox.claim(pending), true);
      assert.equal(await new PostgresAuctionOutbox(tx).claim(pending), false);
      // Reset only this temporary test claim, then simulate a new worker loading persisted records.
      await tx.update(alphaAuctionAnnouncementsTable).set({ status: "pending" })
        .where(eq(alphaAuctionAnnouncementsTable.auctionId, auction.id));
      const posted: ReturnType<typeof buildAuctionWinnerPages>[number][] = [];
      const checkedImages: Array<string | null> = [];
      const restartedWorker = () => dispatchAuctionAnnouncements("isolated", {
        outbox: new PostgresAuctionOutbox(tx),
        async auction(id) {
          return (await tx.select().from(alphaAuctionsTable).where(and(
            eq(alphaAuctionsTable.id, id), eq(alphaAuctionsTable.guildId, "isolated"),
          )))[0];
        },
        bids: id => tx.select().from(alphaAuctionBidsTable).where(eq(alphaAuctionBidsTable.auctionId, id)),
        async image(saved) {
          checkedImages.push(saved);
          return resolveSavedAuctionImage(saved, async () => ({ status: 200, type: "image/png" }));
        },
        async destination(row) {
          assert.equal(row.channelId, "1563771405957337198");
          return { async send(payload) {
            posted.push(payload);
            return { id: `mock-discord-message-${posted.length}` };
          } };
        },
        report() { assert.fail("Mocked winner delivery must succeed."); },
      });
      await restartedWorker();
      assert.equal(posted[0]?.embeds[0]?.data.image?.url, auction.imageUrl);
      assert.match(posted[0]?.embeds[0]?.data.description ?? "", /<@winner>.*200 Alpha\$/);
      assert.ok(!JSON.stringify(posted).includes(wallet.address));
      assert.deepEqual(await new PostgresAuctionOutbox(tx).pending("isolated"), []);
      assert.deepEqual((await tx.select().from(alphaAuctionAnnouncementsTable))[0]?.messageIds, ["mock-discord-message-1"]);

      const [second] = await tx.insert(alphaAuctionsTable).values({
        guildId: "isolated", creatorId: "staff", title: "Second project", projectX: "No X lookup",
        description: "Separate saved image", spots: 1, spotType: "WL",
        endsAt: new Date(Date.now() + 60000), minBid: 100, minIncrement: 5, channelId: "origin",
        imageUrl: "https://images.example.org/project-two.png",
      }).returning();
      assert.ok(second);
      const secondWallet = { network: "solana" as const,
        address: "So11111111111111111111111111111111111111112" };
      await placeAuctionBid("isolated", second.id, "winner", 100, tx);
      await settleAuction("isolated", second.id, true, tx);
      await submitWinner(second.id, secondWallet);
      await restartedWorker();
      await restartedWorker(); // Already sent: no replay after another restart.
      assert.equal(posted.length, 2);
      assert.equal(posted[1]?.embeds[0]?.data.image?.url, second.imageUrl);
      assert.deepEqual(checkedImages, [auction.imageUrl, second.imageUrl]);
      assert.equal((await tx.select().from(alphaAuctionsTable)
        .where(eq(alphaAuctionsTable.id, auction.id)))[0]?.imageUrl, auction.imageUrl);

      // Reload encrypted wallets from separate auctions for the same Discord member.
      const [saved] = await tx.select().from(alphaAuctionBidsTable).where(and(
        eq(alphaAuctionBidsTable.auctionId, auction.id), eq(alphaAuctionBidsTable.userId, "winner"),
      ));
      assert.ok(saved?.walletCiphertext);
      assert.deepEqual(decryptAuctionWallet(saved.walletCiphertext,
        walletContext("isolated", auction.id, "winner")), wallet);
      assert.equal(saved.amount, 200);
      assert.equal(saved.status, "won");
      const [secondSaved] = await tx.select().from(alphaAuctionBidsTable).where(and(
        eq(alphaAuctionBidsTable.auctionId, second.id), eq(alphaAuctionBidsTable.userId, "winner"),
      ));
      assert.ok(secondSaved?.walletCiphertext);
      assert.deepEqual(decryptAuctionWallet(secondSaved.walletCiphertext,
        walletContext("isolated", second.id, "winner")), secondWallet);
      assert.throws(() => decryptAuctionWallet(saved.walletCiphertext!,
        walletContext("isolated", second.id, "winner")));
      assert.throws(() => decryptAuctionWallet(saved.walletCiphertext!,
        walletContext("isolated", auction.id, "loser")));
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 300, tx),
        /no longer accepting/);

      const [empty] = await tx.insert(alphaAuctionsTable).values({
        guildId: "isolated", creatorId: "staff", title: "No valid bids", projectX: "No X",
        description: "Expired empty auction", spots: 1, spotType: "WL",
        endsAt: new Date(Date.now() - 1000), minBid: 100, minIncrement: 5, channelId: "origin",
      }).returning();
      assert.ok(empty);
      const [recover] = await tx.insert(alphaAuctionsTable).values({
        guildId: "isolated", creatorId: "staff", title: "Recover on startup", projectX: "No X",
        description: "Persistent pending auction", spots: 1, spotType: "WL",
        endsAt: new Date(Date.now() + 60000), minBid: 100, minIncrement: 5, channelId: "origin",
        imageUrl: auction.imageUrl,
      }).returning();
      assert.ok(recover);
      const btcWallet = { network: "btc" as const, address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" };
      await placeAuctionBid("isolated", recover.id, "winner", 100, tx);
      const [btcBid] = await tx.select().from(alphaAuctionBidsTable).where(and(
        eq(alphaAuctionBidsTable.auctionId, recover.id), eq(alphaAuctionBidsTable.userId, "winner"),
      ));
      assert.equal(btcBid?.walletCiphertext, null);
      await tx.update(alphaAuctionsTable).set({ endsAt: new Date(Date.now() - 1000) })
        .where(eq(alphaAuctionsTable.id, recover.id));
      // Execute the same deadline-scan -> settlement -> outbox steps used at bot startup.
      const due = await getOpenAuctionsDue("isolated", new Date(), tx);
      assert.deepEqual(due.map(item => item.auctionId).sort((a, b) => a - b), [empty.id, recover.id]);
      for (const item of due) await settleAuction("isolated", item.auctionId, false, tx);
      await submitWinner(recover.id, btcWallet);
      assert.deepEqual((await getWinnerWallets("isolated", recover.id, true, tx)).winners[0]?.wallet, btcWallet);
      assert.equal((await tx.select().from(alphaAuctionsTable)
        .where(eq(alphaAuctionsTable.id, empty.id)))[0]?.status, "completed");
      assert.deepEqual(await tx.select().from(alphaAuctionAnnouncementsTable)
        .where(eq(alphaAuctionAnnouncementsTable.auctionId, empty.id)), []);
      // Also cover an old empty outbox row from the prior announcement behavior.
      await tx.insert(alphaAuctionAnnouncementsTable).values({
        auctionId: empty.id, guildId: "isolated", channelId: "1563771405957337198",
      });
      await restartedWorker();
      assert.equal(posted.length, 3);
      assert.match(posted[2]?.embeds[0]?.data.description ?? "", /Recover on startup/);
      assert.ok(!JSON.stringify(posted[2]).includes("Provide Wallet"));
      assert.equal((await getOpenAuctionsDue("isolated", new Date(), tx)).length, 0);
      assert.equal((await tx.select().from(alphaAuctionAnnouncementsTable)
        .where(eq(alphaAuctionAnnouncementsTable.auctionId, empty.id)))[0]?.status, "no-winners");
      await restartedWorker();
      assert.equal(posted.length, 3);
      throw rollback;
    }), error => error === rollback);
  } finally {
    if (original === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = original;
  }
});

