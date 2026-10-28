import assert from "node:assert/strict";
import { test } from "node:test";
import type { AlphaTesseraMintProject } from "@workspace/db";
import {
  buildTesseraDailyMessages,
  hashTesseraDailyMessages,
  TesseraDailyMintTracker,
  tesseraDailyMintConfig,
  type TesseraDailyMintStore,
  type TesseraDailyPostState,
  type TesseraSourceRecord,
} from "./tessera-daily-mints";
import {
  extractTesseraDate,
  mergeTesseraProjects,
  parseTesseraSourceMessage,
  type TesseraMessageLike,
} from "./tessera-mint-parser";

const date = "2026-10-28";
const sourceChannelId = tesseraDailyMintConfig.sourceChannelId;
const guildId = "1505079950317715589";
const roleMention = `<@&${tesseraDailyMintConfig.alphaArmyRoleId}>`;

function message(
  id: string,
  embeds: TesseraMessageLike["embeds"],
  overrides: Partial<TesseraMessageLike> = {},
): TesseraMessageLike {
  return {
    id,
    guildId,
    channelId: sourceChannelId,
    createdAt: new Date("2026-10-28T08:00:00Z"),
    content: "",
    author: { id: "tessera-app", bot: true, username: "TESSERA" },
    embeds,
    ...overrides,
  };
}

function calendarMessage(id = "calendar-1", day = "28 Oct 2026") {
  return message(id, [{
    title: `Daily Mints — ${day} · 4 drops`,
    description: [
      "UPCOMING",
      "# NAME CH PRICE",
      "SUP",
      "01 Digital Humans RH Free 5k",
      "02 Spuds Onchain ETH 0.0003 3k",
    ].join("\n"),
    footer: { text: "tesserapp.org/calendar · local time" },
  }]);
}

function projectMessage(
  id = "project-1",
  supply = "5,000",
  includeDate = true,
): TesseraMessageLike {
  const phase = includeDate ? "FCFS LIVE · 28 October 2026 01:00" : "Opens 01:00";
  return message(id, [{
    title: "Digital Humans",
    description: [
      "RH · Free · " + supply + " supply",
      "Phases",
      phase,
      "Links",
      "[OpenSea](https://opensea.io/collection/digital-humans/mint) · [X](https://x.com/digitalhumans)",
    ].join("\n"),
    footer: { text: "tesserapp.org/calendar · RH · LIVE" },
  }]);
}

class MemoryStore implements TesseraDailyMintStore {
  readonly sources = new Map<string, TesseraSourceRecord & { updatedAt: Date }>();
  readonly posts = new Map<string, TesseraDailyPostState>();

  async checkStorage() {}

  async getSource(sourceMessageId: string) {
    const record = this.sources.get(sourceMessageId);
    return record
      ? {
          launchDate: record.launchDate,
          ...(record.dateSourceMessageId
            ? { dateSourceMessageId: record.dateSourceMessageId }
            : {}),
        }
      : undefined;
  }

  async latestCalendar(requestedGuildId: string) {
    const record = [...this.sources.values()]
      .filter((source) => source.guildId === requestedGuildId && source.kind === "calendar")
      .sort((left, right) => right.sourceCreatedAt.getTime() - left.sourceCreatedAt.getTime())[0];
    return record
      ? { launchDate: record.launchDate, messageId: record.sourceMessageId }
      : undefined;
  }

  async upsertSource(source: TesseraSourceRecord) {
    const previous = this.sources.get(source.sourceMessageId);
    this.sources.set(source.sourceMessageId, { ...source, updatedAt: new Date() });
    return previous?.launchDate;
  }

  async redateInferredSources(calendarMessageId: string, newDate: string) {
    const oldDates = new Set<string>();
    for (const [id, source] of this.sources) {
      if (source.dateSourceMessageId !== calendarMessageId || source.launchDate === newDate) continue;
      oldDates.add(source.launchDate);
      this.sources.set(id, { ...source, launchDate: newDate, updatedAt: new Date() });
    }
    return [...oldDates];
  }

  async removeSource(sourceMessageId: string) {
    const source = this.sources.get(sourceMessageId);
    this.sources.delete(sourceMessageId);
    return source?.launchDate;
  }

  async listSources(requestedGuildId: string, requestedDate: string) {
    return [...this.sources.values()]
      .filter((source) => source.guildId === requestedGuildId && source.launchDate === requestedDate)
      .map((source) => ({
        kind: source.kind,
        projects: source.projects,
        updatedAt: source.updatedAt,
      }));
  }

  async getPost(requestedGuildId: string, requestedDate: string) {
    const state = this.posts.get(`${requestedGuildId}:${requestedDate}`);
    return state ? { ...state, messageIds: [...state.messageIds] } : undefined;
  }

  async savePost(requestedGuildId: string, requestedDate: string, state: TesseraDailyPostState) {
    this.posts.set(`${requestedGuildId}:${requestedDate}`, {
      ...state,
      messageIds: [...state.messageIds],
    });
  }
}

test("extracts Tessera calendar date and every valid project row", () => {
  assert.equal(extractTesseraDate("Daily Mints — 28 Oct 2026 · 4 drops"), date);
  assert.equal(extractTesseraDate("31 February 2026"), undefined);

  const parsed = parseTesseraSourceMessage(calendarMessage());
  assert.equal(parsed?.kind, "calendar");
  assert.equal(parsed?.launchDate, date);
  assert.deepEqual(parsed?.projects, [
    { name: "Digital Humans", chain: "Robinhood Chain", price: "Free", supply: "5k" },
    { name: "Spuds Onchain", chain: "Ethereum", price: "0.0003 ETH", supply: "3k" },
  ]);
});

test("parses project-card times and only source-provided Twitter/OpenSea links", () => {
  const parsed = parseTesseraSourceMessage(projectMessage());
  assert.equal(parsed?.kind, "project");
  assert.equal(parsed?.launchDate, date);
  assert.deepEqual(parsed?.projects[0], {
    name: "Digital Humans",
    mintTime: "28 October 2026 01:00",
    supply: "5,000",
    price: "Free",
    chain: "Robinhood Chain",
    twitterUrl: "https://x.com/digitalhumans",
    mintUrl: "https://opensea.io/collection/digital-humans/mint",
  });
});

test("a Tessera calendar remains the date anchor when project cards share its message", () => {
  const summary = calendarMessage("calendar-with-cards");
  const combined = {
    ...summary,
    embeds: [...summary.embeds, ...projectMessage("card").embeds],
  };
  const parsed = parseTesseraSourceMessage(combined);
  assert.equal(parsed?.kind, "calendar");
  assert.equal(parsed?.projects.length, 3);
});

test("ignores non-bot and non-Tessera messages", () => {
  assert.equal(parseTesseraSourceMessage(message("member", [{
    title: "Daily Mints — 28 Oct 2026",
    description: "01 Project ETH Free 1k",
  }], { author: { id: "member", bot: false, username: "Tessera" } })), undefined);
  assert.equal(parseTesseraSourceMessage(message("other-bot", [{
    title: "Project Launches",
    description: "Opens 20:00",
  }], { author: { id: "other", bot: true, username: "CalendarBot" } }), {
    launchDate: date,
    calendarMessageId: "calendar-1",
  }), undefined);
  assert.equal(parseTesseraSourceMessage(message("spoofed", [{
    title: "Daily Mints — 28 Oct 2026",
    description: "01 Project ETH Free 1k",
  }], { author: { id: "spoofed", bot: true, username: "TESSERA" } })), undefined);
});

test("merges duplicate project names once, preferring detailed fields", () => {
  const merged = mergeTesseraProjects([
    {
      kind: "calendar",
      updatedAt: new Date("2026-10-28T08:00:00Z"),
      projects: [{ name: "Digital Humans", chain: "Robinhood Chain", supply: "5k" }],
    },
    {
      kind: "project",
      updatedAt: new Date("2026-10-28T08:05:00Z"),
      projects: [{ name: "digital humans", supply: "5,000", mintTime: "01:00" }],
    },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0], {
    name: "digital humans",
    chain: "Robinhood Chain",
    supply: "5,000",
    mintTime: "01:00",
  });
});

test("unavailable fields remain omitted instead of receiving invented values", () => {
  const parsed = parseTesseraSourceMessage(message("minimal", [{
    title: "Small Project",
    description: "Opening later",
    footer: { text: "tesserapp.org/calendar · local time" },
  }]), { launchDate: date, calendarMessageId: "calendar-1" });
  assert.deepEqual(parsed?.projects, [{ name: "Small Project" }]);
  const [page] = buildTesseraDailyMessages(date, parsed?.projects ?? []);
  const embed = page?.embeds?.[0];
  const content = embed && "toJSON" in embed ? embed.toJSON().description ?? "" : "";
  assert.equal(content, "**Small Project** | 28/10/2026");
  assert.doesNotMatch(content, /Mint Time|Supply:|Price:|Chain:|Twitter:|OpenSea/);
});

test("formats projects as three pipe-separated lines with 24-hour mint date and time", () => {
  const project: AlphaTesseraMintProject = {
    name: "Digital Humans",
    mintTime: "28 October 2026 01:00",
    supply: "5,000",
    price: "Free",
    chain: "RH",
    twitterUrl: "https://x.com/digitalhumans",
    mintUrl: "https://opensea.io/collection/digital-humans/mint",
  };
  const [page] = buildTesseraDailyMessages(date, [project]);
  const embed = page?.embeds?.[0];
  const content = embed && "toJSON" in embed ? embed.toJSON().description ?? "" : "";
  assert.equal(
    content,
    [
      "**Digital Humans** | 28/10/2026 01:00",
      "Supply: 5,000 | Price: Free | Chain: RH",
      "[Twitter](https://x.com/digitalhumans) | [OpenSea](https://opensea.io/collection/digital-humans/mint)",
    ].join("\n"),
  );

  const [meridiemPage] = buildTesseraDailyMessages(date, [
    { name: "Night Drop", mintTime: "12:05 AM", supply: "2,000" },
    { name: "Evening Drop", mintTime: "7:05 PM", price: "0.01 ETH" },
  ]);
  const meridiemEmbed = meridiemPage?.embeds?.[0];
  const meridiemContent = meridiemEmbed && "toJSON" in meridiemEmbed
    ? meridiemEmbed.toJSON().description ?? ""
    : "";
  assert.match(meridiemContent, /\*\*Night Drop\*\* \| 28\/10\/2026 00:05\nSupply: 2,000/);
  assert.match(meridiemContent, /\*\*Evening Drop\*\* \| 28\/10\/2026 19:05\nPrice: 0\.01 ETH/);
});

test("daily output mentions Alpha Army only on the first page and includes no invented ratings", () => {
  const projects: AlphaTesseraMintProject[] = Array.from({ length: 100 }, (_, index) => ({
    name: `Project ${String(index + 1).padStart(3, "0")}`,
    mintTime: "19:50",
    supply: "1,000",
    price: "0.01 ETH",
    chain: "Ethereum",
    twitterUrl: "https://x.com/project",
    mintUrl: "https://opensea.io/collection/project/mint",
  }));
  const pages = buildTesseraDailyMessages(date, projects);
  assert.ok(pages.length > 1);
  assert.equal(pages[0]?.content, `Daily Launches ${roleMention}`);
  assert.deepEqual(pages[0]?.allowedMentions?.roles, [tesseraDailyMintConfig.alphaArmyRoleId]);
  assert.ok(pages.slice(1).every((page) =>
    !page.content?.includes(roleMention) && page.allowedMentions?.roles?.length === 0));
  const text = pages.map((page) => page.embeds?.map((embed) => {
    if ("toJSON" in embed && typeof embed.toJSON === "function") {
      const json = embed.toJSON();
      return `${json.title ?? ""}\n${json.description ?? ""}`;
    }
    return `${"title" in embed ? embed.title ?? "" : ""}\n` +
      `${"description" in embed ? embed.description ?? "" : ""}`;
  })).join("\n");
  assert.match(text, /Project Launches for 28\/10\/2026/);
  assert.doesNotMatch(text, /DYOR|⭐|4x|20x/i);
});

test("duplicate source events update one daily post, while edits replace saved project details", async () => {
  const store = new MemoryStore();
  let publishCount = 0;
  const tracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    publishCount++;
    await store.savePost(guildId, launchDate, {
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: state?.rolePingedAt ?? new Date(),
    });
  });

  await tracker.ingest(calendarMessage());
  const project = projectMessage();
  await tracker.ingest(project);
  await tracker.ingest(project);
  assert.equal(store.sources.size, 2);
  assert.equal((await store.listSources(guildId, date)).length, 2);
  assert.equal(publishCount, 2);

  await tracker.ingest(projectMessage("project-1", "6,000"));
  const sources = await store.listSources(guildId, date);
  const projects = mergeTesseraProjects(sources);
  assert.equal(projects.length, 2);
  assert.equal(projects.find((item) => item.name === "Digital Humans")?.supply, "6,000");
  assert.equal(publishCount, 3);
  await tracker.drain();

  const restartedTracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    publishCount++;
    await store.savePost(guildId, launchDate, {
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: state?.rolePingedAt ?? new Date(),
    });
  });
  await restartedTracker.ingest(calendarMessage());
  await restartedTracker.ingest(projectMessage("project-1", "6,000"));
  assert.equal(publishCount, 3);
  await restartedTracker.drain();
});

test("project cards without their own date inherit and follow the edited calendar date", async () => {
  const store = new MemoryStore();
  const tracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    await store.savePost(guildId, launchDate, {
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: state?.rolePingedAt ?? new Date(),
    });
  });

  await tracker.ingest(calendarMessage("calendar-1", "28 Oct 2026"));
  await tracker.ingest(projectMessage("project-no-date", "5,000", false));
  assert.equal(store.sources.get("project-no-date")?.launchDate, "2026-10-28");
  assert.equal(store.sources.get("project-no-date")?.dateSourceMessageId, "calendar-1");

  await tracker.ingest(calendarMessage("calendar-1", "29 Oct 2026"));
  assert.equal(store.sources.get("project-no-date")?.launchDate, "2026-10-29");
  const current = mergeTesseraProjects(await store.listSources(guildId, "2026-10-29"));
  assert.equal(current.find((item) => item.name === "Digital Humans")?.mintTime, "01:00");
  await tracker.drain();
});
