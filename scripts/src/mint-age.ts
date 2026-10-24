export const maximumMintAgeMs = 48 * 60 * 60 * 1000;
export interface MintStartEvidence {
  startedAtUtc: string;
  verifiedAtMs: number;
  chain: string;
  contract: string;
  slug: string;
  source: string;
  method: "opensea-complete-drop-stages";
}
interface MintIdentity { chain: string; contract: string; slug: string }
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

// Explicit timezone required. Reject calendar rollover (e.g. February 30),
// timezone-less dates, ambiguous Unix units and invalid timezone offsets.
export function utcTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!parts) return;
  const [, year, month, day, hours, minutes, seconds, fraction, zone, sign, offsetHours, offsetMinutes] = parts;
  const [y, m, d, h, min, sec] = [year, month, day, hours, minutes, seconds].map(Number);
  if (m! < 1 || m! > 12 || d! < 1 || d! > 31 || h! > 23 || min! > 59 || sec! > 59) return;
  const calendar = new Date(0);
  calendar.setUTCFullYear(y!, m! - 1, d!);
  calendar.setUTCHours(h!, min!, sec!, Number((fraction ?? "").padEnd(3, "0")));
  if (calendar.getUTCFullYear() !== y || calendar.getUTCMonth() !== m! - 1 ||
      calendar.getUTCDate() !== d) return;
  const oh = Number(offsetHours ?? 0), om = Number(offsetMinutes ?? 0);
  if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) return;
  const offset = zone === "Z" ? 0 : (sign === "+" ? 1 : -1) * (oh * 60 + om);
  const timestamp = calendar.getTime() - offset * 60_000;
  return Number.isSafeInteger(timestamp) ? timestamp : undefined;
}

export function openSeaMintStart(value: unknown, identity: MintIdentity,
  verifiedAtMs = Date.now()): MintStartEvidence | undefined {
  const drop = record(value);
  if (!Number.isSafeInteger(verifiedAtMs) ||
      drop.chain !== identity.chain || drop.collection_slug !== identity.slug ||
      typeof drop.contract_address !== "string" ||
      drop.contract_address.toLowerCase() !== identity.contract ||
      drop.is_minting !== true || !Array.isArray(drop.stages) || !drop.stages.length) return;
  const stages = drop.stages.map(value => {
    const stage = record(value);
    return { id: stage.uuid, start: utcTimestamp(stage.start_time), end: utcTimestamp(stage.end_time) };
  });
  if (stages.some(stage => typeof stage.id !== "string" || !stage.id ||
      stage.start === undefined || stage.end === undefined || stage.end <= stage.start) ||
      new Set(stages.map(stage => stage.id)).size !== stages.length) return;
  const active = record(drop.active_stage);
  const activeStart = utcTimestamp(active.start_time), activeEnd = utcTimestamp(active.end_time);
  if (activeStart === undefined || activeEnd === undefined ||
      activeStart > verifiedAtMs || activeEnd <= verifiedAtMs ||
      !stages.some(stage => stage.id === active.uuid && stage.start === activeStart && stage.end === activeEnd)) return;
  // API stages are NOT sorted. Never use only active_stage, which could be a
  // newly opened public stage after a much older presale.
  const firstStart = Math.min(...stages.map(stage => stage.start!));
  if (firstStart > verifiedAtMs) return;
  return { ...identity, startedAtUtc: new Date(firstStart).toISOString(),
    verifiedAtMs, method: "opensea-complete-drop-stages",
    source: `https://api.opensea.io/api/v2/drops/${encodeURIComponent(identity.slug)}` };
}

export function checkMintAge(alert: MintIdentity & { mintStart?: MintStartEvidence },
  nowMs = Date.now(), maxEvidenceAgeMinutes = 60): {
    status: "pass" | "fail" | "unknown"; reason: string;
  } {
  if (!Number.isSafeInteger(nowMs) || !Number.isFinite(maxEvidenceAgeMinutes) ||
      maxEvidenceAgeMinutes < 1 || maxEvidenceAgeMinutes > 60) {
    return { status: "unknown", reason: "MINT_AGE_CLOCK_INVALID: Reliable current UTC time required." };
  }
  const start = alert.mintStart;
  if (!start || start.method !== "opensea-complete-drop-stages" ||
      start.chain !== alert.chain || start.contract !== alert.contract || start.slug !== alert.slug ||
      start.source !== `https://api.opensea.io/api/v2/drops/${encodeURIComponent(alert.slug)}` ||
      !Number.isSafeInteger(start.verifiedAtMs) || start.verifiedAtMs > nowMs ||
      start.verifiedAtMs < nowMs - maxEvidenceAgeMinutes * 60_000) {
    return { status: "unknown", reason: "MINT_START_UNVERIFIED: Fresh, project-matched mint start evidence required." };
  }
  const timestamp = utcTimestamp(start.startedAtUtc);
  if (timestamp === undefined || timestamp > start.verifiedAtMs || timestamp > nowMs) {
    return { status: "unknown", reason: "MINT_START_INVALID: Missing, contradictory or future mint start." };
  }
  if (nowMs - timestamp > maximumMintAgeMs) {
    return { status: "fail", reason: `MINT_TOO_OLD: Started ${new Date(timestamp).toISOString()}; exceeds 48 hours.` };
  }
  return { status: "pass", reason: `MINT_AGE_PASS: Verified start ${new Date(timestamp).toISOString()}; at most 48 hours old.` };
}
