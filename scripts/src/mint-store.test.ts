import assert from "node:assert/strict";
import { test } from "node:test";
import { pool } from "@workspace/db";
import { mintSchema, PostgresMintStore } from "./mint-store";
import type { MintAlert } from "./mint-provider";

test("PostgreSQL alert claims and cursors persist across store instances without touching economy tables", async () => {
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    // Session-local temporary tables shadow any public alert tables. Always roll
    // back: no permanent schema, economy rows, sequences or production writes.
    await connection.query(mintSchema.replaceAll(
      "CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"));
    const first = new PostgresMintStore(connection, "test-guild");
    const second = new PostgresMintStore(connection, "test-guild");
    assert.deepEqual(await first.cursor(1000), { after: 1000, before: undefined, next: undefined });
    await first.save({ after: 1000, before: 1100, next: "durable-page" });
    assert.deepEqual(await second.cursor(9999), { after: 1000, before: 1100, next: "durable-page" });
    const alert: MintAlert = { chain: "ink", slug: "fixture", contract: `0x${"a".repeat(40)}`,
      name: "Fixture", timestamp: 1000, wallets: [], observedMints: 1,
      activeOffers: 4, openseaUrl: "https://opensea.io/collection/fixture" };
    const results = await Promise.all([first.claim(alert), second.claim(alert)]);
    assert.deepEqual(results.sort(), [false, true]);
    await first.sent(alert, "discord-message");
    assert.equal(await second.exists(alert.chain, alert.contract), true);
    assert.equal(await second.claim(alert), false);
    await second.uncertain(alert);
    const rows = await connection.query("SELECT status,message_id FROM pg_temp.alpha_mint_alerts");
    assert.deepEqual(rows.rows, [{ status: "sent", message_id: "discord-message" }]);
    const otherGuild = new PostgresMintStore(connection, "other-guild");
    assert.equal(await otherGuild.exists(alert.chain, alert.contract), false);
    assert.equal(await otherGuild.claim(alert), true);
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
    await pool.end();
  }
});
