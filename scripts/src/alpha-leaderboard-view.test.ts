import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildLeaderboardMessage,
  type LeaderboardEntry,
} from "./alpha-leaderboard-view";

// These fixtures are only used to exercise pagination in memory; they are
// never written to or displayed by the running bot.
const paginationFixtures: LeaderboardEntry[] = Array.from(
  { length: 100 },
  (_, index) => ({
    userId: `fixture-${index + 1}`,
    username: `member${index + 1}`,
    balance: 1000 - index,
  }),
);

test("empty leaderboard shows a helpful message and no page buttons", () => {
  const view = buildLeaderboardMessage("owner", [], 0);

  assert.match(view.embeds[0]?.data.description ?? "", /No members have earned Alpha\$/);
  assert.equal(view.components.length, 0);
});

test("leaderboard shows 25 entries per page and a four-page footer", () => {
  const view = buildLeaderboardMessage("owner", paginationFixtures, 0);
  const description = view.embeds[0]?.data.description ?? "";
  const buttons = view.components[0]?.components ?? [];

  assert.equal(description.split("\n").length, 25);
  assert.match(description, /^`1\.` \*\*member1\*\* — 🪙 \*\*1,000 Alpha\$\*\*/);
  assert.equal(view.embeds[0]?.data.color, 0x111111);
  assert.equal(view.embeds[0]?.data.footer?.text, "Page 1/4 · Top 100 holders");
  assert.equal(buttons[0]?.data.disabled, true);
  assert.equal(buttons[1]?.data.disabled, false);
});

test("last page displays ranks 76 through 100 and disables Next", () => {
  const view = buildLeaderboardMessage("owner", paginationFixtures, 3);
  const description = view.embeds[0]?.data.description ?? "";
  const buttons = view.components[0]?.components ?? [];

  assert.equal(description.split("\n").length, 25);
  assert.match(description, /^`76\.` \*\*member76\*\*/);
  assert.match(description, /`100\.` \*\*member100\*\*/);
  assert.equal(view.embeds[0]?.data.footer?.text, "Page 4/4 · Top 100 holders");
  assert.equal(buttons[0]?.data.disabled, false);
  assert.equal(buttons[1]?.data.disabled, true);
});
