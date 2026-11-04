import { and, asc, eq } from "drizzle-orm";
import { alphaAuctionAnnouncementsTable as announcements, db, type AlphaAuction } from "@workspace/db";
import { buildAuctionWinnerPages, type AuctionBidDisplay } from "./auction-view";
import { resolveSavedAuctionImage, sendWithOptionalAuctionImage } from "./auction-image";

export type AnnouncementRow = typeof announcements.$inferSelect;
type Payload = ReturnType<typeof buildAuctionWinnerPages>[number];
export interface AnnouncementOutbox {
  pending(guildId: string): Promise<AnnouncementRow[]>;
  claim(row: AnnouncementRow): Promise<boolean>;
  delivered(row: AnnouncementRow, messageId: string, last: boolean): Promise<void>;
  uncertain(row: AnnouncementRow): Promise<void>;
  closeEmpty(row: AnnouncementRow): Promise<void>;
}

export class PostgresAuctionOutbox implements AnnouncementOutbox {
  constructor(private readonly database: Pick<typeof db, "select" | "update"> = db) {}
  pending(guildId: string) {
    return this.database.select().from(announcements).where(and(
      eq(announcements.guildId, guildId), eq(announcements.status, "pending"),
    )).orderBy(asc(announcements.createdAt)).limit(10);
  }
  private matches(row: AnnouncementRow, status: string) {
    return and(eq(announcements.auctionId, row.auctionId),
      eq(announcements.guildId, row.guildId), eq(announcements.nextPage, row.nextPage),
      eq(announcements.status, status));
  }
  async claim(row: AnnouncementRow) {
    const rows = await this.database.update(announcements)
      .set({ status: "sending", attemptedAt: new Date() })
      .where(this.matches(row, "pending")).returning({ id: announcements.auctionId });
    return rows.length === 1;
  }
  async delivered(row: AnnouncementRow, messageId: string, last: boolean) {
    const rows = await this.database.update(announcements)
      .set({ status: last ? "sent" : "pending", nextPage: row.nextPage + 1,
        messageIds: [...row.messageIds, messageId] })
      .where(this.matches(row, "sending")).returning({ id: announcements.auctionId });
    if (rows.length !== 1) throw new Error("Winner announcement delivery could not be recorded.");
  }
  async uncertain(row: AnnouncementRow) {
    await this.database.update(announcements).set({ status: "uncertain" })
      .where(this.matches(row, "sending"));
  }
  async closeEmpty(row: AnnouncementRow) {
    await this.database.update(announcements).set({ status: "no-winners" })
      .where(this.matches(row, "pending"));
  }
}

/** No transaction is held over a Discord request. Ambiguous sends are never retried blindly. */
export async function dispatchAuctionAnnouncements(guildId: string, deps: {
  outbox: AnnouncementOutbox;
  auction(id: number): Promise<AlphaAuction | undefined>;
  bids(id: number): Promise<AuctionBidDisplay[]>;
  destination(row: AnnouncementRow): Promise<{ send(payload: Payload & {
    nonce: string; enforceNonce: boolean;
  }): Promise<{ id: string }> }>;
  image?(savedUrl: string | null): Promise<string | undefined>;
  report(auctionId: number, uncertain: boolean): void;
}) {
  let retryNeeded = false;
  for (const row of await deps.outbox.pending(guildId)) {
    let claimed = false;
    try {
      const auction = await deps.auction(row.auctionId);
      if (!auction || auction.guildId !== guildId || auction.status !== "completed") continue;
      const bids = await deps.bids(row.auctionId);
      if (!bids.some(bid => bid.status === "won")) {
        await deps.outbox.closeEmpty(row);
        continue;
      }
      const destination = await deps.destination(row);
      // An optional banner can never block a financially settled announcement.
      const imageUrl = await (deps.image ?? resolveSavedAuctionImage)(auction.imageUrl).catch(() => undefined);
      const pages = buildAuctionWinnerPages({
        ...auction, imageUrl: imageUrl === auction.imageUrl ? imageUrl ?? null : null,
      },
        bids);
      const payload = pages[row.nextPage];
      if (!payload) throw new Error("Invalid winner announcement page.");
      if (!await deps.outbox.claim(row)) continue;
      claimed = true;
      const sendPayload = { ...payload,
        nonce: `acw-${row.auctionId}-${row.nextPage}`, enforceNonce: true };
      const message = await sendWithOptionalAuctionImage(sendPayload, value => destination.send(value));
      await deps.outbox.delivered(row, message.id, row.nextPage === pages.length - 1);
    } catch {
      if (claimed) await deps.outbox.uncertain(row).catch(() => undefined);
      else retryNeeded = true;
      deps.report(row.auctionId, claimed);
    }
  }
  return retryNeeded;
}
