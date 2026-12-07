import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "@workspace/db";
import { encryptLinkedAccounts } from "./linked-accounts-crypto";
import { PostgresWalletsStore } from "./wallets-store";

after(() => pool.end());

test("wallet account reads are ID-scoped, parameterized, and request the newest saved row", async () => {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const store = new PostgresWalletsStore({
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      return {
        rows: [
          {
            user_id: "user-a",
            x_username_ciphertext: "x",
            ethereum_address_ciphertext: "evm",
            solana_address_ciphertext: "sol",
            bitcoin_address_ciphertext: "btc",
            updated_at: "2026-12-05T10:00:00.000Z",
          },
        ],
      };
    },
  } as never);

  const records = await store.getLatestForUsers(["user-a", "user-b"]);
  assert.deepEqual(queries[0]?.params, [["user-a", "user-b"]]);
  assert.match(queries[0]?.sql ?? "", /WHERE user_id = ANY\(\$1::text\[\]\)/);
  assert.match(queries[0]?.sql ?? "", /ORDER BY user_id, updated_at DESC/);
  assert.deepEqual(records[0], {
    userId: "user-a",
    xUsernameCiphertext: "x",
    ethereumAddressCiphertext: "evm",
    solanaAddressCiphertext: "sol",
    bitcoinAddressCiphertext: "btc",
    updatedAt: new Date("2026-12-05T10:00:00.000Z"),
  });
});

test("wallet account reads skip the database when the selection is empty", async () => {
  let queries = 0;
  const store = new PostgresWalletsStore({
    async query() {
      queries++;
      return { rows: [] };
    },
  } as never);
  assert.deepEqual(await store.getLatestForUsers([]), []);
  assert.equal(queries, 0);
});

test("linked account reads and upserts use parameterized Discord user IDs and encrypted fields", async () => {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const store = new PostgresWalletsStore({
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      return {
        rows: [{
          user_id: "selected-user",
          x_username_ciphertext: "encrypted-x",
          ethereum_address_ciphertext: "encrypted-evm",
          solana_address_ciphertext: "encrypted-sol",
          bitcoin_address_ciphertext: "encrypted-btc",
          updated_at: "2026-12-05T10:00:00.000Z",
        }],
      };
    },
  } as never);

  const record = await store.getForUser("selected-user");
  assert.equal(queries[0]?.params?.[0], "selected-user");
  assert.match(queries[0]?.sql ?? "", /WHERE user_id = \$1/);
  assert.equal(record?.bitcoinAddressCiphertext, "encrypted-btc");

  const encrypted = encryptLinkedAccounts({
    xUsername: "@new_handle",
    ethereumAddress: "0x0000000000000000000000000000000000000001",
    solanaAddress: "Vote111111111111111111111111111111111111111",
    bitcoinAddress: "1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
  }, "selected-user", "linked-account-store-test-secret-with-32-characters");
  await store.upsertForUser("selected-user", encrypted);
  const upsert = queries[1];
  assert.match(upsert?.sql ?? "", /INSERT INTO alpha_linked_accounts/);
  assert.match(upsert?.sql ?? "", /ON CONFLICT \(user_id\) DO UPDATE/);
  assert.match(upsert?.sql ?? "", /updated_at = now\(\)/);
  assert.deepEqual(upsert?.params, [
    "selected-user",
    encrypted.xUsernameCiphertext,
    encrypted.ethereumAddressCiphertext,
    encrypted.solanaAddressCiphertext,
    encrypted.bitcoinAddressCiphertext,
  ]);
  assert.equal(JSON.stringify(upsert?.params).includes("new_handle"), false);
});

test("PostgreSQL lookup returns the latest account row in a rolled-back temporary table", async () => {
  assert.notEqual(process.env.NODE_ENV, "production", "Must not run write tests in production.");
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    await connection.query(`CREATE TEMP TABLE alpha_linked_accounts (
      user_id text PRIMARY KEY,
      x_username_ciphertext text,
      ethereum_address_ciphertext text,
      solana_address_ciphertext text,
      bitcoin_address_ciphertext text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL
    ) ON COMMIT DROP`);
    const store = new PostgresWalletsStore(connection as unknown as typeof pool);
    const previous = {
      xUsernameCiphertext: "old-x",
      ethereumAddressCiphertext: "old-evm",
      solanaAddressCiphertext: "old-sol",
      bitcoinAddressCiphertext: "old-btc",
    };
    await store.upsertForUser("selected-user", previous);
    const createdAtBeforeUpdate = await connection.query(
      "SELECT created_at FROM alpha_linked_accounts WHERE user_id = $1",
      ["selected-user"],
    );
    const current = {
      xUsernameCiphertext: "new-x",
      ethereumAddressCiphertext: "new-evm",
      solanaAddressCiphertext: "new-sol",
      bitcoinAddressCiphertext: "new-btc",
    };
    await store.upsertForUser("selected-user", current);
    const records = await store.getLatestForUsers(["selected-user", "not-selected"]);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.xUsernameCiphertext, "new-x");
    assert.equal(records[0]?.ethereumAddressCiphertext, "new-evm");
    const createdAtAfterUpdate = await connection.query(
      "SELECT created_at FROM alpha_linked_accounts WHERE user_id = $1",
      ["selected-user"],
    );
    assert.equal(
      new Date(String(createdAtAfterUpdate.rows[0]?.created_at)).toISOString(),
      new Date(String(createdAtBeforeUpdate.rows[0]?.created_at)).toISOString(),
    );
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
  }
});
