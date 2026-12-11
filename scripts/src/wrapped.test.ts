import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  type Client,
  type ChatInputCommandInteraction,
} from "discord.js";
import { unzipSync } from "fflate";
import sharp from "sharp";
import {
  aggregateWrapped,
  getWrappedWindow,
  parseWrappedAsOfDate,
  validateWrappedTimeZone,
  type WrappedDataInput,
  type WrappedMessage,
  type WrappedSourceAudit,
} from "./wrapped-domain";
import {
  handleWrappedCommand,
  isWrappedAdmin,
  wrappedCommand,
} from "./wrapped-command";
import { renderWrappedImagePack } from "./wrapped-renderer";
import { loadWrappedStoredMetrics } from "./wrapped-data";
import { collectDiscordHistory, wrappedChatChannels } from "./wrapped-data";

const completeSources: WrappedSourceAudit[] = [
  ["membership-roster", "Roster"],
  ["discord-message-history", "Messages"],
  ["alpha-chat-history", "Alpha"],
  ["wins-history", "Wins"],
  ["reply-relationships", "Replies"],
  ["gm-classification", "GM"],
  ["night-owls", "Night"],
  ["rising-stars", "Rising"],
  ["raid-records", "Raids"],
  ["earned-alpha", "Alpha$"],
  ["auction-records", "Auctions"],
  ["collab-records", "Collabs"],
  ["launch-posts", "Launches"],
].map(([key, label]) => ({
  key: key!,
  label: label!,
  state: "complete",
  source: "fixture",
  coverage: "Complete fixture source.",
  exclusions: "None.",
  confidence: "high",
}));

function member(
  id: string,
  values: Partial<WrappedDataInput["members"][number]> = {},
): WrappedDataInput["members"][number] {
  return {
    id,
    username: `user${id}`,
    displayName: `Member ${id}`,
    current: true,
    ...values,
  };
}

function message(
  id: string,
  userId: string,
  createdAt: string,
  values: Partial<WrappedMessage> = {},
): WrappedMessage {
  return {
    id,
    userId,
    displayName: `Member ${userId}`,
    username: `user${userId}`,
    channelId: "1505079951676801132",
    createdAt: new Date(createdAt),
    content: "ordinary community message",
    ...values,
  };
}

function input(overrides: Partial<WrappedDataInput> = {}): WrappedDataInput {
  return {
    asOfDate: "2026-12-31",
    timezone: "UTC",
    members: [member("1001"), member("1002")],
    messages: [],
    userMetrics: {},
    totals: {
      eventProofs: 0,
      approvedEventProofs: 0,
      earnedAlpha: 0,
      auctionBids: 0,
      auctionWins: 0,
      collabSubmissions: 0,
      launchPosts: 0,
    },
    sources: [...completeSources],
    memberRosterComplete: true,
    ...overrides,
  };
}

test("Wrapped as-of dates include the selected date through its final millisecond", () => {
  assert.equal(parseWrappedAsOfDate("2026-01-01"), "2026-01-01");
  assert.equal(parseWrappedAsOfDate("2026-12-31"), "2026-12-31");
  assert.throws(() => parseWrappedAsOfDate("2025-12-31"), /calendar year 2026/);
  assert.throws(() => parseWrappedAsOfDate("2026-02-30"), /valid calendar date/);

  const firstDay = getWrappedWindow("2026-01-01");
  assert.equal(firstDay.start.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(firstDay.endExclusive.toISOString(), "2026-01-02T00:00:00.000Z");
  const lastDay = getWrappedWindow("2026-12-31");
  assert.equal(lastDay.endExclusive.toISOString(), "2027-01-01T00:00:00.000Z");
});

test("aggregation includes every human roster member regardless of role and excludes bots", () => {
  const report = aggregateWrapped(input({
    members: [
      member("1001", { displayName: "Active" }),
      member("1002", { displayName: "No activity" }),
      member("1003", { bot: true }),
    ],
    messages: [
      message("m1", "1001", "2026-04-01T10:00:00Z"),
      message("bot-message", "1003", "2026-04-01T10:00:00Z", { authorIsBot: true }),
    ],
    userMetrics: {
      "1003": {
        events: { proofs: 100, approvedProofs: 100, activeDays: 100 },
        earnedAlpha: 999,
      },
    },
  }));

  assert.deepEqual(report.members.map((entry) => entry.id), ["1001", "1002"]);
  assert.equal(report.totals.messages, 1);
  assert.equal(report.totals.activeMembers, 1);
});

test("duplicate message IDs are counted once and date boundaries are exact", () => {
  const report = aggregateWrapped(input({
    asOfDate: "2026-01-01",
    messages: [
      message("jan1", "1001", "2026-01-01T00:00:00Z"),
      message("jan1", "1002", "2026-01-01T00:00:00Z"),
      message("before", "1001", "2025-12-31T23:59:59.999Z"),
      message("after", "1001", "2026-01-02T00:00:00Z"),
    ],
  }));
  assert.equal(report.totals.messages, 1);
  assert.deepEqual(report.rankings.chatLegends.map((entry) => entry.member.id), ["1001"]);
});

test("night-hour classification uses the configured IANA timezone", () => {
  assert.equal(validateWrappedTimeZone("Asia/Karachi"), "Asia/Karachi");
  const report = aggregateWrapped(input({
    timezone: "Asia/Karachi",
    messages: [
      message("local-midnight", "1001", "2026-06-01T19:00:00Z"),
      message("local-0559", "1001", "2026-06-02T00:59:00Z"),
      message("local-six", "1001", "2026-06-02T01:00:00Z"),
    ],
  }));
  assert.deepEqual(report.rankings.nightOwls.map((entry) => entry.value), [2]);
});

test("event, channel, GM, and reply metrics are attributed to human IDs", () => {
  const report = aggregateWrapped(input({
    messages: [
      message("reply-target", "1001", "2026-03-01T10:00:00Z", {
        channelId: "1510311541403287593",
        content: "Good morning, AlphaCollective",
      }),
      message("reply", "1002", "2026-03-01T11:00:00Z", {
        channelId: "1510671295401033738",
        replyToMessageId: "reply-target",
      }),
      message("self-reply", "1001", "2026-03-01T12:00:00Z", {
        replyToUserId: "1001",
      }),
    ],
    userMetrics: {
      "1001": {
        events: { proofs: 4, approvedProofs: 3, activeDays: 2 },
        earnedAlpha: 12,
        auctionBids: 5,
        auctionWins: 1,
        collabSubmissions: 2,
      },
    },
    totals: {
      eventProofs: 4,
      approvedEventProofs: 3,
      earnedAlpha: 12,
      auctionBids: 5,
      auctionWins: 1,
      collabSubmissions: 2,
      launchPosts: 0,
    },
  }));

  assert.equal(report.rankings.alphaHunters[0]?.member.id, "1001");
  assert.equal(report.rankings.winsWall[0]?.member.id, "1002");
  assert.equal(report.rankings.gmChampions[0]?.member.id, "1001");
  assert.equal(report.rankings.eventWarriors[0]?.tertiaryValue, 3);
  assert.equal(report.rankings.connections[0]?.replies, 1);
  assert.equal(report.rankings.earnedAlpha[0]?.value, 12);
  assert.equal(report.rankings.auctions[0]?.value, 5);
  assert.equal(report.rankings.collabContributors[0]?.value, 2);
});

test("unavailable stored data is distinct from a verified zero", () => {
  const unavailable = aggregateWrapped(input({
    totals: {},
    sources: completeSources.map((source) =>
      source.key === "raid-records" ||
      source.key === "discord-message-history" ||
      source.key === "wins-history"
        ? { ...source, state: "unavailable", confidence: "unavailable" }
        : source,
    ),
  }));
  const zero = aggregateWrapped(input({ totals: { eventProofs: 0, approvedEventProofs: 0 } }));

  assert.equal(unavailable.totals.eventProofs, null);
  assert.equal(unavailable.totals.messages, null);
  assert.equal(unavailable.totals.activeMembers, null);
  assert.equal(unavailable.totals.winsShared, null);
  assert.equal(zero.totals.eventProofs, 0);
});

test("all-year membership is unavailable until the final calendar day", () => {
  const report = aggregateWrapped(input({ asOfDate: "2026-12-11" }));
  assert.equal(report.rankings.allYearMembers.length, 0);
  assert.equal(report.sourceAudit.find((source) => source.key === "all-year-members")?.state, "unavailable");
});

test("all-year members require observed activity in every one of the 12 months", () => {
  const messages = Array.from({ length: 12 }, (_, month) =>
    message(
      `month-${month + 1}`,
      "1001",
      new Date(Date.UTC(2026, month, 15, 12)).toISOString(),
    ),
  );
  const report = aggregateWrapped(input({ messages }));
  assert.deepEqual(report.rankings.allYearMembers.map((entry) => entry.member.id), ["1001"]);
});

test("MVP score is empty when all observed components contain no activity", () => {
  const report = aggregateWrapped(input());
  assert.equal(report.rankings.communityMvps.length, 0);
});

test("stored metrics use a read-only snapshot and parameterized, source-specific reads", async () => {
  const statements: Array<{ sql: string; parameters?: unknown[] }> = [];
  const pool = {
    connect: async () => ({
      query: async (sql: string, parameters?: unknown[]) => {
        statements.push({ sql, parameters });
        if (sql.includes("alpha_raid_submissions")) {
          return { rows: [{ user_id: "1001", proofs: "2", approved_proofs: "1", active_days: "2" }] };
        }
        if (sql.includes("alpha_chat_reward_messages")) {
          return { rows: [{ user_id: "1001", earned: "5" }] };
        }
        if (sql.includes("alpha_raid_rewards")) {
          return { rows: [{ user_id: "1001", earned: "3" }] };
        }
        if (sql.includes("alpha_auction_bids")) {
          return { rows: [{ user_id: "1001", bids: "4", wins: "1" }] };
        }
        if (sql.includes("alpha_collab_submissions")) {
          return { rows: [{ user_id: "1001", submissions: "2" }] };
        }
        if (sql.includes("alpha_tessera_daily_mint_posts")) {
          return { rows: [{ message_id: "mint-1" }, { message_id: "mint-2" }, { message_id: "shared" }, { message_id: "shared" }] };
        }
        if (sql.includes("alpha_tessera_mints")) {
          return { rows: [{ message_id: "shared" }, { message_id: "project-1" }] };
        }
        return { rows: [] };
      },
      release: () => undefined,
    }),
  } as never;

  const result = await loadWrappedStoredMetrics(
    pool,
    "guild-123",
    new Date("2026-01-01T00:00:00.000Z"),
    new Date("2026-01-02T00:00:00.000Z"),
    "Asia/Karachi",
  );
  assert.match(statements[0]!.sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.equal(statements.at(-1)?.sql, "COMMIT");
  assert.ok(statements.some((statement) => statement.sql.includes("alpha_collab_submissions")));
  const sourceQueries = statements.filter((statement) => statement.sql.startsWith("SELECT"));
  assert.ok(sourceQueries.every((statement) => statement.parameters?.[0] === "guild-123"));
  assert.equal(sourceQueries.some((statement) => /\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/i.test(statement.sql)), false);
  assert.equal(result.totals.eventProofs, 2);
  assert.equal(result.totals.earnedAlpha, 8);
  assert.equal(result.totals.auctionWins, 1);
  assert.equal(result.totals.collabSubmissions, 2);
  assert.equal(result.totals.launchPosts, 4);
  assert.equal(result.metrics["1001"]?.earnedAlpha, 8);
});

test("a missing stored source is reported unavailable without aborting other reads", async () => {
  const statements: string[] = [];
  const pool = {
    connect: async () => ({
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("alpha_collab_submissions")) {
          throw Object.assign(new Error('relation "alpha_collab_submissions" does not exist'), {
            code: "42P01",
            table: "alpha_collab_submissions",
          });
        }
        if (sql.includes("alpha_raid_submissions")) {
          return { rows: [{ user_id: "1001", proofs: "1", approved_proofs: "0", active_days: "1" }] };
        }
        return { rows: [] };
      },
      release: () => undefined,
    }),
  } as never;

  const result = await loadWrappedStoredMetrics(
    pool,
    "guild-123",
    new Date("2026-01-01T00:00:00.000Z"),
    new Date("2026-01-02T00:00:00.000Z"),
    "UTC",
  );
  assert.ok(statements.includes("ROLLBACK TO SAVEPOINT wrapped_collabs"));
  assert.equal(result.audit.find((source) => source.key === "collab-records")?.state, "unavailable");
  assert.match(result.audit.find((source) => source.key === "collab-records")?.note ?? "", /42P01/);
  assert.equal(result.totals.eventProofs, 1);
  assert.equal(result.totals.collabSubmissions, undefined);
});

test("Discord history collection respects channel permissions and excludes bot posts", async () => {
  const human = {
    id: "1001",
    user: {
      id: "1001",
      username: "human",
      bot: false,
      displayAvatarURL: () => "https://cdn.discordapp.com/avatars/1001/hash.png",
    },
    displayName: "Human",
    displayAvatarURL: () => "https://cdn.discordapp.com/avatars/1001/hash.png",
    joinedAt: new Date("2025-12-01T00:00:00.000Z"),
  };
  const bot = {
    id: "bot1",
    user: {
      id: "bot1",
      username: "bot",
      bot: true,
      displayAvatarURL: () => "https://cdn.discordapp.com/avatars/bot1/hash.png",
    },
    displayName: "Bot",
    displayAvatarURL: () => "https://cdn.discordapp.com/avatars/bot1/hash.png",
    joinedAt: new Date("2025-12-01T00:00:00.000Z"),
  };
  const makeMessage = (id: string, author: typeof human.user | typeof bot.user) => ({
    id,
    author,
    member: author.bot ? bot : human,
    channelId: wrappedChatChannels.alpha.id,
    createdAt: new Date("2026-01-01T12:00:00.000Z"),
    createdTimestamp: new Date("2026-01-01T12:00:00.000Z").getTime(),
    content: "historic message",
    webhookId: null,
    system: false,
    mentions: { repliedUser: null },
    reference: null,
  });
  const history = [makeMessage("human-message", human.user), makeMessage("bot-message", bot.user)];
  const channel = {
    id: wrappedChatChannels.alpha.id,
    type: ChannelType.GuildText,
    permissionsFor: () => ({
      has: (permission: bigint) =>
        permission === PermissionFlagsBits.ViewChannel ||
        permission === PermissionFlagsBits.ReadMessageHistory,
    }),
    messages: {
      fetch: async ({ before }: { before: string }) =>
        before === ((BigInt(Date.UTC(2026, 0, 2)) - 1_420_070_400_000n) << 22n).toString()
          ? new Map(history.map((entry) => [entry.id, entry]))
          : new Map(),
    },
  };
  const inaccessibleChannel = {
    ...channel,
    id: wrappedChatChannels.wins.id,
    permissionsFor: () => ({
      has: (permission: bigint) => permission === PermissionFlagsBits.ViewChannel,
    }),
    messages: { fetch: async () => { throw new Error("Must not fetch without history permission"); } },
  };
  const guild = {
    members: {
      me: bot,
      fetch: async () => new Map([[human.id, human], [bot.id, bot]]),
      cache: new Map([[human.id, human], [bot.id, bot]]),
    },
    channels: {
      fetch: async () => new Map<string, any>([[channel.id, channel], [inaccessibleChannel.id, inaccessibleChannel]]),
      cache: new Map<string, any>([[channel.id, channel], [inaccessibleChannel.id, inaccessibleChannel]]),
    },
  };
  const client = { guilds: { fetch: async () => guild } } as unknown as Client;
  const activity = await collectDiscordHistory(
    client,
    "guild-123",
    new Date("2026-01-01T00:00:00.000Z"),
    new Date("2026-01-02T00:00:00.000Z"),
  );

  assert.deepEqual(activity.messages.map((entry) => entry.id), ["human-message"]);
  assert.equal(activity.members.length, 2);
  assert.equal(activity.audit.find((source) => source.key === "wins-history")?.state, "unavailable");
  assert.equal(activity.audit.find((source) => source.key === "discord-message-history")?.state, "partial");
});

test("PNG export produces branded image pages and a zip with its manifest", async () => {
  const report = aggregateWrapped(input({
    messages: [
      message("m1", "1001", "2026-05-01T10:00:00Z", {
        avatarUrl: undefined,
      }),
    ],
  }));
  const pack = await renderWrappedImagePack(report);
  assert.ok(pack.images.length >= 12);
  const cover = pack.images[0]!;
  assert.deepEqual(
    [...cover.buffer.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  const dimensions = await sharp(cover.buffer).metadata();
  assert.equal(dimensions.width, 1080);
  assert.equal(dimensions.height, 1350);
  const files = unzipSync(pack.archive);
  assert.ok(files["manifest.json"]);
  assert.ok(files["README-methodology.md"]);
  assert.ok(files[cover.fileName]);
  const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]!));
  assert.equal(manifest.year, 2026);
  assert.ok(manifest.imageFiles.some((file: { title: string }) => file.title === "Community MVPs"));
});

test("wrapped command is guild admin-only and uses an ephemeral export response", async () => {
  const definition = wrappedCommand() as {
    name: string;
    default_member_permissions: string;
    options: Array<{ name: string; options?: Array<{ name: string; required?: boolean }> }>;
  };
  assert.equal(definition.name, "wrapped");
  assert.equal(definition.default_member_permissions, String(PermissionFlagsBits.Administrator));
  assert.equal(definition.options[0]?.name, "generate");
  assert.equal(definition.options[0]?.options?.[0]?.name, "as_of_date");
  assert.equal(definition.options[0]?.options?.[0]?.required, false);
  assert.equal(
    isWrappedAdmin(
      { guildId: "guild", memberPermissions: { has: (permission: bigint) => permission === PermissionFlagsBits.Administrator } } as never,
      "guild",
    ),
    true,
  );
  assert.equal(
    isWrappedAdmin(
      { guildId: "other", memberPermissions: { has: () => true } } as never,
      "guild",
    ),
    false,
  );

  let reply: { content: string; flags: number } | undefined;
  const denied = {
    guildId: "guild",
    memberPermissions: { has: () => false },
    reply: async (value: typeof reply) => { reply = value; },
    user: { id: "user" },
  } as unknown as ChatInputCommandInteraction;
  await handleWrappedCommand(
    denied,
    {} as Client,
    "guild",
    {} as never,
    { error: () => undefined },
  );
  assert.equal(reply?.flags, MessageFlags.Ephemeral);

  const calls: Array<{ type: string; payload?: any }> = [];
  const adminInteraction = {
    guildId: "guild",
    memberPermissions: { has: () => true },
    user: { id: "admin" },
    options: {
      getSubcommand: () => "generate",
      getString: () => "2026-12-11",
    },
    deferReply: async (payload: { flags: number }) => calls.push({ type: "defer", payload }),
    editReply: async (payload: any) => calls.push({ type: "edit", payload }),
  } as unknown as ChatInputCommandInteraction;
  await handleWrappedCommand(
    adminInteraction,
    {} as Client,
    "guild",
    {} as never,
    { error: () => undefined },
    {
      now: () => new Date("2026-12-11T00:00:00.000Z"),
      timezone: () => "UTC",
      collect: async () => input({ asOfDate: "2026-12-11" }),
      aggregate: aggregateWrapped,
      render: async () => ({
        images: [{ fileName: "cover.png", title: "Cover", buffer: Buffer.from("png") }],
        archive: Buffer.from("zip"),
        manifest: {},
      }) as never,
    },
  );
  assert.equal(calls[0]?.type, "defer");
  assert.equal(calls[0]?.payload?.flags, MessageFlags.Ephemeral);
  assert.equal(calls[1]?.type, "edit");
  assert.equal(calls[1]?.payload?.files?.length, 2);
});
