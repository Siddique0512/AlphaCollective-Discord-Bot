import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits, type ChatInputCommandInteraction } from "discord.js";
import type { AlphaTesseraMintOverrides, AlphaTesseraMintProject } from "@workspace/db";
import type { Logger } from "pino";
import {
  buildTesseraMintAnnouncement,
  buildTesseraDailyMessages,
  hashTesseraDailyMessages,
  TesseraDailyMintTracker,
  tesseraDailyMintConfig,
  type TesseraMintRecord,
  type TesseraDailyMintStore,
  type TesseraDailyPostState,
  type TesseraSourceRecord,
} from "./tessera-daily-mints";
import {
  handleMintsEditCommand,
  handleMintsEditModal,
  handleMintsAutocomplete,
  mintsCommand,
} from "./tessera-mints-command";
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
  readonly mints = new Map<number, TesseraMintRecord>();
  private nextMintId = 1;
  private nextDailyMintId = 1;
  getMintCalls = 0;
  searchMintCalls = 0;
  searchDailyPostCalls = 0;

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

  async listSourceDates(requestedGuildId: string) {
    return [...new Set([...this.sources.values()]
      .filter((source) => source.guildId === requestedGuildId)
      .map((source) => source.launchDate))]
      .sort();
  }

  async getPost(requestedGuildId: string, requestedDate: string) {
    const state = this.posts.get(`${requestedGuildId}:${requestedDate}`);
    return state ? { ...state, messageIds: [...state.messageIds] } : undefined;
  }

  async ensurePost(requestedGuildId: string, requestedDate: string) {
    const key = `${requestedGuildId}:${requestedDate}`;
    let state = this.posts.get(key);
    if (!state) {
      state = {
        mintId: this.nextDailyMintId++,
        messageIds: [],
        payloadHash: "",
        rolePingedAt: null,
        announcementText: null,
      };
      this.posts.set(key, state);
    }
    return { ...state, messageIds: [...state.messageIds] };
  }

  async getDailyPostByMintId(requestedGuildId: string, mintId: number) {
    for (const [key, state] of this.posts) {
      if (key.startsWith(`${requestedGuildId}:`) && state.mintId === mintId) {
        return { launchDate: key.slice(requestedGuildId.length + 1), state: { ...state, messageIds: [...state.messageIds] } };
      }
    }
    return undefined;
  }

  async searchDailyPosts(requestedGuildId: string, query: string) {
    this.searchDailyPostCalls++;
    const matches: Array<{ mintId: number; label: string }> = [];
    for (const [key, state] of this.posts) {
      if (
        key.startsWith(`${requestedGuildId}:`) &&
        state.messageIds.length > 0 &&
        String(state.mintId).startsWith(query)
      ) {
        const launchDate = key.slice(requestedGuildId.length + 1);
        matches.push({ mintId: state.mintId, label: `#${state.mintId} · ${launchDate}` });
      }
    }
    return matches.slice(0, 25);
  }

  async saveAnnouncementText(requestedGuildId: string, mintId: number, text: string) {
    const record = await this.getDailyPostByMintId(requestedGuildId, mintId);
    if (!record) return undefined;
    const state = this.posts.get(`${requestedGuildId}:${record.launchDate}`)!;
    state.announcementText = text;
    state.payloadHash = "";
    return { launchDate: record.launchDate, state: { ...state, messageIds: [...state.messageIds] } };
  }

  async savePost(requestedGuildId: string, requestedDate: string, state: TesseraDailyPostState) {
    this.posts.set(`${requestedGuildId}:${requestedDate}`, {
      ...state,
      messageIds: [...state.messageIds],
    });
  }

  async syncMints(requestedGuildId: string, sourceDate: string, projects: AlphaTesseraMintProject[]) {
    const keys = new Set<string>();
    for (const project of projects) {
      const sourceKey = `${sourceDate}:${project.name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}`;
      keys.add(sourceKey);
      const existing = [...this.mints.values()].find((mint) =>
        mint.guildId === requestedGuildId && mint.sourceKey === sourceKey);
      if (existing) {
        const mergedProject = { ...project };
        for (const key of ["name", "mintTime", "supply", "price", "chain", "twitterUrl", "mintUrl"] as const) {
          if (!Object.hasOwn(existing.manualOverrides, key)) continue;
          const value = existing.manualOverrides[key];
          if (value == null) delete mergedProject[key];
          else mergedProject[key] = value;
        }
        existing.sourceProject = project;
        existing.project = mergedProject;
        existing.sourceDate = sourceDate;
        existing.launchDate = existing.manualOverrides.launchDate ?? sourceDate;
        existing.active = true;
      } else {
        const mintId = this.nextMintId++;
        this.mints.set(mintId, {
          mintId,
          guildId: requestedGuildId,
          sourceDate,
          sourceKey,
          launchDate: sourceDate,
          sourceProject: project,
          manualOverrides: {},
          project,
          active: true,
        });
      }
    }
    for (const mint of this.mints.values()) {
      if (mint.guildId === requestedGuildId && mint.sourceDate === sourceDate && !keys.has(mint.sourceKey)) {
        mint.active = false;
      }
    }
  }

  async listMints(requestedGuildId: string, sourceDate: string) {
    return [...this.mints.values()]
      .filter((mint) => mint.guildId === requestedGuildId && mint.sourceDate === sourceDate && mint.active)
      .sort((left, right) => left.mintId - right.mintId);
  }

  async getMint(requestedGuildId: string, mintId: number) {
    this.getMintCalls++;
    return this.mints.get(mintId)?.guildId === requestedGuildId
      ? this.mints.get(mintId)
      : undefined;
  }

  async searchMints(requestedGuildId: string, query: string) {
    this.searchMintCalls++;
    return [...this.mints.values()]
      .filter((mint) =>
        mint.guildId === requestedGuildId &&
        mint.active &&
        (String(mint.mintId).startsWith(query) || mint.project.name.toLowerCase().includes(query.toLowerCase())))
      .slice(0, 25)
      .map((mint) => ({ mintId: mint.mintId, label: `#${mint.mintId} · ${mint.project.name} · ${mint.launchDate}` }));
  }

  async editMint(requestedGuildId: string, mintId: number, updates: AlphaTesseraMintOverrides) {
    const mint = await this.getMint(requestedGuildId, mintId);
    if (!mint) return undefined;
    mint.manualOverrides = { ...mint.manualOverrides, ...updates };
    mint.launchDate = updates.launchDate ?? mint.launchDate;
    for (const key of ["name", "mintTime", "supply", "price", "chain", "twitterUrl", "mintUrl"] as const) {
      if (!Object.hasOwn(updates, key)) continue;
      const value = updates[key];
      if (value == null) delete mint.project[key];
      else mint.project[key] = value;
    }
    return mint;
  }

  async setMintAnnouncementMessageId(requestedGuildId: string, mintId: number, messageId: string) {
    const mint = await this.getMint(requestedGuildId, mintId);
    if (mint) mint.announcementMessageId = messageId;
  }
}

test("extracts Tessera calendar date and every valid project row", () => {
  assert.equal(extractTesseraDate("Daily Mints — 28 Oct 2026 · 4 drops"), date);
  assert.equal(extractTesseraDate("31 February 2026"), undefined);

  const parsed = parseTesseraSourceMessage(calendarMessage());
  assert.equal(parsed?.kind, "calendar");
  assert.equal(parsed?.launchDate, date);
  assert.deepEqual(parsed?.projects, [
    { name: "Digital Humans", chain: "RH", price: "Free", supply: "5k" },
    { name: "Spuds Onchain", chain: "ETH", price: "0.0003 ETH", supply: "3k" },
  ]);
});

test("parser discards calendar headings, URLs, and chain-price fragments as project names", () => {
  const parsed = parseTesseraSourceMessage(message("bad-calendar-rows", [{
    title: "Daily Mints — 28 Oct 2026 · 4 drops",
    description: [
      "UPCOMING",
      "# NAME CH PRICE",
      "SUP",
      "01 Digital Humans RH Free 5k",
      "02 ETH · 0.0003 3k",
      "03 tesserapp.org/calendar · ETH 0.0003",
    ].join("\n"),
    footer: { text: "tesserapp.org/calendar · local time" },
  }]));
  assert.deepEqual(parsed?.projects, [
    { name: "Digital Humans", chain: "RH", price: "Free", supply: "5k" },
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
    chain: "RH",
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
  const [page] = buildTesseraDailyMessages(date, (parsed?.projects ?? []).map((project, index) => ({
    mintId: index + 1,
    launchDate: date,
    project,
  })), 101);
  const embed = page?.embeds?.[0];
  const content = embed && "toJSON" in embed ? embed.toJSON().description ?? "" : "";
  assert.equal(content, "Small Project | 28/10/2026");
  assert.doesNotMatch(content, /Mint Time|Supply:|Price:|Chain:|Twitter:|OpenSea/);
  const json = embed && "toJSON" in embed ? embed.toJSON() : undefined;
  assert.equal(json?.footer?.text, "AlphaCollective Daily Mints • Mint ID: 101");
  assert.doesNotMatch(json?.footer?.text ?? "", /tesserapp\.org\/calendar|Tessera local time/);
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
  const [page] = buildTesseraDailyMessages(date, [
    { mintId: 1, launchDate: date, project },
  ], 101);
  const embed = page?.embeds?.[0];
  const content = embed && "toJSON" in embed ? embed.toJSON().description ?? "" : "";
  assert.equal(
    content,
    [
      "Digital Humans | 28/10/2026 01:00",
      "Supply: 5,000 | Price: Free | Chain: RH",
      "[Twitter](https://x.com/digitalhumans) | [OpenSea](https://opensea.io/collection/digital-humans/mint)",
    ].join("\n"),
  );
  const firstEmbed = page?.embeds?.[0];
  const firstJson = firstEmbed && "toJSON" in firstEmbed ? firstEmbed.toJSON() : undefined;
  assert.equal(firstJson?.footer?.text, "AlphaCollective Daily Mints • Mint ID: 101");

  const meridiemPages = buildTesseraDailyMessages(date, [
    { mintId: 2, launchDate: date, project: { name: "Night Drop", mintTime: "12:05 AM", supply: "2,000" } },
    { mintId: 3, launchDate: date, project: { name: "Evening Drop", mintTime: "7:05 PM", price: "0.01 ETH" } },
  ], 102);
  assert.equal(meridiemPages.length, 1);
  const meridiemPage = meridiemPages.find((message) => {
    const embed = message.embeds?.[0];
    return embed && "toJSON" in embed && embed.toJSON().description?.includes("Night Drop");
  });
  const meridiemEmbed = meridiemPage?.embeds?.[0];
  const meridiemContent = meridiemEmbed && "toJSON" in meridiemEmbed
    ? meridiemEmbed.toJSON().description ?? ""
    : "";
  assert.match(meridiemContent, /Night Drop \| 28\/10\/2026 00:05\nSupply: 2,000/);
  const eveningContent = meridiemEmbed && "toJSON" in meridiemEmbed
    ? meridiemEmbed.toJSON().description ?? ""
    : "";
  assert.match(eveningContent, /Evening Drop \| 28\/10\/2026 19:05\nPrice: 0\.01 ETH/);
});

test("daily output contains every project in one embed and mentions Alpha Army", () => {
  const projects = Array.from({ length: 8 }, (_, index) => ({
    mintId: index + 1,
    launchDate: date,
    project: {
      name: `Project ${String(index + 1).padStart(3, "0")}`,
      mintTime: "19:50",
      supply: "1,000",
      price: "0.01 ETH",
      chain: "Ethereum",
      twitterUrl: "https://x.com/project",
      mintUrl: "https://opensea.io/collection/project/mint",
    },
  }));
  const pages = buildTesseraDailyMessages(date, projects, 501);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]?.content, `Daily Launches ${roleMention}`);
  assert.deepEqual(pages[0]?.allowedMentions?.roles, [tesseraDailyMintConfig.alphaArmyRoleId]);
  const embed = pages[0]?.embeds?.[0];
  const json = embed && "toJSON" in embed ? embed.toJSON() : undefined;
  assert.equal(json?.footer?.text, "AlphaCollective Daily Mints • Mint ID: 501");
  const text = `${json?.title ?? ""}\n${json?.description ?? ""}`;
  assert.equal((json?.description?.match(/Project \d{3}/g) ?? []).length, projects.length);
  assert.doesNotMatch(text, /continued/);
  assert.match(text, /Project Launches for 28\/10\/2026/);
  assert.doesNotMatch(text, /DYOR|⭐|4x|20x/i);
});

test("daily Mint IDs are unique across dates, stable, and searchable only after announcement", async () => {
  const store = new MemoryStore();
  const first = await store.ensurePost(guildId, date);
  const repeated = await store.ensurePost(guildId, date);
  const nextDay = await store.ensurePost(guildId, "2026-10-29");
  assert.equal(first.mintId, repeated.mintId);
  assert.notEqual(first.mintId, nextDay.mintId);
  assert.equal((await store.getDailyPostByMintId(guildId, first.mintId))?.launchDate, date);
  assert.deepEqual(await store.searchDailyPosts(guildId, ""), []);
  await store.savePost(guildId, date, { ...first, messageIds: ["message-1"] });
  assert.deepEqual(await store.searchDailyPosts(guildId, String(first.mintId)), [
    { mintId: first.mintId, label: `#${first.mintId} · ${date}` },
  ]);
});

test("Mint IDs are unique, stable on source refresh, and preserve manual edits and announcement links", async () => {
  const store = new MemoryStore();
  const firstProject = { name: "Digital Humans", supply: "5,000" };
  const secondProject = { name: "Spuds Onchain", supply: "3,000" };
  await store.syncMints(guildId, date, [firstProject, secondProject]);
  const initial = await store.listMints(guildId, date);
  assert.equal(initial.length, 2);
  assert.equal(new Set(initial.map((mint) => mint.mintId)).size, 2);

  const original = initial.find((mint) => mint.sourceProject.name === "Digital Humans")!;
  await store.editMint(guildId, original.mintId, {
    name: "Digital Humans Updated",
    launchDate: "2026-10-29",
  });
  await store.setMintAnnouncementMessageId(guildId, original.mintId, "discord-message-1");
  await store.syncMints(guildId, date, [
    { name: "digital humans", supply: "5,500" },
    secondProject,
  ]);
  const refreshed = await store.getMint(guildId, original.mintId);
  assert.equal(refreshed?.mintId, original.mintId);
  assert.equal(refreshed?.project.name, "Digital Humans Updated");
  assert.equal(refreshed?.project.supply, "5,500");
  assert.equal(refreshed?.announcementMessageId, "discord-message-1");
  assert.ok((await store.listMints(guildId, date)).some((mint) =>
    mint.mintId === original.mintId && mint.launchDate === "2026-10-29"));

  await store.syncMints(guildId, "2026-10-29", [{ name: "Digital Humans", supply: "5,500" }]);
  const nextDay = await store.listMints(guildId, "2026-10-29");
  assert.equal(nextDay.length, 1);
  assert.notEqual(nextDay[0]?.mintId, original.mintId);
});

test("staff edits the whole daily announcement in place and retains its daily Mint ID", async () => {
  const store = new MemoryStore();
  const post = await store.ensurePost(guildId, date);
  await store.savePost(guildId, date, { ...post, messageIds: ["discord-message-42"] });
  let editedPayload: Record<string, unknown> | undefined;
  let sendCount = 0;
  const announcement = {
    id: "discord-message-42",
    content: `Daily Launches ${roleMention}`,
    author: { id: "bot-id" },
    embeds: [{
      footer: { text: `AlphaCollective Daily Mints • Mint ID: ${post.mintId}` },
      description: "Old announcement body",
    }],
    edit: async (payload: Record<string, unknown>) => {
      editedPayload = payload;
      return announcement;
    },
  };
  const channel = {
    isTextBased: () => true,
    messages: {
      fetch: async (id: string) => id === "discord-message-42" ? announcement : null,
    },
    send: async () => {
      sendCount++;
      return announcement;
    },
  };
  const client = {
    user: { id: "bot-id" },
    channels: { fetch: async () => channel },
  } as unknown as import("discord.js").Client;
  let shownModal: import("discord.js").ModalBuilder | undefined;
  const commandInteraction = {
    guildId,
    memberPermissions: { has: (permission: bigint) => permission === PermissionFlagsBits.ManageGuild },
    options: {
      getString: () => String(post.mintId),
    },
    deferred: false,
    replied: false,
    showModal: async (modal: import("discord.js").ModalBuilder) => { shownModal = modal; },
    reply: async () => undefined,
  } as unknown as ChatInputCommandInteraction;
  const logger = { error: () => undefined } as unknown as Logger;

  await handleMintsEditCommand(commandInteraction, guildId);
  assert.ok(shownModal);
  const modalPayload = shownModal!.toJSON();
  assert.equal(modalPayload.custom_id, `tessera-daily-edit:${post.mintId}`);

  const announcementText = [
    "Digital Humans | 28/10/2026 01:00",
    "Supply: 5,000 | Price: Free | Chain: RH",
    "[Twitter](https://x.com/digitalhumans) | [OpenSea](https://opensea.io/collection/digital-humans/mint)",
    "",
    "FarmFi | 28/10/2026 20:00",
    "Supply: 999 | Price: 0.001 | Chain: RH",
    "[OpenSea](https://opensea.io/collection/farmfi/mint)",
  ].join("\n");
  const replies: string[] = [];
  const modalInteraction = {
    customId: `tessera-daily-edit:${post.mintId}`,
    guildId,
    memberPermissions: { has: (permission: bigint) => permission === PermissionFlagsBits.ManageGuild },
    fields: { getTextInputValue: () => announcementText },
    deferred: false,
    replied: false,
    deferReply: async () => undefined,
    editReply: async (content: string) => { replies.push(content); },
    followUp: async (payload: { content: string }) => { replies.push(payload.content); },
    reply: async (payload: { content: string }) => { replies.push(payload.content); },
  } as unknown as import("discord.js").ModalSubmitInteraction;
  await handleMintsEditModal(modalInteraction, client, guildId, store, logger);
  assert.match(replies.at(-1) ?? "", /complete daily announcement/i);
  assert.equal(sendCount, 0);
  assert.equal(editedPayload?.content, `Daily Launches ${roleMention}`);
  assert.deepEqual(editedPayload?.allowedMentions, { parse: [], users: [], roles: [] });
  const embeds = editedPayload?.embeds as Array<{ toJSON?: () => { title?: string; description?: string; footer?: { text?: string } } }>;
  const updatedEmbed = embeds[0]?.toJSON?.();
  assert.equal(updatedEmbed?.title, "Project Launches for 28/10/2026");
  assert.equal(updatedEmbed?.description, announcementText);
  assert.equal(updatedEmbed?.footer?.text, `AlphaCollective Daily Mints • Mint ID: ${post.mintId}`);
  const savedPost = await store.getDailyPostByMintId(guildId, post.mintId);
  assert.equal(savedPost?.state.announcementText, announcementText);
  assert.deepEqual(savedPost?.state.messageIds, ["discord-message-42"]);
});

test("staff authorization is enforced for command, modal submission, and autocomplete", async () => {
  const store = new MemoryStore();
  const logger = { error: () => undefined } as unknown as Logger;
  const replyMessages: string[] = [];
  const unauthorized = {
    guildId,
    memberPermissions: { has: () => false },
    options: { getString: () => null },
    deferred: false,
    replied: false,
    reply: async (payload: { content: string }) => { replyMessages.push(payload.content); },
  } as unknown as ChatInputCommandInteraction;
  await handleMintsEditCommand(unauthorized, guildId);
  assert.match(replyMessages[0] ?? "", /Manage Server/);
  assert.equal(store.getMintCalls, 0);

  const unauthorizedModal = {
    customId: "tessera-daily-edit:1",
    guildId,
    memberPermissions: { has: () => false },
    deferred: false,
    replied: false,
    reply: async (payload: { content: string }) => { replyMessages.push(payload.content); },
  } as unknown as import("discord.js").ModalSubmitInteraction;
  await handleMintsEditModal(
    unauthorizedModal,
    {} as import("discord.js").Client,
    guildId,
    store,
    logger,
  );
  assert.match(replyMessages.at(-1) ?? "", /Manage Server/);

  let autocompleteChoices: unknown[] | undefined;
  const unauthorizedAutocomplete = {
    guildId,
    memberPermissions: { has: () => false },
    options: { getFocused: () => "" },
    respond: async (choices: unknown[]) => { autocompleteChoices = choices; },
  } as unknown as import("discord.js").AutocompleteInteraction;
  await handleMintsAutocomplete(unauthorizedAutocomplete, guildId, store);
  assert.deepEqual(autocompleteChoices, []);
  assert.equal(store.searchDailyPostCalls, 0);

  const definition = mintsCommand();
  assert.equal(definition.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
  assert.equal(definition.options?.[0]?.name, "edit");
});

test("the one-embed limit is enforced instead of creating continued messages", () => {
  assert.throws(() => buildTesseraDailyMessages(date, [{
    mintId: 1,
    launchDate: date,
    project: { name: "Long Project", supply: "1".repeat(4100) },
  }], 502), /4096-character/);
});

test("duplicate source events update one daily post, while edits replace saved project details", async () => {
  const store = new MemoryStore();
  let publishCount = 0;
  const tracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    publishCount++;
    assert.equal(pages.length, 1);
    const dailyState = state ?? await store.ensurePost(guildId, launchDate);
    await store.savePost(guildId, launchDate, {
      ...dailyState,
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: dailyState.rolePingedAt ?? new Date(),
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
  const mintIdsBeforeRestart = (await store.listMints(guildId, date)).map((mint) => mint.mintId);
  await tracker.drain();

  const restartedTracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    publishCount++;
    const dailyState = state ?? await store.ensurePost(guildId, launchDate);
    await store.savePost(guildId, launchDate, {
      ...dailyState,
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: dailyState.rolePingedAt ?? new Date(),
    });
  });
  await restartedTracker.ingest(calendarMessage());
  await restartedTracker.ingest(projectMessage("project-1", "6,000"));
  assert.deepEqual(
    (await store.listMints(guildId, date)).map((mint) => mint.mintId),
    mintIdsBeforeRestart,
  );
  assert.equal(publishCount, 3);
  await restartedTracker.drain();
});

test("project cards without their own date inherit and follow the edited calendar date", async () => {
  const store = new MemoryStore();
  const tracker = new TesseraDailyMintTracker(guildId, store, async (launchDate, pages, state) => {
    const dailyState = state ?? await store.ensurePost(guildId, launchDate);
    await store.savePost(guildId, launchDate, {
      ...dailyState,
      messageIds: pages.map((_, index) => `daily-${launchDate}-${index + 1}`),
      payloadHash: hashTesseraDailyMessages(pages),
      rolePingedAt: dailyState.rolePingedAt ?? new Date(),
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
