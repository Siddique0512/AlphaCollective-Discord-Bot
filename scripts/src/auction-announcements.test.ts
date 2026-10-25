import assert from "node:assert/strict";
import { test } from "node:test";
import type { AlphaAuction } from "@workspace/db";
import { dispatchAuctionAnnouncements, type AnnouncementOutbox, type AnnouncementRow } from "./auction-announcements";
import { buildAuctionMessage, buildAuctionWinnerPages } from "./auction-view";

const auction: AlphaAuction = {
  id: 17, guildId: "guild", creatorId: "staff", title: "Official Project WL", projectX: "@project",
  description: "Description", spots: 100, spotType: "WL", endsAt: new Date(), minBid: 10,
  minIncrement: 5, burnPercentage: 40, treasuryPercentage: 60, imageUrl: "https://pbs.twimg.com/banner.jpg",
  rules: null, channelId: "origin", messageId: "original", status: "completed",
  createdAt: new Date(), settledAt: new Date(),
};
const winners = Array.from({ length: 100 }, (_, i) => ({
  userId: String(100000000000000000n + BigInt(i)), amount: 1000 - i, status: "won",
}));
class MemoryOutbox implements AnnouncementOutbox {
  row: AnnouncementRow = { auctionId: 17, guildId: "guild", channelId: "1563771405957337198",
    status: "pending", nextPage: 0, messageIds: [], attemptedAt: null, createdAt: new Date() };
  failRecord = false;
  async pending() { return this.row.status === "pending" ? [{ ...this.row }] : []; }
  async claim(row: AnnouncementRow) {
    if (this.row.status !== "pending" || this.row.nextPage !== row.nextPage) return false;
    this.row.status = "sending"; return true;
  }
  async delivered(row: AnnouncementRow, id: string, last: boolean) {
    if (this.failRecord) throw new Error("Simulated database failure");
    this.row = { ...row, status: last ? "sent" : "pending", nextPage: row.nextPage + 1,
      messageIds: [...row.messageIds, id] };
  }
  async uncertain() { this.row.status = "uncertain"; }
  async closeEmpty() { this.row.status = "no-winners"; }
}
function fixture() {
  const outbox = new MemoryOutbox();
  const messages: unknown[] = [];
  const reports: boolean[] = [];
  const deps = {
    outbox,
    async auction() { return auction; },
    async bids() { return winners; },
    async image(savedUrl: string | null) { return savedUrl ?? undefined; },
    async destination(row: AnnouncementRow) {
      assert.equal(row.channelId, "1563771405957337198");
      return { async send(payload: unknown) { messages.push(payload); return { id: `msg-${messages.length}` }; } };
    },
    report(_id: number, uncertain: boolean) { reports.push(uncertain); },
  };
  return { outbox, messages, reports, deps };
}

test("auction top bids use real mention syntax, not names, with no progress blocks", () => {
  const payload = buildAuctionMessage({ ...auction, status: "active" },
    winners.map(bid => ({ ...bid, status: "active", username: "Plain name" })));
  const json = JSON.stringify(payload);
  assert.ok(json.includes("<@100000000000000000>"));
  assert.ok(!json.includes("Plain name") && !json.includes("🟨") && !json.includes("⬛"));
  assert.equal(payload.embeds[0]!.data.fields!.find(field => field.name.startsWith("Top"))!.value.split("\n").length, 10);
  assert.deepEqual(payload.allowedMentions.parse, []);
});

test("100 winners fit four bounded pages with banner, bid, auction name and winner-only pings", () => {
  const pages = buildAuctionWinnerPages(auction, winners);
  assert.equal(pages.length, 4);
  for (const page of pages) {
    const embed = page.embeds[0]!.toJSON();
    assert.equal(embed.image?.url, auction.imageUrl);
    assert.ok(embed.description!.includes(auction.title));
    assert.ok(embed.description!.includes("Alpha$") && embed.description!.includes("<@"));
    assert.ok(embed.description!.length <= 4096);
    assert.equal(page.allowedMentions.users.length, 25);
    assert.deepEqual(page.allowedMentions.parse, []);
    assert.ok(!JSON.stringify(page).includes("wallet_ciphertext"));
    assert.deepEqual(page.components[0]?.components.map(button => {
      const data = button.toJSON(); return "label" in data ? data.label : undefined;
    }),
      ["Submit Wallet", "Winner Wallet"]);
    assert.ok(!JSON.stringify(page).includes("Top Bids"));
    assert.ok(JSON.stringify(page).includes("Winners Details"));
    assert.ok(!JSON.stringify(page).includes("Provide Wallet"));
    assert.ok(!embed.fields?.some(field => field.name === "Required Receiving Wallet"));
  }
});

test("no-winner results remain informative and do not ping anybody", () => {
  const pages = buildAuctionWinnerPages({ ...auction, imageUrl: null }, []);
  assert.equal(pages.length, 1);
  assert.match(pages[0]!.embeds[0]!.data.description!, /no winning bids/);
  assert.deepEqual(pages[0]!.allowedMentions.users, []);
  assert.equal(pages[0]!.embeds[0]!.data.image, undefined);
});

test("simultaneous dispatches claim a winner announcement only once", async () => {
  const f = fixture();
  await Promise.all([dispatchAuctionAnnouncements("guild", f.deps), dispatchAuctionAnnouncements("guild", f.deps)]);
  assert.equal(f.messages.length, 1);
  assert.equal(f.outbox.row.nextPage, 1);
});

test("persisted page position resumes after worker restart, without replaying previous winners", async () => {
  const f = fixture();
  for (let i = 0; i < 4; i++) await dispatchAuctionAnnouncements("guild", { ...f.deps });
  assert.equal(f.messages.length, 4);
  assert.equal(f.outbox.row.status, "sent");
  assert.equal(f.outbox.row.messageIds.length, 4);
  await dispatchAuctionAnnouncements("guild", f.deps);
  assert.equal(f.messages.length, 4);
});

test("missing destination permission leaves queue pending without sending", async () => {
  const f = fixture();
  await dispatchAuctionAnnouncements("guild", { ...f.deps,
    async destination() { throw new Error("Missing permissions"); } });
  assert.equal(f.outbox.row.status, "pending");
  assert.equal(f.messages.length, 0);
  assert.deepEqual(f.reports, [false]);
});

test("ambiguous Discord sends and post-send database failures require review rather than duplicate pings", async () => {
  for (const mode of ["send", "record"]) {
    const f = fixture();
    f.outbox.failRecord = mode === "record";
    const deps = mode === "record" ? f.deps : { ...f.deps,
      async destination() { return { async send(): Promise<{ id: string }> { throw new Error("Timeout"); } }; } };
    await dispatchAuctionAnnouncements("guild", deps);
    assert.equal(f.outbox.row.status, "uncertain");
    assert.deepEqual(f.reports, [true]);
    const count = f.messages.length;
    await dispatchAuctionAnnouncements("guild", deps);
    assert.equal(f.messages.length, count);
  }
});

test("another server or a non-completed auction cannot produce an announcement", async () => {
  for (const patch of [{ guildId: "other" }, { status: "active" }, { status: "cancelled" }]) {
    const f = fixture();
    await dispatchAuctionAnnouncements("guild", { ...f.deps, async auction() { return { ...auction, ...patch }; } });
    assert.equal(f.messages.length, 0);
  }
});

test("empty completed auctions are silently closed and never ping or send a winner", async () => {
  const f = fixture();
  await dispatchAuctionAnnouncements("guild", { ...f.deps, async bids() { return []; } });
  assert.equal(f.messages.length, 0);
  assert.equal(f.outbox.row.status, "no-winners");
  await dispatchAuctionAnnouncements("guild", f.deps);
  assert.equal(f.messages.length, 0);
});

test("winner details include winners only, excluding non-winning and cancelled bids", () => {
  const pages = buildAuctionWinnerPages(auction, [winners[0]!,
    { userId: "runner-up", amount: 900, status: "lost" },
    { userId: "withdrawn", amount: 9999, status: "cancelled" }]);
  const payload = JSON.stringify(pages[0]);
  assert.ok(payload.includes("<@100000000000000000>"));
  assert.ok(!payload.includes("<@runner-up>"));
  assert.ok(!payload.includes("<@withdrawn>"));
  assert.ok(!payload.includes("Top Bids"));
});

test("missing, failed or replaced images never prevent winner delivery or overwrite auction data", async () => {
  for (const mode of ["missing", "failure", "replacement"]) {
    const f = fixture();
    await dispatchAuctionAnnouncements("guild", { ...f.deps,
      async image() {
        if (mode === "failure") throw new Error("Image unavailable");
        return mode === "replacement" ? "https://images.example.org/unrelated.png" : undefined;
      },
    });
    assert.equal(f.messages.length, 1);
    assert.equal((f.messages[0] as { embeds: Array<{ data: { image?: unknown } }> }).embeds[0]?.data.image, undefined);
    assert.equal(f.outbox.row.nextPage, 1);
    assert.equal(auction.imageUrl, "https://pbs.twimg.com/banner.jpg");
    assert.deepEqual(f.reports, []);
  }
});

test("Discord's definitive image rejection falls back once and records only the successful message", async () => {
  const f = fixture();
  let attempts = 0;
  await dispatchAuctionAnnouncements("guild", { ...f.deps,
    async destination() {
      return { async send(payload) {
        attempts++;
        if (attempts === 1) throw { status: 400, code: 50035,
          rawError: { errors: { embeds: { "0": { image: { url: {} } } } } } };
        assert.equal(payload.embeds[0]?.data.image, undefined);
        assert.ok(payload.embeds[0]?.data.description?.includes(auction.title));
        assert.deepEqual(payload.allowedMentions.users, winners.slice(0, 25).map(bid => bid.userId));
        return { id: "without-image" };
      } };
    },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(f.outbox.row.messageIds, ["without-image"]);
  assert.equal(f.outbox.row.nextPage, 1);
  assert.deepEqual(f.reports, []);
});
