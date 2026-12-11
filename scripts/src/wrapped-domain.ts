export const wrappedYear = 2026;
export const wrappedStart = new Date(Date.UTC(wrappedYear, 0, 1));
export const wrappedFinalDate = "2026-12-31";
export const wrappedNightHours = { start: 0, endExclusive: 6 } as const;

export type WrappedCoverageState = "complete" | "partial" | "unavailable";

export interface WrappedSourceAudit {
  key: string;
  label: string;
  state: WrappedCoverageState;
  source: string;
  coverage: string;
  exclusions: string;
  confidence: "high" | "medium" | "low" | "unavailable";
  note?: string;
}

export interface WrappedMember {
  id: string;
  displayName: string;
  username: string;
  avatarUrl?: string;
  joinedAt?: Date | null;
  bot?: boolean;
  current?: boolean;
}

export interface WrappedMessage {
  id: string;
  userId: string;
  displayName: string;
  username: string;
  avatarUrl?: string;
  channelId: string;
  createdAt: Date;
  content: string;
  replyToUserId?: string;
  replyToMessageId?: string;
  authorIsBot?: boolean;
}

export interface WrappedUserStoredMetrics {
  events?: {
    proofs: number;
    approvedProofs: number;
    activeDays: number;
  };
  earnedAlpha?: number;
  auctionBids?: number;
  auctionWins?: number;
  collabSubmissions?: number;
}

export interface WrappedStoredTotals {
  eventProofs?: number;
  approvedEventProofs?: number;
  earnedAlpha?: number;
  auctionBids?: number;
  auctionWins?: number;
  collabSubmissions?: number;
  launchPosts?: number;
}

export interface WrappedDataInput {
  asOfDate: string;
  timezone: string;
  members: WrappedMember[];
  messages: WrappedMessage[];
  userMetrics: Record<string, WrappedUserStoredMetrics>;
  totals: WrappedStoredTotals;
  sources: WrappedSourceAudit[];
  memberRosterComplete: boolean;
}

export interface WrappedRankEntry {
  member: WrappedMember;
  value: number;
  secondaryValue?: number;
  tertiaryValue?: number;
}

export interface WrappedConnectionEntry {
  first: WrappedMember;
  second: WrappedMember;
  replies: number;
}

export interface WrappedReport {
  year: number;
  asOfDate: string;
  start: Date;
  endExclusive: Date;
  timezone: string;
  members: WrappedMember[];
  totals: {
    messages: number | null;
    activeMembers: number | null;
    eventProofs: number | null;
    approvedEventProofs: number | null;
    winsShared: number | null;
    earnedAlpha: number | null;
    auctionWins: number | null;
    collabSubmissions: number | null;
    launchPosts: number | null;
  };
  rankings: {
    chatLegends: WrappedRankEntry[];
    alphaHunters: WrappedRankEntry[];
    winsWall: WrappedRankEntry[];
    eventWarriors: WrappedRankEntry[];
    gmChampions: WrappedRankEntry[];
    nightOwls: WrappedRankEntry[];
    risingStars: Array<WrappedRankEntry & { activityRate: number }>;
    connections: WrappedConnectionEntry[];
    allYearMembers: WrappedRankEntry[];
    communityMvps: Array<WrappedRankEntry & { score: number }>;
    earnedAlpha: WrappedRankEntry[];
    auctions: WrappedRankEntry[];
    auctionWinners: WrappedRankEntry[];
    collabContributors: WrappedRankEntry[];
  };
  sourceAudit: WrappedSourceAudit[];
}

export function parseWrappedAsOfDate(
  value: string | undefined,
  now = new Date(),
): string {
  if (value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("End date must use YYYY-MM-DD.");
  }
  let date = value;
  if (!date) {
    if (now.getUTCFullYear() < wrappedYear) date = "2026-01-01";
    else if (now.getUTCFullYear() > wrappedYear) date = wrappedFinalDate;
    else date = now.toISOString().slice(0, 10);
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error("End date is not a valid calendar date.");
  }
  if (date < "2026-01-01" || date > wrappedFinalDate) {
    throw new Error("End date must fall within calendar year 2026.");
  }
  return date;
}

export function getWrappedWindow(asOfDate: string) {
  const normalized = parseWrappedAsOfDate(asOfDate);
  const [year, month, day] = normalized.split("-").map(Number);
  return {
    start: new Date(Date.UTC(year!, 0, 1)),
    endExclusive: new Date(Date.UTC(year!, month! - 1, day! + 1)),
  };
}

export function validateWrappedTimeZone(value: string | undefined): string {
  const timezone = value?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(0);
  } catch {
    throw new Error("ALPHA_WRAPPED_TIMEZONE must be a valid IANA timezone.");
  }
  return timezone;
}

function metric(
  metrics: WrappedDataInput["userMetrics"],
  userId: string,
  key: "earnedAlpha" | "auctionBids" | "auctionWins" | "collabSubmissions",
) {
  return metrics[userId]?.[key] ?? 0;
}

function memberComparator(left: WrappedMember, right: WrappedMember) {
  const display = left.displayName.localeCompare(right.displayName, undefined, {
    sensitivity: "base",
  });
  return display || left.id.localeCompare(right.id);
}

function ranked(
  members: WrappedMember[],
  values: Map<string, number>,
  secondary?: Map<string, number>,
  tertiary?: Map<string, number>,
): WrappedRankEntry[] {
  return members
    .map((member) => ({
      member,
      value: values.get(member.id) ?? 0,
      ...(secondary ? { secondaryValue: secondary.get(member.id) ?? 0 } : {}),
      ...(tertiary ? { tertiaryValue: tertiary.get(member.id) ?? 0 } : {}),
    }))
    .filter((entry) => entry.value > 0 || (entry.secondaryValue ?? 0) > 0)
    .sort(
      (left, right) =>
        right.value - left.value ||
        (right.secondaryValue ?? 0) - (left.secondaryValue ?? 0) ||
        memberComparator(left.member, right.member),
    )
    .slice(0, 10);
}

function percentileScores(
  members: WrappedMember[],
  components: Array<Map<string, number>>,
) {
  const score = new Map(members.map((member) => [member.id, 0]));
  if (components.length === 0) return { score, componentCount: 0 };
  for (const values of components) {
    const sorted = members
      .map((member) => ({ id: member.id, value: values.get(member.id) ?? 0 }))
      .sort((left, right) => right.value - left.value || left.id.localeCompare(right.id));
    let start = 0;
    while (start < sorted.length) {
      let end = start + 1;
      while (end < sorted.length && sorted[end]!.value === sorted[start]!.value) end++;
      const averageRank = (start + end - 1) / 2;
      const percentile =
        sorted.length < 2 ? 100 : (100 * (sorted.length - 1 - averageRank)) / (sorted.length - 1);
      for (let index = start; index < end; index++) {
        score.set(sorted[index]!.id, score.get(sorted[index]!.id)! + percentile);
      }
      start = end;
    }
  }
  for (const [userId, total] of score) score.set(userId, total / components.length);
  return { score, componentCount: components.length };
}

function localHour(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Number(parts.find((part) => part.type === "hour")?.value);
}

function stateFor(sources: WrappedSourceAudit[], key: string): WrappedCoverageState {
  return sources.find((source) => source.key === key)?.state ?? "unavailable";
}

export function aggregateWrapped(input: WrappedDataInput): WrappedReport {
  const asOfDate = parseWrappedAsOfDate(input.asOfDate);
  const { start, endExclusive } = getWrappedWindow(asOfDate);
  const timezone = validateWrappedTimeZone(input.timezone);
  const botIds = new Set(input.members.filter((member) => member.bot).map((member) => member.id));
  const seenMessageIds = new Set<string>();
  const uniqueMessages = input.messages.filter((message) => {
    if (seenMessageIds.has(message.id)) return false;
    seenMessageIds.add(message.id);
    return true;
  });
  const messages = uniqueMessages.filter(
    (message) =>
      message.createdAt >= start &&
      message.createdAt < endExclusive &&
      !message.authorIsBot &&
      !botIds.has(message.userId),
  );
  const membersById = new Map<string, WrappedMember>();
  for (const member of input.members) {
    if (!member.bot) membersById.set(member.id, member);
  }
  for (const message of messages) {
    if (!membersById.has(message.userId)) {
      membersById.set(message.userId, {
        id: message.userId,
        displayName: message.displayName || message.username || "Unknown member",
        username: message.username,
        ...(message.avatarUrl ? { avatarUrl: message.avatarUrl } : {}),
      });
    } else {
      const existing = membersById.get(message.userId)!;
      membersById.set(message.userId, {
        ...existing,
        displayName: existing.current ? existing.displayName : message.displayName || existing.displayName,
        username: message.username || existing.username,
        avatarUrl: existing.avatarUrl || message.avatarUrl,
      });
    }
  }
  for (const userId of Object.keys(input.userMetrics)) {
    if (botIds.has(userId)) continue;
    if (!membersById.has(userId)) {
      membersById.set(userId, {
        id: userId,
        displayName: "Unknown member",
        username: "",
      });
    }
  }
  const members = [...membersById.values()].sort(memberComparator);
  const allMessages = new Map<string, number>();
  const alphaMessages = new Map<string, number>();
  const winsMessages = new Map<string, number>();
  const gmMessages = new Map<string, number>();
  const nightMessages = new Map<string, number>();
  const monthly = new Map<string, Set<number>>();
  const userDates = new Map<string, Set<string>>();
  const messageAuthors = new Map(messages.map((message) => [message.id, message.userId]));
  const connections = new Map<string, number>();

  for (const message of messages) {
    allMessages.set(message.userId, (allMessages.get(message.userId) ?? 0) + 1);
    if (message.channelId === "1510311541403287593") {
      alphaMessages.set(message.userId, (alphaMessages.get(message.userId) ?? 0) + 1);
    }
    if (message.channelId === "1510671295401033738") {
      winsMessages.set(message.userId, (winsMessages.get(message.userId) ?? 0) + 1);
    }
    if (/^\s*(?:gm|good morning)(?:$|[\s!,.])/i.test(message.content)) {
      gmMessages.set(message.userId, (gmMessages.get(message.userId) ?? 0) + 1);
    }
    const hour = localHour(message.createdAt, timezone);
    if (hour >= wrappedNightHours.start && hour < wrappedNightHours.endExclusive) {
      nightMessages.set(message.userId, (nightMessages.get(message.userId) ?? 0) + 1);
    }
    const month = message.createdAt.getUTCMonth();
    const monthSet = monthly.get(message.userId) ?? new Set<number>();
    monthSet.add(month);
    monthly.set(message.userId, monthSet);
    const dateSet = userDates.get(message.userId) ?? new Set<string>();
    dateSet.add(message.createdAt.toISOString().slice(0, 10));
    userDates.set(message.userId, dateSet);
    const replyTargetId =
      message.replyToUserId ??
      (message.replyToMessageId ? messageAuthors.get(message.replyToMessageId) : undefined);
    if (replyTargetId && replyTargetId !== message.userId) {
      const targetId = replyTargetId;
      const pair = [message.userId, targetId].sort().join(":");
      connections.set(pair, (connections.get(pair) ?? 0) + 1);
    }
  }

  const eventProofValues = new Map<string, number>();
  const eventDayValues = new Map<string, number>();
  const approvedProofValues = new Map<string, number>();
  const earnedValues = new Map<string, number>();
  const auctionBidValues = new Map<string, number>();
  const auctionWinValues = new Map<string, number>();
  const collabValues = new Map<string, number>();
  for (const member of members) {
    const stored = input.userMetrics[member.id];
    if (stored?.events) {
      eventProofValues.set(member.id, stored.events.proofs);
      approvedProofValues.set(member.id, stored.events.approvedProofs);
      eventDayValues.set(member.id, stored.events.activeDays);
    }
    earnedValues.set(member.id, metric(input.userMetrics, member.id, "earnedAlpha"));
    auctionBidValues.set(member.id, metric(input.userMetrics, member.id, "auctionBids"));
    auctionWinValues.set(member.id, metric(input.userMetrics, member.id, "auctionWins"));
    collabValues.set(member.id, metric(input.userMetrics, member.id, "collabSubmissions"));
  }

  const currentTime = endExclusive.getTime();
  const risingStars = members
    .filter((member) => member.joinedAt && member.joinedAt >= start && member.joinedAt < endExclusive)
    .map((member) => {
      const count = allMessages.get(member.id) ?? 0;
      const elapsedDays = Math.max(
        1,
        (currentTime - Math.max(member.joinedAt!.getTime(), start.getTime())) / 86_400_000,
      );
      return { member, value: count, activityRate: count / elapsedDays };
    })
    .filter((entry) => entry.value > 0)
    .sort(
      (left, right) =>
        right.activityRate - left.activityRate ||
        right.value - left.value ||
        memberComparator(left.member, right.member),
    )
    .slice(0, 10);

  const readyForAllMonths = asOfDate === wrappedFinalDate;
  const sourceAudit = [...input.sources];
  const messageCoverage = stateFor(sourceAudit, "discord-message-history");
  sourceAudit.push(
    readyForAllMonths
      ? {
          key: "all-year-members",
          label: "All-Year Members",
          state: messageCoverage,
          source: "Accessible server message history by UTC calendar month",
          coverage: "Requires at least one observed human message in each of the 12 UTC calendar months.",
          exclusions: "Historical messages outside readable retained channels cannot count toward a month.",
          confidence: messageCoverage === "complete" ? "high" : messageCoverage === "partial" ? "low" : "unavailable",
          ...(messageCoverage === "partial" ? { note: "Observed all-month activity is provisional because some history was not available." } : {}),
        }
      : {
          key: "all-year-members",
          label: "All-Year Members",
          state: "unavailable",
          source: "Accessible server message history",
          coverage: `Only through ${asOfDate}; all 12 calendar months are not complete.`,
          exclusions: "No member is represented as an all-year member before the full year ends.",
          confidence: "unavailable",
          note: "Generate again after December 31, 2026 for the final 12-month result.",
        },
  );
  const sourceAvailable = (key: string) =>
    stateFor(sourceAudit, key) !== "unavailable";
  const mvpComponents: Array<Map<string, number>> = [];
  if (sourceAvailable("discord-message-history")) mvpComponents.push(allMessages);
  if (sourceAvailable("raid-records")) mvpComponents.push(eventProofValues);
  if (sourceAvailable("earned-alpha")) mvpComponents.push(earnedValues);
  if (sourceAvailable("auction-records")) mvpComponents.push(auctionWinValues);
  if (sourceAvailable("collab-records")) mvpComponents.push(collabValues);
  const mvp = percentileScores(members, mvpComponents);
  const anyMvpActivity = mvpComponents.some((component) =>
    [...component.values()].some((value) => value > 0),
  );
  const mvpSourceStates = [
    stateFor(sourceAudit, "membership-roster"),
    sourceAvailable("discord-message-history") ? stateFor(sourceAudit, "discord-message-history") : undefined,
    sourceAvailable("raid-records") ? stateFor(sourceAudit, "raid-records") : undefined,
    sourceAvailable("earned-alpha") ? stateFor(sourceAudit, "earned-alpha") : undefined,
    sourceAvailable("auction-records") ? stateFor(sourceAudit, "auction-records") : undefined,
    sourceAvailable("collab-records") ? stateFor(sourceAudit, "collab-records") : undefined,
  ].filter((state): state is WrappedCoverageState => Boolean(state));
  sourceAudit.push({
    key: "community-mvps",
    label: "Community MVPs",
    state:
      mvpComponents.length === 0
        ? "unavailable"
        : mvpSourceStates.every((state) => state === "complete")
          ? "complete"
          : "partial",
    source: "Equal-weight mean of percentile ranks across available source components.",
    coverage: mvpComponents.length
      ? `${mvpComponents.length} component(s): human messages, event proofs, earned Alpha$, auction wins, and collab submissions where available.`
      : "No verified source component was available.",
    exclusions: "Unavailable components are omitted for every member; roles do not affect eligibility.",
    confidence:
      mvpComponents.length === 0
        ? "unavailable"
        : mvpSourceStates.every((state) => state === "complete")
          ? "high"
          : "medium",
    ...(mvpComponents.length === 0 ? { note: "No MVP score was generated." } : {}),
  });

  const memberById = new Map(members.map((member) => [member.id, member]));
  const connectionEntries: WrappedConnectionEntry[] = [...connections]
    .map(([pair, replies]) => {
      const [firstId, secondId] = pair.split(":");
      const first = memberById.get(firstId!);
      const second = memberById.get(secondId!);
      return first && second ? { first, second, replies } : undefined;
    })
    .filter((entry): entry is WrappedConnectionEntry => Boolean(entry))
    .sort((left, right) => right.replies - left.replies || memberComparator(left.first, right.first))
    .slice(0, 10);
  const allYear = readyForAllMonths
    ? ranked(
        members,
        new Map(
          members
            .filter((member) => (monthly.get(member.id)?.size ?? 0) === 12)
            .map((member) => [member.id, 12]),
        ),
      )
    : [];
  const mvpRankings = members
    .map((member) => ({ member, value: mvp.score.get(member.id) ?? 0, score: mvp.score.get(member.id) ?? 0 }))
    .filter((entry) => anyMvpActivity && entry.score > 0)
    .sort((left, right) => right.score - left.score || memberComparator(left.member, right.member))
    .slice(0, 10);
  const knownTotal = (key: keyof WrappedStoredTotals) =>
    sourceAvailable(key === "earnedAlpha" ? "earned-alpha" : key === "eventProofs" || key === "approvedEventProofs" ? "raid-records" : key === "auctionBids" || key === "auctionWins" ? "auction-records" : key === "collabSubmissions" ? "collab-records" : "launch-posts")
      ? input.totals[key] ?? 0
      : null;

  const historyState = stateFor(sourceAudit, "discord-message-history");
  const winsState = stateFor(sourceAudit, "wins-history");
  return {
    year: wrappedYear,
    asOfDate,
    start,
    endExclusive,
    timezone,
    members,
    totals: {
      messages: historyState === "unavailable" ? null : messages.length,
      activeMembers: historyState === "unavailable" ? null : new Set(messages.map((message) => message.userId)).size,
      eventProofs: knownTotal("eventProofs"),
      approvedEventProofs: knownTotal("approvedEventProofs"),
      winsShared:
        winsState === "unavailable"
          ? null
          : messages.filter((message) => message.channelId === "1510671295401033738").length,
      earnedAlpha: knownTotal("earnedAlpha"),
      auctionWins: knownTotal("auctionWins"),
      collabSubmissions: knownTotal("collabSubmissions"),
      launchPosts: knownTotal("launchPosts"),
    },
    rankings: {
      chatLegends: ranked(members, allMessages),
      alphaHunters: ranked(members, alphaMessages),
      winsWall: ranked(members, winsMessages),
      eventWarriors: ranked(members, eventProofValues, eventDayValues, approvedProofValues),
      gmChampions: ranked(members, gmMessages),
      nightOwls: ranked(members, nightMessages),
      risingStars,
      connections: connectionEntries,
      allYearMembers: allYear,
      communityMvps: mvpRankings,
      earnedAlpha: ranked(members, earnedValues),
      auctions: ranked(members, auctionBidValues),
      auctionWinners: ranked(members, auctionWinValues),
      collabContributors: ranked(members, collabValues),
    },
    sourceAudit,
  };
}

export function buildWrappedMethodology(report: WrappedReport) {
  const auditLines = report.sourceAudit.map((source) => {
    const lines = [
      `## ${source.label}`,
      `- Status: ${source.state}; confidence: ${source.confidence}.`,
      `- Source: ${source.source}.`,
      `- Coverage: ${source.coverage}.`,
      `- Exclusions: ${source.exclusions}.`,
    ];
    if (source.note) lines.push(`- Note: ${source.note}.`);
    return lines.join("\n");
  });
  return [
    `# AlphaCollective Wrapped ${report.year}`,
    "",
    `Reporting window: ${report.start.toISOString()} through ${new Date(report.endExclusive.getTime() - 1).toISOString()} (inclusive).`,
    `As of date: ${report.asOfDate}. Night Owl timezone: ${report.timezone}; hours ${String(wrappedNightHours.start).padStart(2, "0")}:00–${String(wrappedNightHours.endExclusive - 1).padStart(2, "0")}:59.`,
    `Member scope: the union of the fetched current server roster and human users observed in retained historical message or bot records. Roles do not affect inclusion; bots are excluded from human leaderboards.`,
    "Deleted Discord messages and departed members with no retained activity record cannot be reconstructed.",
    "",
    "Community MVP score: equal-weight mean of percentile ranks across each available component: accessible human messages, event proof submissions, earned Alpha$ from chat/raid reward records, auction wins, and collab submissions. Missing sources are omitted for every member rather than treated as zero. Each measured source contributes zero for members with no records. Ties use display name then Discord user ID.",
    "",
    "Event Warriors rank by proof submissions, then distinct active event days. Approved proofs are separately identified as verified completions.",
    "GM Champions count messages whose first token is exactly “GM” or “Good morning” (case-insensitive).",
    "Community Connections count observed replies between two different human members when Discord reply metadata resolves the target.",
    "Rising Stars include current members whose current server join date is in 2026 and who sent at least one observed message. Activity rate is observed messages divided by elapsed days since joining, with a one-day minimum.",
    "",
    "## Metrics and source coverage",
    "",
    ...auditLines,
    "",
    "## Unavailable source",
    "- Giveaway participation is unavailable: no giveaway participation or winner table/feature exists in the inspected bot schema. Add an auditable, timestamped source before including it in a later Wrapped.",
  ].join("\n");
}
