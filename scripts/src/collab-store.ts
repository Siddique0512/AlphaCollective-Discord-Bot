import type { CollabStatus } from "./collab-domain";

export type CollabSubmission = {
  id: number;
  guildId: string;
  submitterUserId: string;
  submitterUsername: string;
  projectIdentity: string;
  projectUrl: string;
  status: CollabStatus;
  messageChannelId: string | null;
  messageId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewCollabSubmission = Pick<
  CollabSubmission,
  | "guildId"
  | "submitterUserId"
  | "submitterUsername"
  | "projectIdentity"
  | "projectUrl"
>;

type QueryResult = { rows: Record<string, unknown>[] };
type CollabClient = {
  query(sql: string, values?: unknown[]): Promise<QueryResult>;
  release(): void;
};
type CollabPool = {
  connect(): Promise<CollabClient>;
};

export interface CollabStore {
  createSubmission(input: NewCollabSubmission): Promise<{
    submission: CollabSubmission;
    duplicate: boolean;
    existingDistinctSubmitters: number;
  }>;
  findByProject(guildId: string, projectIdentity: string): Promise<CollabSubmission[]>;
  getById(id: number, guildId: string): Promise<CollabSubmission | null>;
  setMessageReference(id: number, channelId: string, messageId: string): Promise<void>;
  clearMessageReference(
    id: number,
    channelId: string,
    messageId: string,
  ): Promise<boolean>;
  updateStatus(
    id: number,
    guildId: string,
    userId: string,
    status: CollabStatus,
  ): Promise<boolean>;
  deleteAll(): Promise<number>;
}

function mapSubmission(row: Record<string, unknown>): CollabSubmission {
  return {
    id: Number(row.id),
    guildId: String(row.guild_id),
    submitterUserId: String(row.submitter_user_id),
    submitterUsername: String(row.submitter_username),
    projectIdentity: String(row.project_identity),
    projectUrl: String(row.project_url),
    status: String(row.status) as CollabStatus,
    messageChannelId: row.message_channel_id == null
      ? null
      : String(row.message_channel_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    createdAt: new Date(row.created_at as string | number | Date),
    updatedAt: new Date(row.updated_at as string | number | Date),
  };
}

const submissionColumns = `id, guild_id, submitter_user_id, submitter_username,
  project_identity, project_url, status, message_channel_id, message_id,
  created_at, updated_at`;

export class PostgresCollabStore implements CollabStore {
  constructor(private readonly pool: CollabPool) {}

  async createSubmission(input: NewCollabSubmission) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [input.guildId, input.projectIdentity],
      );
      const count = await client.query(
        `SELECT count(DISTINCT submitter_user_id)::int AS count
         FROM alpha_collab_submissions
         WHERE guild_id = $1 AND project_identity = $2`,
        [input.guildId, input.projectIdentity],
      );
      const existingDistinctSubmitters = Number(count.rows[0]?.count ?? 0);
      const inserted = await client.query(
        `INSERT INTO alpha_collab_submissions
          (guild_id, submitter_user_id, submitter_username, project_identity,
           project_url)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (guild_id, submitter_user_id, project_identity) DO NOTHING
         RETURNING ${submissionColumns}`,
        [
          input.guildId,
          input.submitterUserId,
          input.submitterUsername,
          input.projectIdentity,
          input.projectUrl,
        ],
      );

      if (inserted.rows[0]) {
        const submission = mapSubmission(inserted.rows[0]);
        await client.query(
          `INSERT INTO alpha_collab_status_history
            (submission_id, guild_id, actor_user_id, status)
           VALUES ($1, $2, $3, 'pending')`,
          [submission.id, submission.guildId, submission.submitterUserId],
        );
        await client.query("COMMIT");
        return {
          submission,
          duplicate: false,
          existingDistinctSubmitters,
        };
      }

      const existing = await client.query(
        `SELECT ${submissionColumns}
         FROM alpha_collab_submissions
         WHERE guild_id = $1 AND submitter_user_id = $2 AND project_identity = $3
         LIMIT 1`,
        [input.guildId, input.submitterUserId, input.projectIdentity],
      );
      if (!existing.rows[0]) {
        throw new Error("Could not resolve an existing Collab submission.");
      }
      await client.query("COMMIT");
      return {
        submission: mapSubmission(existing.rows[0]),
        duplicate: true,
        existingDistinctSubmitters,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async findByProject(guildId: string, projectIdentity: string) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT ${submissionColumns}
         FROM alpha_collab_submissions
         WHERE guild_id = $1 AND project_identity = $2
         ORDER BY created_at ASC, id ASC`,
        [guildId, projectIdentity],
      );
      return result.rows.map(mapSubmission);
    } finally {
      client.release();
    }
  }

  async getById(id: number, guildId: string) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT ${submissionColumns}
         FROM alpha_collab_submissions
         WHERE id = $1 AND guild_id = $2
         LIMIT 1`,
        [id, guildId],
      );
      return result.rows[0] ? mapSubmission(result.rows[0]) : null;
    } finally {
      client.release();
    }
  }

  async setMessageReference(id: number, channelId: string, messageId: string) {
    const client = await this.pool.connect();
    try {
      await client.query(
        `UPDATE alpha_collab_submissions
         SET message_channel_id = $2, message_id = $3
         WHERE id = $1`,
        [id, channelId, messageId],
      );
    } finally {
      client.release();
    }
  }

  async clearMessageReference(id: number, channelId: string, messageId: string) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE alpha_collab_submissions
         SET message_channel_id = NULL, message_id = NULL
         WHERE id = $1 AND message_channel_id = $2 AND message_id = $3
         RETURNING id`,
        [id, channelId, messageId],
      );
      return result.rows.length > 0;
    } finally {
      client.release();
    }
  }

  async updateStatus(
    id: number,
    guildId: string,
    userId: string,
    status: CollabStatus,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const project = await client.query(
        `SELECT project_identity
         FROM alpha_collab_submissions
         WHERE id = $1 AND guild_id = $2 AND submitter_user_id = $3
         LIMIT 1`,
        [id, guildId, userId],
      );
      if (!project.rows[0]) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [guildId, String(project.rows[0].project_identity)],
      );
      const updated = await client.query(
        `UPDATE alpha_collab_submissions
         SET status = $4, updated_at = now()
         WHERE id = $1 AND guild_id = $2 AND submitter_user_id = $3
         RETURNING id`,
        [id, guildId, userId, status],
      );
      if (!updated.rows[0]) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `INSERT INTO alpha_collab_status_history
          (submission_id, guild_id, actor_user_id, status)
         VALUES ($1, $2, $3, $4)`,
        [id, guildId, userId, status],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteAll() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const deleted = await client.query(
        `DELETE FROM alpha_collab_submissions RETURNING id`,
      );
      await client.query("COMMIT");
      return deleted.rows.length;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
