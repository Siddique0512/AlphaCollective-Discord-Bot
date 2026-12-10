import { randomUUID } from "node:crypto";
import {
  asc,
  and,
  desc,
  eq,
  gte,
  inArray,
  ilike,
  isNotNull,
  lte,
  ne,
  or,
  sum,
  sql,
} from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  alphaBalancesTable,
  alphaBalanceTransactionsTable,
  alphaMarketplaceCheckoutsTable,
  alphaMarketplaceItemsTable,
  alphaMarketplaceItemRemovalsTable,
  alphaMarketplacePurchasesTable,
  alphaMarketplaceSettingsTable,
  db,
  type AlphaMarketplaceItem,
  type AlphaMarketplacePurchase,
} from "@workspace/db";
import type * as dbSchema from "@workspace/db/schema";
import {
  decryptAuctionWallet,
  encryptAuctionWallet,
  type AuctionWallet,
  type WalletNetwork,
} from "./auction-wallet";

const maxAlphaBalance = 2_147_483_647;
const checkoutLifetimeMs = 15 * 60 * 1000;
export const marketplaceSoldOutRetentionMs = 24 * 60 * 60 * 1000;

export class MarketplaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketplaceError";
  }
}

export type MarketplaceDatabase = NodePgDatabase<typeof dbSchema>;

export type CreateMarketplaceItemInput = {
  guildId: string;
  createdBy: string;
  channelId: string;
  name: string;
  description: string | null;
  price: number;
  quantity: number | null;
  awardRoleId: string | null;
  chain: "ETH" | "SOL" | "BTC" | null;
  roleGateId: string | null;
  maxPerMember: number;
};

export function validateMarketplaceItemInput(
  input: CreateMarketplaceItemInput,
) {
  if (!input.name.trim() || input.name.trim().length > 100) {
    throw new MarketplaceError("Item name must contain 1–100 characters.");
  }
  if (
    !Number.isInteger(input.price) ||
    input.price < 1 ||
    input.price > maxAlphaBalance
  ) {
    throw new MarketplaceError(
      `Price must be a whole Alpha$ amount from 1 to ${maxAlphaBalance.toLocaleString()}.`,
    );
  }
  if (
    input.quantity !== null &&
    (!Number.isInteger(input.quantity) || input.quantity < 1)
  ) {
    throw new MarketplaceError("Quantity must be a positive whole number.");
  }
  if (
    !Number.isInteger(input.maxPerMember) ||
    input.maxPerMember < 1 ||
    input.maxPerMember > 1_000
  ) {
    throw new MarketplaceError(
      "Multiple-buy limit must be a whole number from 1 to 1,000.",
    );
  }
  if (input.description && input.description.length > 1_000) {
    throw new MarketplaceError("Description cannot exceed 1,000 characters.");
  }
}

export async function getMarketplaceSettings(
  guildId: string,
  database: MarketplaceDatabase = db,
) {
  const [settings] = await database
    .select()
    .from(alphaMarketplaceSettingsTable)
    .where(eq(alphaMarketplaceSettingsTable.guildId, guildId))
    .limit(1);
  return settings;
}

export async function saveMarketplaceSettings(
  guildId: string,
  channelId: string,
  headerMessageId: string,
  database: MarketplaceDatabase = db,
) {
  const [settings] = await database
    .insert(alphaMarketplaceSettingsTable)
    .values({ guildId, channelId, headerMessageId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: alphaMarketplaceSettingsTable.guildId,
      set: { channelId, headerMessageId, updatedAt: new Date() },
    })
    .returning();
  if (!settings) throw new MarketplaceError("Marketplace settings were not saved.");
  return settings;
}

export async function createMarketplaceItem(
  input: CreateMarketplaceItemInput,
  database: MarketplaceDatabase = db,
) {
  validateMarketplaceItemInput(input);
  const [item] = await database
    .insert(alphaMarketplaceItemsTable)
    .values({
      ...input,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      status: "draft",
    })
    .returning();
  if (!item) throw new MarketplaceError("Marketplace item could not be created.");
  return item;
}

export async function activateMarketplaceItem(
  guildId: string,
  itemId: number,
  messageId: string | null,
  database: MarketplaceDatabase = db,
) {
  const [item] = await database
    .update(alphaMarketplaceItemsTable)
    .set({ messageId, status: "active", updatedAt: new Date() })
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.id, itemId),
        eq(alphaMarketplaceItemsTable.status, "draft"),
      ),
    )
    .returning();
  if (!item) throw new MarketplaceError("Marketplace item could not be activated.");
  return item;
}

export async function disableMarketplaceItem(
  guildId: string,
  itemId: number,
  database: MarketplaceDatabase = db,
) {
  await database
    .update(alphaMarketplaceItemsTable)
    .set({ status: "disabled", updatedAt: new Date() })
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.id, itemId),
        inArray(alphaMarketplaceItemsTable.status, ["draft", "active"]),
      ),
    );
}

export async function archiveMarketplaceItem(
  guildId: string,
  itemId: number,
  actorId: string,
  database: MarketplaceDatabase = db,
  now = new Date(),
) {
  return database.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(alphaMarketplaceItemsTable)
      .where(
        and(
          eq(alphaMarketplaceItemsTable.guildId, guildId),
          eq(alphaMarketplaceItemsTable.id, itemId),
        ),
      )
      .for("update")
      .limit(1);
    if (!item) throw new MarketplaceError("Marketplace item was not found.");
    if (item.status === "disabled") return { item, archived: false };

    const [archived] = await tx
      .update(alphaMarketplaceItemsTable)
      .set({
        status: "disabled",
        updatedAt: now,
      })
      .where(
        and(
          eq(alphaMarketplaceItemsTable.guildId, guildId),
          eq(alphaMarketplaceItemsTable.id, itemId),
        ),
      )
      .returning();
    if (!archived) throw new MarketplaceError("Marketplace item could not be archived.");
    await tx.insert(alphaMarketplaceItemRemovalsTable).values({
      itemId: archived.id,
      guildId: archived.guildId,
      itemName: archived.name,
      itemPrice: archived.price,
      removedBy: actorId,
      removedAt: now,
    });
    return { item: archived, archived: true };
  });
}

export async function getMarketplaceItem(
  guildId: string,
  itemId: number,
  database: MarketplaceDatabase = db,
) {
  const [item] = await database
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.id, itemId),
      ),
    )
    .limit(1);
  return item;
}

export async function searchMarketplaceItems(
  guildId: string,
  query: string,
  options: {
    includeArchived?: boolean;
    limit?: number;
    database?: MarketplaceDatabase;
  } = {},
) {
  const database = options.database ?? db;
  const normalized = query.trim();
  const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 25)));
  const filters = [eq(alphaMarketplaceItemsTable.guildId, guildId)];
  if (normalized) {
    if (/^\d+$/.test(normalized)) {
      const itemId = Number(normalized);
      filters.push(
        Number.isSafeInteger(itemId) && itemId > 0
          ? eq(alphaMarketplaceItemsTable.id, itemId)
          : ilike(alphaMarketplaceItemsTable.name, `%${normalized}%`),
      );
    } else {
      filters.push(ilike(alphaMarketplaceItemsTable.name, `%${normalized}%`));
    }
  }
  if (!options.includeArchived) {
    filters.push(inArray(alphaMarketplaceItemsTable.status, ["active", "sold_out"]));
  }
  return database
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(and(...filters))
    .orderBy(desc(alphaMarketplaceItemsTable.updatedAt), desc(alphaMarketplaceItemsTable.id))
    .limit(limit);
}

export type MarketplaceHistoryEntry = {
  eventType: "added" | "purchase" | "removed";
  itemId: number;
  itemName: string;
  occurredAt: Date;
  actorId: string;
  quantity: number | null;
  alphaPaid: number | null;
};

export async function getMarketplaceHistory(
  guildId: string,
  options: {
    itemId?: number;
    page?: number;
    pageSize?: number;
    database?: MarketplaceDatabase;
  } = {},
) {
  const database = options.database ?? db;
  const pageSize = Math.max(1, Math.min(20, Math.floor(options.pageSize ?? 8)));
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const offset = (page - 1) * pageSize;
  const itemFilter = options.itemId === undefined
    ? sql``
    : sql`AND item_id = ${options.itemId}`;
  const events = sql`
    SELECT
      'added'::text AS event_type,
      item.id AS item_id,
      item.name AS item_name,
      item.created_at AS occurred_at,
      item.created_by AS actor_id,
      NULL::integer AS quantity,
      NULL::integer AS alpha_paid
    FROM alpha_marketplace_items item
    WHERE item.guild_id = ${guildId}
      AND item.status <> 'draft'
    UNION ALL
    SELECT
      'purchase'::text AS event_type,
      purchase.item_id AS item_id,
      item.name AS item_name,
      purchase.created_at AS occurred_at,
      purchase.user_id AS actor_id,
      purchase.quantity AS quantity,
      purchase.total_price AS alpha_paid
    FROM alpha_marketplace_purchases purchase
    JOIN alpha_marketplace_items item
      ON item.id = purchase.item_id AND item.guild_id = purchase.guild_id
    WHERE purchase.guild_id = ${guildId}
    UNION ALL
    SELECT
      'removed'::text AS event_type,
      removal.item_id AS item_id,
      removal.item_name AS item_name,
      removal.removed_at AS occurred_at,
      removal.removed_by AS actor_id,
      NULL::integer AS quantity,
      NULL::integer AS alpha_paid
    FROM alpha_marketplace_item_removals removal
    WHERE removal.guild_id = ${guildId}
  `;
  const countResult = await database.execute(sql`
    WITH events AS (${events})
    SELECT count(*)::int AS total
    FROM events
    WHERE TRUE ${itemFilter}
  `);
  const total = Number(countResult.rows[0]?.total ?? 0);
  const rowsResult = await database.execute(sql`
    WITH events AS (${events})
    SELECT event_type, item_id, item_name, occurred_at, actor_id, quantity, alpha_paid
    FROM events
    WHERE TRUE ${itemFilter}
    ORDER BY occurred_at DESC, item_id DESC, event_type ASC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `);
  const entries = rowsResult.rows.map((row) => {
    const value = row as Record<string, unknown>;
    return {
      eventType: String(value.event_type) as MarketplaceHistoryEntry["eventType"],
      itemId: Number(value.item_id),
      itemName: String(value.item_name),
      occurredAt: new Date(value.occurred_at as string | number | Date),
      actorId: String(value.actor_id),
      quantity: value.quantity === null ? null : Number(value.quantity),
      alphaPaid: value.alpha_paid === null ? null : Number(value.alpha_paid),
    };
  });
  return {
    entries,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function listMarketplaceItemsForRefresh(
  guildId: string,
  database: MarketplaceDatabase = db,
) {
  return database
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        inArray(alphaMarketplaceItemsTable.status, ["active", "sold_out"]),
      ),
    )
    .orderBy(alphaMarketplaceItemsTable.id);
}

export async function expireSoldOutMarketplaceItems(
  now = new Date(),
  database: MarketplaceDatabase = db,
  guildId?: string,
) {
  if (!Number.isFinite(now.getTime())) {
    throw new MarketplaceError("Marketplace expiry time is invalid.");
  }
  const filters = [
    eq(alphaMarketplaceItemsTable.status, "sold_out"),
    lte(
      alphaMarketplaceItemsTable.updatedAt,
      new Date(now.getTime() - marketplaceSoldOutRetentionMs),
    ),
  ];
  if (guildId) filters.push(eq(alphaMarketplaceItemsTable.guildId, guildId));
  return database
    .update(alphaMarketplaceItemsTable)
    .set({ status: "disabled", updatedAt: now })
    .where(and(...filters))
    .returning();
}

export async function listMarketplaceListingsPendingRemoval(
  guildId: string,
  database: MarketplaceDatabase = db,
) {
  return database
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.status, "disabled"),
        isNotNull(alphaMarketplaceItemsTable.messageId),
      ),
    )
    .orderBy(asc(alphaMarketplaceItemsTable.id));
}

export async function clearMarketplaceListingMessage(
  guildId: string,
  itemId: number,
  messageId: string,
  database: MarketplaceDatabase = db,
) {
  const [item] = await database
    .update(alphaMarketplaceItemsTable)
    .set({ messageId: null })
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.id, itemId),
        eq(alphaMarketplaceItemsTable.messageId, messageId),
      ),
    )
    .returning({ id: alphaMarketplaceItemsTable.id });
  return Boolean(item);
}

export async function getMarketplaceCheckoutItem(
  guildId: string,
  checkoutId: string,
  userId: string,
  database: MarketplaceDatabase = db,
) {
  const [checkout] = await database
    .select({
      itemId: alphaMarketplaceCheckoutsTable.itemId,
      status: alphaMarketplaceCheckoutsTable.status,
    })
    .from(alphaMarketplaceCheckoutsTable)
    .where(
      and(
        eq(alphaMarketplaceCheckoutsTable.id, checkoutId),
        eq(alphaMarketplaceCheckoutsTable.guildId, guildId),
        eq(alphaMarketplaceCheckoutsTable.userId, userId),
      ),
    )
    .limit(1);
  if (!checkout) throw new MarketplaceError("This checkout is unavailable.");
  const item = await getMarketplaceItem(guildId, checkout.itemId, database);
  if (!item) throw new MarketplaceError("Marketplace item was not found.");
  return { item, status: checkout.status };
}

export async function getActiveMarketplaceItems(
  guildId: string,
  database: MarketplaceDatabase = db,
) {
  return database
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.status, "active"),
      ),
    )
    .orderBy(alphaMarketplaceItemsTable.id);
}

export async function createMarketplaceCheckout(input: {
  guildId: string;
  itemId: number;
  userId: string;
  quantity: number;
  wallet?: AuctionWallet;
  database?: MarketplaceDatabase;
  now?: Date;
}) {
  const database = input.database ?? db;
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw new MarketplaceError("Purchase quantity must be a positive whole number.");
  }
  const id = randomUUID();
  const walletCiphertext = input.wallet
    ? encryptAuctionWallet(
        input.wallet,
        marketplaceWalletContext(input.guildId, id, input.userId),
      )
    : null;
  const now = input.now ?? new Date();
  await expireMarketplaceCheckouts(now, database, input.guildId);
  const expiresAt = new Date(now.getTime() + checkoutLifetimeMs);
  const [checkout] = await database
    .insert(alphaMarketplaceCheckoutsTable)
    .values({
      id,
      guildId: input.guildId,
      itemId: input.itemId,
      userId: input.userId,
      quantity: input.quantity,
      walletNetwork: input.wallet?.network ?? null,
      walletCiphertext,
      status: "pending",
      createdAt: now,
      expiresAt,
    })
    .returning({ id: alphaMarketplaceCheckoutsTable.id, expiresAt: alphaMarketplaceCheckoutsTable.expiresAt });
  if (!checkout) throw new MarketplaceError("Secure checkout could not be created.");
  return checkout;
}

export async function expireMarketplaceCheckouts(
  now = new Date(),
  database: MarketplaceDatabase = db,
  guildId?: string,
) {
  const where = guildId
    ? and(
        eq(alphaMarketplaceCheckoutsTable.guildId, guildId),
        eq(alphaMarketplaceCheckoutsTable.status, "pending"),
        lte(alphaMarketplaceCheckoutsTable.expiresAt, now),
      )
    : and(
        eq(alphaMarketplaceCheckoutsTable.status, "pending"),
        lte(alphaMarketplaceCheckoutsTable.expiresAt, now),
      );
  const expired = await database
    .update(alphaMarketplaceCheckoutsTable)
    .set({ status: "expired", walletCiphertext: null })
    .where(where)
    .returning({ id: alphaMarketplaceCheckoutsTable.id });
  return expired.length;
}

export async function getNextMarketplaceCheckoutDeadline(
  database: MarketplaceDatabase = db,
  guildId?: string,
) {
  const where = guildId
    ? and(
        eq(alphaMarketplaceCheckoutsTable.guildId, guildId),
        eq(alphaMarketplaceCheckoutsTable.status, "pending"),
      )
    : eq(alphaMarketplaceCheckoutsTable.status, "pending");
  const [checkout] = await database
    .select({ expiresAt: alphaMarketplaceCheckoutsTable.expiresAt })
    .from(alphaMarketplaceCheckoutsTable)
    .where(where)
    .orderBy(asc(alphaMarketplaceCheckoutsTable.expiresAt))
    .limit(1);
  return checkout?.expiresAt;
}

export async function confirmMarketplaceCheckout(input: {
  guildId: string;
  checkoutId: string;
  userId: string;
  now?: Date;
  database?: MarketplaceDatabase;
}) {
  const database = input.database ?? db;
  const now = input.now ?? new Date();
  return database.transaction(async (tx) => {
    const [checkout] = await tx
      .select()
      .from(alphaMarketplaceCheckoutsTable)
      .where(
        and(
          eq(alphaMarketplaceCheckoutsTable.id, input.checkoutId),
          eq(alphaMarketplaceCheckoutsTable.guildId, input.guildId),
          eq(alphaMarketplaceCheckoutsTable.userId, input.userId),
        ),
      )
      .for("update")
      .limit(1);
    if (!checkout) throw new MarketplaceError("This checkout is unavailable.");

    if (checkout.status === "completed") {
      const [purchase] = await tx
        .select()
        .from(alphaMarketplacePurchasesTable)
        .where(eq(alphaMarketplacePurchasesTable.checkoutId, checkout.id))
        .limit(1);
      if (!purchase) {
        throw new MarketplaceError("Completed checkout has no purchase record; contact staff.");
      }
      const item = await getItemInTransaction(tx, input.guildId, checkout.itemId);
      return { item, purchase, alreadyCompleted: true };
    }
    if (checkout.status !== "pending") {
      throw new MarketplaceError("This checkout is no longer pending.");
    }
    if (
      (checkout.walletNetwork === null) !==
      (checkout.walletCiphertext === null)
    ) {
      throw new MarketplaceError("Checkout wallet data is incomplete.");
    }
    if (checkout.expiresAt.getTime() <= now.getTime()) {
      await tx
        .update(alphaMarketplaceCheckoutsTable)
        .set({ status: "expired", walletCiphertext: null })
        .where(eq(alphaMarketplaceCheckoutsTable.id, checkout.id));
      return { expired: true as const };
    }

    const item = await getItemInTransaction(tx, input.guildId, checkout.itemId, true);
    if (item.status !== "active") {
      throw new MarketplaceError("This item is no longer available.");
    }
    const totalPrice = item.price * checkout.quantity;
    if (!Number.isSafeInteger(totalPrice) || totalPrice > maxAlphaBalance) {
      throw new MarketplaceError("Purchase total exceeds the supported Alpha$ limit.");
    }
    if (item.quantity !== null && item.quantity < checkout.quantity) {
      throw new MarketplaceError("There is not enough stock for that quantity.");
    }

    const [priorUnits] = await tx
      .select({ quantity: sum(alphaMarketplacePurchasesTable.quantity) })
      .from(alphaMarketplacePurchasesTable)
      .where(
        and(
          eq(alphaMarketplacePurchasesTable.guildId, input.guildId),
          eq(alphaMarketplacePurchasesTable.itemId, item.id),
          eq(alphaMarketplacePurchasesTable.userId, input.userId),
        ),
      );
    const alreadyBought = Number(priorUnits?.quantity ?? 0);
    if (alreadyBought + checkout.quantity > item.maxPerMember) {
      throw new MarketplaceError(
        `This purchase would exceed your limit of ${item.maxPerMember} unit(s) for this item.`,
      );
    }

    await tx
      .insert(alphaBalancesTable)
      .values({ guildId: input.guildId, userId: input.userId, balance: 0 })
      .onConflictDoNothing();
    const balanceKey = and(
      eq(alphaBalancesTable.guildId, input.guildId),
      eq(alphaBalancesTable.userId, input.userId),
    );
    const [balance] = await tx
      .select()
      .from(alphaBalancesTable)
      .where(balanceKey)
      .for("update")
      .limit(1);
    if (!balance) throw new MarketplaceError("Your Alpha$ balance could not be loaded.");
    if (balance.balance < totalPrice) {
      throw new MarketplaceError(
        `Insufficient available Alpha$. This purchase costs ${totalPrice.toLocaleString()} Alpha$.`,
      );
    }
    const balanceAfter = balance.balance - totalPrice;
    const [updatedBalance] = await tx
      .update(alphaBalancesTable)
      .set({ balance: balanceAfter })
      .where(and(balanceKey, gte(alphaBalancesTable.balance, totalPrice)))
      .returning({ balance: alphaBalancesTable.balance });
    if (!updatedBalance) {
      throw new MarketplaceError("Alpha$ balance changed; please try again.");
    }

    await tx.insert(alphaBalanceTransactionsTable).values({
      guildId: input.guildId,
      userId: input.userId,
      actorId: "system:marketplace",
      direction: "remove",
      amount: totalPrice,
      balanceBefore: balance.balance,
      balanceAfter,
      reason: `Marketplace item #${item.id} checkout ${checkout.id}`,
    });

    const remaining = item.quantity === null ? null : item.quantity - checkout.quantity;
    const [updatedItem] = await tx
      .update(alphaMarketplaceItemsTable)
      .set({
        quantity: remaining,
        status: remaining === 0 ? "sold_out" : "active",
        updatedAt: now,
      })
      .where(
        and(
          eq(alphaMarketplaceItemsTable.guildId, input.guildId),
          eq(alphaMarketplaceItemsTable.id, item.id),
          eq(alphaMarketplaceItemsTable.status, "active"),
        ),
      )
      .returning();
    if (!updatedItem) throw new MarketplaceError("Item stock could not be updated.");

    const [purchase] = await tx
      .insert(alphaMarketplacePurchasesTable)
      .values({
        guildId: input.guildId,
        itemId: item.id,
        checkoutId: checkout.id,
        userId: input.userId,
        quantity: checkout.quantity,
        unitPrice: item.price,
        totalPrice,
        walletNetwork: checkout.walletNetwork,
        walletCiphertext: checkout.walletCiphertext,
        awardRoleId: item.awardRoleId,
        roleStatus: item.awardRoleId ? "pending" : "not_required",
        createdAt: now,
      })
      .returning();
    if (!purchase) throw new MarketplaceError("Purchase record could not be saved.");

    await tx
      .update(alphaMarketplaceCheckoutsTable)
      .set({ status: "completed", walletCiphertext: null })
      .where(eq(alphaMarketplaceCheckoutsTable.id, checkout.id));
    return { item: updatedItem, purchase, alreadyCompleted: false };
  }).then((result) => {
    if ("expired" in result && result.expired) {
      throw new MarketplaceError("This checkout expired. Start a new purchase.");
    }
    return result;
  });
}

async function getItemInTransaction(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  guildId: string,
  itemId: number,
  lock = false,
) {
  let query = tx
    .select()
    .from(alphaMarketplaceItemsTable)
    .where(
      and(
        eq(alphaMarketplaceItemsTable.guildId, guildId),
        eq(alphaMarketplaceItemsTable.id, itemId),
      ),
    )
    .limit(1);
  if (lock) query = query.for("update") as typeof query;
  const [item] = await query;
  if (!item) throw new MarketplaceError("Marketplace item was not found.");
  return item;
}

export async function cancelMarketplaceCheckout(input: {
  guildId: string;
  checkoutId: string;
  userId: string;
  database?: MarketplaceDatabase;
}) {
  const database = input.database ?? db;
  const [checkout] = await database
    .update(alphaMarketplaceCheckoutsTable)
    .set({ status: "cancelled", walletCiphertext: null })
    .where(
      and(
        eq(alphaMarketplaceCheckoutsTable.id, input.checkoutId),
        eq(alphaMarketplaceCheckoutsTable.guildId, input.guildId),
        eq(alphaMarketplaceCheckoutsTable.userId, input.userId),
        eq(alphaMarketplaceCheckoutsTable.status, "pending"),
      ),
    )
    .returning({ id: alphaMarketplaceCheckoutsTable.id });
  return Boolean(checkout);
}

export async function listMarketplaceItemBuyers(
  guildId: string,
  itemId: number,
  limit = 10,
  database: MarketplaceDatabase = db,
) {
  return database
    .select({
      userId: alphaMarketplacePurchasesTable.userId,
      totalPrice: alphaMarketplacePurchasesTable.totalPrice,
      createdAt: alphaMarketplacePurchasesTable.createdAt,
    })
    .from(alphaMarketplacePurchasesTable)
    .where(
      and(
        eq(alphaMarketplacePurchasesTable.guildId, guildId),
        eq(alphaMarketplacePurchasesTable.itemId, itemId),
      ),
    )
    .orderBy(desc(alphaMarketplacePurchasesTable.createdAt), desc(alphaMarketplacePurchasesTable.id))
    .limit(Math.max(1, Math.min(10, Math.floor(limit))));
}

export async function listMarketplaceItemWallets(
  guildId: string,
  itemId: number,
  database: MarketplaceDatabase = db,
) {
  const purchases = await database
    .select({
      checkoutId: alphaMarketplacePurchasesTable.checkoutId,
      userId: alphaMarketplacePurchasesTable.userId,
      walletCiphertext: alphaMarketplacePurchasesTable.walletCiphertext,
      createdAt: alphaMarketplacePurchasesTable.createdAt,
    })
    .from(alphaMarketplacePurchasesTable)
    .where(
      and(
        eq(alphaMarketplacePurchasesTable.guildId, guildId),
        eq(alphaMarketplacePurchasesTable.itemId, itemId),
        isNotNull(alphaMarketplacePurchasesTable.walletCiphertext),
      ),
    )
    .orderBy(
      desc(alphaMarketplacePurchasesTable.createdAt),
      desc(alphaMarketplacePurchasesTable.id),
    );

  return purchases.map((purchase) => {
    if (!purchase.walletCiphertext) {
      throw new MarketplaceError("A wallet listing is missing stored wallet data.");
    }
    const wallet = decryptAuctionWallet(
      purchase.walletCiphertext,
      marketplaceWalletContext(guildId, purchase.checkoutId, purchase.userId),
    );
    if (!wallet.address.trim()) {
      throw new MarketplaceError("A successful purchase has no readable wallet address.");
    }
    return {
      userId: purchase.userId,
      address: wallet.address,
      createdAt: purchase.createdAt,
    };
  });
}

export async function listMarketplaceRoleRetries(
  guildId: string,
  options: {
    now?: Date;
    limit?: number;
    offset?: number;
    database?: MarketplaceDatabase;
  } = {},
) {
  const database = options.database ?? db;
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 25)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const pendingBefore = new Date(now.getTime() - 5 * 60 * 1000);
  return database
    .select()
    .from(alphaMarketplacePurchasesTable)
    .where(and(
      eq(alphaMarketplacePurchasesTable.guildId, guildId),
      isNotNull(alphaMarketplacePurchasesTable.awardRoleId),
      or(
        eq(alphaMarketplacePurchasesTable.roleStatus, "failed"),
        and(
          eq(alphaMarketplacePurchasesTable.roleStatus, "pending"),
          lte(alphaMarketplacePurchasesTable.createdAt, pendingBefore),
        ),
      ),
    ))
    .orderBy(
      asc(alphaMarketplacePurchasesTable.createdAt),
      asc(alphaMarketplacePurchasesTable.id),
    )
    .limit(limit)
    .offset(offset);
}

export async function getMarketplacePurchase(
  guildId: string,
  purchaseId: number,
  database: MarketplaceDatabase = db,
) {
  const [purchase] = await database
    .select()
    .from(alphaMarketplacePurchasesTable)
    .where(
      and(
        eq(alphaMarketplacePurchasesTable.guildId, guildId),
        eq(alphaMarketplacePurchasesTable.id, purchaseId),
      ),
    )
    .limit(1);
  return purchase;
}

export async function getMarketplacePurchaseWallet(
  guildId: string,
  purchaseId: number,
  database: MarketplaceDatabase = db,
) {
  const purchase = await getMarketplacePurchase(guildId, purchaseId, database);
  if (!purchase) throw new MarketplaceError("Marketplace purchase was not found.");
  if (!purchase.walletCiphertext || !purchase.walletNetwork) {
    throw new MarketplaceError("No wallet was submitted for this purchase.");
  }
  const context = marketplaceWalletContext(
    purchase.guildId,
    purchase.checkoutId,
    purchase.userId,
  );
  return decryptAuctionWallet(purchase.walletCiphertext, context);
}

export async function setMarketplaceRoleStatus(
  guildId: string,
  purchaseId: number,
  status: "assigned" | "failed",
  database: MarketplaceDatabase = db,
) {
  await database
    .update(alphaMarketplacePurchasesTable)
    .set({ roleStatus: status })
    .where(
      and(
        eq(alphaMarketplacePurchasesTable.guildId, guildId),
        eq(alphaMarketplacePurchasesTable.id, purchaseId),
        ne(alphaMarketplacePurchasesTable.roleStatus, status),
      ),
    );
}

export function marketplaceWalletContext(
  guildId: string,
  checkoutId: string,
  userId: string,
) {
  return JSON.stringify(["marketplace", guildId, checkoutId, userId]);
}

export function hasMarketplaceRoleGate(
  memberRoleIds: Iterable<string>,
  requiredRoleId: string | null,
) {
  return requiredRoleId === null || new Set(memberRoleIds).has(requiredRoleId);
}

export function toWalletNetwork(chain: string | null): WalletNetwork | null {
  if (chain === "ETH") return "evm";
  if (chain === "SOL") return "solana";
  if (chain === "BTC") return "btc";
  return null;
}

export function marketplaceCheckoutCost(
  item: Pick<AlphaMarketplaceItem, "price">,
  quantity: number,
) {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new MarketplaceError("Purchase quantity must be a positive whole number.");
  }
  const total = item.price * quantity;
  if (!Number.isSafeInteger(total) || total > maxAlphaBalance) {
    throw new MarketplaceError("Purchase total exceeds the supported Alpha$ limit.");
  }
  return total;
}

export type MarketplacePurchaseRecord = AlphaMarketplacePurchase;
