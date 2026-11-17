import assert from "node:assert/strict";
import { test } from "node:test";
import type { AlphaAuction } from "@workspace/db";
import {
  buildAuctionMessage,
  buildAuctionResultsMessage,
  buildEntriesMessage,
  type AuctionBidDisplay,
} from "./auction-view";

const auction = {
  id: 7,
  guildId: "guild",
  creatorId: "staff",
  title: "Test auction",
  projectX: "Test project",
  description: "Test description",
  spots: 30,
  spotType: "WL",
  endsAt: new Date(Date.now() + 60_000),
  minBid: 10,
  minIncrement: 5,
  burnPercentage: 40,
  treasuryPercentage: 60,
  imageUrl: null,
  rules: null,
  channelId: "channel",
  messageId: "message",
  status: "active",
  createdAt: new Date(),
  settledAt: null,
} satisfies AlphaAuction;

const entries: AuctionBidDisplay[] = Array.from({ length: 27 }, (_, index) => ({
  userId: `member-${index + 1}`,
  username: `member${index + 1}`,
  amount: 200 - index,
  status: "active",
}));

test("Entries paginates all bidders and restricts page controls to the opener", () => {
  const firstPage = buildEntriesMessage(auction, entries, 0, "owner-id");
  const secondPage = buildEntriesMessage(auction, entries, 1, "owner-id");
  const firstDescription = firstPage.embeds[0]?.data.description ?? "";
  const secondDescription = secondPage.embeds[0]?.data.description ?? "";
  const buttons = firstPage.components[0]?.components ?? [];

  assert.equal(firstDescription.split("\n").length, 25);
  assert.match(firstDescription, /^`1\.` <@member-1>/);
  assert.match(secondDescription, /^`26\.` <@member-26>/);
  assert.match(secondDescription, /`27\.` <@member-27>/);
  assert.equal(firstPage.embeds[0]?.data.footer?.text, "Page 1/2 · 27 total entries");
  assert.equal(buttons[0]?.data.disabled, true);
  assert.equal(buttons[1]?.data.disabled, false);
  const nextButton = buttons[1]?.data;
  assert.ok(nextButton && "custom_id" in nextButton);
  assert.match(String(nextButton.custom_id), /owner-id:1$/);
});

test("active and completed auction embeds never display legacy minimum values", () => {
  const historicalAuction = {
    ...auction,
    minBid: 987_654_321,
    minIncrement: 876_543_210,
  };
  const active = buildAuctionMessage(historicalAuction, entries, entries.length).embeds[0]!.toJSON();
  const completed = buildAuctionResultsMessage(
    { ...historicalAuction, status: "completed" },
    [{ userId: "winner", amount: 200, status: "won" }],
    1,
  ).toJSON();

  for (const embed of [active, completed]) {
    const fieldNames = embed.fields?.map((field) => field.name) ?? [];
    assert.equal(fieldNames.some((name) => /minimum bid|minimum increment/i.test(name)), false);
    assert.doesNotMatch(JSON.stringify(embed), /minimum bid|minimum increment|987,654,321|876,543,210/i);
  }
});

test("private internal results are offered only in a staff entries view after completion", () => {
  const closed = { ...auction, status: "completed" };
  assert.equal(buildEntriesMessage(closed, [], 0, "owner", false).components.length, 0);
  const row = buildEntriesMessage(closed, [], 0, "owner", true).components[0];
  assert.ok(row);
  const button = row.components[0]!.toJSON();
  assert.ok("custom_id" in button);
  assert.equal(button.custom_id, "alpha-auction:staff-results:7");
  assert.equal(buildEntriesMessage(auction, [], 0, "owner", true).components.length, 0);
});
