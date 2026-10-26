import assert from "node:assert/strict";
import { test } from "node:test";
import { pool } from "@workspace/db";
import { MintQualityStore } from "./mint-quality-store";
import { defaultQualityPolicy, evaluateMintQuality } from "./mint-quality";
import type { MintAlert } from "./mint-provider";

test("quality policy and audits persist per guild without touching real records", async () => {
  const sql = await pool.connect();
  try {
    await sql.query("BEGIN");
    // Copies only table definitions into this session. All test data is rolled
    // back; no live audit, policy, balances or sequences are modified.
    await sql.query(`CREATE TEMP TABLE alpha_mint_quality_config
      (LIKE public.alpha_mint_quality_config INCLUDING ALL)`);
    await sql.query(`CREATE TEMP TABLE alpha_mint_quality_audit
      (LIKE public.alpha_mint_quality_audit INCLUDING ALL)`);
    const first = new MintQualityStore(sql, "quality-test");
    const restarted = new MintQualityStore(sql, "quality-test");
    assert.deepEqual(await first.policy(), defaultQualityPolicy);
    await first.configure({ minScore: 75 }, "test-admin");
    assert.equal((await restarted.policy()).minScore, 75);
    await Promise.all([
      first.configure({ minAgeHours: 48 }, "admin-one"),
      restarted.configure({ minHolders: 100 }, "admin-two"),
    ]);
    assert.equal((await restarted.policy()).minAgeHours, 48);
    assert.equal((await restarted.policy()).minHolders, 100);
    assert.equal((await restarted.policy()).minScore, 75);
    assert.deepEqual(await new MintQualityStore(sql, "other-guild").recent(), []);
    assert.equal((await new MintQualityStore(sql, "other-guild").policy()).minScore, 65);
    // Legacy score settings remain readable but no longer gate eligibility.
    await sql.query(`INSERT INTO pg_temp.alpha_mint_quality_config(guild_id,policy,updated_by)
      VALUES ('legacy-guild',$1,'legacy-admin')`, [JSON.stringify({ ...defaultQualityPolicy, minScore: 50 })]);
    const legacy = new MintQualityStore(sql, "legacy-guild");
    assert.equal((await legacy.policy()).minScore, 50);
    assert.equal((await sql.query(`SELECT policy->>'minScore' AS score FROM pg_temp.alpha_mint_quality_config
      WHERE guild_id='legacy-guild'`)).rows[0].score, "50");
    assert.equal((await legacy.configure({ minScore: 64 }, "admin")).minScore, 64);
    assert.equal((await legacy.configure({ minHolders: 30 }, "admin")).minScore, 64);
    await assert.rejects(first.configure({ minScore: 0 }, "admin"));
    await assert.rejects(first.configure({}, "admin"));
    const alert: MintAlert = { chain: "ink", contract: `0x${"a".repeat(40)}`, slug: "fixture",
      name: "Fixture", timestamp: 1000, wallets: [], observedMints: 1,
      activeOffers: 5, activeListings: 5, totalSupply: 100, listingPercent: 5,
      openseaUrl: "https://opensea.io/collection/fixture" };
    const decision = evaluateMintQuality(alert, {}, await restarted.policy());
    await first.audit(alert, decision, {}, ["TEST_REASON"]);
    const records = await restarted.recent();
    assert.equal(records.length, 4); // Three changes plus one review.
    const review = records.find(row => row.event_type === "evaluation");
    assert.equal(review?.collection_slug, "fixture");
    assert.ok(review?.reasons.includes("TEST_REASON"));
    assert.equal((await sql.query("SELECT count(*)::int AS n FROM pg_temp.alpha_mint_quality_audit WHERE event_type='config' AND guild_id='quality-test'")).rows[0].n, 3);
  } finally {
    await sql.query("ROLLBACK");
    sql.release();
    await pool.end();
  }
});
