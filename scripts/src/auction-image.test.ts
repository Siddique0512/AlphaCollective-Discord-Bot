import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAuctionWinnerPages, buildAuctionResultsMessage, buildWinningBidDetails } from "./auction-view";
import { publicImageAddress, resolveSavedAuctionImage, savedAuctionImageUrl,
  sendWithOptionalAuctionImage } from "./auction-image";
import type { AlphaAuction } from "@workspace/db";

const savedUrl = "https://images.example.org/project/saved-banner.png?version=3";
const auction = {
  id: 81, title: "Saved Banner Auction", imageUrl: savedUrl, description: "Project description",
  guildId: "guild", creatorId: "staff", projectX: "@unused", spots: 1, spotType: "WL",
  endsAt: new Date(), minBid: 100, minIncrement: 5, burnPercentage: 40, treasuryPercentage: 60,
  rules: null, channelId: "origin", messageId: "original", status: "completed",
  createdAt: new Date(), settledAt: new Date(),
} satisfies AlphaAuction;
const bid = { userId: "1557041241730846830", amount: 200, status: "won" };

test("winner announcement, auction results and private winning-bid details reuse the exact saved image", () => {
  const embeds = [buildAuctionWinnerPages(auction, [bid])[0]!.embeds[0]!,
    buildAuctionResultsMessage(auction, [bid]), buildWinningBidDetails(auction, bid)];
  for (const embed of embeds) {
    assert.equal(embed.data.image?.url, savedUrl);
    assert.ok(JSON.stringify(embed).includes(auction.title));
    assert.ok(JSON.stringify(embed).includes(`<@${bid.userId}>`));
    assert.ok(JSON.stringify(embed).includes("200"));
  }
  assert.equal(auction.imageUrl, savedUrl);
});

test("missing or malformed saved image URLs omit the banner without affecting title or bids", () => {
  for (const imageUrl of [null, "", "not-a-url", "http://images.example.org/a.jpg",
    "https://user:password@images.example.org/a.jpg", "https://127.0.0.1/a.jpg"]) {
    const copy = { ...auction, imageUrl };
    assert.equal(buildAuctionWinnerPages(copy, [bid])[0]!.embeds[0]!.data.image, undefined);
    assert.equal(buildWinningBidDetails(copy, bid).data.image, undefined);
    assert.equal(buildAuctionResultsMessage(copy, [bid]).data.image, undefined);
  }
});

test("successful image probes preserve the original URL, including across safe redirects", async () => {
  const checked: string[] = [];
  assert.equal(await resolveSavedAuctionImage(savedUrl, async url => {
    checked.push(url);
    return checked.length === 1 ? { status: 302, redirect: "/project/current.png" } :
      { status: 206, type: "image/png" };
  }), savedUrl);
  assert.deepEqual(checked, [savedUrl, "https://images.example.org/project/current.png"]);
});

test("404, server errors, non-images, timeouts, redirect loops and unsafe redirects omit images", async () => {
  for (const response of [
    { status: 404, type: "image/png" }, { status: 503 },
    { status: 200, type: "text/html" },
    { status: 302, redirect: "http://images.example.org/insecure.jpg" },
    { status: 302, redirect: "https://169.254.169.254/latest/meta-data" },
    { status: 302, redirect: savedUrl },
  ]) assert.equal(await resolveSavedAuctionImage(savedUrl, async () => response), undefined);
  assert.equal(await resolveSavedAuctionImage(savedUrl, async () => { throw new Error("Timeout"); }), undefined);
  let calls = 0;
  assert.equal(await resolveSavedAuctionImage(null, async () => { calls++; return { status: 200 }; }), undefined);
  assert.equal(calls, 0);
});

test("image URL checks block private, loopback, reserved and mapped addresses, without blocking public hosts", () => {
  for (const address of ["127.0.0.1", "10.0.0.2", "172.16.1.1", "192.168.0.3",
    "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "fe80::1", "fc00::1",
    "::ffff:127.0.0.1", "2001:db8::1", "2002:7f00:1::", "not-an-ip"]) {
    assert.equal(publicImageAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(publicImageAddress(address), true);
  }
  assert.equal(savedAuctionImageUrl(savedUrl), savedUrl);
  assert.equal(savedAuctionImageUrl("https://localhost/banner.png"), undefined);
});

const rejection = { status: 400, code: 50035,
  rawError: { errors: { embeds: { "0": { image: { url: { _errors: [{ code: "URL_TYPE_INVALID_URL" }] } } } } } } };
test("definitive Discord image rejection retries once without image, preserving title, bids and mention policy", async () => {
  const payload = buildAuctionWinnerPages(auction, [bid])[0]!;
  let calls = 0;
  const result = await sendWithOptionalAuctionImage(payload, async value => {
    calls++;
    if (calls === 1) throw rejection;
    assert.equal(value.embeds[0]!.data.image, undefined);
    assert.equal(value.embeds[0]!.data.description, payload.embeds[0]!.data.description);
    assert.deepEqual(value.allowedMentions, payload.allowedMentions);
    return { id: "delivered-without-image" };
  });
  assert.equal(calls, 2);
  assert.equal(result.id, "delivered-without-image");
  assert.equal(payload.embeds[0]!.data.image?.url, savedUrl);
});

test("timeouts, unrelated validation failures and failed fallback are never replayed repeatedly", async () => {
  const payload = buildAuctionWinnerPages(auction, [bid])[0]!;
  for (const error of [new Error("Timeout"), { status: 500 },
    { status: 400, code: 50035, rawError: { errors: { content: {} } } }]) {
    let calls = 0;
    await assert.rejects(sendWithOptionalAuctionImage(payload, async () => { calls++; throw error; }));
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(sendWithOptionalAuctionImage(payload, async () => { calls++; throw rejection; }));
  assert.equal(calls, 2);
});
