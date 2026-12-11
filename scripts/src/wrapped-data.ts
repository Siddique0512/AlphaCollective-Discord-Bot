import {
  ChannelType,
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import type { pool } from "@workspace/db";
import type {
  WrappedDataInput,
  WrappedMember,
  WrappedMessage,
  WrappedSourceAudit,
  WrappedUserStoredMetrics,
} from "./wrapped-domain";

type SqlRows = { rows: Array<Record<string, unknown>> };
type WrappedClient = {
  query(sql: string, parameters?: unknown[]): Promise<SqlRows>;
  release(): void;
};
type WrappedPool = Pick<typeof pool, "connect">;

interface SourceResult {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  error?: unknown;
}

interface DiscordActivity {
  members: WrappedMember[];
  messages: WrappedMessage[];
  memberRosterComplete: boolean;
  audit: WrappedSourceAudit[];
}

export const wrappedChatChannels = {
  general: { id: "1505079951676801132", label: "General Chat" },
  alpha: { id: "1510311541403287593", label: "Alpha Chat" },
  wins: { id: "1510671295401033738", label: "Alpha Wins" },
} as const;

export const wrappedHistoryLimits = {
  pagesPerChannel: 300,
  totalMessages: 200_000,
} as const;

function numeric(value: unknown): number {
  const result = Number(value ?? 0);
  return Number.isFinite(result) && result >= 0 ? result : 0;
}

function pgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function objectName(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const fields = error as {
    table?: unknown;
    column?: unknown;
    constraint?: unknown;
    message?: unknown;
  };
  for (const value of [fields.table, fields.column, fields.constraint]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  if (typeof fields.message === "string") {
    const match = fields.message.match(/relation "([^"]+)" does not exist|column ([\w."]+) does not exist/i);
    return match?.[1] ?? match?.[2]?.replaceAll('"', "");
  }
  return undefined;
}

function queryFailureNote(error: unknown): string {
  const code = pgCode(error);
  const object = objectName(error);
  return [
    code ? `PostgreSQL error ${code}` : "PostgreSQL query failed",
    object ? `for ${object}` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

function addAudit(
  audit: WrappedSourceAudit[],
  input: Omit<WrappedSourceAudit, "key" | "label"> & { key: string; label: string },
) {
  const existing = audit.findIndex((source) => source.key === input.key);
  if (existing < 0) audit.push(input);
  else audit[existing] = input;
}

function sourceAudit(
  key: string,
  label: string,
  result: SourceResult,
  source: string,
  coverage: string,
  exclusions: string,
  confidence: WrappedSourceAudit["confidence"] = "high",
): WrappedSourceAudit {
  return {
    key,
    label,
    state: result.ok ? "complete" : "unavailable",
    source,
    coverage: result.ok ? coverage : "No value was reported because the source query failed.",
    exclusions,
    confidence: result.ok ? confidence : "unavailable",
    ...(result.ok ? {} : { note: queryFailureNote(result.error) }),
  };
}

async function querySource(
  client: WrappedClient,
  savepoint: string,
  sql: string,
  parameters: unknown[],
): Promise<SourceResult> {
  await client.query(`SAVEPOINT ${savepoint}`);
  try {
    const result = await client.query(sql, parameters);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return { ok: true, rows: result.rows };
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return { ok: false, rows: [], error };
  }
}

function mergeMetric(
  metrics: Record<string, WrappedUserStoredMetrics>,
  userId: unknown,
  update: (current: WrappedUserStoredMetrics) => WrappedUserStoredMetrics,
) {
  if (typeof userId !== "string" || !userId) return;
  metrics[userId] = update(metrics[userId] ?? {});
}

export async function loadWrappedStoredMetrics(
  pool: WrappedPool,
  guildId: string,
  start: Date,
  endExclusive: Date,
  timezone: string,
) {
  const client = await pool.connect() as unknown as WrappedClient;
  const audit: WrappedSourceAudit[] = [];
  const metrics: Record<string, WrappedUserStoredMetrics> = {};
  const totals: WrappedDataInput["totals"] = {};
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

    const events = await querySource(
      client,
      "wrapped_events",
      `SELECT user_id,
              COUNT(*)::text AS proofs,
              COUNT(*) FILTER (WHERE status IN ('approved','reward_paid'))::text AS approved_proofs,
              COUNT(DISTINCT (submitted_at AT TIME ZONE $3::text)::date)::text AS active_days
         FROM public.alpha_raid_submissions
        WHERE guild_id=$1 AND submitted_at >= $2 AND submitted_at < $4
        GROUP BY user_id`,
      [guildId, start, timezone, endExclusive],
    );
    addAudit(
      audit,
      sourceAudit(
        "raid-records",
        "Event proofs and raid activity",
        events,
        "public.alpha_raid_submissions",
        "Submission timestamps within the reporting window; active days use the configured timezone.",
        "Counts submissions and approved/reward-paid records; rejected and pending proofs remain submissions, not wins.",
      ),
    );
    if (events.ok) {
      for (const row of events.rows) {
        const proofs = numeric(row.proofs);
        const approvedProofs = numeric(row.approved_proofs);
        const activeDays = numeric(row.active_days);
        totals.eventProofs = (totals.eventProofs ?? 0) + proofs;
        totals.approvedEventProofs = (totals.approvedEventProofs ?? 0) + approvedProofs;
        mergeMetric(metrics, row.user_id, (current) => ({
          ...current,
          events: { proofs, approvedProofs, activeDays },
        }));
      }
      totals.eventProofs ??= 0;
      totals.approvedEventProofs ??= 0;
    }

    const chatEarned = await querySource(
      client,
      "wrapped_chat_earned",
      `SELECT user_id, COALESCE(SUM(reward),0)::text AS earned
         FROM public.alpha_chat_reward_messages
        WHERE guild_id=$1 AND created_at >= $2 AND created_at < $3 AND reward > 0
        GROUP BY user_id`,
      [guildId, start, endExclusive],
    );
    const raidEarned = await querySource(
      client,
      "wrapped_raid_earned",
      `SELECT user_id, COALESCE(SUM(amount),0)::text AS earned
         FROM public.alpha_raid_rewards
        WHERE guild_id=$1 AND created_at >= $2 AND created_at < $3
        GROUP BY user_id`,
      [guildId, start, endExclusive],
    );
    const earnedState =
      chatEarned.ok && raidEarned.ok
        ? "complete"
        : chatEarned.ok || raidEarned.ok
          ? "partial"
          : "unavailable";
    const earnedTotal = [...chatEarned.rows, ...raidEarned.rows].reduce(
      (sum, row) => sum + numeric(row.earned),
      0,
    );
    if (earnedState !== "unavailable") {
      totals.earnedAlpha = earnedTotal;
      for (const row of [...chatEarned.rows, ...raidEarned.rows]) {
        mergeMetric(metrics, row.user_id, (current) => ({
          ...current,
          earnedAlpha: (current.earnedAlpha ?? 0) + numeric(row.earned),
        }));
      }
    }
    addAudit(audit, {
      key: "earned-alpha",
      label: "Alpha$ earned from rewards",
      state: earnedState,
      source: "alpha_chat_reward_messages.reward + alpha_raid_rewards.amount",
      coverage:
        earnedState === "unavailable"
          ? "Neither reward journal could be read."
          : "Stored chat and raid credit records in the reporting window; this is not a balance change or transfer total.",
      exclusions: "Manual grants, refunds, transfers, auction reservations, and current balances are excluded.",
      confidence: earnedState === "complete" ? "high" : earnedState === "partial" ? "low" : "unavailable",
      ...(earnedState === "complete"
        ? { note: "Chat reward records exist only while the message listener was online; missed messages are not backfilled." }
        : {
            note: [
              !chatEarned.ok ? queryFailureNote(chatEarned.error) : undefined,
              !raidEarned.ok ? queryFailureNote(raidEarned.error) : undefined,
              "Chat rewards have no historical backfill when the listener was offline.",
            ]
              .filter(Boolean)
              .join("; "),
          }),
    });

    const auctions = await querySource(
      client,
      "wrapped_auctions",
      `SELECT bid.user_id,
              COUNT(*) FILTER (WHERE bid.created_at >= $2 AND bid.created_at < $3)::text AS bids,
              COUNT(*) FILTER (WHERE bid.status='won' AND bid.settled_at >= $2 AND bid.settled_at < $3)::text AS wins
         FROM public.alpha_auction_bids AS bid
         INNER JOIN public.alpha_auctions AS auction ON auction.id=bid.auction_id
        WHERE auction.guild_id=$1
          AND ((bid.created_at >= $2 AND bid.created_at < $3)
            OR (bid.status='won' AND bid.settled_at >= $2 AND bid.settled_at < $3))
        GROUP BY bid.user_id`,
      [guildId, start, endExclusive],
    );
    addAudit(
      audit,
      sourceAudit(
        "auction-records",
        "Auction participation and wins",
        auctions,
        "public.alpha_auction_bids joined to public.alpha_auctions",
        "Each stored user-auction bid row counts one participation record by its creation date; settled wins use bid.settled_at.",
        "A raised bid does not create another participation row. Cancelled auctions are not wins.",
      ),
    );
    if (auctions.ok) {
      for (const row of auctions.rows) {
        const bids = numeric(row.bids);
        const wins = numeric(row.wins);
        totals.auctionBids = (totals.auctionBids ?? 0) + bids;
        totals.auctionWins = (totals.auctionWins ?? 0) + wins;
        mergeMetric(metrics, row.user_id, (current) => ({
          ...current,
          auctionBids: (current.auctionBids ?? 0) + bids,
          auctionWins: (current.auctionWins ?? 0) + wins,
        }));
      }
      totals.auctionBids ??= 0;
      totals.auctionWins ??= 0;
    }

    const collabs = await querySource(
      client,
      "wrapped_collabs",
      `SELECT submitter_user_id AS user_id, COUNT(*)::text AS submissions
         FROM public.alpha_collab_submissions
        WHERE guild_id=$1 AND created_at >= $2 AND created_at < $3
        GROUP BY submitter_user_id`,
      [guildId, start, endExclusive],
    );
    addAudit(
      audit,
      sourceAudit(
        "collab-records",
        "Collab contributions",
        collabs,
        "public.alpha_collab_submissions",
        "Submission creation timestamps in the reporting window.",
        "Counts submitted collabs by their original submitter; status reviews are not attributed as submissions.",
      ),
    );
    if (collabs.ok) {
      for (const row of collabs.rows) {
        const submissions = numeric(row.submissions);
        totals.collabSubmissions = (totals.collabSubmissions ?? 0) + submissions;
        mergeMetric(metrics, row.user_id, (current) => ({
          ...current,
          collabSubmissions: submissions,
        }));
      }
      totals.collabSubmissions ??= 0;
    }

    const dailyPosts = await querySource(
      client,
      "wrapped_launch_daily",
      `SELECT destination.message_id
         FROM public.alpha_tessera_daily_mint_posts AS post
         CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(post.destination_message_ids)='array'
                THEN post.destination_message_ids ELSE '[]'::jsonb END
         ) AS destination(message_id)
        WHERE post.guild_id=$1 AND post.launch_date >= $2::date AND post.launch_date <= $3::date
          AND destination.message_id <> '' AND destination.message_id <> 'null'`,
      [
        guildId,
        start.toISOString().slice(0, 10),
        new Date(endExclusive.getTime() - 1).toISOString().slice(0, 10),
      ],
    );
    const projectPosts = await querySource(
      client,
      "wrapped_launch_projects",
      `SELECT DISTINCT announcement_message_id AS message_id
         FROM public.alpha_tessera_mints
        WHERE guild_id=$1 AND announcement_message_id IS NOT NULL
          AND launch_date >= $2::date AND launch_date < $3::date`,
      [guildId, start.toISOString().slice(0, 10), endExclusive.toISOString().slice(0, 10)],
    );
    const launchState =
      dailyPosts.ok && projectPosts.ok
        ? "complete"
        : dailyPosts.ok || projectPosts.ok
          ? "partial"
          : "unavailable";
    if (launchState !== "unavailable") {
      const messageIds = new Set(
        [...dailyPosts.rows, ...projectPosts.rows]
          .map((row) => row.message_id)
          .filter((value): value is string => typeof value === "string" && value.length > 0),
      );
      totals.launchPosts = messageIds.size;
    }
    addAudit(audit, {
      key: "launch-posts",
      label: "Tracked launch announcement posts",
      state: launchState,
      source: "alpha_tessera_daily_mint_posts.destination_message_ids + alpha_tessera_mints.announcement_message_id",
      coverage:
        launchState === "unavailable"
          ? "Neither tracked announcement source could be read."
          : "Recorded destination message IDs for Tessera daily launch posts and project announcements.",
      exclusions: "Does not label unrelated bot messages or untracked social posts as Alpha drops.",
      confidence: launchState === "complete" ? "high" : launchState === "partial" ? "medium" : "unavailable",
      ...(launchState === "complete"
        ? {}
        : {
            note: [
              !dailyPosts.ok ? queryFailureNote(dailyPosts.error) : undefined,
              !projectPosts.ok ? queryFailureNote(projectPosts.error) : undefined,
            ]
              .filter(Boolean)
              .join("; "),
          }),
    });

    await client.query("COMMIT");
    return { metrics, totals, audit };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function unavailableStoredMetrics(error: unknown) {
  const note = queryFailureNote(error);
  const audit: WrappedSourceAudit[] = [
    ["raid-records", "Event proofs and raid activity", "public.alpha_raid_submissions"],
    ["earned-alpha", "Alpha$ earned from rewards", "alpha_chat_reward_messages + alpha_raid_rewards"],
    ["auction-records", "Auction participation and wins", "alpha_auction_bids joined to alpha_auctions"],
    ["collab-records", "Collab contributions", "public.alpha_collab_submissions"],
    ["launch-posts", "Tracked launch announcement posts", "Tessera announcement records"],
  ].map(([key, label, source]) => ({
    key: key!,
    label: label!,
    state: "unavailable" as const,
    source: source!,
    coverage: "No value was reported because the production database could not be read.",
    exclusions: "Unavailable is not treated as zero.",
    confidence: "unavailable" as const,
    note,
  }));
  return { metrics: {}, totals: {}, audit };
}

function snowflakeBefore(timestampMs: number): string {
  const discordEpoch = 1_420_070_400_000n;
  const timestamp = BigInt(Math.max(0, Math.trunc(timestampMs)));
  return ((timestamp - discordEpoch) << 22n).toString();
}

function memberProfile(member: GuildMember): WrappedMember {
  return {
    id: member.id,
    displayName: member.displayName,
    username: member.user.username,
    avatarUrl: member.displayAvatarURL({ extension: "png", size: 96 }),
    joinedAt: member.joinedAt,
    bot: member.user.bot,
    current: true,
  };
}

async function collectGuildMembers(guild: Guild) {
  try {
    const fetched = await guild.members.fetch();
    return {
      members: [...fetched.values()].map(memberProfile),
      complete: true,
    };
  } catch {
    return {
      members: [...guild.members.cache.values()].map(memberProfile),
      complete: false,
    };
  }
}

export async function collectDiscordHistory(
  client: Client,
  guildId: string,
  start: Date,
  endExclusive: Date,
  progress?: (completedChannels: number, totalChannels: number) => Promise<void>,
): Promise<DiscordActivity> {
  const guild = await client.guilds.fetch(guildId);
  const roster = await collectGuildMembers(guild);
  const audit: WrappedSourceAudit[] = [
    {
      key: "membership-roster",
      label: "Server member roster",
      state: roster.complete ? "complete" : "partial",
      source: "Discord Guild Members API",
      coverage: roster.complete
        ? "All currently retrievable guild members, independent of roles."
        : "Guild member fetch failed; only members already cached by the bot were available.",
      exclusions: "Departed members are included only when retained message or bot records identify them.",
      confidence: roster.complete ? "high" : "low",
    },
  ];
  let channelsFetchComplete = true;
  let channels: TextChannel[] = [];
  try {
    const fetched = await guild.channels.fetch();
    channels = [...fetched.values()]
      .filter(
        (channel) =>
          channel?.type === ChannelType.GuildText ||
          channel?.type === ChannelType.GuildAnnouncement,
      )
      .map((channel) => channel as unknown as TextChannel);
  } catch {
    channelsFetchComplete = false;
    channels = [...guild.channels.cache.values()]
      .filter(
        (channel) =>
          channel.type === ChannelType.GuildText ||
          channel.type === ChannelType.GuildAnnouncement,
      )
      .map((channel) => channel as unknown as TextChannel);
  }
  channels.sort((left, right) => left.id.localeCompare(right.id));
  const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const messages: WrappedMessage[] = [];
  const seenMessages = new Set<string>();
  const inaccessible: string[] = [];
  const cappedChannels: string[] = [];
  const channelCoverage = new Map<string, "complete" | "partial" | "unavailable">();
  let pageBudgetReached = false;

  for (let channelIndex = 0; channelIndex < channels.length; channelIndex++) {
    const channel = channels[channelIndex]!;
    if (messages.length >= wrappedHistoryLimits.totalMessages) {
      pageBudgetReached = true;
      break;
    }
    const permissions = botMember ? channel.permissionsFor(botMember) : null;
    if (
      !permissions?.has(PermissionFlagsBits.ViewChannel) ||
      !permissions.has(PermissionFlagsBits.ReadMessageHistory)
    ) {
      inaccessible.push(channel.id);
      channelCoverage.set(channel.id, "unavailable");
      await progress?.(channelIndex + 1, channels.length);
      continue;
    }

    let before = snowflakeBefore(endExclusive.getTime());
    let channelMessages = 0;
    let reachedStart = false;
    let failed = false;
    try {
      for (let page = 0; page < wrappedHistoryLimits.pagesPerChannel; page++) {
        const result = await channel.messages.fetch({ limit: 100, before });
        if (result.size === 0) {
          reachedStart = true;
          break;
        }
        const ordered = [...result.values()].sort(
          (left, right) => right.createdTimestamp - left.createdTimestamp,
        );
        let oldestId: string | undefined;
        for (const message of ordered) {
          if (!oldestId || message.createdTimestamp < result.get(oldestId)!.createdTimestamp) {
            oldestId = message.id;
          }
          if (message.createdTimestamp < start.getTime()) {
            reachedStart = true;
            continue;
          }
          if (message.createdTimestamp >= endExclusive.getTime()) continue;
          if (message.author.bot || message.webhookId || message.system || seenMessages.has(message.id)) {
            continue;
          }
          if (messages.length >= wrappedHistoryLimits.totalMessages) {
            pageBudgetReached = true;
            break;
          }
          seenMessages.add(message.id);
          channelMessages++;
          messages.push({
            id: message.id,
            userId: message.author.id,
            displayName: message.member?.displayName ?? message.author.username,
            username: message.author.username,
            avatarUrl: message.author.displayAvatarURL({ extension: "png", size: 96 }),
            channelId: message.channelId,
            createdAt: message.createdAt,
            content: message.content,
            authorIsBot: message.author.bot,
            ...(message.mentions.repliedUser && !message.mentions.repliedUser.bot
              ? { replyToUserId: message.mentions.repliedUser.id }
              : message.reference?.messageId
                ? { replyToMessageId: message.reference.messageId }
                : {}),
          } as WrappedMessage);
        }
        if (pageBudgetReached || reachedStart) break;
        before = oldestId ?? ordered.at(-1)!.id;
        if (page === wrappedHistoryLimits.pagesPerChannel - 1) {
          cappedChannels.push(channel.id);
        }
      }
    } catch {
      failed = true;
    }
    if (failed) inaccessible.push(channel.id);
    if (failed) channelCoverage.set(channel.id, "unavailable");
    else if (pageBudgetReached || cappedChannels.includes(channel.id)) {
      channelCoverage.set(channel.id, "partial");
    } else if (channelMessages >= wrappedHistoryLimits.pagesPerChannel * 100 && !reachedStart) {
      cappedChannels.push(channel.id);
      channelCoverage.set(channel.id, "partial");
    } else channelCoverage.set(channel.id, "complete");
    if (pageBudgetReached) break;
    await progress?.(channelIndex + 1, channels.length);
  }

  const authorByMessageId = new Map(messages.map((message) => [message.id, message.userId]));
  for (const message of messages) {
    if (!message.replyToUserId && message.replyToMessageId) {
      const targetId = authorByMessageId.get(message.replyToMessageId);
      if (targetId) message.replyToUserId = targetId;
      delete message.replyToMessageId;
    }
  }
  const hasCoverageGap =
    !channelsFetchComplete ||
    inaccessible.length > 0 ||
    cappedChannels.length > 0 ||
    pageBudgetReached;
  audit.push({
    key: "discord-message-history",
    label: "Server message history",
    state: hasCoverageGap ? "partial" : "complete",
    source: "Discord retained messages in standard text and announcement channels",
    coverage: `Fetched ${messages.length.toLocaleString()} human messages from ${channels.length.toLocaleString()} standard channels for the reporting window.`,
    exclusions: [
      "Bots, webhooks, system messages, threads, forum posts, voice-channel text, deleted messages, and messages outside the reporting window are excluded.",
      inaccessible.length ? `${inaccessible.length} channel(s) were inaccessible or failed to fetch.` : undefined,
      cappedChannels.length ? `${cappedChannels.length} channel(s) reached the per-channel page limit.` : undefined,
      pageBudgetReached ? "The overall history cap was reached." : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    confidence: hasCoverageGap ? "medium" : "high",
    ...(channelsFetchComplete ? {} : { note: "Channel enumeration failed; only cached text channels were included." }),
  });
  for (const [key, channel] of [
    ["alpha-chat-history", wrappedChatChannels.alpha],
    ["wins-history", wrappedChatChannels.wins],
  ] as const) {
    const channelExists = channels.some((candidate) => candidate.id === channel.id);
    const state =
      channelCoverage.get(channel.id) ??
      (pageBudgetReached && channelExists ? "partial" : "unavailable");
    audit.push({
      key,
      label: `${channel.label} message history`,
      state:
        state === "complete" && channelsFetchComplete
          ? "complete"
          : state === "unavailable"
            ? "unavailable"
            : "partial",
      source: `Discord retained message history in channel ${channel.id}`,
      coverage:
        state === "unavailable"
          ? "The configured channel was not found or the bot could not read its history."
          : `Fetched retained human messages in the reporting window from ${channel.label}.`,
      exclusions: "Bots, webhooks, system messages, deleted messages, and messages outside the reporting window are excluded.",
      confidence: state === "complete" && channelsFetchComplete ? "high" : state === "unavailable" ? "unavailable" : "medium",
      ...(state === "unavailable"
        ? { note: "Check that this channel exists and the bot has View Channel and Read Message History." }
        : state === "partial"
          ? {
            note: pageBudgetReached
                ? "The overall history cap prevented a complete read."
                : "The per-channel history page limit was reached; observed results are partial.",
            }
          : {}),
    });
  }
  const historyState = hasCoverageGap ? "partial" : "complete";
  const risingState =
    historyState === "complete" && roster.complete
      ? "complete"
      : historyState === "partial" || roster.members.length > 0
        ? "partial"
        : "unavailable";
  audit.push({
    key: "rising-stars",
    label: "Rising Stars",
    state: risingState,
    source: "Current Discord membership join dates and retrieved message history",
    coverage: "Ranks current 2026 joiners by observed messages per elapsed day since joining.",
    exclusions: "Former members cannot be ranked unless Discord or stored records retain their join date.",
    confidence: risingState === "complete" ? "medium" : risingState === "partial" ? "low" : "unavailable",
  });
  audit.push({
    key: "reply-relationships",
    label: "Community reply connections",
    state: hasCoverageGap ? "partial" : "complete",
    source: "Discord reply references resolved inside retrieved server history",
    coverage: "Counts replies between two identified human authors in retrieved messages.",
    exclusions: "Replies to bots, deleted messages, unavailable targets, and cross-scope targets are omitted.",
    confidence: hasCoverageGap ? "low" : "medium",
  });
  audit.push({
    key: "gm-classification",
    label: "GM Champions",
    state: hasCoverageGap ? "partial" : "complete",
    source: "Retrieved human message content",
    coverage: "First token is exactly GM or Good morning, case-insensitive.",
    exclusions: "Other greetings and messages whose content is unavailable are omitted.",
    confidence: "medium",
  });
  audit.push({
    key: "night-owls",
    label: "Night Owls",
    state: hasCoverageGap ? "partial" : "complete",
    source: "Retrieved human message timestamps",
    coverage: "Messages sent from 00:00 through 05:59 in the configured timezone.",
    exclusions: "Bots and message types excluded from the message-history metric are excluded.",
    confidence: hasCoverageGap ? "medium" : "high",
  });
  return {
    members: roster.members,
    messages,
    memberRosterComplete: roster.complete,
    audit,
  };
}

export async function collectWrappedData(
  client: Client,
  pool: WrappedPool,
  guildId: string,
  start: Date,
  endExclusive: Date,
  timezone: string,
  progress?: (completedChannels: number, totalChannels: number) => Promise<void>,
): Promise<WrappedDataInput> {
  const [discord, stored] = await Promise.all([
    collectDiscordHistory(client, guildId, start, endExclusive, progress),
    loadWrappedStoredMetrics(pool, guildId, start, endExclusive, timezone).catch(
      (error) => unavailableStoredMetrics(error),
    ),
  ]);
  // Database records stay attributed to immutable Discord IDs. The aggregator
  // resolves current profiles and labels former/unavailable profiles as unknown.
  const dataMetrics = stored.metrics;
  const sources = [
    ...discord.audit,
    ...stored.audit,
    {
      key: "giveaway-records",
      label: "Giveaway participation",
      state: "unavailable" as const,
      source: "No giveaway participation or winner ledger exists in the application schema.",
      coverage: "Unavailable for 2026.",
      exclusions: "No values are inferred from chat or unrelated message content.",
      confidence: "unavailable" as const,
      note: "Add an auditable, timestamped giveaway participation source before reporting this metric.",
    },
  ];
  return {
    asOfDate: endExclusive.toISOString().slice(0, 10) === "2027-01-01"
      ? "2026-12-31"
      : new Date(endExclusive.getTime() - 1).toISOString().slice(0, 10),
    timezone,
    members: discord.members,
    messages: discord.messages,
    userMetrics: dataMetrics,
    totals: stored.totals,
    sources,
    memberRosterComplete: discord.memberRosterComplete,
  };
}

