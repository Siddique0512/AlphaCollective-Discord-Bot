import assert from "node:assert/strict";
import { test } from "node:test";
import {
  criticalFeatureTables,
  economyTables,
  inspectProductionDatabase,
} from "./production-preflight";

function fixture({ accounts = "573", missingTable = false }:
  { accounts?: string; missingTable?: boolean | string } = {}) {
  const queries: string[] = [];
  let released = false;
  return {
    queries,
    get released() { return released; },
    async connect() {
      return {
        async query(sql: string, params?: string[]) {
          queries.push(sql);
          if ((missingTable === true && sql.includes("public.alpha_auctions")) ||
              (typeof missingTable === "string" && sql.includes(`public.${missingTable}`))) {
            throw new Error("missing relation");
          }
          if (params) assert.deepEqual(params, ["test-server"]);
          return { rows: [{ count: params ? accounts : "7" }] };
        },
        release() { released = true; },
      };
    },
  };
}

test("production database inspection is read-only and covers the whole economy", async () => {
  const database = fixture();
  const result = await inspectProductionDatabase(database, "test-server");
  assert.equal(result.serverAccounts, 573);
  assert.deepEqual(Object.keys(result.counts), [...economyTables]);
  assert.ok(database.queries.includes(
    `SELECT 1 FROM public.${criticalFeatureTables[0]} LIMIT 0`,
  ));
  assert.equal(database.queries[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(database.queries.at(-1), "COMMIT");
  assert.ok(database.queries.every((sql) => /^(BEGIN|SELECT|COMMIT)/.test(sql)));
  assert.equal(database.released, true);
});

test("an empty production economy fails closed before gateway startup", async () => {
  const database = fixture({ accounts: "0" });
  await assert.rejects(inspectProductionDatabase(database, "test-server"), /no accounts/);
  assert.equal(database.queries.at(-1), "ROLLBACK");
  assert.equal(database.released, true);
});

test("missing economy tables abort inspection rather than create or seed data", async () => {
  const database = fixture({ missingTable: "alpha_auctions" });
  await assert.rejects(inspectProductionDatabase(database, "test-server"), /missing relation/);
  assert.equal(database.queries.at(-1), "ROLLBACK");
  assert.equal(database.released, true);
  assert.ok(database.queries.every((sql) => /^(BEGIN|SELECT|ROLLBACK)/.test(sql)));
});

test("missing auction outbox table aborts the read-only startup check", async () => {
  const database = fixture({ missingTable: "alpha_auction_announcements" });
  await assert.rejects(inspectProductionDatabase(database, "test-server"), /missing relation/);
  assert.equal(database.queries.at(-1), "ROLLBACK");
  assert.equal(database.released, true);
  assert.ok(database.queries.every((sql) => /^(BEGIN|SELECT|ROLLBACK)/.test(sql)));
});

test("missing Collab tables abort the read-only startup check", async () => {
  for (const table of [
    "alpha_collab_submissions",
    "alpha_collab_status_history",
  ]) {
    const database = fixture({ missingTable: table });
    await assert.rejects(
      inspectProductionDatabase(database, "test-server"),
      /missing relation/,
    );
    assert.equal(database.queries.at(-1), "ROLLBACK");
    assert.equal(database.released, true);
  }
});

test("missing wallet collection, linked account, or Marketplace tables abort the read-only startup check", async () => {
  for (const table of [
    "alpha_collect_wallet_requests",
    "alpha_collect_wallet_submissions",
    "alpha_linked_accounts",
    "alpha_marketplace_settings",
    "alpha_marketplace_items",
    "alpha_marketplace_checkouts",
    "alpha_marketplace_purchases",
  ]) {
    const database = fixture({ missingTable: table });
    await assert.rejects(
      inspectProductionDatabase(database, "test-server"),
      /missing relation/,
    );
    assert.equal(database.queries.at(-1), "ROLLBACK");
    assert.equal(database.released, true);
  }
});
