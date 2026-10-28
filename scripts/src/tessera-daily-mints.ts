import { createHash } from "node:crypto";
import {
  EmbedBuilder,
  Events,
  PermissionFlagsBits,
  TextChannel,
  escapeMarkdown,
  type Client,
  type ClientEvents,
  type Message,
  type MessageCreateOptions,
} from "discord.js";
import type { pool } from "@workspace/db";
import { embedBorderColor } from "./embed-theme";
import {
  mergeTesseraProjects,
  parseTesseraSourceMessage,
  type TesseraMessageLike,
  type ParsedTesseraSource,
} from "./tessera-mint-parser";
import type {
  AlphaTesseraMintOverrides,
  AlphaTesseraMintProject,
} from "@workspace/db";
import type { Logger } from "pino";

export const tesseraDailyMintConfig = {
  sourceChannelId: "1564931714520977448",
  destinationChannelId: "1510205687886647317",
  alphaArmyRoleId: "1505082149454348299",
} as const;

type SqlPool = Pick<typeof pool, "query" | "connect">;

export interface TesseraSourceRecord extends ParsedTesseraSource {
  sourceMessageId: string;
  guildId: string;
  sourceCreatedAt: Date;
}

export interface TesseraDailyPostState {
  mintId: number;
  messageIds: string[];
  payloadHash: string;
  rolePingedAt: Date | null;
  announcementText: string | null;
}

export interface TesseraDailyPostRecord {
  launchDate: string;
  state: TesseraDailyPostState;
}

export interface TesseraMintRecord {
  mintId: number;
  guildId: string;
  sourceDate: string;
  sourceKey: string;
  launchDate: string;
  sourceProject: AlphaTesseraMintProject;
  manualOverrides: AlphaTesseraMintOverrides;
  project: AlphaTesseraMintProject;
  announcementMessageId?: string;
  active: boolean;
}

export interface TesseraMintAnnouncement {
  mintId: number;
  launchDate: string;
  project: AlphaTesseraMintProject;
}

export interface TesseraDailyMintStore {
  checkStorage(): Promise<void>;
  getSource(sourceMessageId: string): Promise<{
    launchDate: string;
    dateSourceMessageId?: string;
  } | undefined>;
  latestCalendar(guildId: string): Promise<{ launchDate: string; messageId: string } | undefined>;
  upsertSource(source: TesseraSourceRecord): Promise<string | undefined>;
  redateInferredSources(calendarMessageId: string, newDate: string): Promise<string[]>;
  removeSource(sourceMessageId: string): Promise<string | undefined>;
  listSources(guildId: string, date: string): Promise<Array<{
    kind: "calendar" | "project";
    projects: AlphaTesseraMintProject[];
    updatedAt: Date;
  }>>;
  listSourceDates(guildId: string): Promise<string[]>;
  getPost(guildId: string, date: string): Promise<TesseraDailyPostState | undefined>;
  ensurePost(guildId: string, date: string): Promise<TesseraDailyPostState>;
  getDailyPostByMintId(guildId: string, mintId: number): Promise<TesseraDailyPostRecord | undefined>;
  searchDailyPosts(guildId: string, query: string): Promise<Array<{ mintId: number; label: string }>>;
  saveAnnouncementText(guildId: string, mintId: number, text: string): Promise<TesseraDailyPostRecord | undefined>;
  savePost(guildId: string, date: string, state: TesseraDailyPostState): Promise<void>;
  syncMints(
    guildId: string,
    sourceDate: string,
    projects: AlphaTesseraMintProject[],
  ): Promise<void>;
  listMints(guildId: string, sourceDate: string): Promise<TesseraMintRecord[]>;
  getMint(guildId: string, mintId: number): Promise<TesseraMintRecord | undefined>;
  searchMints(guildId: string, query: string): Promise<Array<{ mintId: number; label: string }>>;
  editMint(
    guildId: string,
    mintId: number,
    updates: AlphaTesseraMintOverrides,
  ): Promise<TesseraMintRecord | undefined>;
  setMintAnnouncementMessageId(guildId: string, mintId: number, messageId: string): Promise<void>;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return (value as T | null) ?? fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function projectKey(date: string, name: string): string {
  return `${date}:${name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

function toMintRecord(row: Record<string, unknown>): TesseraMintRecord {
  const sourceProject = parseJson<AlphaTesseraMintProject>(row.source_project, { name: "" });
  const manualOverrides = parseJson<AlphaTesseraMintOverrides>(row.manual_overrides, {});
  const project: AlphaTesseraMintProject = { ...sourceProject };
  for (const key of ["name", "mintTime", "supply", "price", "chain", "twitterUrl", "mintUrl"] as const) {
    if (!Object.hasOwn(manualOverrides, key)) continue;
    const value = manualOverrides[key];
    if (value == null) delete project[key];
    else project[key] = value;
  }
  return {
    mintId: Number(row.mint_id),
    guildId: String(row.guild_id),
    sourceDate: String(row.source_date),
    sourceKey: String(row.source_key),
    launchDate: String(row.launch_date),
    sourceProject,
    manualOverrides,
    project,
    ...(row.announcement_message_id
      ? { announcementMessageId: String(row.announcement_message_id) }
      : {}),
    active: Boolean(row.active),
  };
}

export class PostgresTesseraDailyMintStore implements TesseraDailyMintStore {
  constructor(private readonly sql: SqlPool) {}

  async checkStorage() {
    await this.sql.query(`SELECT source_message_id, guild_id, launch_date,
      date_source_message_id, source_kind, source_created_at, projects, updated_at
      FROM alpha_tessera_mint_sources LIMIT 0`);
    await this.sql.query(`SELECT mint_id, guild_id, launch_date, destination_message_ids,
      payload_hash, role_pinged_at, announcement_text, updated_at
      FROM alpha_tessera_daily_mint_posts LIMIT 0`);
    await this.sql.query(`SELECT mint_id, guild_id, source_date, source_key, launch_date,
      source_project, manual_overrides, announcement_message_id, active,
      created_at, updated_at
      FROM alpha_tessera_mints LIMIT 0`);
  }

  async getSource(sourceMessageId: string) {
    const result = await this.sql.query(
      `SELECT launch_date::text AS launch_date, date_source_message_id
       FROM alpha_tessera_mint_sources WHERE source_message_id=$1`,
      [sourceMessageId],
    );
    const row = result.rows[0];
    return row?.launch_date
      ? {
          launchDate: String(row.launch_date),
          ...(row.date_source_message_id
            ? { dateSourceMessageId: String(row.date_source_message_id) }
            : {}),
        }
      : undefined;
  }

  async latestCalendar(guildId: string) {
    const result = await this.sql.query(
      `SELECT launch_date::text AS launch_date, source_message_id
       FROM alpha_tessera_mint_sources
       WHERE guild_id=$1 AND source_kind='calendar'
       ORDER BY source_created_at DESC, updated_at DESC
       LIMIT 1`,
      [guildId],
    );
    const row = result.rows[0];
    return row
      ? { launchDate: String(row.launch_date), messageId: String(row.source_message_id) }
      : undefined;
  }

  async upsertSource(source: TesseraSourceRecord) {
    const result = await this.sql.query(
      `WITH previous AS (
         SELECT launch_date::text AS launch_date
         FROM alpha_tessera_mint_sources WHERE source_message_id=$1
       ), upserted AS (
         INSERT INTO alpha_tessera_mint_sources
           (source_message_id, guild_id, launch_date, date_source_message_id,
            source_kind, source_created_at, projects, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT (source_message_id) DO UPDATE SET
           guild_id=EXCLUDED.guild_id,
           launch_date=EXCLUDED.launch_date,
           date_source_message_id=EXCLUDED.date_source_message_id,
           source_kind=EXCLUDED.source_kind,
           projects=EXCLUDED.projects,
           updated_at=now()
         RETURNING launch_date::text AS launch_date
       )
       SELECT (SELECT launch_date FROM previous) AS previous_date,
              (SELECT launch_date FROM upserted) AS launch_date`,
      [
        source.sourceMessageId,
        source.guildId,
        source.launchDate,
        source.dateSourceMessageId ?? null,
        source.kind,
        source.sourceCreatedAt,
        JSON.stringify(source.projects),
      ],
    );
    const previousDate = result.rows[0]?.previous_date;
    return previousDate ? String(previousDate) : undefined;
  }

  async redateInferredSources(calendarMessageId: string, newDate: string) {
    const client = "connect" in this.sql ? await this.sql.connect() : undefined;
    if (!client) return [];
    try {
      await client.query("BEGIN");
      const previous = await client.query(
        `SELECT DISTINCT launch_date::text AS launch_date
         FROM alpha_tessera_mint_sources
         WHERE date_source_message_id=$1 AND launch_date<>$2`,
        [calendarMessageId, newDate],
      );
      await client.query(
        `UPDATE alpha_tessera_mint_sources
         SET launch_date=$2, updated_at=now()
         WHERE date_source_message_id=$1 AND launch_date<>$2`,
        [calendarMessageId, newDate],
      );
      await client.query("COMMIT");
      return previous.rows.map((row) => String(row.launch_date));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async removeSource(sourceMessageId: string) {
    const result = await this.sql.query(
      `DELETE FROM alpha_tessera_mint_sources
       WHERE source_message_id=$1 RETURNING launch_date::text AS launch_date`,
      [sourceMessageId],
    );
    const date = result.rows[0]?.launch_date;
    return date ? String(date) : undefined;
  }

  async listSources(guildId: string, date: string) {
    const result = await this.sql.query(
      `SELECT source_kind, projects, updated_at
       FROM alpha_tessera_mint_sources
       WHERE guild_id=$1 AND launch_date=$2
       ORDER BY CASE source_kind WHEN 'calendar' THEN 0 ELSE 1 END, updated_at`,
      [guildId, date],
    );
    return result.rows.map((row) => ({
      kind: row.source_kind as "calendar" | "project",
      projects: parseJson<AlphaTesseraMintProject[]>(row.projects, []),
      updatedAt: new Date(row.updated_at),
    }));
  }

  async listSourceDates(guildId: string) {
    const result = await this.sql.query(
      `SELECT DISTINCT source.launch_date::text AS launch_date
       FROM alpha_tessera_mint_sources AS source
       INNER JOIN alpha_tessera_daily_mint_posts AS post
         ON post.guild_id=source.guild_id
        AND post.launch_date=source.launch_date
       WHERE source.guild_id=$1
         AND jsonb_array_length(post.destination_message_ids) > 0
       ORDER BY launch_date`,
      [guildId],
    );
    return result.rows.map((row) => String(row.launch_date));
  }

  async getPost(guildId: string, date: string) {
    const result = await this.sql.query(
      `SELECT mint_id, destination_message_ids, payload_hash, role_pinged_at, announcement_text
       FROM alpha_tessera_daily_mint_posts
       WHERE guild_id=$1 AND launch_date=$2`,
      [guildId, date],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      mintId: Number(row.mint_id),
      messageIds: parseJson<string[]>(row.destination_message_ids, []),
      payloadHash: String(row.payload_hash ?? ""),
      rolePingedAt: row.role_pinged_at ? new Date(row.role_pinged_at) : null,
      announcementText: row.announcement_text == null ? null : String(row.announcement_text),
    };
  }

  async ensurePost(guildId: string, date: string) {
    await this.sql.query(
      `INSERT INTO alpha_tessera_daily_mint_posts (guild_id, launch_date)
       VALUES ($1,$2)
       ON CONFLICT (guild_id, launch_date) DO NOTHING`,
      [guildId, date],
    );
    const state = await this.getPost(guildId, date);
    if (!state) throw new Error("Could not create the persistent Tessera daily announcement record.");
    return state;
  }

  async getDailyPostByMintId(guildId: string, mintId: number) {
    const result = await this.sql.query(
      `SELECT launch_date::text AS launch_date, mint_id, destination_message_ids,
              payload_hash, role_pinged_at, announcement_text
       FROM alpha_tessera_daily_mint_posts
       WHERE guild_id=$1 AND mint_id=$2
       LIMIT 1`,
      [guildId, mintId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      launchDate: String(row.launch_date),
      state: {
        mintId: Number(row.mint_id),
        messageIds: parseJson<string[]>(row.destination_message_ids, []),
        payloadHash: String(row.payload_hash ?? ""),
        rolePingedAt: row.role_pinged_at ? new Date(row.role_pinged_at) : null,
        announcementText: row.announcement_text == null ? null : String(row.announcement_text),
      },
    };
  }

  async searchDailyPosts(guildId: string, query: string) {
    const result = await this.sql.query(
      `SELECT mint_id, launch_date::text AS launch_date
       FROM alpha_tessera_daily_mint_posts
       WHERE guild_id=$1
         AND jsonb_array_length(destination_message_ids) > 0
         AND mint_id::text LIKE $2
       ORDER BY launch_date DESC
       LIMIT 25`,
      [guildId, `${query}%`],
    );
    return result.rows.map((row) => {
      const mintId = Number(row.mint_id);
      return { mintId, label: `#${mintId} · ${String(row.launch_date)}`.slice(0, 100) };
    });
  }

  async saveAnnouncementText(guildId: string, mintId: number, text: string) {
    const result = await this.sql.query(
      `UPDATE alpha_tessera_daily_mint_posts
       SET announcement_text=$3, payload_hash='', updated_at=now()
       WHERE guild_id=$1 AND mint_id=$2
       RETURNING launch_date::text AS launch_date, mint_id, destination_message_ids,
                 payload_hash, role_pinged_at, announcement_text`,
      [guildId, mintId, text],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      launchDate: String(row.launch_date),
      state: {
        mintId: Number(row.mint_id),
        messageIds: parseJson<string[]>(row.destination_message_ids, []),
        payloadHash: String(row.payload_hash ?? ""),
        rolePingedAt: row.role_pinged_at ? new Date(row.role_pinged_at) : null,
        announcementText: row.announcement_text == null ? null : String(row.announcement_text),
      },
    };
  }

  async savePost(guildId: string, date: string, state: TesseraDailyPostState) {
    await this.sql.query(
      `INSERT INTO alpha_tessera_daily_mint_posts
         (guild_id, launch_date, destination_message_ids, payload_hash,
          role_pinged_at, announcement_text, updated_at)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6,now())
       ON CONFLICT (guild_id, launch_date) DO UPDATE SET
         destination_message_ids=EXCLUDED.destination_message_ids,
         payload_hash=EXCLUDED.payload_hash,
         role_pinged_at=COALESCE(
           alpha_tessera_daily_mint_posts.role_pinged_at,
           EXCLUDED.role_pinged_at
         ),
         announcement_text=COALESCE(
           EXCLUDED.announcement_text,
           alpha_tessera_daily_mint_posts.announcement_text
         ),
         updated_at=now()`,
      [
        guildId,
        date,
        JSON.stringify(state.messageIds),
        state.payloadHash,
        state.rolePingedAt,
        state.announcementText,
      ],
    );
  }

  async syncMints(guildId: string, sourceDate: string, projects: AlphaTesseraMintProject[]) {
    const keys: string[] = [];
    for (const project of projects) {
      const key = projectKey(sourceDate, project.name);
      keys.push(key);
      await this.sql.query(
        `INSERT INTO alpha_tessera_mints
          (guild_id, source_date, source_key, launch_date, source_project, active, updated_at)
         VALUES ($1,$2,$3,$2,$4::jsonb,true,now())
         ON CONFLICT (guild_id, source_key) DO UPDATE SET
           source_date=EXCLUDED.source_date,
           launch_date=CASE
             WHEN alpha_tessera_mints.manual_overrides ? 'launchDate'
               THEN alpha_tessera_mints.launch_date
             ELSE EXCLUDED.launch_date
           END,
           source_project=EXCLUDED.source_project,
           active=true,
           updated_at=now()`,
        [guildId, sourceDate, key, JSON.stringify(project)],
      );
    }
    await this.sql.query(
      `UPDATE alpha_tessera_mints
       SET active=false, updated_at=now()
       WHERE guild_id=$1 AND source_date=$2 AND active=true
         AND NOT (source_key=ANY($3::text[]))`,
      [guildId, sourceDate, keys],
    );
  }

  async listMints(guildId: string, sourceDate: string) {
    const result = await this.sql.query(
      `SELECT mint_id, guild_id, source_date::text AS source_date, source_key,
              launch_date::text AS launch_date, source_project, manual_overrides,
              announcement_message_id, active
       FROM alpha_tessera_mints
       WHERE guild_id=$1 AND source_date=$2 AND active=true
       ORDER BY launch_date, mint_id`,
      [guildId, sourceDate],
    );
    return result.rows.map((row) => toMintRecord(row));
  }

  async getMint(guildId: string, mintId: number) {
    const result = await this.sql.query(
      `SELECT mint_id, guild_id, source_date::text AS source_date, source_key,
              launch_date::text AS launch_date, source_project, manual_overrides,
              announcement_message_id, active
       FROM alpha_tessera_mints WHERE guild_id=$1 AND mint_id=$2 LIMIT 1`,
      [guildId, mintId],
    );
    return result.rows[0] ? toMintRecord(result.rows[0]) : undefined;
  }

  async searchMints(guildId: string, query: string) {
    const result = await this.sql.query(
      `SELECT mint_id,
              COALESCE(manual_overrides->>'name', source_project->>'name') AS name,
              launch_date::text AS launch_date
       FROM alpha_tessera_mints
       WHERE guild_id=$1 AND active=true
         AND (mint_id::text LIKE $2 OR LOWER(COALESCE(
           manual_overrides->>'name', source_project->>'name'
         )) LIKE $3)
       ORDER BY mint_id DESC LIMIT 25`,
      [guildId, `${query}%`, `%${query.toLocaleLowerCase()}%`],
    );
    return result.rows.map((row) => {
      const mintId = Number(row.mint_id);
      return {
        mintId,
        label: `#${mintId} · ${String(row.name ?? "Unnamed mint")} · ${String(row.launch_date)}`.slice(0, 100),
      };
    });
  }

  async editMint(guildId: string, mintId: number, updates: AlphaTesseraMintOverrides) {
    const result = await this.sql.query(
      `UPDATE alpha_tessera_mints
       SET manual_overrides=manual_overrides || $3::jsonb,
           launch_date=COALESCE(($3::jsonb->>'launchDate')::date, launch_date),
           updated_at=now()
       WHERE guild_id=$1 AND mint_id=$2
       RETURNING mint_id, guild_id, source_date::text AS source_date, source_key,
                 launch_date::text AS launch_date, source_project, manual_overrides,
                 announcement_message_id, active`,
      [guildId, mintId, JSON.stringify(updates)],
    );
    return result.rows[0] ? toMintRecord(result.rows[0]) : undefined;
  }

  async setMintAnnouncementMessageId(guildId: string, mintId: number, messageId: string) {
    await this.sql.query(
      `UPDATE alpha_tessera_mints
       SET announcement_message_id=$3, updated_at=now()
       WHERE guild_id=$1 AND mint_id=$2`,
      [guildId, mintId, messageId],
    );
  }
}

function formatDiscordDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
}

function formatProjectMintDateTime(launchDate: string, mintTime?: string): string {
  let date = launchDate;
  let rawTime = mintTime?.trim();
  const datedTime = rawTime?.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(.+)$/);
  if (datedTime) {
    const months = [
      "january", "february", "march", "april", "may", "june",
      "july", "august", "september", "october", "november", "december",
    ];
    const month = months.findIndex((name) =>
      name === datedTime[2]!.toLowerCase() ||
      name.slice(0, 3) === datedTime[2]!.toLowerCase());
    const day = Number(datedTime[1]);
    const year = Number(datedTime[3]);
    const parsedDate = new Date(Date.UTC(year, month, day));
    if (
      month >= 0 &&
      parsedDate.getUTCFullYear() === year &&
      parsedDate.getUTCMonth() === month &&
      parsedDate.getUTCDate() === day
    ) {
      date = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
    rawTime = datedTime[4]!.trim();
  }

  const time = rawTime?.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!time) return formatDiscordDate(date);

  let hour = Number(time[1]);
  const minute = Number(time[2] ?? "0");
  const meridiem = time[3]?.toUpperCase();
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) {
    return formatDiscordDate(date);
  }
  if (meridiem) {
    hour %= 12;
    if (meridiem === "PM") hour += 12;
  }
  return `${formatDiscordDate(date)} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function projectBlock(project: AlphaTesseraMintProject, launchDate: string): string {
  const lines = [
    `${escapeMarkdown(project.name)} | ${formatProjectMintDateTime(
      launchDate,
      project.mintTime,
    )}`,
  ];
  const details = [
    project.supply ? `Supply: ${escapeMarkdown(project.supply)}` : undefined,
    project.price ? `Price: ${escapeMarkdown(project.price)}` : undefined,
    project.chain ? `Chain: ${escapeMarkdown(project.chain)}` : undefined,
  ].filter((detail): detail is string => detail !== undefined);
  if (details.length) lines.push(details.join(" | "));

  const links = [
    project.twitterUrl ? `[Twitter](${project.twitterUrl})` : undefined,
    project.mintUrl ? `[OpenSea](${project.mintUrl})` : undefined,
  ].filter((link): link is string => link !== undefined);
  if (links.length) lines.push(links.join(" | "));
  return lines.join("\n");
}

export function buildTesseraMintAnnouncement(
  launchDate: string,
  mintId: number,
  projects: TesseraMintAnnouncement[],
  announcementText?: string | null,
): MessageCreateOptions {
  const description = announcementText ?? [...projects]
    .sort((left, right) =>
      left.project.name.localeCompare(right.project.name, undefined, { sensitivity: "base" }))
    .map((mint) => projectBlock(mint.project, mint.launchDate || launchDate))
    .join("\n\n");
  if (!description.trim()) {
    throw new Error("Tessera daily announcement has no project details to publish.");
  }
  if (description.length > 4096) {
    throw new Error(
      `Tessera daily announcement exceeds Discord's 4096-character embed description limit (${description.length} characters).`,
    );
  }
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle(`Project Launches for ${formatDiscordDate(launchDate)}`)
    .setDescription(description)
    .setFooter({ text: footerMarker(mintId) });
  return {
    content: `Daily Launches <@&${tesseraDailyMintConfig.alphaArmyRoleId}>`,
    embeds: [embed],
    allowedMentions: {
      parse: [],
      users: [],
      roles: [tesseraDailyMintConfig.alphaArmyRoleId],
    },
  };
}

export function buildTesseraDailyMessages(
  launchDate: string,
  projects: TesseraMintAnnouncement[],
  mintId: number,
  announcementText?: string | null,
): MessageCreateOptions[] {
  if (!projects.length && !announcementText?.trim()) return [];
  return [buildTesseraMintAnnouncement(
    launchDate,
    mintId,
    projects.map((mint) => ({ ...mint, launchDate: mint.launchDate || launchDate })),
    announcementText,
  )];
}

function footerMarker(mintId: number): string {
  return `AlphaCollective Daily Mints • Mint ID: ${mintId}`;
}

export function hashTesseraDailyMessages(messages: MessageCreateOptions[]): string {
  return createHash("sha256").update(JSON.stringify(messages.map((message) => ({
    content: message.content,
    embeds: message.embeds,
  })))).digest("hex");
}

export class TesseraDailyMintTracker {
  private ingestQueue: Promise<void> = Promise.resolve();
  private readonly dateQueues = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(
    private readonly guildId: string,
    private readonly store: TesseraDailyMintStore,
    private readonly publish: (
      date: string,
      pages: MessageCreateOptions[],
      state: TesseraDailyPostState | undefined,
    ) => Promise<void>,
  ) {}

  ingest(message: TesseraMessageLike): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const next = this.ingestQueue.then(() => this.ingestOne(message));
    this.ingestQueue = next.catch(() => {});
    return next;
  }

  async drain() {
    this.stopped = true;
    await this.ingestQueue;
  }

  private async ingestOne(message: TesseraMessageLike) {
    if (message.guildId !== this.guildId || message.channelId !== tesseraDailyMintConfig.sourceChannelId) {
      return;
    }
    const existing = await this.store.getSource(message.id);
    const latestCalendar = await this.store.latestCalendar(this.guildId);
    const fallback = existing
      ? {
          launchDate: existing.launchDate,
          calendarMessageId: existing.dateSourceMessageId ?? latestCalendar?.messageId ?? "",
        }
      : latestCalendar
        ? {
            launchDate: latestCalendar.launchDate,
            calendarMessageId: latestCalendar.messageId,
          }
        : undefined;
    const parsed = parseTesseraSourceMessage(message, fallback);
    if (!parsed) {
      const oldDate = await this.store.removeSource(message.id);
      if (oldDate) await this.render(oldDate);
      return;
    }

    const previousDate = await this.store.upsertSource({
      ...parsed,
      sourceMessageId: message.id,
      guildId: this.guildId,
      sourceCreatedAt: message.createdAt,
    });
    const affected = new Set([previousDate, parsed.launchDate].filter((date): date is string => !!date));
    if (parsed.kind === "calendar") {
      for (const oldDate of await this.store.redateInferredSources(message.id, parsed.launchDate)) {
        affected.add(oldDate);
      }
    }
    for (const date of affected) await this.render(date);
  }

  private render(date: string): Promise<void> {
    const pending = this.dateQueues.get(date) ?? Promise.resolve();
    const next = pending.then(async () => {
      const sources = await this.store.listSources(this.guildId, date);
      const projects = mergeTesseraProjects(sources);
      await this.store.syncMints(this.guildId, date, projects);
      const mints = await this.store.listMints(this.guildId, date);
      let state = await this.store.getPost(this.guildId, date);
      if (!mints.length && !state?.messageIds.length) return;
      state ??= await this.store.ensurePost(this.guildId, date);
      const pages = buildTesseraDailyMessages(
        date,
        mints.map((mint) => ({
          mintId: mint.mintId,
          launchDate: mint.launchDate,
          project: mint.project,
        })),
        state.mintId,
        state.announcementText,
      );
      const hash = hashTesseraDailyMessages(pages);
      if (state?.payloadHash === hash && state.messageIds.length === pages.length) return;
      await this.publish(date, pages, state);
    });
    this.dateQueues.set(date, next.catch(() => {}));
    return next;
  }

  async reconcileStoredDates() {
    const dates = await this.store.listSourceDates(this.guildId);
    for (const date of dates) await this.render(date);
  }
}

function toTesseraMessage(message: Message): TesseraMessageLike {
  return {
    id: message.id,
    guildId: message.guildId,
    channelId: message.channelId,
    createdAt: message.createdAt,
    content: message.content,
    author: {
      id: message.author.id,
      bot: message.author.bot,
      username: message.author.username,
      globalName: message.author.globalName,
    },
    embeds: message.embeds.map((embed) => embed.toJSON()),
  };
}

function isPostMarker(message: Message, mintId: number, expectedTitle: string): boolean {
  return message.embeds.some((embed) =>
    embed.title === expectedTitle && embed.footer?.text === footerMarker(mintId));
}

async function fetchRecentSourceMessages(channel: TextChannel): Promise<Message[]> {
  const messages: Message[] = [];
  let before: string | undefined;
  for (let page = 0; page < 5; page++) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });
    const items = [...batch.values()];
    if (!items.length) break;
    messages.push(...items);
    const oldest = items.reduce((left, right) =>
      left.createdTimestamp < right.createdTimestamp ? left : right);
    before = oldest.id;
    if (items.length < 100) break;
  }
  return messages.sort((left, right) => left.createdTimestamp - right.createdTimestamp);
}

export async function startTesseraDailyMints(
  client: Client,
  sql: SqlPool,
  guildId: string,
  logger: Logger,
  dependencies: {
    store?: TesseraDailyMintStore;
    fetchHistory?: (channel: TextChannel) => Promise<Message[]>;
  } = {},
): Promise<() => Promise<void>> {
  const store = dependencies.store ?? new PostgresTesseraDailyMintStore(sql);
  try {
    await store.checkStorage();
  } catch {
    logger.error("Tessera daily mints disabled: its additive storage tables are unavailable. Review the development schema before publishing.");
    return async () => {};
  }

  let guild;
  let sourceChannel;
  let destinationChannel;
  let role;
  let me;
  try {
    guild = await client.guilds.fetch(guildId);
    const source = await guild.channels.fetch(tesseraDailyMintConfig.sourceChannelId);
    const destination = await guild.channels.fetch(tesseraDailyMintConfig.destinationChannelId);
    if (!(source instanceof TextChannel) || !(destination instanceof TextChannel)) {
      throw new Error("Configured Tessera channels must be guild text channels.");
    }
    sourceChannel = source;
    destinationChannel = destination;
    role = await guild.roles.fetch(tesseraDailyMintConfig.alphaArmyRoleId);
    me = await guild.members.fetchMe();
    if (!role) throw new Error("Alpha Army role is not in the configured server.");

    const sourcePermissions = sourceChannel.permissionsFor(me);
    if (!sourcePermissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
    ])) {
      throw new Error("Missing source-channel view or read-history permission.");
    }
    const destinationPermissions = destinationChannel.permissionsFor(me);
    if (!destinationPermissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.ReadMessageHistory,
    ])) {
      throw new Error("Missing destination-channel view, send, embed, or read-history permission.");
    }
    if (!role.mentionable && !destinationPermissions.has(PermissionFlagsBits.MentionEveryone)) {
      throw new Error("Alpha Army role is not mentionable and the bot cannot mention roles.");
    }
  } catch (error) {
    logger.error(
      { err: error },
      "Tessera daily mints disabled: verify the source/destination channels, role, and bot permissions.",
    );
    return async () => {};
  }

  const publisher = async (
    date: string,
    pages: MessageCreateOptions[],
    previous: TesseraDailyPostState | undefined,
  ) => {
    const history = await destinationChannel.messages.fetch({ limit: 100 });
    const messages = [...history.values()];
    const ids = [...(previous?.messageIds ?? [])];
    const state = previous ?? await store.ensurePost(guildId, date);
    await store.savePost(guildId, date, state);

    if (!pages.length) {
      for (const oldId of ids) {
        try {
          const oldMessage = await destinationChannel.messages.fetch(oldId);
          if (oldMessage.author.id === client.user?.id) await oldMessage.delete();
        } catch {
          // A manually removed bot message is already absent.
        }
      }
      state.messageIds = [];
      state.payloadHash = hashTesseraDailyMessages(pages);
      await store.savePost(guildId, date, state);
      return;
    }

    if (pages.length !== 1) {
      throw new Error("Tessera daily mints must be published in exactly one message.");
    }
    const page = pages[0]!;
    const mintId = state.mintId;
    if (!Number.isSafeInteger(mintId) || mintId < 1) {
      throw new Error("Tessera announcement is missing its persistent daily Mint ID.");
    }
    let existing: Message | undefined;
    const storedId = ids[0];
    if (storedId) {
      try {
        existing = await destinationChannel.messages.fetch(storedId);
      } catch {
        existing = undefined;
      }
    }
    const expectedTitle = `Project Launches for ${formatDiscordDate(date)}`;
    existing ??= messages.find((candidate) => isPostMarker(candidate, mintId, expectedTitle));
    const legacyDailyMessages = messages
      .filter((candidate) =>
        candidate.author.id === client.user?.id &&
        candidate.embeds.some((embed) =>
          embed.title === expectedTitle &&
          /^AlphaCollective Daily Mints • Mint ID: \d+$/.test(embed.footer?.text ?? "")))
      .sort((left, right) => left.createdTimestamp - right.createdTimestamp);
    existing ??= legacyDailyMessages[0];

    let messageId: string;
    if (existing) {
      await existing.edit({
        content: page.content,
        embeds: page.embeds,
        allowedMentions: { parse: [], users: [], roles: [] },
      });
      messageId = existing.id;
      if (!state.rolePingedAt) state.rolePingedAt = new Date();
    } else {
      const options: MessageCreateOptions = {
        ...page,
        allowedMentions: state.rolePingedAt
          ? { parse: [], users: [], roles: [] }
          : page.allowedMentions,
        nonce: createHash("sha256")
          .update(`${guildId}:tessera-daily-mint:${mintId}`)
          .digest("hex")
          .slice(0, 24),
        enforceNonce: true,
      };
      const sent = await destinationChannel.send(options);
      messageId = sent.id;
      if (!state.rolePingedAt) state.rolePingedAt = new Date();
    }

    const obsoleteMessageIds = new Set([
      ...ids,
      ...legacyDailyMessages.map((candidate) => candidate.id),
    ]);
    obsoleteMessageIds.delete(messageId);
    for (const extraId of obsoleteMessageIds) {
      try {
        const extra = await destinationChannel.messages.fetch(extraId);
        if (extra.author.id === client.user?.id) await extra.delete();
      } catch {
        // A manually removed bot message is already absent; keep reconciliation moving.
      }
    }
    state.messageIds = [messageId];
    state.payloadHash = hashTesseraDailyMessages(pages);
    await store.savePost(guildId, date, state);
    const firstMint = (await store.listMints(guildId, date))[0];
    if (firstMint) await store.setMintAnnouncementMessageId(guildId, firstMint.mintId, messageId);
  };

  const tracker = new TesseraDailyMintTracker(guildId, store, publisher);
  const pending = new Set<Promise<void>>();
  const buffered: Message[] = [];
  let bootstrapping = true;
  let stopped = false;
  const schedule = (message: Message) => {
    if (
      stopped ||
      message.guildId !== guildId ||
      message.channelId !== tesseraDailyMintConfig.sourceChannelId
    ) return;
    if (bootstrapping) {
      buffered.push(message);
      return;
    }
    const task = tracker.ingest(toTesseraMessage(message)).catch(() => {
      logger.warn(
        { sourceMessageId: message.id, channelId: message.channelId },
        "Tessera source message could not be processed; it will be retried on a later edit or startup.",
      );
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  const onCreate = (message: ClientEvents[Events.MessageCreate][0]) =>
    schedule(message as Message);
  const onUpdate = (
    _oldMessage: ClientEvents[Events.MessageUpdate][0],
    newMessage: ClientEvents[Events.MessageUpdate][1],
  ) => schedule(newMessage as Message);
  client.on(Events.MessageCreate, onCreate);
  client.on(Events.MessageUpdate, onUpdate);

  try {
    const history = await (dependencies.fetchHistory ?? fetchRecentSourceMessages)(sourceChannel);
    for (const message of history) {
      try {
        await tracker.ingest(toTesseraMessage(message));
      } catch {
        logger.warn(
          { sourceMessageId: message.id, channelId: message.channelId },
          "A Tessera history message could not be processed; remaining history will continue.",
        );
      }
    }
  } catch {
    logger.warn(
      { channelId: sourceChannel.id },
      "Tessera history backfill failed; new messages and edits will still be tracked.",
    );
  }
  try {
    await tracker.reconcileStoredDates();
  } catch {
    logger.warn(
      { guildId },
      "Tessera stored-date reconciliation failed; source history backfill and later edits will continue.",
    );
  }
  bootstrapping = false;
  for (const message of buffered.sort((left, right) =>
    left.createdTimestamp - right.createdTimestamp)) schedule(message);
  await Promise.allSettled([...pending]);
  logger.info({
    sourceChannelId: sourceChannel.id,
    destinationChannelId: destinationChannel.id,
    roleId: role.id,
  }, "Tessera daily mint tracking enabled.");

  return async () => {
    stopped = true;
    client.off(Events.MessageCreate, onCreate);
    client.off(Events.MessageUpdate, onUpdate);
    await tracker.drain();
    await Promise.allSettled([...pending]);
  };
}
