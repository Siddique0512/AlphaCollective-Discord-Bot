export const economyTables = [
  "alpha_balances",
  "alpha_balance_transactions",
  "alpha_auctions",
  "alpha_auction_bids",
  "alpha_auction_bid_events",
  "alpha_treasuries",
  "alpha_treasury_transactions",
  "alpha_raids",
  "alpha_raid_submissions",
  "alpha_raid_rewards",
  "alpha_raid_submission_events",
] as const;

export const criticalFeatureTables = [
  "alpha_auction_announcements",
  "alpha_collab_submissions",
  "alpha_collab_status_history",
  "alpha_collect_wallet_requests",
  "alpha_collect_wallet_submissions",
  "alpha_linked_accounts",
  "alpha_marketplace_settings",
  "alpha_marketplace_items",
  "alpha_marketplace_checkouts",
  "alpha_marketplace_purchases",
] as const;

interface InspectionPool {
  connect(): Promise<{
    query(sql: string, params?: string[]): Promise<{ rows: Record<string, unknown>[] }>;
    release(): void;
  }>;
}

// No schema creation, initialization, settlements, or balance changes are allowed
// here. A new/empty database must fail before the production gateway logs in.
export async function inspectProductionDatabase(database: InspectionPool, guildId: string) {
  const connection = await database.connect();
  try {
    await connection.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const counts: Record<string, number> = {};
    for (const table of economyTables) {
      // Identifiers come exclusively from the static allowlist above.
      const result = await connection.query(`SELECT count(*)::text AS count FROM public.${table}`);
      counts[table] = Number(result.rows[0]?.count);
      if (!Number.isSafeInteger(counts[table]) || counts[table]! < 0) {
        throw new Error("Could not inspect an economy table.");
      }
    }
    for (const table of criticalFeatureTables) {
      // Auction settlement writes its announcement outbox in the same transaction
      // as the financial settlement, so absence must stop startup before bids are processed.
      await connection.query(`SELECT 1 FROM public.${table} LIMIT 0`);
    }
    const result = await connection.query(
      "SELECT count(*)::text AS count FROM public.alpha_balances WHERE guild_id = $1",
      [guildId],
    );
    const serverAccounts = Number(result.rows[0]?.count);
    if (!Number.isSafeInteger(serverAccounts) || serverAccounts < 1) {
      throw new Error("Production database has no accounts for this server. Preserve and verify the existing economy before starting.");
    }
    await connection.query("COMMIT");
    return { counts, serverAccounts };
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}
