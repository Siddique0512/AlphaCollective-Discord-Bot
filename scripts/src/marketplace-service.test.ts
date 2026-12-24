import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool } from "@workspace/db";
import * as dbSchema from "@workspace/db/schema";
import {
  archiveMarketplaceItem,
  activateMarketplaceItem,
  confirmMarketplaceCheckout,
  createMarketplaceCheckout,
  createMarketplaceItem,
  clearMarketplaceListingMessage,
  expireMarketplaceCheckouts,
  expireSoldOutMarketplaceItems,
  getNextMarketplaceCheckoutDeadline,
  getMarketplaceItem,
  getActiveMarketplaceItems,
  getMarketplaceHistory,
  getMarketplaceSettings,
  getMarketplacePurchaseWallet,
  listMarketplaceItemBuyers,
  listMarketplaceItemWallets,
  listMarketplaceListingsPendingRemoval,
  listMarketplaceRoleRetries,
  marketplaceSoldOutRetentionMs,
  setMarketplaceRoleStatus,
  saveMarketplaceSettings,
  searchMarketplaceItems,
} from "./marketplace-service";

after(() => pool.end());

const testWallet = {
  network: "evm" as const,
  address: "0x0000000000000000000000000000000000000001",
};

test("marketplace PostgreSQL transactions are atomic, idempotent, and isolated", async (t) => {
  assert.notEqual(process.env.NODE_ENV, "production", "Marketplace test must never write in production.");
  const schema = `market_test_${randomUUID().replaceAll("-", "")}`;
  const originalSessionSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = randomBytes(32).toString("base64url");
  const control = await pool.connect();
  const clients: Array<typeof control> = [];
  let created = false;

  try {
    await control.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await control.query(`CREATE TABLE "${schema}".alpha_balances (LIKE public.alpha_balances INCLUDING ALL)`);
    await control.query(
      `CREATE TABLE "${schema}".alpha_balance_transactions (LIKE public.alpha_balance_transactions INCLUDING ALL)`,
    );
    await control.query(`CREATE SEQUENCE "${schema}".market_test_ledger_id`);
    await control.query(
      `ALTER TABLE "${schema}".alpha_balance_transactions
       ALTER COLUMN id SET DEFAULT nextval('"${schema}".market_test_ledger_id'::regclass)`,
    );

    const migration = await readFile(
      new URL("../../docs/sql/alpha-marketplace.sql", import.meta.url),
      "utf8",
    );
    const isolatedMigration = migration.replaceAll(
      "public.",
      `"${schema}".`,
    );
    await control.query(isolatedMigration);
    // Reproduce the legacy production constraints before testing wallet-free payment.
    await control.query(`
      ALTER TABLE "${schema}".alpha_marketplace_checkouts ALTER COLUMN wallet_network SET NOT NULL;
      ALTER TABLE "${schema}".alpha_marketplace_purchases
        ALTER COLUMN wallet_network SET NOT NULL, ALTER COLUMN wallet_ciphertext SET NOT NULL;
    `);
    const walletFreeMigration = await readFile(
      new URL("../../docs/sql/alpha-marketplace-wallet-free-checkouts.sql", import.meta.url),
      "utf8",
    );
    await control.query(walletFreeMigration.replaceAll(
      "public.",
      `"${schema}".`,
    ));
    const historyMigration = await readFile(
      new URL("../../docs/sql/alpha-marketplace-history.sql", import.meta.url),
      "utf8",
    );
    await control.query(historyMigration.replaceAll(
      "public.",
      `"${schema}".`,
    ));

    const tables = [
      "alpha_marketplace_settings",
      "alpha_marketplace_item_removals",
      "alpha_marketplace_purchases",
      "alpha_marketplace_checkouts",
      "alpha_marketplace_items",
      "alpha_balance_transactions",
      "alpha_balances",
    ] as const;
    for (let index = 0; index < 3; index += 1) {
      const connection = await pool.connect();
      clients.push(connection);
      await connection.query("SELECT set_config('search_path', $1, false)", [
        `"${schema}",pg_catalog`,
      ]);
    }
    const databases = clients.map((connection) =>
      drizzle(connection, { schema: dbSchema }),
    );
    const reset = async () => {
      await control.query(
        `TRUNCATE ${tables.map((table) => `"${schema}".${table}`).join(", ")} RESTART IDENTITY`,
      );
    };
    const rows = async (table: (typeof tables)[number]) => {
      assert.ok(tables.includes(table));
      return (
        await control.query(`SELECT * FROM "${schema}".${table}`)
      ).rows as Array<Record<string, unknown>>;
    };
    const seedBalance = async (userId: string, balance: number) => {
      await control.query(
        `INSERT INTO "${schema}".alpha_balances(guild_id,user_id,balance)
         VALUES ('isolated-market','${userId}',${balance})`,
      );
    };
    const addItem = async (
      options: {
        name?: string;
        price?: number;
        quantity?: number | null;
        maxPerMember?: number;
        awardRoleId?: string | null;
        databaseIndex?: number;
      } = {},
    ) => {
      const item = await createMarketplaceItem(
        {
          guildId: "isolated-market",
          createdBy: "staff",
          channelId: "market-channel",
          name: options.name ?? "Test Item",
          description: null,
          price: options.price ?? 10,
          quantity: options.quantity ?? null,
          awardRoleId: options.awardRoleId ?? null,
          chain: null,
          roleGateId: null,
          maxPerMember: options.maxPerMember ?? 1,
        },
        databases[options.databaseIndex ?? 0]!,
      );
      return activateMarketplaceItem(
        "isolated-market",
        item.id,
        `message-${item.id}`,
        databases[options.databaseIndex ?? 0]!,
      );
    };
    const checkout = (
      itemId: number,
      userId: string,
      quantity = 1,
      worker = 0,
      now?: Date,
    ) =>
      createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId,
        userId,
        quantity,
        wallet: testWallet,
        database: databases[worker]!,
        now,
      });
    const confirm = (checkoutId: string, userId: string, worker = 0, now?: Date) =>
      confirmMarketplaceCheckout({
        guildId: "isolated-market",
        checkoutId,
        userId,
        database: databases[worker]!,
        now,
      });

    await t.test("wallet-free checkout charges only on confirmation and stays idempotent", async () => {
      await reset();
      await seedBalance("wallet-free-buyer", 100);
      const item = await addItem({ quantity: 2 });
      const pending = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: item.id,
        userId: "wallet-free-buyer",
        quantity: 1,
        database: databases[0]!,
      });
      assert.equal((await rows("alpha_balances"))[0]?.balance, 100);
      const checkoutRow = (await rows("alpha_marketplace_checkouts"))[0];
      assert.equal(checkoutRow?.wallet_network, null);
      assert.equal(checkoutRow?.wallet_ciphertext, null);

      const first = await confirm(pending.id, "wallet-free-buyer");
      assert.equal(first.purchase.totalPrice, 10);
      assert.equal(first.purchase.walletNetwork, null);
      assert.equal(first.purchase.walletCiphertext, null);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);
      assert.equal((await rows("alpha_balance_transactions")).length, 1);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.quantity, 1);
      assert.deepEqual(
        await listMarketplaceItemBuyers("isolated-market", item.id, 10, databases[0]!),
        [{
          userId: "wallet-free-buyer",
          totalPrice: 10,
          createdAt: first.purchase.createdAt,
        }],
      );
      assert.deepEqual(
        await listMarketplaceItemWallets("isolated-market", item.id, databases[0]!),
        [],
      );
      await assert.rejects(
        getMarketplacePurchaseWallet("isolated-market", first.purchase.id, databases[0]!),
        /No wallet was submitted/,
      );

      const repeated = await confirm(pending.id, "wallet-free-buyer", 1);
      assert.equal(repeated.alreadyCompleted, true);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);
      assert.equal((await rows("alpha_balance_transactions")).length, 1);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);
    });

    await t.test("a purchase debits Alpha$, journals once, stores an encrypted wallet, and survives duplicate confirm", async () => {
      await reset();
      await seedBalance("buyer", 100);
      const item = await addItem({
        name: "Role Item",
        quantity: 2,
        maxPerMember: 2,
        awardRoleId: "vip-role",
      });
      assert.equal((await getMarketplaceItem("isolated-market", item.id, databases[1]!))?.name, "Role Item");
      await saveMarketplaceSettings(
        "isolated-market",
        "market-channel",
        "header-message",
        databases[0]!,
      );
      assert.equal(
        (await getMarketplaceSettings("isolated-market", databases[1]!))?.headerMessageId,
        "header-message",
      );
      const pending = await checkout(item.id, "buyer");
      const first = await confirm(pending.id, "buyer");
      assert.equal(first.purchase.totalPrice, 10);
      assert.equal(first.item.quantity, 1);
      assert.equal(first.purchase.roleStatus, "pending");
      assert.equal(
        (await listMarketplaceRoleRetries("isolated-market", {
          now: new Date(first.purchase.createdAt.getTime() + 4 * 60 * 1000),
          database: databases[0]!,
        })).length,
        0,
      );
      assert.equal(
        (await listMarketplaceRoleRetries("isolated-market", {
          now: new Date(first.purchase.createdAt.getTime() + 6 * 60 * 1000),
          database: databases[0]!,
        })).length,
        1,
      );

      const second = await confirm(pending.id, "buyer", 1);
      assert.equal(second.alreadyCompleted, true);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);
      assert.equal((await rows("alpha_balance_transactions")).length, 1);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.quantity, 1);

      const purchase = first.purchase;
      const rawCiphertext = (await rows("alpha_marketplace_purchases"))[0]?.wallet_ciphertext;
      assert.equal(String(rawCiphertext).includes(testWallet.address), false);
      assert.deepEqual(
        await getMarketplacePurchaseWallet("isolated-market", purchase.id, databases[0]!),
        testWallet,
      );
      await setMarketplaceRoleStatus("isolated-market", purchase.id, "failed", databases[0]!);
      assert.equal((await rows("alpha_marketplace_purchases"))[0]?.role_status, "failed");
      assert.equal(
        (await listMarketplaceRoleRetries("isolated-market", {
          database: databases[0]!,
        })).length,
        1,
      );
      await setMarketplaceRoleStatus("isolated-market", purchase.id, "assigned", databases[0]!);
      assert.equal((await rows("alpha_marketplace_purchases"))[0]?.role_status, "assigned");
      assert.equal(
        (await listMarketplaceRoleRetries("isolated-market", {
          database: databases[0]!,
        })).length,
        0,
      );
    });

    await t.test("insufficient Alpha$ and ledger failures roll back balance, stock, and purchase records", async () => {
      await reset();
      await seedBalance("poor", 5);
      const item = await addItem({ quantity: 3, price: 10 });
      const checkoutA = await checkout(item.id, "poor");
      await assert.rejects(confirm(checkoutA.id, "poor"), /Insufficient available Alpha/);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 5);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.quantity, 3);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 0);

      await seedBalance("poor-wallet-free", 5);
      const walletFreeCheckout = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: item.id,
        userId: "poor-wallet-free",
        quantity: 1,
        database: databases[0]!,
      });
      await assert.rejects(
        confirm(walletFreeCheckout.id, "poor-wallet-free"),
        /Insufficient available Alpha/,
      );
      assert.equal(
        (await rows("alpha_balances")).find((row) => row.user_id === "poor-wallet-free")?.balance,
        5,
      );
      assert.equal((await rows("alpha_marketplace_purchases")).length, 0);

      await seedBalance("buyer", 100);
      const checkoutB = await checkout(item.id, "buyer");
      await control.query(
        `ALTER TABLE "${schema}".alpha_balance_transactions
         ADD CONSTRAINT reject_marketplace_test CHECK (actor_id <> 'system:marketplace')`,
      );
      await assert.rejects(confirm(checkoutB.id, "buyer"));
      assert.equal((await rows("alpha_balances")).find((row) => row.user_id === "buyer")?.balance, 100);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.quantity, 3);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 0);
      assert.equal((await rows("alpha_marketplace_checkouts")).find((row) => row.id === checkoutB.id)?.status, "pending");

      await control.query(
        `ALTER TABLE "${schema}".alpha_balance_transactions DROP CONSTRAINT reject_marketplace_test`,
      );
      await confirm(checkoutB.id, "buyer");
      assert.equal((await rows("alpha_balances")).find((row) => row.user_id === "buyer")?.balance, 90);
    });

    await t.test("buyer limit and finite stock stay correct under concurrent confirmations", async () => {
      await reset();
      await seedBalance("same-buyer", 100);
      const limited = await addItem({ quantity: 10, maxPerMember: 1 });
      const first = await checkout(limited.id, "same-buyer", 1, 0);
      const second = await checkout(limited.id, "same-buyer", 1, 1);
      await confirm(first.id, "same-buyer", 0);
      await assert.rejects(confirm(second.id, "same-buyer", 1), /exceed your limit/);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);

      await reset();
      await seedBalance("buyer-a", 100);
      await seedBalance("buyer-b", 100);
      const oneUnit = await addItem({ quantity: 1, maxPerMember: 5 });
      const checkoutA = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: oneUnit.id,
        userId: "buyer-a",
        quantity: 1,
        database: databases[0]!,
      });
      const checkoutB = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: oneUnit.id,
        userId: "buyer-b",
        quantity: 1,
        database: databases[1]!,
      });
      const outcomes = await Promise.allSettled([
        confirm(checkoutA.id, "buyer-a", 0),
        confirm(checkoutB.id, "buyer-b", 1),
      ]);
      assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(outcomes.filter((result) => result.status === "rejected").length, 1);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.quantity, 0);
      assert.equal((await rows("alpha_marketplace_items"))[0]?.status, "sold_out");
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);
      assert.equal(
        (await rows("alpha_balance_transactions")).reduce(
          (total, row) => total + Number(row.amount),
          0,
        ),
        10,
      );
    });

    await t.test("buyers are newest-first, limited to ten, and scoped to one item", async () => {
      await reset();
      const item = await addItem({
        name: "PlayEverMagic",
        quantity: null,
        maxPerMember: 10,
      });
      for (let index = 0; index < 6; index += 1) {
        const userId = `buyer-${index}`;
        await seedBalance(userId, 100);
        const now = new Date(Date.UTC(2026, 0, 1, 0, 0, index));
        const pending = await checkout(item.id, userId, 1, index % 3, now);
        const result = await confirm(pending.id, userId, index % 3, now);
        assert.equal(result.item.quantity, null);
        assert.equal(result.item.status, "active");
      }
      const otherItem = await addItem({
        name: "Thebeaksart",
        quantity: null,
        maxPerMember: 10,
      });
      await seedBalance("other-project-buyer", 100);
      const otherPending = await checkout(otherItem.id, "other-project-buyer");
      await confirm(otherPending.id, "other-project-buyer");
      await checkout(item.id, "pending-only-buyer");

      const buyers = await listMarketplaceItemBuyers(
        "isolated-market",
        item.id,
        10,
        databases[0]!,
      );
      assert.equal(buyers.length, 6);
      assert.equal(buyers[0]?.userId, "buyer-5");
      assert.equal(buyers[5]?.userId, "buyer-0");
      assert.equal(buyers.some((buyer) => buyer.userId === "other-project-buyer"), false);
      assert.equal(buyers.some((buyer) => buyer.userId === "pending-only-buyer"), false);
      const wallets = await listMarketplaceItemWallets(
        "isolated-market",
        item.id,
        databases[0]!,
      );
      assert.equal(wallets.length, 6);
      assert.equal(wallets[0]?.userId, "buyer-5");
      assert.equal(wallets[0]?.address, testWallet.address);
      assert.equal(wallets.some((wallet) => wallet.userId === "other-project-buyer"), false);
      assert.equal(wallets.some((wallet) => wallet.userId === "pending-only-buyer"), false);

      const otherBuyers = await listMarketplaceItemBuyers(
        "isolated-market",
        otherItem.id,
        10,
        databases[0]!,
      );
      assert.deepEqual(otherBuyers.map((buyer) => buyer.userId), ["other-project-buyer"]);
      const otherWallets = await listMarketplaceItemWallets(
        "isolated-market",
        otherItem.id,
        databases[0]!,
      );
      assert.deepEqual(
        otherWallets.map(({ userId, address }) => ({ userId, address })),
        [{ userId: "other-project-buyer", address: testWallet.address }],
      );
    });

    await t.test("expired checkouts cannot be paid and are marked expired", async () => {
      await reset();
      await seedBalance("buyer", 100);
      const item = await addItem({ quantity: 1 });
      const start = new Date("2026-01-01T00:00:00Z");
      const pending = await checkout(item.id, "buyer", 1, 0, start);
      await assert.rejects(
        confirm(pending.id, "buyer", 0, new Date(start.getTime() + 16 * 60 * 1000)),
        /checkout expired/i,
      );
      assert.equal((await rows("alpha_balances"))[0]?.balance, 100);
      assert.equal((await rows("alpha_marketplace_checkouts"))[0]?.status, "expired");
      assert.equal((await rows("alpha_marketplace_checkouts"))[0]?.wallet_ciphertext, null);
    });

    await t.test("checkout maintenance erases expired pending wallet ciphertext", async () => {
      await reset();
      await seedBalance("buyer", 100);
      const item = await addItem({ quantity: 1 });
      const start = new Date("2026-01-01T00:00:00Z");
      const pending = await checkout(item.id, "buyer", 1, 0, start);
      assert.equal(
        (await getNextMarketplaceCheckoutDeadline(databases[0]!, "isolated-market"))?.getTime(),
        pending.expiresAt.getTime(),
      );
      const expiredCount = await expireMarketplaceCheckouts(
        new Date(start.getTime() + 16 * 60 * 1000),
        databases[0]!,
        "isolated-market",
      );
      assert.equal(expiredCount, 1);
      assert.equal((await rows("alpha_marketplace_checkouts"))[0]?.status, "expired");
      assert.equal((await rows("alpha_marketplace_checkouts"))[0]?.wallet_ciphertext, null);
    });

    await t.test("sold-out listings expire after seven days without deleting purchase history", async () => {
      await reset();
      await seedBalance("buyer", 100);
      const item = await addItem({ quantity: 1 });
      const soldOutAt = new Date(Date.now() + 60_000);
      const pending = await checkout(item.id, "buyer", 1, 0, soldOutAt);
      const result = await confirm(pending.id, "buyer", 0, soldOutAt);
      assert.equal(result.item.status, "sold_out");
      assert.equal(result.item.updatedAt.getTime(), soldOutAt.getTime());

      assert.equal(marketplaceSoldOutRetentionMs, 7 * 86_400_000);
      assert.equal((await getActiveMarketplaceItems("isolated-market", databases[0]!))[0]?.status, "sold_out");
      const justBeforeExpiry = new Date(
        soldOutAt.getTime() + marketplaceSoldOutRetentionMs - 1,
      );
      assert.equal(
        (await expireSoldOutMarketplaceItems(
          justBeforeExpiry,
          databases[0]!,
          "isolated-market",
        )).length,
        0,
      );

      const expiryTime = new Date(
        soldOutAt.getTime() + marketplaceSoldOutRetentionMs,
      );
      const expired = await expireSoldOutMarketplaceItems(
        expiryTime,
        databases[0]!,
        "isolated-market",
      );
      assert.equal(expired.length, 1);
      assert.deepEqual(await getActiveMarketplaceItems("isolated-market", databases[0]!), []);
      assert.equal(expired[0]?.status, "disabled");
      assert.equal(expired[0]?.messageId, `message-${item.id}`);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);
      assert.equal((await rows("alpha_balance_transactions")).length, 1);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);

      const pendingRemoval = await listMarketplaceListingsPendingRemoval(
        "isolated-market",
        databases[0]!,
      );
      assert.deepEqual(pendingRemoval.map(({ id }) => id), [item.id]);
      assert.equal(
        await clearMarketplaceListingMessage(
          "isolated-market",
          item.id,
          `message-${item.id}`,
          databases[0]!,
        ),
        true,
      );
      assert.equal(
        (await listMarketplaceListingsPendingRemoval(
          "isolated-market",
          databases[0]!,
        )).length,
        0,
      );
    });

    await t.test("archiving removes an item from availability, blocks pending checkouts without charging, and keeps history searchable", async () => {
      await reset();
      await seedBalance("archive-buyer", 100);
      const item = await addItem({
        name: "Archived Search Item",
        quantity: 4,
        maxPerMember: 4,
      });

      const completedCheckout = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: item.id,
        userId: "archive-buyer",
        quantity: 1,
        database: databases[0]!,
      });
      const purchase = await confirm(completedCheckout.id, "archive-buyer");
      assert.equal(purchase.purchase.totalPrice, 10);
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);

      const pendingCheckout = await createMarketplaceCheckout({
        guildId: "isolated-market",
        itemId: item.id,
        userId: "archive-buyer",
        quantity: 1,
        database: databases[0]!,
      });
      const removedAt = new Date("2026-12-11T12:30:00Z");
      const archived = await archiveMarketplaceItem(
        "isolated-market",
        item.id,
        "marketplace-staff",
        databases[0]!,
        removedAt,
      );
      assert.equal(archived.archived, true);
      assert.equal(archived.item.status, "disabled");
      const removalRecord = (await rows("alpha_marketplace_item_removals"))[0];
      assert.equal(removalRecord?.removed_by, "marketplace-staff");
      assert.equal(new Date(removalRecord?.removed_at as Date).getTime(), removedAt.getTime());

      await assert.rejects(
        confirm(pendingCheckout.id, "archive-buyer"),
        /item is no longer available/i,
      );
      assert.equal((await rows("alpha_balances"))[0]?.balance, 90);
      assert.equal((await rows("alpha_marketplace_purchases")).length, 1);

      const repeatedArchive = await archiveMarketplaceItem(
        "isolated-market",
        item.id,
        "other-staff",
        databases[0]!,
        new Date(removedAt.getTime() + 60_000),
      );
      assert.equal(repeatedArchive.archived, false);
      assert.equal((await rows("alpha_marketplace_item_removals")).length, 1);

      const archivedSearch = await searchMarketplaceItems(
        "isolated-market",
        "Archived Search",
        { includeArchived: true, database: databases[0]! },
      );
      assert.deepEqual(archivedSearch.map((candidate) => candidate.id), [item.id]);
      assert.equal(
        (await searchMarketplaceItems("isolated-market", "Archived Search", {
          includeArchived: false,
          database: databases[0]!,
        })).length,
        0,
      );

      const history = await getMarketplaceHistory("isolated-market", {
        itemId: item.id,
        pageSize: 10,
        database: databases[0]!,
      });
      assert.equal(history.total, 3);
      assert.deepEqual(
        history.entries.map((entry) => entry.eventType).sort(),
        ["added", "purchase", "removed"],
      );
      assert.equal(
        history.entries.find((entry) => entry.eventType === "purchase")?.alphaPaid,
        10,
      );
      assert.equal(
        history.entries.find((entry) => entry.eventType === "added")?.actorId,
        "staff",
      );
      assert.equal(
        history.entries.find((entry) => entry.eventType === "removed")?.actorId,
        "marketplace-staff",
      );
    });
  } finally {
    for (const connection of clients) {
      await connection.query("RESET search_path").catch(() => undefined);
      connection.release();
    }
    if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
    control.release();
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
  }
});
