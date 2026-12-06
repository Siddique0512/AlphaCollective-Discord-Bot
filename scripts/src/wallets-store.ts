import type { pool } from "@workspace/db";

export type EncryptedWalletAccount = {
  userId: string;
  xUsernameCiphertext: string | null;
  ethereumAddressCiphertext: string | null;
  solanaAddressCiphertext: string | null;
  bitcoinAddressCiphertext: string | null;
  updatedAt: Date;
};

type Queryable = Pick<typeof pool, "query">;

export interface WalletsStore {
  getLatestForUsers(userIds: readonly string[]): Promise<EncryptedWalletAccount[]>;
}

function toDate(value: unknown) {
  return value instanceof Date ? value : new Date(String(value));
}

export class PostgresWalletsStore implements WalletsStore {
  constructor(private readonly sql: Queryable) {}

  async getLatestForUsers(userIds: readonly string[]) {
    if (userIds.length === 0) return [];
    const result = await this.sql.query(
      `SELECT DISTINCT ON (user_id)
         user_id,
         x_username_ciphertext,
         ethereum_address_ciphertext,
         solana_address_ciphertext,
         bitcoin_address_ciphertext,
         updated_at
       FROM alpha_linked_accounts
       WHERE user_id = ANY($1::text[])
       ORDER BY user_id, updated_at DESC`,
      [Array.from(userIds)],
    );
    return result.rows.map((row) => ({
      userId: String(row.user_id),
      xUsernameCiphertext: row.x_username_ciphertext == null
        ? null
        : String(row.x_username_ciphertext),
      ethereumAddressCiphertext: row.ethereum_address_ciphertext == null
        ? null
        : String(row.ethereum_address_ciphertext),
      solanaAddressCiphertext: row.solana_address_ciphertext == null
        ? null
        : String(row.solana_address_ciphertext),
      bitcoinAddressCiphertext: row.bitcoin_address_ciphertext == null
        ? null
        : String(row.bitcoin_address_ciphertext),
      updatedAt: toDate(row.updated_at),
    }));
  }
}
