import { EmbedBuilder, escapeMarkdown } from "discord.js";
import { normalizeXProject, collabStatusLabel } from "./collab-domain";
import type { CollabTarget } from "./collab-targets-store";
import { embedBorderColor } from "./embed-theme";

export const collabTargetOwnerId = "1541106547990470762";
export const collabTargetPrefix = "alpha-collab-target";
export const collabTargetAddButtonId = `${collabTargetPrefix}:add`;
export const collabTargetUpdateButtonId = `${collabTargetPrefix}:update`;
export const collabTargetAddModalId = `${collabTargetPrefix}:add-modal`;
export const collabTargetTestPreviewChannelId = "1520638977231814726";
export const collabTargetIntroduction =
  "Hi Collective Managers, you're so washed you can't secure these easy projects. Be professional 🧌";

export type CollabTargetContactType = "discord" | "x";
export type ParsedCollabTarget = {
  projectIdentity: string;
  projectUrl: string;
  contactType: CollabTargetContactType | null;
  contactValue: string | null;
};

export type ParsedCollabTargetEdit = ParsedCollabTarget;

export type ParseCollabTargetResult =
  | { ok: true; targets: ParsedCollabTarget[] }
  | { ok: false; error: string };

function normalizeContact(input: string): {
  type: CollabTargetContactType;
  value: string;
} | null {
  const contactMatch = input.trim().match(/^(discord|dc|x)\s*:\s*(.+)$/i);
  if (!contactMatch?.[1] || !contactMatch[2]) return null;
  const type = contactMatch[1].toLowerCase() === "x" ? "x" : "discord";
  const value = contactMatch[2].trim();
  if (type === "discord") {
    if (/^<@!?\d{15,22}>$/.test(value)) return { type, value };
    if (/^@[a-z0-9_.]{2,32}$/i.test(value)) return { type, value };
    return null;
  }
  const handle = value.replace(/^@/, "");
  if (!/^[a-z0-9_]{1,15}$/i.test(handle)) return null;
  return { type, value: `@${handle}` };
}

export function parseCollabTargetEdit(
  projectInput: string,
  contactTypeInput: string,
  contactValueInput: string,
): ParseCollabTargetResult {
  const project = normalizeXProject(projectInput);
  if (!project) {
    return { ok: false, error: "Enter a valid X profile link or handle." };
  }
  const contactType = contactTypeInput.trim();
  const contactValue = contactValueInput.trim();
  if (!contactType && !contactValue) {
    return {
      ok: true,
      targets: [{
        projectIdentity: project.identity,
        projectUrl: project.url,
        contactType: null,
        contactValue: null,
      }],
    };
  }
  if (!contactType || !contactValue || !/^(?:dc|discord|x)$/i.test(contactType)) {
    return {
      ok: false,
      error: "Use both a contact type (DC or X) and its handle, or leave both blank.",
    };
  }
  const contact = normalizeContact(`${contactType}: ${contactValue}`);
  if (!contact) {
    return {
      ok: false,
      error: contactType.toLowerCase() === "x"
        ? "Enter a valid X handle, such as @contact."
        : "Enter a Discord mention or handle, such as <@123456789012345678>.",
    };
  }
  return {
    ok: true,
    targets: [{
      projectIdentity: project.identity,
      projectUrl: project.url,
      contactType: contact.type,
      contactValue: contact.value,
    }],
  };
}

export function parseCollabTargetEntries(text: string): ParseCollabTargetResult {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) {
    return { ok: false, error: "Enter at least one X project link or handle." };
  }
  if (lines.length > 20) {
    return { ok: false, error: "Add no more than 20 projects in one submission." };
  }

  const targets = new Map<string, ParsedCollabTarget>();
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.replace(/^\s*(?:\d{1,2}[.)]\s*)/, "");
    const parts = line.split("|");
    if (parts.length > 2) {
      return {
        ok: false,
        error: `Entry ${index + 1} has too many separators. Use one optional “|” before a contact.`,
      };
    }
    const project = normalizeXProject(parts[0] ?? "");
    if (!project) {
      return {
        ok: false,
        error: `Entry ${index + 1} is not a valid X profile link or handle.`,
      };
    }
    let contactType: CollabTargetContactType | null = null;
    let contactValue: string | null = null;
    if (parts[1]?.trim()) {
      const contact = normalizeContact(parts[1]);
      if (!contact) {
        return {
          ok: false,
          error: `Entry ${index + 1} contact must use “Discord: @name”, “Discord: <@user-id>”, or “X: @handle”.`,
        };
      }
      contactType = contact.type;
      contactValue = contact.value;
    }
    const existing = targets.get(project.identity);
    targets.set(project.identity, {
      projectIdentity: project.identity,
      projectUrl: project.url,
      contactType: contactType ?? existing?.contactType ?? null,
      contactValue: contactValue ?? existing?.contactValue ?? null,
    });
  }

  return { ok: true, targets: [...targets.values()] };
}

export function collabTargetContactLabel(target: {
  contactType: string | null;
  contactValue: string | null;
}): string | null {
  if (!target.contactType || !target.contactValue) return null;
  const label = target.contactType === "discord" ? "Discord" : "X";
  return `Contact: ${label} ${target.contactValue}`;
}

export function buildCollabTargetEmbed(
  targets: readonly (CollabTarget & { status: string | null })[],
) {
  const entries = targets.map((target) => {
    const parts = [
      `[${escapeMarkdown(target.projectUrl)}](<${target.projectUrl}>)`,
      target.status ? collabStatusLabel(target.status) : "Go ATTACK",
      collabTargetContactLabel(target),
      target.claimedByUserId ? `Claimed by <@${target.claimedByUserId}>` : null,
    ].filter((part): part is string => Boolean(part));
    return `• ${parts.join(" • ")}`;
  });
  const description = [
    collabTargetIntroduction,
    "",
    ...(entries.length ? entries : ["No active targets."]),
  ].join("\n");
  if (description.length > 4096) {
    throw new Error("The target list is too long for one Discord embed.");
  }
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("🎯 Collab Targets")
    .setDescription(description);
}

export function buildCollabTargetTestPreviewEmbed(
  targets: readonly (CollabTarget & { status: string | null })[],
) {
  const entries = targets.map((target) => {
    const parts = [
      `[${escapeMarkdown(target.projectUrl)}](<${target.projectUrl}>)`,
      target.status ? collabStatusLabel(target.status) : "Go ATTACK",
      collabTargetContactLabel(target),
      target.claimedByUserId
        ? `Claimed by <@${target.claimedByUserId}>`
        : "Available",
    ].filter((part): part is string => Boolean(part));
    return `• ${parts.join(" • ")}`;
  });
  const description = [
    collabTargetIntroduction,
    "",
    "**TEST PREVIEW — not the persistent target message**",
    "",
    ...(entries.length ? entries : ["No active targets."]),
  ].join("\n");
  if (description.length > 4096) {
    throw new Error("The Collab target preview is too long for one Discord embed.");
  }
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("🎯 Collab Targets · Test Preview")
    .setDescription(description);
}

export function buildPrivateTargetLine(
  target: CollabTarget & { status: string | null },
) {
  const contact = collabTargetContactLabel(target);
  const status = target.status ? collabStatusLabel(target.status) : "Go ATTACK";
  return [
    `[${target.projectUrl}](<${target.projectUrl}>)`,
    status,
    contact,
    target.claimedByUserId ? `Claimed by <@${target.claimedByUserId}>` : null,
  ].filter((part): part is string => Boolean(part)).join(" • ");
}
