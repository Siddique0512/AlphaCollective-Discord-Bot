import type { CollabTargetContactType } from "./collab-targets-domain";

export type CollabTarget = {
  id: number;
  guildId: string;
  projectIdentity: string;
  projectUrl: string;
  contactType: CollabTargetContactType | null;
  contactValue: string | null;
  claimedByUserId: string | null;
  statusSnapshot: string | null;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
};

export type CollabTargetWithStatus = CollabTarget & {
  status: string | null;
};

export type CollabTargetInput = {
  projectIdentity: string;
  projectUrl: string;
  contactType: CollabTargetContactType | null;
  contactValue: string | null;
};

export type TargetMessageReference = {
  guildId: string;
  channelId: string;
  messageId: string;
  previousChannelId: string | null;
  previousMessageId: string | null;
};

type QueryResult = { rows: Record<string, unknown>[] };
type CollabTargetClient = {
  query(sql: string, values?: unknown[]): Promise<QueryResult>;
  release(): void;
};
type CollabTargetPool = {
  connect(): Promise<CollabTargetClient>;
};

export interface CollabTargetStore {
  listTargets(guildId: string): Promise<CollabTargetWithStatus[]>;
  completedProjectIdentities(
    guildId: string,
    identities: readonly string[],
  ): Promise<Set<string>>;
  upsertTargets(
    guildId: string,
    createdByUserId: string,
    targets: readonly CollabTargetInput[],
  ): Promise<{ saved: number; skippedCompleted: number }>;
  removeTarget(guildId: string, projectIdentity: string): Promise<boolean>;
  updateTarget(
    guildId: string,
    projectIdentity: string,
    input: CollabTargetInput,
  ): Promise<"updated" | "missing" | "conflict" | "completed">;
  claimTarget(
    guildId: string,
    projectIdentity: string,
    userId: string,
  ): Promise<"claimed" | "already_claimed" | "missing">;
  unclaimTarget(
    guildId: string,
    projectIdentity: string,
    userId: string,
  ): Promise<"unclaimed" | "not_claimant" | "missing">;
  assignTargetClaim(
    guildId: string,
    projectIdentity: string,
    userId: string | null,
  ): Promise<boolean>;
  pruneCompletedTargets(guildId: string): Promise<number>;
  getMessageReference(guildId: string): Promise<TargetMessageReference | null>;
  saveMessageReference(input: {
    guildId: string;
    channelId: string;
    messageId: string;
    previousChannelId?: string | null;
    previousMessageId?: string | null;
  }): Promise<void>;
  clearPreviousMessageReference(guildId: string): Promise<void>;
  withSetupLock<T>(guildId: string, action: () => Promise<T>): Promise<T>;
}

function mapTarget(row: Record<string, unknown>): CollabTarget {
  return {
    id: Number(row.id),
    guildId: String(row.guild_id),
    projectIdentity: String(row.project_identity),
    projectUrl: String(row.project_url),
    contactType: row.contact_type == null
      ? null
      : String(row.contact_type) as CollabTargetContactType,
    contactValue: row.contact_value == null ? null : String(row.contact_value),
    claimedByUserId: row.claimed_by_user_id == null
      ? null
      : String(row.claimed_by_user_id),
    statusSnapshot: row.status_snapshot == null
      ? null
      : String(row.status_snapshot),
    createdByUserId: String(row.created_by_user_id),
    createdAt: new Date(row.created_at as string | number | Date),
    updatedAt: new Date(row.updated_at as string | number | Date),
  };
}

function mapReference(row: Record<string, unknown>): TargetMessageReference {
  return {
    guildId: String(row.guild_id),
    channelId: String(row.channel_id),
    messageId: String(row.message_id),
    previousChannelId: row.previous_channel_id == null
      ? null
      : String(row.previous_channel_id),
    previousMessageId: row.previous_message_id == null
      ? null
      : String(row.previous_message_id),
  };
}

export class PostgresCollabTargetStore implements CollabTargetStore {
  constructor(private readonly pool: CollabTargetPool) {}

  async listTargets(guildId: string): Promise<CollabTargetWithStatus[]> {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT t.id, t.guild_id, t.project_identity, t.project_url,
                t.contact_type, t.contact_value, t.created_by_user_id,
                t.created_at, t.updated_at, t.claimed_by_user_id,
                t.status_snapshot, COALESCE(latest.status, t.status_snapshot) AS status
         FROM alpha_collab_targets t
         LEFT JOIN LATERAL (
           SELECT s.status
           FROM alpha_collab_submissions s
           WHERE s.guild_id = t.guild_id
             AND s.project_identity = t.project_identity
           ORDER BY s.updated_at DESC, s.id DESC
           LIMIT 1
         ) latest ON true
         WHERE t.guild_id = $1
         ORDER BY t.created_at ASC, t.id ASC`,
        [guildId],
      );
      return result.rows.map((row) => ({
        ...mapTarget(row),
        status: row.status == null ? null : String(row.status),
      }));
    } finally {
      client.release();
    }
  }

  async completedProjectIdentities(
    guildId: string,
    identities: readonly string[],
  ) {
    if (!identities.length) return new Set<string>();
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT DISTINCT project_identity
         FROM alpha_collab_submissions
         WHERE guild_id = $1
           AND project_identity = ANY($2::text[])
           AND status = 'completed'`,
        [guildId, [...identities]],
      );
      return new Set(result.rows.map((row) => String(row.project_identity)));
    } finally {
      client.release();
    }
  }

  async upsertTargets(
    guildId: string,
    createdByUserId: string,
    targets: readonly CollabTargetInput[],
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const identities = [...new Set(targets.map((target) => target.projectIdentity))]
        .sort();
      for (const identity of identities) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
          [guildId, identity],
        );
      }
      const completed = await client.query(
        `SELECT DISTINCT project_identity
         FROM alpha_collab_submissions
         WHERE guild_id = $1
           AND project_identity = ANY($2::text[])
           AND status = 'completed'`,
        [guildId, identities],
      );
      const completedIds = new Set(
        completed.rows.map((row) => String(row.project_identity)),
      );
      let saved = 0;
      for (const target of targets) {
        if (completedIds.has(target.projectIdentity)) continue;
        await client.query(
          `INSERT INTO alpha_collab_targets
            (guild_id, project_identity, project_url, contact_type,
             contact_value, created_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (guild_id, project_identity) DO UPDATE
           SET project_url = EXCLUDED.project_url,
               contact_type = COALESCE(EXCLUDED.contact_type,
                 alpha_collab_targets.contact_type),
               contact_value = COALESCE(EXCLUDED.contact_value,
                 alpha_collab_targets.contact_value),
               updated_at = now()`,
          [
            guildId,
            target.projectIdentity,
            target.projectUrl,
            target.contactType,
            target.contactValue,
            createdByUserId,
          ],
        );
        saved++;
      }
      await client.query("COMMIT");
      return { saved, skippedCompleted: completedIds.size };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async removeTarget(guildId: string, projectIdentity: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [guildId, projectIdentity],
      );
      const result = await client.query(
        `DELETE FROM alpha_collab_targets
         WHERE guild_id = $1 AND project_identity = $2
         RETURNING id`,
        [guildId, projectIdentity],
      );
      await client.query("COMMIT");
      return result.rows.length > 0;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateTarget(
    guildId: string,
    projectIdentity: string,
    input: CollabTargetInput,
  ): Promise<"updated" | "missing" | "conflict" | "completed"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const identities = [...new Set([projectIdentity, input.projectIdentity])].sort();
      for (const identity of identities) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
          [guildId, identity],
        );
      }
      const current = await client.query(
        `SELECT target.id, target.status_snapshot,
                latest.status AS latest_status
         FROM alpha_collab_targets target
         LEFT JOIN LATERAL (
           SELECT submission.status
           FROM alpha_collab_submissions submission
           WHERE submission.guild_id = target.guild_id
             AND submission.project_identity = target.project_identity
           ORDER BY submission.updated_at DESC, submission.id DESC
           LIMIT 1
         ) latest ON true
         WHERE target.guild_id = $1 AND target.project_identity = $2
         FOR UPDATE OF target`,
        [guildId, projectIdentity],
      );
      if (!current.rows[0]) {
        await client.query("COMMIT");
        return "missing";
      }
      if (input.projectIdentity !== projectIdentity) {
        const completed = await client.query(
          `SELECT 1 FROM alpha_collab_submissions
           WHERE guild_id = $1 AND project_identity = $2 AND status = 'completed'
           LIMIT 1`,
          [guildId, input.projectIdentity],
        );
        if (completed.rows.length) {
          await client.query("COMMIT");
          return "completed";
        }
        const duplicate = await client.query(
          `SELECT 1 FROM alpha_collab_targets
           WHERE guild_id = $1 AND project_identity = $2 AND id <> $3
           LIMIT 1`,
          [guildId, input.projectIdentity, current.rows[0].id],
        );
        if (duplicate.rows.length) {
          await client.query("COMMIT");
          return "conflict";
        }
      }
      await client.query(
        `UPDATE alpha_collab_targets
         SET project_identity = $3,
             project_url = $4,
             contact_type = $5,
             contact_value = $6,
             status_snapshot = COALESCE($7, status_snapshot),
             updated_at = now()
         WHERE guild_id = $1 AND project_identity = $2`,
        [
          guildId,
          projectIdentity,
          input.projectIdentity,
          input.projectUrl,
          input.contactType,
          input.contactValue,
          current.rows[0].latest_status ?? null,
        ],
      );
      await client.query("COMMIT");
      return "updated";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async claimTarget(
    guildId: string,
    projectIdentity: string,
    userId: string,
  ): Promise<"claimed" | "already_claimed" | "missing"> {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE alpha_collab_targets
         SET claimed_by_user_id = $3, updated_at = now()
         WHERE guild_id = $1 AND project_identity = $2
           AND (claimed_by_user_id IS NULL OR claimed_by_user_id = $3)
         RETURNING id`,
        [guildId, projectIdentity, userId],
      );
      if (result.rows.length) return "claimed";
      const existing = await client.query(
        `SELECT claimed_by_user_id FROM alpha_collab_targets
         WHERE guild_id = $1 AND project_identity = $2`,
        [guildId, projectIdentity],
      );
      if (!existing.rows.length) return "missing";
      return "already_claimed";
    } finally {
      client.release();
    }
  }

  async unclaimTarget(
    guildId: string,
    projectIdentity: string,
    userId: string,
  ) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE alpha_collab_targets
         SET claimed_by_user_id = NULL, updated_at = now()
         WHERE guild_id = $1 AND project_identity = $2
           AND claimed_by_user_id = $3
         RETURNING id`,
        [guildId, projectIdentity, userId],
      );
      if (result.rows.length) return "unclaimed" as const;
      const existing = await client.query(
        `SELECT 1 FROM alpha_collab_targets
         WHERE guild_id = $1 AND project_identity = $2`,
        [guildId, projectIdentity],
      );
      return existing.rows.length ? "not_claimant" as const : "missing" as const;
    } finally {
      client.release();
    }
  }

  async assignTargetClaim(
    guildId: string,
    projectIdentity: string,
    userId: string | null,
  ) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE alpha_collab_targets
         SET claimed_by_user_id = $3, updated_at = now()
         WHERE guild_id = $1 AND project_identity = $2
         RETURNING id`,
        [guildId, projectIdentity, userId],
      );
      return result.rows.length > 0;
    } finally {
      client.release();
    }
  }

  async pruneCompletedTargets(guildId: string) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `DELETE FROM alpha_collab_targets target
         WHERE target.guild_id = $1
           AND EXISTS (
             SELECT 1
             FROM alpha_collab_submissions submission
             WHERE submission.guild_id = target.guild_id
               AND submission.project_identity = target.project_identity
               AND submission.status = 'completed'
           )
         RETURNING target.id`,
        [guildId],
      );
      return result.rows.length;
    } finally {
      client.release();
    }
  }

  async getMessageReference(guildId: string) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT guild_id, channel_id, message_id,
                previous_channel_id, previous_message_id
         FROM alpha_collab_target_settings WHERE guild_id = $1 LIMIT 1`,
        [guildId],
      );
      return result.rows[0] ? mapReference(result.rows[0]) : null;
    } finally {
      client.release();
    }
  }

  async saveMessageReference(input: {
    guildId: string;
    channelId: string;
    messageId: string;
    previousChannelId?: string | null;
    previousMessageId?: string | null;
  }) {
    const client = await this.pool.connect();
    try {
      await client.query(
        `INSERT INTO alpha_collab_target_settings
          (guild_id, channel_id, message_id, previous_channel_id,
           previous_message_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (guild_id) DO UPDATE
         SET channel_id = EXCLUDED.channel_id,
             message_id = EXCLUDED.message_id,
             previous_channel_id = EXCLUDED.previous_channel_id,
             previous_message_id = EXCLUDED.previous_message_id,
             updated_at = now()`,
        [
          input.guildId,
          input.channelId,
          input.messageId,
          input.previousChannelId ?? null,
          input.previousMessageId ?? null,
        ],
      );
    } finally {
      client.release();
    }
  }

  async clearPreviousMessageReference(guildId: string) {
    const client = await this.pool.connect();
    try {
      await client.query(
        `UPDATE alpha_collab_target_settings
         SET previous_channel_id = NULL, previous_message_id = NULL,
             updated_at = now()
         WHERE guild_id = $1`,
        [guildId],
      );
    } finally {
      client.release();
    }
  }

  async withSetupLock<T>(guildId: string, action: () => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query(
        "SELECT pg_advisory_lock(hashtext('alpha-collab-target-setup'), hashtext($1))",
        [guildId],
      );
      return await action();
    } finally {
      await client.query(
        "SELECT pg_advisory_unlock(hashtext('alpha-collab-target-setup'), hashtext($1))",
        [guildId],
      ).catch(() => undefined);
      client.release();
    }
  }
}
