import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCollabTargetEmbed,
  buildCollabTargetTestPreviewEmbed,
  buildPrivateTargetLine,
  collabTargetIntroduction,
  parseCollabTargetEntries,
  parseCollabTargetEdit,
} from "./collab-targets-domain";
import type { CollabTargetWithStatus } from "./collab-targets-store";

test("target parser accepts 20 numbered X projects and both contact types", () => {
  const entries = Array.from({ length: 20 }, (_, index) => {
    const contact = index === 0
      ? " | Discord: <@123456789012345678>"
      : index === 1
        ? " | X: @alpha_contact"
        : "";
    return `${index + 1}. https://x.com/Project_${index}${contact}`;
  }).join("\n");
  const result = parseCollabTargetEntries(entries);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.targets.length, 20);
  assert.deepEqual(
    result.targets[0],
    {
      projectIdentity: "project_0",
      projectUrl: "https://x.com/project_0",
      contactType: "discord",
      contactValue: "<@123456789012345678>",
    },
  );
  assert.equal(result.targets[1]?.contactType, "x");
  assert.equal(result.targets[1]?.contactValue, "@alpha_contact");
});

test("target parser normalizes duplicate links and keeps the supplied contact", () => {
  const result = parseCollabTargetEntries(
    "1. https://www.x.com/AlphaProject/\n2. @alphaproject | Discord: @manager",
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0]?.projectUrl, "https://x.com/alphaproject");
  assert.deepEqual(
    [result.targets[0]?.contactType, result.targets[0]?.contactValue],
    ["discord", "@manager"],
  );
});

test("target parser rejects over-20 batches and malformed contact types", () => {
  const tooMany = Array.from({ length: 21 }, (_, index) => `${index + 1}. project${index}`).join("\n");
  assert.deepEqual(parseCollabTargetEntries(tooMany), {
    ok: false,
    error: "Add no more than 20 projects in one submission.",
  });
  assert.equal(
    parseCollabTargetEntries("@project | Telegram: @contact").ok,
    false,
  );
  assert.equal(
    parseCollabTargetEntries("@project | X: not a valid handle!").ok,
    false,
  );
});

test("target edit parser accepts X and DC contacts and rejects partial contact pairs", () => {
  assert.deepEqual(
    parseCollabTargetEdit("@newproject", "DC", "<@123456789012345678>"),
    {
      ok: true,
      targets: [{
        projectIdentity: "newproject",
        projectUrl: "https://x.com/newproject",
        contactType: "discord",
        contactValue: "<@123456789012345678>",
      }],
    },
  );
  assert.deepEqual(
    parseCollabTargetEdit("https://x.com/newproject", "X", "@agent"),
    {
      ok: true,
      targets: [{
        projectIdentity: "newproject",
        projectUrl: "https://x.com/newproject",
        contactType: "x",
        contactValue: "@agent",
      }],
    },
  );
  assert.equal(parseCollabTargetEdit("@project", "X", "").ok, false);
  assert.deepEqual(parseCollabTargetEdit("@project", "", ""), {
    ok: true,
    targets: [{
      projectIdentity: "project",
      projectUrl: "https://x.com/project",
      contactType: null,
      contactValue: null,
    }],
  });
});

test("target embed uses the exact introduction and reflects latest status and contact", () => {
  const target: CollabTargetWithStatus = {
    id: 1,
    guildId: "guild",
    projectIdentity: "alphaproject",
    projectUrl: "https://x.com/alphaproject",
    contactType: "x",
    contactValue: "@manager",
    claimedByUserId: "123456789012345678",
    statusSnapshot: null,
    createdByUserId: "owner",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    status: "reached_out",
  };
  const embed = buildCollabTargetEmbed([target]).toJSON();
  assert.equal(embed.title, "🎯 Collab Targets");
  assert.match(embed.description ?? "", new RegExp(collabTargetIntroduction));
  assert.match(embed.description ?? "", /\[https:\/\/x\.com\/alphaproject\]/);
  assert.match(embed.description ?? "", /Reached out/);
  assert.match(embed.description ?? "", /Contact: X @manager/);
  assert.match(embed.description ?? "", /Claimed by <@123456789012345678>/);
  assert.match(buildPrivateTargetLine(target), /Claimed by <@123456789012345678>/);
});

test("unsubmitted targets show Go ATTACK without inventing contact or claimant data", () => {
  const target: CollabTargetWithStatus = {
    id: 1,
    guildId: "guild",
    projectIdentity: "newproject",
    projectUrl: "https://x.com/newproject",
    contactType: null,
    contactValue: null,
    claimedByUserId: null,
    statusSnapshot: null,
    createdByUserId: "owner",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    status: null,
  };
  const embed = buildCollabTargetEmbed([target]).toJSON();
  assert.match(embed.description ?? "", /Go ATTACK/);
  assert.doesNotMatch(embed.description ?? "", /Contact:|Claimed by/);
});

test("test preview labels claimed and available targets and has an explicit empty state", () => {
  const claimed: CollabTargetWithStatus = {
    id: 1,
    guildId: "guild",
    projectIdentity: "claimed",
    projectUrl: "https://x.com/claimed",
    contactType: "x",
    contactValue: "@agent",
    claimedByUserId: "123456789012345678",
    statusSnapshot: null,
    createdByUserId: "owner",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    status: "reached_out",
  };
  const available: CollabTargetWithStatus = {
    ...claimed,
    id: 2,
    projectIdentity: "available",
    projectUrl: "https://x.com/available",
    contactType: null,
    contactValue: null,
    claimedByUserId: null,
    status: null,
  };
  const preview = buildCollabTargetTestPreviewEmbed([claimed, available]).toJSON();
  assert.match(preview.title ?? "", /Test Preview/);
  assert.match(preview.description ?? "", /Reached out • Contact: X @agent • Claimed by <@123456789012345678>/);
  assert.match(preview.description ?? "", /Go ATTACK • Available/);
  const empty = buildCollabTargetTestPreviewEmbed([]).toJSON();
  assert.match(empty.description ?? "", /No active targets\./);
});
