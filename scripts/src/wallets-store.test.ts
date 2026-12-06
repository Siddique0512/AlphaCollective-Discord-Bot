import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "@workspace/db";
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
      updated_at timestamptz NOT NULL
    ) ON COMMIT DROP`);
    await connection.query(
      `INSERT INTO alpha_linked_accounts
         (user_id, x_username_ciphertext, ethereum_address_ciphertext,
          solana_address_ciphertext, bitcoin_address_ciphertext, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      ["selected-user", "old-x", "old-evm", "old-sol", "old-btc", "2026-12-01T00:00:00Z"],
    );
    await connection.query(
      `INSERT INTO alpha_linked_accounts
         (user_id, x_username_ciphertext, ethereum_address_ciphertext,
          solana_address_ciphertext, bitcoin_address_ciphertext, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         x_username_ciphertext=EXCLUDED.x_username_ciphertext,
         ethereum_address_ciphertext=EXCLUDED.ethereum_address_ciphertext,
         solana_address_ciphertext=EXCLUDED.solana_address_ciphertext,
         bitcoin_address_ciphertext=EXCLUDED.bitcoin_address_ciphertext,
         updated_at=EXCLUDED.updated_at`,
      ["selected-user", "new-x", "new-evm", "new-sol", "new-btc", "2026-12-05T00:00:00Z"],
    );
    const store = new PostgresWalletsStore(connection as unknown as typeof pool);
    const records = await store.getLatestForUsers(["selected-user", "not-selected"]);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.xUsernameCiphertext, "new-x");
    assert.equal(records[0]?.ethereumAddressCiphertext, "new-evm");
    assert.equal(records[0]?.updatedAt.toISOString(), "2026-12-05T00:00:00.000Z");
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
  }
});
