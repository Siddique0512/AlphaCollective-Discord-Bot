import type { pool } from "@workspace/db";
import type { EncryptedLinkedAccounts } from "./linked-accounts-crypto";

export type EncryptedWalletAccount = {
  userId: string;
  xUsernameCiphertext: string | null;
  ethereumAddressCiphertext: string | null;
  solanaAddressCiphertext: string | null;
  bitcoinAddressCiphertext: string | null;
  updatedAt: Date;
};

type Queryable = Pick<typeof pool, "query">;

export type LinkedAccountsRecord = {
  userId: string;
  xUsernameCiphertext: string;
  ethereumAddressCiphertext: string;
  solanaAddressCiphertext: string;
  bitcoinAddressCiphertext: string;
  updatedAt: Date;
};

export interface WalletsStore {
  getLatestForUsers(userIds: readonly string[]): Promise<EncryptedWalletAccount[]>;
}

export interface LinkedAccountsStore {
  getForUser(userId: string): Promise<LinkedAccountsRecord | null>;
  upsertForUser(
    userId: string,
    accounts: EncryptedLinkedAccounts,
  ): Promise<void>;
}

function toDate(value: unknown) {
  return value instanceof Date ? value : new Date(String(value));
}

export class PostgresWalletsStore implements WalletsStore, LinkedAccountsStore {
  constructor(private readonly sql: Queryable) {}

  async getForUser(userId: string) {
    const result = await this.sql.query(
      `SELECT user_id,
              x_username_ciphertext,
              ethereum_address_ciphertext,
              solana_address_ciphertext,
              bitcoin_address_ciphertext,
              updated_at
       FROM alpha_linked_accounts
       WHERE user_id = $1
       LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (
      row.x_username_ciphertext == null ||
      row.ethereum_address_ciphertext == null ||
      row.solana_address_ciphertext == null ||
      row.bitcoin_address_ciphertext == null
    ) {
      throw new Error("Linked account record is incomplete.");
    }
    return {
      userId: String(row.user_id),
      xUsernameCiphertext: String(row.x_username_ciphertext),
      ethereumAddressCiphertext: String(row.ethereum_address_ciphertext),
      solanaAddressCiphertext: String(row.solana_address_ciphertext),
      bitcoinAddressCiphertext: String(row.bitcoin_address_ciphertext),
      updatedAt: toDate(row.updated_at),
    };
  }

  async upsertForUser(userId: string, accounts: EncryptedLinkedAccounts) {
    await this.sql.query(
      `INSERT INTO alpha_linked_accounts
         (user_id, x_username_ciphertext, ethereum_address_ciphertext,
          solana_address_ciphertext, bitcoin_address_ciphertext, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, now(), now())
       ON CONFLICT (user_id) DO UPDATE SET
         x_username_ciphertext = EXCLUDED.x_username_ciphertext,
         ethereum_address_ciphertext = EXCLUDED.ethereum_address_ciphertext,
         solana_address_ciphertext = EXCLUDED.solana_address_ciphertext,
         bitcoin_address_ciphertext = EXCLUDED.bitcoin_address_ciphertext,
         updated_at = now()`,
      [
        userId,
        accounts.xUsernameCiphertext,
        accounts.ethereumAddressCiphertext,
        accounts.solanaAddressCiphertext,
        accounts.bitcoinAddressCiphertext,
      ],
    );
  }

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
