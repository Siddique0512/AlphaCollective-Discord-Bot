import type { pool } from "@workspace/db";
import type { WalletNetwork } from "./auction-wallet";

export type CollectWalletChain = WalletNetwork;
export type CollectWalletRequestStatus = "draft" | "open" | "expired" | "closed" | "failed";

export interface CollectWalletRequest {
  id: number;
  guildId: string;
  projectName: string;
  eligibleUserIds: string[];
  chain: CollectWalletChain | null;
  deadline: Date | null;
  channelId: string;
  messageId: string | null;
  status: CollectWalletRequestStatus;
  createdBy: string;
  displayedSubmissions: number;
}

export interface CollectWalletSubmission {
  guildId: string;
  requestId: number;
  userId: string;
  username: string;
  walletCiphertext: string;
  submittedAt: Date;
}

export interface CollectWalletStore {
  createRequest(input: Omit<CollectWalletRequest, "id" | "status" | "messageId" | "displayedSubmissions">): Promise<CollectWalletRequest>;
  activateRequest(guildId: string, requestId: number, messageId: string): Promise<boolean>;
  failDraft(guildId: string, requestId: number): Promise<void>;
  getRequest(guildId: string, requestId: number): Promise<CollectWalletRequest | null>;
  getSubmissionAccess(
    guildId: string,
    requestId: number,
    userId: string,
  ): Promise<{ request: CollectWalletRequest | null; state: "ready" | "duplicate" | "closed" | "not_eligible" | "not_found" }>;
  hasSubmission(guildId: string, requestId: number, userId: string): Promise<boolean>;
  insertSubmission(
    guildId: string,
    requestId: number,
    userId: string,
    username: string,
    walletCiphertext: string,
  ): Promise<"submitted" | "duplicate" | "closed" | "not_eligible" | "not_found">;
  submissionCount(guildId: string, requestId: number): Promise<number>;
  listSubmissions(
    guildId: string,
    requestId: number,
    limit?: number,
    offset?: number,
  ): Promise<CollectWalletSubmission[]>;
  listNeedsSync(guildId: string): Promise<Array<CollectWalletRequest & { submittedCount: number }>>;
  syncDisplayed(guildId: string, requestId: number, count: number, close: boolean): Promise<void>;
  nextDeadline(guildId: string): Promise<Date | undefined>;
}

type Queryable = Pick<typeof pool, "query">;

function mapRequest(row: Record<string, unknown>): CollectWalletRequest {
  const deadline = row.deadline == null
    ? null
    : row.deadline instanceof Date
      ? row.deadline
      : new Date(String(row.deadline));
  return {
    id: Number(row.id),
    guildId: String(row.guild_id),
    projectName: String(row.project_name),
    eligibleUserIds: Array.isArray(row.eligible_user_ids)
      ? row.eligible_user_ids.map(String)
      : [],
    chain: row.chain == null ? null : row.chain as CollectWalletChain,
    deadline,
    channelId: String(row.channel_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    status: String(row.status) as CollectWalletRequestStatus,
    createdBy: String(row.created_by),
    displayedSubmissions: Number(row.displayed_submissions ?? 0),
  };
}

function mapSubmission(row: Record<string, unknown>): CollectWalletSubmission {
  return {
    guildId: String(row.guild_id),
    requestId: Number(row.request_id),
    userId: String(row.user_id),
    username: String(row.username),
    walletCiphertext: String(row.wallet_ciphertext),
    submittedAt: row.submitted_at instanceof Date
      ? row.submitted_at
      : new Date(String(row.submitted_at)),
  };
}

export class PostgresCollectWalletStore implements CollectWalletStore {
  constructor(private readonly sql: Queryable) {}

  async createRequest(
    input: Omit<CollectWalletRequest, "id" | "status" | "messageId" | "displayedSubmissions">,
  ) {
    const result = await this.sql.query(
      `INSERT INTO alpha_collect_wallet_requests
        (guild_id, project_name, eligible_user_ids, chain, deadline, channel_id, created_by)
       VALUES ($1, $2, $3::text[], $4, $5, $6, $7)
       RETURNING *`,
      [
        input.guildId,
        input.projectName,
        input.eligibleUserIds,
        input.chain,
        input.deadline,
        input.channelId,
        input.createdBy,
      ],
    );
    return mapRequest(result.rows[0] as Record<string, unknown>);
  }

  async activateRequest(guildId: string, requestId: number, messageId: string) {
    const result = await this.sql.query(
      `UPDATE alpha_collect_wallet_requests
       SET status='open', message_id=$3, updated_at=now()
       WHERE guild_id=$1 AND id=$2 AND status='draft'
       RETURNING id`,
      [guildId, requestId, messageId],
    );
    return result.rows.length === 1;
  }

  async failDraft(guildId: string, requestId: number) {
    await this.sql.query(
      `UPDATE alpha_collect_wallet_requests
       SET status='failed', updated_at=now()
       WHERE guild_id=$1 AND id=$2 AND status='draft'`,
      [guildId, requestId],
    );
  }

  async getRequest(guildId: string, requestId: number) {
    const result = await this.sql.query(
      `SELECT * FROM alpha_collect_wallet_requests
       WHERE guild_id=$1 AND id=$2 LIMIT 1`,
      [guildId, requestId],
    );
    return result.rows[0]
      ? mapRequest(result.rows[0] as Record<string, unknown>)
      : null;
  }

  async getSubmissionAccess(guildId: string, requestId: number, userId: string) {
    const result = await this.sql.query(
      `SELECT r.*,
         ($3 = ANY(r.eligible_user_ids)) AS member_eligible,
         EXISTS (
           SELECT 1 FROM alpha_collect_wallet_submissions s
           WHERE s.guild_id=r.guild_id AND s.request_id=r.id AND s.user_id=$3
         ) AS already_submitted,
         (r.deadline IS NOT NULL AND r.deadline <= now()) AS deadline_passed
       FROM alpha_collect_wallet_requests r
       WHERE r.guild_id=$1 AND r.id=$2
       LIMIT 1`,
      [guildId, requestId, userId],
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return { request: null, state: "not_found" as const };
    const request = mapRequest(row);
    if (row.member_eligible !== true) {
      return { request, state: "not_eligible" as const };
    }
    if (row.already_submitted === true) {
      return { request, state: "duplicate" as const };
    }
    if (request.status !== "open" || row.deadline_passed === true) {
      return { request, state: "closed" as const };
    }
    return { request, state: "ready" as const };
  }

  async hasSubmission(guildId: string, requestId: number, userId: string) {
    const result = await this.sql.query(
      `SELECT 1 FROM alpha_collect_wallet_submissions
       WHERE guild_id=$1 AND request_id=$2 AND user_id=$3 LIMIT 1`,
      [guildId, requestId, userId],
    );
    return result.rows.length > 0;
  }

  async insertSubmission(
    guildId: string,
    requestId: number,
    userId: string,
    username: string,
    walletCiphertext: string,
  ): Promise<"submitted" | "duplicate" | "closed" | "not_eligible" | "not_found"> {
    const inserted = await this.sql.query(
      `INSERT INTO alpha_collect_wallet_submissions
        (guild_id, request_id, user_id, username, wallet_ciphertext)
       SELECT r.guild_id, r.id, $3, $4, $5
       FROM alpha_collect_wallet_requests r
       WHERE r.guild_id=$1 AND r.id=$2 AND r.status='open'
         AND (r.deadline IS NULL OR r.deadline > now())
         AND $3 = ANY(r.eligible_user_ids)
       ON CONFLICT (request_id, user_id) DO NOTHING
       RETURNING user_id`,
      [guildId, requestId, userId, username, walletCiphertext],
    );
    if (inserted.rows.length === 1) return "submitted";

    const request = await this.getRequest(guildId, requestId);
    if (!request) return "not_found";
    if (!request.eligibleUserIds.includes(userId)) return "not_eligible";
    if (await this.hasSubmission(guildId, requestId, userId)) return "duplicate";
    if (request.status !== "open" ||
        (request.deadline !== null && request.deadline.getTime() <= Date.now())) {
      return "closed";
    }
    return "closed";
  }

  async submissionCount(guildId: string, requestId: number) {
    const result = await this.sql.query(
      `SELECT count(*)::int AS count
       FROM alpha_collect_wallet_submissions
       WHERE guild_id=$1 AND request_id=$2`,
      [guildId, requestId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async listSubmissions(guildId: string, requestId: number, limit = 10, offset = 0) {
    const result = await this.sql.query(
      `SELECT guild_id, request_id, user_id, username, wallet_ciphertext, submitted_at
       FROM alpha_collect_wallet_submissions
       WHERE guild_id=$1 AND request_id=$2
       ORDER BY submitted_at, user_id
       LIMIT $3 OFFSET $4`,
      [guildId, requestId, Math.max(1, Math.min(100, Math.floor(limit))),
        Math.max(0, Math.floor(offset))],
    );
    return result.rows.map((row) => mapSubmission(row as Record<string, unknown>));
  }

  async listNeedsSync(guildId: string) {
    const result = await this.sql.query(
      `SELECT r.*, count(s.user_id)::int AS submitted_count
       FROM alpha_collect_wallet_requests r
       LEFT JOIN alpha_collect_wallet_submissions s
         ON s.guild_id=r.guild_id AND s.request_id=r.id
       WHERE r.guild_id=$1 AND r.status='open' AND r.message_id IS NOT NULL
       GROUP BY r.id
       HAVING count(s.user_id)::int <> r.displayed_submissions
          OR (r.deadline IS NOT NULL AND r.deadline <= now())
       ORDER BY r.id
       LIMIT 100`,
      [guildId],
    );
    return result.rows.map((row) => ({
      ...mapRequest(row as Record<string, unknown>),
      submittedCount: Number((row as Record<string, unknown>).submitted_count ?? 0),
    }));
  }

  async syncDisplayed(guildId: string, requestId: number, count: number, close: boolean) {
    await this.sql.query(
      `UPDATE alpha_collect_wallet_requests
       SET displayed_submissions=$3,
           status=CASE WHEN $4::boolean THEN 'expired' ELSE status END,
           updated_at=now()
       WHERE guild_id=$1 AND id=$2 AND status='open'`,
      [guildId, requestId, count, close],
    );
  }

  async nextDeadline(guildId: string) {
    const result = await this.sql.query(
      `SELECT min(deadline) AS deadline
       FROM alpha_collect_wallet_requests
       WHERE guild_id=$1 AND status='open' AND deadline > now()`,
      [guildId],
    );
    const value = result.rows[0]?.deadline;
    if (value == null) return undefined;
    return value instanceof Date ? value : new Date(String(value));
  }
}
