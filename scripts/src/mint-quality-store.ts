import { randomUUID } from "node:crypto";
import type { pool } from "@workspace/db";
import type { MintAlert } from "./mint-provider";
import { defaultQualityPolicy, minimumMintQualityScore, validateQualityPolicy,
  type QualityPolicy, type QualityResult, type QualityEvidence } from "./mint-quality";

export class MintQualityStore {
  constructor(private readonly sql: Pick<typeof pool, "query">, private readonly guildId: string) {}
  async policy(): Promise<QualityPolicy> {
    const result = await this.sql.query(`SELECT policy FROM alpha_mint_quality_config WHERE guild_id=$1`, [this.guildId]);
    const policy = validateQualityPolicy(result.rows[0]?.policy ?? { ...defaultQualityPolicy,
      minScore: Number(process.env.ALPHA_MINT_MIN_QUALITY_SCORE ?? defaultQualityPolicy.minScore) });
    // Keep the legacy field readable for compatibility, but it no longer gates
    // eligibility. Low scores remain informative; OpenSea requirements decide.
    return { ...policy, minScore: Math.max(minimumMintQualityScore, policy.minScore) };
  }
  async configure(patch: Partial<QualityPolicy>, actorId: string) {
    if (!Object.keys(patch).length) throw new Error("Choose at least one setting to update.");
    if (patch.minScore !== undefined && patch.minScore < 1) {
      throw new Error("Legacy score settings must be between 1 and 100; this setting does not gate alerts.");
    }
    // Serialize edits in one SQL statement; policy patch merges with the latest
    // row, not a stale earlier read. Validation below plus DB checks fail closed.
    const current = await this.policy();
    validateQualityPolicy({ ...current, ...patch });
    const id = randomUUID();
    const result = await this.sql.query(`WITH configured AS (
      INSERT INTO alpha_mint_quality_config(guild_id,policy,updated_by)
        VALUES ($1,$2::jsonb || $3::jsonb,$4)
      ON CONFLICT (guild_id) DO UPDATE SET
        policy=alpha_mint_quality_config.policy || $3::jsonb,
        updated_by=$4,updated_at=now()
      RETURNING policy
    ), logged AS (
      INSERT INTO alpha_mint_quality_audit
        (audit_id,guild_id,event_type,decision,score,reasons,details)
      SELECT $5,$1,'config','configuration_changed',NULL,'[]'::jsonb,
        jsonb_build_object('actor_id',$4::text,'policy',policy,'patch',$3::jsonb)
      FROM configured RETURNING audit_id
    ) SELECT policy FROM configured WHERE EXISTS(SELECT 1 FROM logged)`,
    [this.guildId, JSON.stringify(current), JSON.stringify(patch), actorId, id]);
    const saved = validateQualityPolicy(result.rows[0].policy);
    return { ...saved, minScore: Math.max(minimumMintQualityScore, saved.minScore) };
  }
  async audit(alert: Pick<MintAlert, "chain" | "contract" | "slug">,
    result: QualityResult, evidence: QualityEvidence, observations: string[]) {
    await this.sql.query(`INSERT INTO alpha_mint_quality_audit
      (audit_id,guild_id,event_type,chain,contract,collection_slug,decision,score,reasons,details)
      VALUES ($1,$2,'evaluation',$3,$4,$5,$6,$7,$8,$9)`, [
      randomUUID(), this.guildId, alert.chain, alert.contract, alert.slug,
      result.status, result.score, JSON.stringify([...result.reasons, ...observations]),
      JSON.stringify({ result, evidence }),
    ]);
  }
  async recent(limit = 5) {
    const result = await this.sql.query(`SELECT audit_id,event_type,collection_slug,decision,
      score,reasons,created_at FROM alpha_mint_quality_audit
      WHERE guild_id=$1 ORDER BY created_at DESC,audit_id DESC LIMIT $2`,
    [this.guildId, Math.max(1, Math.min(10, limit))]);
    return result.rows;
  }
}
