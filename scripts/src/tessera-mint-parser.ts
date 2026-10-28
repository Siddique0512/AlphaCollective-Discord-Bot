import type { AlphaTesseraMintProject } from "@workspace/db";

export interface TesseraEmbedLike {
  title?: string | null;
  description?: string | null;
  url?: string | null;
  author?: { name?: string | null } | null;
  footer?: { text?: string | null } | null;
  fields?: Array<{ name?: string | null; value?: string | null }>;
}

export interface TesseraMessageLike {
  id: string;
  guildId: string | null;
  channelId: string;
  createdAt: Date;
  content: string;
  author: {
    id: string;
    bot: boolean;
    username: string;
    globalName?: string | null;
  };
  embeds: readonly TesseraEmbedLike[];
}

export interface ParsedTesseraSource {
  launchDate: string;
  dateSourceMessageId?: string;
  kind: "calendar" | "project";
  projects: AlphaTesseraMintProject[];
}

const monthNumbers = new Map<string, number>([
  ["jan", 1], ["january", 1],
  ["feb", 2], ["february", 2],
  ["mar", 3], ["march", 3],
  ["apr", 4], ["april", 4],
  ["may", 5],
  ["jun", 6], ["june", 6],
  ["jul", 7], ["july", 7],
  ["aug", 8], ["august", 8],
  ["sep", 9], ["sept", 9], ["september", 9],
  ["oct", 10], ["october", 10],
  ["nov", 11], ["november", 11],
  ["dec", 12], ["december", 12],
]);

const chains = new Map<string, string>([
  ["RH", "RH"],
  ["ETH", "ETH"],
  ["ETHEREUM", "Ethereum"],
  ["SOL", "SOL"],
  ["SOLANA", "Solana"],
  ["BASE", "Base"],
  ["INK", "Ink"],
  ["POL", "Polygon"],
  ["POLYGON", "Polygon"],
  ["ARB", "Arbitrum"],
  ["ARBITRUM", "Arbitrum"],
  ["OP", "Optimism"],
  ["OPTIMISM", "Optimism"],
]);

function cleanText(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, ""))
    .replace(/[*_`~]/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
}

function embedText(embed: TesseraEmbedLike): string[] {
  return [
    embed.title ?? "",
    embed.description ?? "",
    embed.author?.name ?? "",
    embed.footer?.text ?? "",
    embed.url ?? "",
    ...(embed.fields ?? []).flatMap((field) => [field.name ?? "", field.value ?? ""]),
  ].filter(Boolean);
}

function messageText(message: TesseraMessageLike): string {
  return [message.content, ...message.embeds.flatMap(embedText)].join("\n");
}

function datePartsToIso(day: number, monthName: string, year: number): string | undefined {
  const month = monthNumbers.get(monthName.toLowerCase());
  if (!month || day < 1 || day > 31 || year < 2000 || year > 2200) return;
  const value = new Date(Date.UTC(year, month - 1, day));
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) return;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function extractTesseraDate(text: string): string | undefined {
  const dayFirst = /\b(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})\b/gi;
  for (const match of text.matchAll(dayFirst)) {
    const date = datePartsToIso(Number(match[1]), match[2]!, Number(match[3]));
    if (date) return date;
  }
  const monthFirst = /\b([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi;
  for (const match of text.matchAll(monthFirst)) {
    const date = datePartsToIso(Number(match[2]), match[1]!, Number(match[3]));
    if (date) return date;
  }
  return;
}

function canonicalChain(value: string): string | undefined {
  return chains.get(value.replace(/[^a-z]/gi, "").toUpperCase());
}

function isPriceToken(value: string): boolean {
  return /^(?:free|tbd|n\/a|\d[\d,]*(?:\.\d+)?(?:eth|weth|sol|usdc|usdt)?)$/i.test(value);
}

function formatTablePrice(value: string, chain: string | undefined): string {
  if (/^(free|tbd|n\/a)$/i.test(value)) return value;
  if (/\b(?:eth|weth|sol|usdc|usdt)\b/i.test(value)) return value;
  if (chain === "Ethereum" || chain === "ETH") return `${value} ETH`;
  if (chain === "Solana" || chain === "SOL") return `${value} SOL`;
  return value;
}

function parseCalendarRow(line: string): AlphaTesseraMintProject | undefined {
  const cleaned = cleanText(line);
  const hasRowNumber = /^\s*\d{1,3}[.)]?\s+/.test(cleaned);
  const normalized = cleaned
    .replace(/^\s*[|>]+\s*/, "")
    .replace(/^\s*[-•]\s*/, "")
    .replace(/^\s*\d{1,3}[.)]?\s+/, "");
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (!tokens.length) return;

  // A row beginning with a chain symbol has no project name. Previously,
  // "ETH · 0.0003 3k" fell through to price parsing and was announced as a
  // project named "ETH ·".
  if (canonicalChain(tokens[0]!)) return;

  const chainIndex = tokens.findIndex((token, index) => index > 0 && canonicalChain(token));
  if (chainIndex > 0) {
    const name = tokens.slice(0, chainIndex).join(" ").trim();
    if (!isValidProjectName(name)) return;
    const chain = canonicalChain(tokens[chainIndex]!);
    let nextIndex = chainIndex + 1;
    const rawPrice = tokens[nextIndex];
    const price = rawPrice && isPriceToken(rawPrice) ? rawPrice : undefined;
    if (price) nextIndex++;
    const supplyCandidate = tokens[nextIndex];
    const supply = supplyCandidate &&
      /^\d[\d,.]*(?:\.\d+)?[kKmM]?$/.test(supplyCandidate)
      ? supplyCandidate
      : undefined;
    return {
      name,
      ...(chain ? { chain } : {}),
      ...(price ? { price: formatTablePrice(price, chain) } : {}),
      ...(supply ? { supply } : {}),
    };
  }

  const priceIndex = tokens.findIndex((token, index) => index > 0 && isPriceToken(token));
  if (priceIndex > 0) {
    const name = tokens.slice(0, priceIndex).join(" ").trim();
    if (!isValidProjectName(name)) return;
    const price = tokens[priceIndex]!;
    const supplyCandidate = tokens[priceIndex + 1];
    const supply = supplyCandidate &&
      /^\d[\d,.]*(?:\.\d+)?[kKmM]?$/.test(supplyCandidate)
      ? supplyCandidate
      : undefined;
    return {
      name,
      price: formatTablePrice(price, undefined),
      ...(supply ? { supply } : {}),
    };
  }

  if (!hasRowNumber || !isValidProjectName(normalized)) return;
  return { name: normalized };
}

function isValidProjectName(value: string): boolean {
  const name = cleanText(value).replace(/^[|·•:\-]+\s*|\s*[|·•:\-]+$/g, "").trim();
  if (
    name.length < 2 ||
    name.length > 100 ||
    !/\p{L}/u.test(name) ||
    /(?:https?:\/\/|www\.|tesserapp\.org)/i.test(name) ||
    /^(?:name|project|daily\s+mints?|upcoming|live|calendar|phases|links?|supply|price|chain)\b/i.test(name) ||
    /^(?:RH|ETH|SOL|BASE|INK|POL|ARB|OP)\s*[|·:-]?\s*(?:free|tbd|n\/a|\d)/i.test(name) ||
    /^(?:Ethereum|Robinhood\s+Chain|Solana|Polygon|Arbitrum|Optimism|Base|Ink)\s*[|·:-]?\s*(?:free|tbd|n\/a|\d)/i.test(name) ||
    /^[\d,.]+\s*(?:ETH|WETH|SOL|USDC|USDT)?$/i.test(name) ||
    /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}(?:\s|$)/.test(name)
  ) return false;
  return true;
}

function parseCalendarProjects(text: string): AlphaTesseraMintProject[] {
  const projects: AlphaTesseraMintProject[] = [];
  let insideTable = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#?\s*NAME\s+CH(?:AIN)?\s+PRICE\b/i.test(cleanText(line))) {
      insideTable = true;
      continue;
    }
    if (!insideTable) continue;
    const normalized = cleanText(line);
    if (/^\s*(?:SUP|SUPPLY|LIVE|UPCOMING)\s*$/i.test(normalized)) continue;
    const project = parseCalendarRow(line);
    if (project) projects.push(project);
    else if (normalized && /^\s*(?:links?|tesserapp|daily mints)\b/i.test(normalized)) {
      insideTable = false;
    }
  }
  return projects;
}

function validHttpsUrl(raw: string): string | undefined {
  try {
    const value = new URL(raw.replace(/[),.;]+$/, ""));
    if (value.protocol !== "https:" || value.username || value.password) return;
    return value.toString();
  } catch {
    return;
  }
}

function extractLinks(embed: TesseraEmbedLike): Array<{ label: string; url: string }> {
  const source = embedText(embed).join("\n");
  const links: Array<{ label: string; url: string }> = [];
  const markdown = /\[([^\]]{1,80})\]\((https:\/\/[^)\s]+)\)/gi;
  for (const match of source.matchAll(markdown)) {
    const url = validHttpsUrl(match[2]!);
    if (url) links.push({ label: match[1]!, url });
  }
  const rawUrls = /https:\/\/[^\s<>()]+/gi;
  for (const match of source.matchAll(rawUrls)) {
    const url = validHttpsUrl(match[0]!);
    if (url && !links.some((link) => link.url === url)) links.push({ label: "", url });
  }
  if (embed.url) {
    const url = validHttpsUrl(embed.url);
    if (url && !links.some((link) => link.url === url)) links.push({ label: "", url });
  }
  return links;
}

function hostname(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
}

function linkFor(
  links: Array<{ label: string; url: string }>,
  pattern: RegExp,
  hostCheck: (host: string) => boolean,
): string | undefined {
  return links.find((link) => {
    const host = hostname(link.url);
    return !!host && hostCheck(host) && (pattern.test(link.label) || !link.label);
  })?.url;
}

function parseChain(text: string): string | undefined {
  for (const line of text.split(/\r?\n/).slice(0, 8)) {
    const tokens = line.match(/\b[A-Z][A-Z0-9]{1,10}\b|\b(?:Ethereum|Solana|Polygon|Arbitrum|Optimism|Base|Ink)\b/gi) ?? [];
    for (const token of tokens) {
      const chain = canonicalChain(token);
      if (chain) return chain;
    }
  }
  return;
}

function parseSupply(text: string): string | undefined {
  const match = text.match(
    /\b(?:total\s+)?supply\s*[:·=-]?\s*([\d][\d,.]*(?:\.\d+)?\s*[kKmM]?)\b/i,
  ) ?? text.match(
    /\b([\d][\d,.]*(?:\.\d+)?\s*[kKmM]?)\s+(?:total\s+)?supply\b/i,
  );
  return match?.[1]?.replace(/\s+/g, "");
}

function parsePrice(text: string, chain?: string): string | undefined {
  const labeled = text.match(/\bprice\s*[:·=-]\s*(free|[\d][\d,.]*(?:\.\d+)?\s*(?:ETH|WETH|SOL|USDC|USDT)?)\b/i);
  if (labeled) return labeled[1]!.replace(/\s+/g, " ").trim();
  const free = text.match(/\bfree\b/i);
  if (free) return "Free";

  const chainToken = chain === "Ethereum" || chain === "ETH" ? "(?:ETH|Ethereum)" :
    chain === "Solana" || chain === "SOL" ? "(?:SOL|Solana)" :
      chain === "RH" ? "RH" : undefined;
  if (chainToken) {
    const match = text.match(new RegExp(
      `\\b${chainToken}\\s*[·|:-]\\s*([\\d][\\d,.]*(?:\\.\\d+)?)\\b`,
      "i",
    ));
    if (match) return formatTablePrice(match[1]!, chain);
  }
  return;
}

function parseMintTime(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map(cleanText);
  const time = String.raw`(?:\d{1,2}:\d{2}\s*(?:AM|PM)?|\d{1,2}\s*(?:AM|PM))`;
  for (const line of lines) {
    const open = line.match(new RegExp(`\\bopens?\\s*(?:at\\s*)?[:·-]?\\s*(${time})`, "i"));
    if (open) return open[1]!.trim();
  }
  for (const line of lines) {
    const live = line.match(new RegExp(
      `\\bLIVE\\b[^\\n]*?(\\d{1,2}\\s+[A-Za-z]{3,9}\\s+\\d{4}\\s+${time}|${time})`,
      "i",
    ));
    if (live) return live[1]!.trim();
  }
  for (const label of ["Public", "FCFS", "GTD", "Team"]) {
    for (const line of lines) {
      const phase = line.match(new RegExp(`\\b${label}\\s*[:·-]\\s*(${time})`, "i"));
      if (phase) return phase[1]!.trim();
    }
  }
  return;
}

function parseProjectEmbed(
  embed: TesseraEmbedLike,
): AlphaTesseraMintProject | undefined {
  const name = cleanText(embed.title ?? "");
  if (/^(?:daily\s+mints?|project\s+launches?)\b/i.test(name) || !isValidProjectName(name)) return;
  const details = [embed.description ?? "", ...(embed.fields ?? []).flatMap((field) => [
    field.name ?? "",
    field.value ?? "",
  ])].join("\n");
  const links = extractLinks(embed);
  const twitterUrl = linkFor(links, /(?:twitter|x\b)/i, (host) =>
    host === "x.com" || host.endsWith(".x.com") ||
    host === "twitter.com" || host.endsWith(".twitter.com"));
  const mintUrl = linkFor(links, /opensea/i, (host) =>
    host === "opensea.io" || host.endsWith(".opensea.io") ||
    host === "opensea.com" || host.endsWith(".opensea.com"));
  const chain = parseChain(details);
  const intro = details.split(/\b(?:phases|links)\b/i)[0] ?? details;
  const labeledPrice = details.match(
    /\bprice\s*[:·=-]\s*(free|[\d][\d,.]*(?:\.\d+)?\s*(?:ETH|WETH|SOL|USDC|USDT)?)\b/i,
  )?.[1]?.replace(/\s+/g, " ").trim();
  const price = labeledPrice ?? parsePrice(intro, chain);
  return {
    name,
    ...(parseMintTime(details) ? { mintTime: parseMintTime(details) } : {}),
    ...(parseSupply(details) ? { supply: parseSupply(details) } : {}),
    ...(price ? { price } : {}),
    ...(chain ? { chain } : {}),
    ...(twitterUrl ? { twitterUrl } : {}),
    ...(mintUrl ? { mintUrl } : {}),
  };
}

export function parseTesseraSourceMessage(
  message: TesseraMessageLike,
  fallback?: { launchDate: string; calendarMessageId: string },
): ParsedTesseraSource | undefined {
  if (!message.author.bot) return;
  const text = messageText(message);
  const authorName = `${message.author.username} ${message.author.globalName ?? ""}`;
  if (!/\btessera\b/i.test(authorName) || !/tesserapp\.org/i.test(text)) return;

  const isCalendar = /\bdaily\s+mints?\b/i.test(text);
  const explicitDate = extractTesseraDate(text);
  const launchDate = explicitDate ?? fallback?.launchDate;
  if (!launchDate) return;

  const calendarProjects = isCalendar ? parseCalendarProjects(text) : [];
  const cardProjects = message.embeds
    .map(parseProjectEmbed)
    .filter((project): project is AlphaTesseraMintProject => !!project);
  const projects = [...calendarProjects, ...cardProjects];
  if (!isCalendar && !cardProjects.length) return;

  return {
    launchDate,
    kind: isCalendar ? "calendar" : "project",
    ...(explicitDate || !fallback ? {} : { dateSourceMessageId: fallback.calendarMessageId }),
    projects,
  };
}

export function mergeTesseraProjects(
  sources: Array<{
    kind: "calendar" | "project";
    updatedAt: Date | string;
    projects: AlphaTesseraMintProject[];
  }>,
): AlphaTesseraMintProject[] {
  const priority = (kind: "calendar" | "project") => kind === "calendar" ? 0 : 1;
  const sorted = [...sources].sort((left, right) =>
    priority(left.kind) - priority(right.kind) ||
    new Date(left.updatedAt).getTime() - new Date(right.updatedAt).getTime());
  const merged = new Map<string, AlphaTesseraMintProject>();
  for (const source of sorted) {
    for (const project of source.projects) {
      const key = project.name.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      if (!key) continue;
      merged.set(key, { ...(merged.get(key) ?? { name: project.name }), ...project });
    }
  }
  return [...merged.values()].sort((left, right) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}
