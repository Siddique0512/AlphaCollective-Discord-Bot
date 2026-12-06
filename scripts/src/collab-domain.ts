import { escapeMarkdown } from "discord.js";

export const collabSubmissionChannelEnv = "COLLAB_SUBMISSIONS_CHANNEL_ID";
export const collabDeleteOwnerId = "1541106547990470762";
export const maxCollabSpots = 1_000_000;

export function isValidCollabChannelId(value: string | undefined): value is string {
  return Boolean(value && /^\d{15,22}$/.test(value));
}

export const collabStatuses = [
  { value: "pending", label: "Pending" },
  { value: "reached_out", label: "Reached out" },
  { value: "awaiting_reply", label: "Waiting for reply" },
  { value: "replied", label: "Replied" },
  { value: "interested", label: "Interested" },
  { value: "not_interested", label: "Not interested" },
  { value: "completed", label: "Completed" },
] as const;

export type CollabStatus = (typeof collabStatuses)[number]["value"];
export type NormalizedXProject = {
  identity: string;
  url: string;
};

const xProfileUrl =
  /^(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([^/?#]+)\/?(?:[?#].*)?$/i;
const xHandle = /^[a-z0-9_]{1,15}$/i;

export function normalizeXProject(value: string): NormalizedXProject | null {
  const input = value.trim();
  if (!input || input.length > 500) return null;

  let handle: string;
  const urlMatch = input.match(xProfileUrl);
  if (urlMatch?.[1]) {
    handle = urlMatch[1].replace(/^@/, "");
  } else if (input.startsWith("@")) {
    handle = input.slice(1);
  } else {
    handle = input;
  }

  if (!xHandle.test(handle)) return null;
  const identity = handle.toLowerCase();
  return { identity, url: `https://x.com/${identity}` };
}

export function isValidCollabSpots(spots: number) {
  return Number.isSafeInteger(spots) && spots > 0 && spots <= maxCollabSpots;
}

export function shouldWarnAboutExistingCollabSubmitters(
  existingDistinctSubmitters: number,
) {
  return existingDistinctSubmitters > 2;
}

export function collabStatusLabel(status: string): string {
  if (status === "pending") return "pending";
  return collabStatuses.find((candidate) => candidate.value === status)?.label ??
    "pending";
}

export function buildCollabSubmissionMessage(input: {
  projectUrl: string;
  submitterUsername: string;
  spots: number;
}) {
  const username = escapeMarkdown(input.submitterUsername).replaceAll("@", "@\u200b");
  return [
    "📋 New Collab Submission!",
    `Project: ${input.projectUrl}`,
    `Submitted by: ${username}`,
    `Spots: ${input.spots}`,
  ].join("\n");
}

export function buildCollabStatusResults(
  submissions: readonly {
    projectUrl: string;
    submitterUserId: string;
    status: string;
  }[],
) {
  return [
    "Collab Outreach Updated",
    ...submissions.flatMap((submission) => [
      "",
      `Project: ${submission.projectUrl}`,
      `CM: <@${submission.submitterUserId}>`,
      `Status: ${collabStatusLabel(submission.status)}`,
    ]),
  ].join("\n");
}

export function buildCollabOutreachCheck(
  submissions: readonly {
    projectUrl: string;
    submitterUserId: string;
    status: string;
    updatedAt: Date;
  }[],
) {
  if (submissions.length === 0) return "None. GO ATTACK!!!";
  const mostRecentUpdate = submissions.reduce(
    (latest, current) =>
      current.updatedAt.getTime() > latest.getTime() ? current.updatedAt : latest,
    submissions[0]!.updatedAt,
  );
  const first = submissions[0]!;
  const lines = submissions.map(
    (submission) =>
      `<@${submission.submitterUserId}> — ${collabStatusLabel(submission.status)}`,
  );
  return [
    ...lines,
    `Project: ${first.projectUrl}`,
    `Updates: <t:${Math.floor(mostRecentUpdate.getTime() / 1000)}:R>`,
  ].join("\n");
}
