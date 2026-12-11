import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import sharp from "sharp";
import type {
  WrappedConnectionEntry,
  WrappedMember,
  WrappedRankEntry,
  WrappedReport,
  WrappedSourceAudit,
} from "./wrapped-domain";
import { buildWrappedMethodology } from "./wrapped-domain";

export const wrappedImageSize = { width: 1080, height: 1350 } as const;

export const wrappedBrandColors = {
  black: "#000000",
  red: "#E90000",
  silver: "#D8D8D8",
  white: "#FFFFFF",
  charcoal: "#111214",
  muted: "#A7A9AE",
} as const;

interface WrappedImage {
  fileName: string;
  title: string;
  buffer: Buffer;
}

interface WrappedPage {
  fileName: string;
  title: string;
  subtitle: string;
  sourceKey: string;
  rows?: Array<{
    member: WrappedMember;
    value: string;
    detail?: string;
    secondaryMember?: WrappedMember;
  }>;
  emptyReason?: string;
  statValue?: string;
  overview?: true;
  methodology?: true;
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function integer(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

function dateLabel(report: WrappedReport) {
  return `${report.start.toISOString().slice(0, 10)} — ${new Date(report.endExclusive.getTime() - 1).toISOString().slice(0, 10)}`;
}

function auditFor(report: WrappedReport, key: string): WrappedSourceAudit {
  return report.sourceAudit.find((source) => source.key === key) ?? {
    key,
    label: key,
    state: "unavailable",
    source: "No verified source.",
    coverage: "Unavailable.",
    exclusions: "No values are inferred.",
    confidence: "unavailable",
    note: "This source was not present in the collected snapshot.",
  };
}

function renderedMetric(value: number | null, state: WrappedSourceAudit["state"]) {
  if (value === null || state === "unavailable") return "Unavailable";
  return state === "partial" ? `${integer(value)}*` : integer(value);
}

function rankingRows(entries: WrappedRankEntry[]) {
  return entries.map((entry) => ({
    member: entry.member,
    value: integer(entry.value),
    ...(entry.secondaryValue !== undefined
      ? { detail: `${integer(entry.secondaryValue)} active days` }
      : {}),
  }));
}

function buildPages(report: WrappedReport): WrappedPage[] {
  const pages: WrappedPage[] = [
    {
      fileName: "01-community-overview.png",
      title: "Community Overview",
      subtitle: "The year, counted from records we can verify.",
      sourceKey: "discord-message-history",
      overview: true,
    },
    {
      fileName: "02-chat-legends.png",
      title: "Chat Legends",
      subtitle: "Top 10 by human messages across readable standard text channels.",
      sourceKey: "discord-message-history",
      rows: rankingRows(report.rankings.chatLegends),
      emptyReason: "No attributable human messages were found in the available history.",
    },
    {
      fileName: "03-alpha-hunters.png",
      title: "Alpha Hunters",
      subtitle: "Top 10 in the confirmed Alpha Chat channel.",
      sourceKey: "alpha-chat-history",
      rows: rankingRows(report.rankings.alphaHunters),
      emptyReason: "No attributable human messages were found in Alpha Chat.",
    },
    {
      fileName: "04-wins-wall.png",
      title: "Wins Wall",
      subtitle: "Top 10 in the confirmed Alpha Wins channel.",
      sourceKey: "wins-history",
      rows: rankingRows(report.rankings.winsWall),
      emptyReason: "No attributable human messages were found in Alpha Wins.",
    },
    {
      fileName: "05-event-warriors.png",
      title: "Event Warriors",
      subtitle: "Proof submissions, approved completions, and active event days.",
      sourceKey: "raid-records",
      rows: report.rankings.eventWarriors.map((entry) => ({
        member: entry.member,
        value: integer(entry.value),
        detail: `${integer(entry.tertiaryValue ?? 0)} approved · ${integer(entry.secondaryValue ?? 0)} active days`,
      })),
      emptyReason: "No event-proof records were found for this period.",
    },
    {
      fileName: "06-gm-champions.png",
      title: "GM Champions",
      subtitle: "Messages beginning with “GM” or “Good morning”.",
      sourceKey: "gm-classification",
      rows: rankingRows(report.rankings.gmChampions),
      emptyReason: "No messages matched the exact greeting rule in available history.",
    },
    {
      fileName: "07-night-owls.png",
      title: "Night Owls",
      subtitle: `Messages sent 00:00–05:59 in ${report.timezone}.`,
      sourceKey: "night-owls",
      rows: rankingRows(report.rankings.nightOwls),
      emptyReason: "No night-hour messages were found in the available history.",
    },
    {
      fileName: "08-rising-stars.png",
      title: "Rising Stars",
      subtitle: "Current 2026 joiners ranked by observed messages per elapsed day.",
      sourceKey: "rising-stars",
      rows: report.rankings.risingStars.map((entry) => ({
        member: entry.member,
        value: `${entry.activityRate.toFixed(1)}/day`,
        detail: `${integer(entry.value)} observed messages`,
      })),
      emptyReason: "No current 2026 joiners with observed messages were found.",
    },
    {
      fileName: "09-community-connections.png",
      title: "Community Connections",
      subtitle: "Most observed replies between two human members.",
      sourceKey: "reply-relationships",
      rows: report.rankings.connections.map((entry: WrappedConnectionEntry) => ({
        member: entry.first,
        secondaryMember: entry.second,
        value: integer(entry.replies),
        detail: "resolved replies",
      })),
      emptyReason: "No human-to-human replies could be attributed in the available history.",
    },
    {
      fileName: "10-all-year-members.png",
      title: "All-Year Members",
      subtitle: "Members active in every calendar month of 2026.",
      sourceKey: "all-year-members",
      rows: rankingRows(report.rankings.allYearMembers),
      emptyReason:
        report.asOfDate === "2026-12-31"
          ? "No members were observed in all 12 calendar months."
          : `Not final yet: this report ends ${report.asOfDate}. All 12 months are required.`,
    },
    {
      fileName: "11-community-mvps.png",
      title: "Community MVPs",
      subtitle: "Equal-weight percentile score across available activity sources.",
      sourceKey: "community-mvps",
      rows: report.rankings.communityMvps.map((entry) => ({
        member: entry.member,
        value: `${entry.score.toFixed(1)} pts`,
        detail: "equal-weight percentile score",
      })),
      emptyReason: "No verified activity source had usable records for an MVP score.",
    },
  ];
  const nextFileName = (suffix: string) =>
    `${String(pages.length + 1).padStart(2, "0")}-${suffix}.png`;

  const raidSource = auditFor(report, "raid-records");
  if (raidSource.state !== "unavailable") {
    pages.push({
      fileName: nextFileName("raid-activity"),
      title: "Raid Activity",
      subtitle: "Proof submissions and approved completions from stored raid records.",
      sourceKey: "raid-records",
      rows: report.rankings.eventWarriors.map((entry) => ({
        member: entry.member,
        value: `${integer(entry.secondaryValue ?? 0)} event days`,
        detail: `${integer(entry.value)} submitted proofs`,
      })),
      emptyReason: "No raid proof records were found for this period.",
    });
  }
  const earnedSource = auditFor(report, "earned-alpha");
  if (earnedSource.state !== "unavailable") {
    pages.push({
      fileName: nextFileName("alpha-earned"),
      title: "Alpha$ Earned",
      subtitle: "Recorded chat and raid reward credits; balances and transfers excluded.",
      sourceKey: "earned-alpha",
      rows: report.rankings.earnedAlpha.map((entry) => ({
        member: entry.member,
        value: `${integer(entry.value)} Alpha$`,
      })),
      emptyReason: "No recorded chat or raid reward credits were found for this period.",
    });
  }
  const auctionSource = auditFor(report, "auction-records");
  if (auctionSource.state !== "unavailable") {
    pages.push({
      fileName: nextFileName("auction-participation"),
      title: "Auction Participants",
      subtitle: "Top 10 by stored auction entries, with settled wins shown.",
      sourceKey: "auction-records",
      rows: report.rankings.auctions.map((entry) => ({
        member: entry.member,
        value: `${integer(entry.value)} entries`,
        detail: `${integer(report.rankings.auctionWinners.find((winner) => winner.member.id === entry.member.id)?.value ?? 0)} wins`,
      })),
      emptyReason: "No auction bids or settled wins were found for this period.",
    });
    pages.push({
      fileName: nextFileName("auction-winners"),
      title: "Auction Winners",
      subtitle: "Top 10 by settled auction wins.",
      sourceKey: "auction-records",
      rows: rankingRows(report.rankings.auctionWinners),
      emptyReason: "No settled auction wins were found for this period.",
    });
  }
  const collabSource = auditFor(report, "collab-records");
  if (collabSource.state !== "unavailable") {
    pages.push({
      fileName: nextFileName("collab-contributions"),
      title: "Collab Contributions",
      subtitle: "Submitted project collaborations, attributed to the original submitter.",
      sourceKey: "collab-records",
      rows: rankingRows(report.rankings.collabContributors),
      emptyReason: "No collab submissions were found for this period.",
    });
  }
  const launchSource = auditFor(report, "launch-posts");
  if (launchSource.state !== "unavailable") {
    pages.push({
      fileName: nextFileName("launch-posts"),
      title: "Tracked Launch Posts",
      subtitle: "Recorded Tessera daily and project announcement message IDs.",
      sourceKey: "launch-posts",
      statValue: renderedMetric(report.totals.launchPosts, launchSource.state),
      emptyReason: "No tracked launch announcement message IDs were found.",
    });
  }
  pages.push({
    fileName: `${String(pages.length + 1).padStart(2, "0")}-data-coverage.png`,
    title: "Data Coverage",
    subtitle: "What this edition can support—and what it cannot claim.",
    sourceKey: "membership-roster",
    methodology: true,
  });
  return pages;
}

function statusLabel(source: WrappedSourceAudit) {
  if (source.state === "complete") return "VERIFIED SOURCE";
  if (source.state === "partial") return "PARTIAL COVERAGE";
  return "UNAVAILABLE";
}

function statusColor(source: WrappedSourceAudit) {
  return source.state === "unavailable" ? wrappedBrandColors.silver : wrappedBrandColors.red;
}

function footerText(source: WrappedSourceAudit, report: WrappedReport) {
  const confidence = `Confidence: ${source.confidence}.`;
  const note = source.note?.slice(0, 140);
  return [
    `${source.coverage}`,
    source.state === "partial" ? "Observed results only; do not read these as full-year totals." : undefined,
    note,
    confidence,
    `As of ${report.asOfDate} · ${report.timezone}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function svgText(
  x: number,
  y: number,
  text: string,
  size: number,
  fill: string = wrappedBrandColors.white,
  weight: number | string = 500,
  anchor = "start",
) {
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" font-family="Arial, Helvetica, sans-serif">${escapeXml(text)}</text>`;
}

function safeShort(value: string, max = 36) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function overviewCards(report: WrappedReport) {
  const messageAudit = auditFor(report, "discord-message-history");
  const values: Array<{ label: string; value: string; source: WrappedSourceAudit }> = [
    { label: "HUMAN MESSAGES", value: renderedMetric(report.totals.messages, messageAudit.state), source: messageAudit },
    { label: "ACTIVE MEMBERS", value: renderedMetric(report.totals.activeMembers, messageAudit.state), source: messageAudit },
    { label: "EVENT PROOFS", value: renderedMetric(report.totals.eventProofs, auditFor(report, "raid-records").state), source: auditFor(report, "raid-records") },
    { label: "APPROVED PROOFS", value: renderedMetric(report.totals.approvedEventProofs, auditFor(report, "raid-records").state), source: auditFor(report, "raid-records") },
    {
      label: "WINS SHARED",
      value: renderedMetric(report.totals.winsShared, auditFor(report, "wins-history").state),
      source: auditFor(report, "wins-history"),
    },
    { label: "ALPHA$ EARNED", value: renderedMetric(report.totals.earnedAlpha, auditFor(report, "earned-alpha").state), source: auditFor(report, "earned-alpha") },
    { label: "AUCTION WINS", value: renderedMetric(report.totals.auctionWins, auditFor(report, "auction-records").state), source: auditFor(report, "auction-records") },
    { label: "COLLAB SUBMISSIONS", value: renderedMetric(report.totals.collabSubmissions, auditFor(report, "collab-records").state), source: auditFor(report, "collab-records") },
    { label: "TRACKED LAUNCH POSTS", value: renderedMetric(report.totals.launchPosts, auditFor(report, "launch-posts").state), source: auditFor(report, "launch-posts") },
  ];
  return values;
}

function renderOverview(report: WrappedReport, logoUri: string, pageNumber: number, totalPages: number) {
  const cards = overviewCards(report)
    .map((card, index) => {
      const column = index % 2;
      const row = Math.floor(index / 2);
      const x = 70 + column * 485;
      const y = 355 + row * 164;
      return [
        `<rect x="${x}" y="${y}" width="445" height="138" rx="18" fill="${wrappedBrandColors.charcoal}" stroke="#292A2D" stroke-width="2"/>`,
        `<rect x="${x}" y="${y}" width="8" height="138" rx="4" fill="${statusColor(card.source)}"/>`,
        svgText(x + 25, y + 38, card.label, 18, wrappedBrandColors.silver, 700),
        svgText(x + 25, y + 91, card.value, 40, wrappedBrandColors.white, 700),
        svgText(x + 25, y + 119, statusLabel(card.source), 12, statusColor(card.source), 700),
      ].join("");
    })
    .join("");
  const partial = report.sourceAudit.some((source) => source.state !== "complete");
  const callout = partial
    ? "This provisional edition separates partial coverage from zero."
    : "Every displayed total comes from an identified source.";
  return baseSvg(
    report,
    logoUri,
    pageNumber,
    totalPages,
    `<g>${cards}</g>${svgText(70, 1195, callout, 22, wrappedBrandColors.silver, 600)}`,
    "Community Overview",
    "2026, as counted from retained and verified sources.",
  );
}

function renderRanking(
  page: WrappedPage,
  report: WrappedReport,
  logoUri: string,
  pageNumber: number,
  totalPages: number,
  avatars: Map<string, string>,
) {
  const source = auditFor(report, page.sourceKey);
  let content = "";
  if (source.state === "unavailable") {
    content = [
      `<rect x="70" y="405" width="940" height="300" rx="26" fill="${wrappedBrandColors.charcoal}" stroke="#292A2D" stroke-width="2"/>`,
      svgText(540, 510, "UNAVAILABLE", 36, wrappedBrandColors.silver, 700, "middle"),
      svgText(540, 565, safeShort(source.note ?? "No verified source was available.", 80), 18, wrappedBrandColors.muted, 500, "middle"),
      svgText(540, 615, safeShort(source.exclusions, 94), 16, wrappedBrandColors.muted, 400, "middle"),
    ].join("");
  } else if (page.overview) {
    content = renderOverview(report, logoUri, pageNumber, totalPages);
  } else if (page.methodology) {
    const rows = report.sourceAudit.slice(0, 10).map((item, index) => {
      const y = 355 + index * 72;
      return [
        `<rect x="70" y="${y}" width="940" height="58" rx="14" fill="${index % 2 ? "#121315" : "#191A1D"}"/>`,
        svgText(95, y + 24, safeShort(item.label, 42), 17, wrappedBrandColors.white, 600),
        svgText(95, y + 46, safeShort(item.coverage, 92), 13, wrappedBrandColors.muted, 400),
        svgText(985, y + 35, statusLabel(item), 12, statusColor(item), 700, "end"),
      ].join("");
    });
    content = rows.join("") + svgText(70, 1125, "Full source, exclusions, and scoring rules are in the pack’s methodology file.", 16, wrappedBrandColors.silver, 500);
  } else if (page.statValue !== undefined) {
    content = [
      `<rect x="70" y="405" width="940" height="290" rx="26" fill="${wrappedBrandColors.charcoal}" stroke="#292A2D" stroke-width="2"/>`,
      svgText(540, 510, page.statValue, 56, wrappedBrandColors.white, 800, "middle"),
      svgText(540, 565, statusLabel(source), 16, statusColor(source), 700, "middle"),
      svgText(540, 625, safeShort(source.coverage, 82), 17, wrappedBrandColors.silver, 500, "middle"),
    ].join("");
  } else {
    const rows = page.rows ?? [];
    if (rows.length === 0) {
      content = [
        `<rect x="70" y="405" width="940" height="230" rx="26" fill="${wrappedBrandColors.charcoal}" stroke="#292A2D" stroke-width="2"/>`,
        svgText(540, 505, "NO VERIFIED RESULTS", 27, wrappedBrandColors.silver, 700, "middle"),
        svgText(540, 555, safeShort(page.emptyReason ?? "No records were found.", 88), 17, wrappedBrandColors.muted, 400, "middle"),
      ].join("");
    } else {
      const maxValue = Math.max(
        ...rows.map((row) => {
          const parsed = Number(row.value.replaceAll(/[^\d.]/g, ""));
          return Number.isFinite(parsed) ? parsed : 0;
        }),
        1,
      );
      content = rows
        .map((row, index) => {
          const y = 346 + index * 84;
          const avatar = avatars.get(row.member.id);
          const barValue = Number(row.value.replaceAll(/[^\d.]/g, ""));
          const barWidth = Math.max(12, Math.round((Math.min(barValue, maxValue) / maxValue) * 260));
          const avatarMark = avatar
            ? `<image href="${avatar}" x="94" y="${y + 8}" width="58" height="58" clip-path="url(#circleAvatar)"/>`
            : `<circle cx="123" cy="${y + 37}" r="29" fill="#292A2D"/>${svgText(123, y + 44, (row.member.displayName || "?").slice(0, 1).toUpperCase(), 22, wrappedBrandColors.silver, 700, "middle")}`;
          const rightLabel = row.secondaryMember
            ? `${safeShort(row.secondaryMember.displayName, 22)} · ${row.value}`
            : row.value;
          return [
            `<rect x="70" y="${y}" width="940" height="76" rx="16" fill="${index % 2 ? "#111214" : "#17181B"}"/>`,
            svgText(91, y + 46, String(index + 1).padStart(2, "0"), 17, wrappedBrandColors.red, 700),
            avatarMark,
            svgText(176, y + 31, safeShort(row.member.displayName, 35), 20, wrappedBrandColors.white, 700),
            svgText(176, y + 56, safeShort(row.member.username ? `@${row.member.username}` : "username unavailable", 35), 14, wrappedBrandColors.muted, 400),
            `<rect x="560" y="${y + 28}" width="260" height="12" rx="6" fill="#2C2D31"/>`,
            `<rect x="560" y="${y + 28}" width="${barWidth}" height="12" rx="6" fill="${wrappedBrandColors.red}"/>`,
            svgText(980, y + 36, safeShort(rightLabel, 25), 18, wrappedBrandColors.white, 700, "end"),
            row.detail ? svgText(980, y + 60, safeShort(row.detail, 36), 12, wrappedBrandColors.muted, 400, "end") : "",
          ].join("");
        })
        .join("");
    }
  }
  const footer = footerText(source, report);
  return baseSvg(
    report,
    logoUri,
    pageNumber,
    totalPages,
    content,
    page.title,
    page.subtitle,
    footer,
  );
}

function baseSvg(
  report: WrappedReport,
  logoUri: string,
  pageNumber: number,
  totalPages: number,
  content: string,
  title: string,
  subtitle: string,
  footer?: string,
) {
  const reportDate = dateLabel(report);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${wrappedImageSize.width}" height="${wrappedImageSize.height}" viewBox="0 0 ${wrappedImageSize.width} ${wrappedImageSize.height}">
  <defs>
    <linearGradient id="topGlow" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${wrappedBrandColors.red}" stop-opacity=".32"/><stop offset="100%" stop-color="${wrappedBrandColors.black}" stop-opacity="0"/></linearGradient>
    <clipPath id="circleAvatar"><circle cx="123" cy="37" r="29"/></clipPath>
    <clipPath id="logoClip"><circle cx="930" cy="145" r="90"/></clipPath>
  </defs>
  <rect width="1080" height="1350" fill="${wrappedBrandColors.black}"/>
  <path d="M0 0H1080V300C790 240 370 370 0 310Z" fill="url(#topGlow)"/>
  <rect x="0" y="0" width="1080" height="10" fill="${wrappedBrandColors.red}"/>
  <rect x="70" y="73" width="6" height="86" rx="3" fill="${wrappedBrandColors.red}"/>
  <image href="${logoUri}" x="830" y="38" width="200" height="200" preserveAspectRatio="xMidYMid slice" clip-path="url(#logoClip)"/>
  ${svgText(95, 97, "ALPHACOLLECTIVE", 15, wrappedBrandColors.silver, 700)}
  ${svgText(95, 179, title.toUpperCase(), 44, wrappedBrandColors.white, 800)}
  ${svgText(95, 220, safeShort(subtitle, 76), 19, wrappedBrandColors.silver, 500)}
  ${svgText(95, 258, reportDate, 14, wrappedBrandColors.muted, 500)}
  ${content}
  <line x1="70" y1="1222" x2="1010" y2="1222" stroke="#292A2D" stroke-width="2"/>
  ${footer ? svgText(70, 1252, safeShort(footer, 110), 12, wrappedBrandColors.muted, 400) : ""}
  ${svgText(70, 1310, `ALPHACOLLECTIVE WRAPPED ${report.year}`, 13, wrappedBrandColors.silver, 700)}
  ${svgText(1010, 1310, `${String(pageNumber).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`, 13, wrappedBrandColors.silver, 700, "end")}
  </svg>`;
}

async function logoDataUri() {
  const filePath = fileURLToPath(new URL("../assets/alphacollective-mark.png", import.meta.url));
  const buffer = await readFile(filePath);
  const resized = await sharp(buffer).resize(256, 256, { fit: "cover", position: "attention" }).png().toBuffer();
  return `data:image/png;base64,${resized.toString("base64")}`;
}

async function avatarData(member: WrappedMember): Promise<string | undefined> {
  if (!member.avatarUrl) return undefined;
  let url: URL;
  try {
    url = new URL(member.avatarUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname)) {
    return undefined;
  }
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(4_000),
      redirect: "error",
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return undefined;
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > 2_000_000) return undefined;
    const source = Buffer.from(await response.arrayBuffer());
    if (source.byteLength > 2_000_000) return undefined;
    const png = await sharp(source).resize(96, 96, { fit: "cover" }).png().toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return undefined;
  }
}

export async function renderWrappedImagePack(report: WrappedReport) {
  const pages = buildPages(report);
  const avatarMembers = new Map<string, WrappedMember>();
  for (const page of pages) {
    for (const row of page.rows ?? []) {
      avatarMembers.set(row.member.id, row.member);
      if (row.secondaryMember) avatarMembers.set(row.secondaryMember.id, row.secondaryMember);
    }
  }
  const avatarEntries: Array<readonly [string, string | undefined]> = [];
  const avatarList = [...avatarMembers];
  for (let offset = 0; offset < avatarList.length; offset += 8) {
    avatarEntries.push(
      ...(await Promise.all(
        avatarList
          .slice(offset, offset + 8)
          .map(async ([id, member]) => [id, await avatarData(member)] as const),
      )),
    );
  }
  const avatars = new Map(
    avatarEntries.filter((entry): entry is readonly [string, string] => Boolean(entry[1])),
  );
  const logoUri = await logoDataUri();
  const images: WrappedImage[] = [];
  for (const [index, page] of pages.entries()) {
    const svg = page.overview
      ? renderOverview(report, logoUri, index + 1, pages.length)
      : renderRanking(page, report, logoUri, index + 1, pages.length, avatars);
    const buffer = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
    images.push({ fileName: page.fileName, title: page.title, buffer });
  }
  const methodology = buildWrappedMethodology(report);
  const manifest = {
    product: "AlphaCollective Wrapped",
    year: report.year,
    asOfDate: report.asOfDate,
    timezone: report.timezone,
    periodStartInclusive: report.start.toISOString(),
    periodEndExclusive: report.endExclusive.toISOString(),
    sourceAudit: report.sourceAudit,
    imageFiles: images.map(({ fileName, title }) => ({ fileName, title })),
    imagesAreProvisional: report.asOfDate !== "2026-12-31" || report.sourceAudit.some((source) => source.state !== "complete"),
  };
  const zipFiles: Record<string, Uint8Array> = {
    "README-methodology.md": new TextEncoder().encode(methodology),
    "manifest.json": new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
  };
  for (const image of images) zipFiles[image.fileName] = image.buffer;
  const archive = zipSync(zipFiles, { level: 6 });
  return {
    images,
    archive: Buffer.from(archive),
    manifest,
  };
}

export function summarizeWrappedPack(pack: Awaited<ReturnType<typeof renderWrappedImagePack>>) {
  return {
    imageCount: pack.images.length,
    archiveBytes: pack.archive.byteLength,
    imageFiles: pack.images.map((image) => image.fileName),
  };
}
