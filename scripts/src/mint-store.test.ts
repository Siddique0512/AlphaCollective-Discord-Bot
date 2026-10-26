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
    await first.initialize(); // Read-only schema validation, no runtime DDL.
    assert.deepEqual(await first.cursor(1000), { after: 1000, before: undefined, next: undefined });
    await first.save({ after: 1000, before: 1100, next: "durable-page" });
    assert.deepEqual(await second.cursor(9999), { after: 1000, before: 1100, next: "durable-page" });
    const alert: MintAlert = { chain: "ink", slug: "fixture", contract: `0x${"a".repeat(40)}`,
      name: "Fixture", timestamp: 1000, wallets: [], observedMints: 1,
      activeOffers: 5, activeListings: 5, totalSupply: 100, listingPercent: 5,
      openseaUrl: "https://opensea.io/collection/fixture" };
    const results = await Promise.all([first.claim(alert), second.claim(alert)]);
    assert.deepEqual(results.sort(), [false, true]);
    await first.sent(alert, "discord-message");
    assert.equal(await second.exists(alert.chain, alert.contract), true);
    assert.equal(await second.claim(alert), false);
    await second.uncertain(alert);
    const rows = await connection.query("SELECT status,message_id FROM pg_temp.alpha_mint_alerts");
    assert.deepEqual(rows.rows, []); // Legacy rows are never overwritten.
    const deliveries = await connection.query("SELECT status,message_id FROM pg_temp.alpha_mint_delivery_history");
    assert.deepEqual(deliveries.rows, [{ status: "sent", message_id: "discord-message" }]);
    const cooldown = (await connection.query(`SELECT delay_seconds,
      EXTRACT(EPOCH FROM next_alert_at-now())::integer AS remaining
      FROM pg_temp.alpha_mint_send_cooldown WHERE guild_id='test-guild'`)).rows[0];
    assert.ok(cooldown.delay_seconds >= 900 && cooldown.delay_seconds <= 1800);
    assert.equal(cooldown.remaining, cooldown.delay_seconds);
    assert.equal(await second.ready(), false); // Restart cannot clear global cooldown.
    const different = { ...alert, contract: `0x${"c".repeat(40)}`, slug: "different" };
    assert.equal(await second.claim(different), false); // Cross-collection rate limit.
    const expireSlot = () => connection.query(`UPDATE pg_temp.alpha_mint_send_cooldown
      SET next_alert_at=now()-interval '1 second' WHERE guild_id='test-guild'`);
    await expireSlot();
    assert.equal(await second.ready(), true);
    assert.equal(await second.claim(alert), false); // 24h protection survives cooldown.
    assert.equal(await second.ready(), true); // Rejected duplicates don't consume send slot.
    assert.equal(await second.claim({ ...alert, chain: "ethereum" }), false); // Same collection across chains.
    await connection.query(`UPDATE pg_temp.alpha_mint_delivery_history
      SET sent_at=now()-interval '24 hours'+interval '1 second'`);
    assert.equal(await second.claim(alert), false);
    await connection.query(`UPDATE pg_temp.alpha_mint_delivery_history
      SET sent_at=now()-interval '24 hours'`);
    assert.equal(await second.exists(alert.chain, alert.contract), false);
    assert.equal(await second.claim(alert), true); // Boundary allows a fresh alert.
    await second.sent(alert, "second-message");
    assert.equal((await connection.query("SELECT count(*)::int AS n FROM pg_temp.alpha_mint_delivery_history")).rows[0].n, 2);
    await expireSlot();
    assert.equal(await second.claim(different), true);
    await second.uncertain(different);
    await connection.query(`UPDATE pg_temp.alpha_mint_delivery_history SET created_at=now()-interval '3 days'
      WHERE status='uncertain'`);
    await expireSlot();
    assert.equal(await second.claim(different), false); // Ambiguous sends need manual recovery.
    // Existing legacy records also provide 24h protection and remain byte-for-byte intact.
    await connection.query(`INSERT INTO pg_temp.alpha_mint_alerts
      (guild_id,chain,contract,collection_slug,status,payload,sent_at)
      VALUES ('test-guild','ink',$1,'legacy','sent','{}',now())`, [`0x${"d".repeat(40)}`]);
    assert.equal(await second.claim({ ...alert, contract: `0x${"d".repeat(40)}`, slug: "legacy" }), false);
    assert.deepEqual((await connection.query("SELECT payload FROM pg_temp.alpha_mint_alerts")).rows, [{ payload: {} }]);
    const otherGuild = new PostgresMintStore(connection, "other-guild");
    assert.equal(await otherGuild.exists(alert.chain, alert.contract), false);
    assert.equal(await otherGuild.claim(alert), true);
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
    await pool.end();
  }
});
