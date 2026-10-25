import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { db, pool, alphaAuctionsTable, alphaAuctionBidsTable, alphaBalancesTable,
  alphaTreasuriesTable, alphaTreasuryTransactionsTable, alphaAuctionAnnouncementsTable } from "@workspace/db";
import { placeAuctionBid, settleAuction, getOpenAuctionsDue } from "./auction-service";
import { decryptAuctionWallet, walletContext } from "./auction-wallet";
import { PostgresAuctionOutbox, dispatchAuctionAnnouncements } from "./auction-announcements";
import { resolveSavedAuctionImage } from "./auction-image";
import { buildAuctionWinnerPages } from "./auction-view";
import { handleAuctionModal } from "./auction-discord";
import { MessageFlags, type Client, type ModalSubmitInteraction } from "discord.js";
import pino from "pino";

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
        imageUrl: "https://images.example.org/project-one.png",
      }).returning();
      assert.ok(auction);
      await tx.insert(alphaBalancesTable).values([
        { guildId: "isolated", userId: "winner", balance: 500 },
        { guildId: "isolated", userId: "loser", balance: 500 },
      ]);
      const balancesBeforeInvalid = await tx.select().from(alphaBalancesTable);
      const validWallets = [
        wallet, { network: "solana" as const, address: "So11111111111111111111111111111111111111112" },
        { network: "btc" as const, address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" },
      ];
      // Reproduce the read-only-confirmed production mismatch, only in TEMP tables.
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bids
        DROP COLUMN wallet_network, DROP COLUMN wallet_ciphertext`));
      for (const valid of validWallets) {
        await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 100, valid, tx),
          /wallet storage is not ready/i);
      }
      assert.deepEqual(await tx.select().from(alphaBalancesTable), balancesBeforeInvalid);
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bids
        ADD COLUMN wallet_network text, ADD COLUMN wallet_ciphertext text`));

      // Fail the journal insert AFTER the balance debit and encrypted bid insert.
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events
        ADD CONSTRAINT test_reject_event CHECK (action <> 'placed')`));
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 100, wallet, tx),
        error => (error as { cause?: { code?: string } }).cause?.code === "23514");
      assert.deepEqual(await tx.select().from(alphaBalancesTable), balancesBeforeInvalid);
      assert.deepEqual(await tx.select().from(alphaAuctionBidsTable), []);
      assert.equal((await tx.execute(sql.raw(`SELECT * FROM pg_temp.alpha_auction_bid_events`))).rows.length, 0);
      await tx.execute(sql.raw(`ALTER TABLE pg_temp.alpha_auction_bid_events DROP CONSTRAINT test_reject_event`));

      // Exercise the real amount+wallet modal handler through the real SQL
      // transaction, for all three networks. Only Discord transport is mocked.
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
          fields: { getTextInputValue: (name: string) => name === "amount" ? "100" : valid.address },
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
            place: (g, a, u, amount, address) => placeAuctionBid(g, a, u, amount, address, tx),
            refresh: async () => { if (index === 1) throw new Error("Simulated Discord refresh failure"); },
          });
        assert.match(replies.at(-1)?.content ?? "", /bid and wallet were saved/);
        assert.ok(!JSON.stringify(replies).includes("No partial balance"));
        if (index === 1) assert.match(replies.at(-1)?.content ?? "", /could not refresh/);
        if (index === 2) assert.equal(confirmations, 2);
        const [stored] = await tx.select().from(alphaAuctionBidsTable)
          .where(eq(alphaAuctionBidsTable.auctionId, formAuction.id));
        assert.ok(stored?.walletCiphertext);
        assert.equal(stored.userId, member);
        assert.equal(stored.walletNetwork, valid.network);
        assert.deepEqual(decryptAuctionWallet(stored.walletCiphertext,
          walletContext("isolated", formAuction.id, member)), valid);
        assert.equal((await tx.select().from(alphaBalancesTable)
          .where(eq(alphaBalancesTable.userId, member)))[0]?.balance, 400);
        // Completed fixtures must not be selected by the later deadline scan.
        await tx.update(alphaAuctionsTable).set({ status: "cancelled" })
          .where(eq(alphaAuctionsTable.id, formAuction.id));
      }
      const balancesAfterForms = await tx.select().from(alphaBalancesTable);
      const bidsAfterForms = await tx.select().from(alphaAuctionBidsTable);
      for (const invalid of [
        undefined, { network: "evm", address: "" }, { network: "solana", address: "" },
        { network: "btc", address: "" }, { network: "evm", address: "0x123" },
        { network: "solana", address: "not-a-solana-wallet" }, { network: "btc", address: wallet.address },
      ] as const) {
        await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 100, invalid, tx), /wallet|address/i);
      }
      assert.deepEqual(await tx.select().from(alphaBalancesTable), balancesAfterForms);
      assert.deepEqual(await tx.select().from(alphaAuctionBidsTable), bidsAfterForms);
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
      await placeAuctionBid("isolated", second.id, "winner", 100, secondWallet, tx);
      await settleAuction("isolated", second.id, true, tx);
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
      await assert.rejects(placeAuctionBid("isolated", auction.id, "winner", 300, wallet, tx),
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
      await placeAuctionBid("isolated", recover.id, "winner", 100, btcWallet, tx);
      const [btcBid] = await tx.select().from(alphaAuctionBidsTable).where(and(
        eq(alphaAuctionBidsTable.auctionId, recover.id), eq(alphaAuctionBidsTable.userId, "winner"),
      ));
      assert.ok(btcBid?.walletCiphertext);
      assert.deepEqual(decryptAuctionWallet(btcBid.walletCiphertext,
        walletContext("isolated", recover.id, "winner")), btcWallet);
      await tx.update(alphaAuctionsTable).set({ endsAt: new Date(Date.now() - 1000) })
        .where(eq(alphaAuctionsTable.id, recover.id));
      // Execute the same deadline-scan -> settlement -> outbox steps used at bot startup.
      const due = await getOpenAuctionsDue("isolated", new Date(), tx);
      assert.deepEqual(due.map(item => item.auctionId).sort((a, b) => a - b), [empty.id, recover.id]);
      for (const item of due) await settleAuction("isolated", item.auctionId, false, tx);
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
