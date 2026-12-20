import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags } from "discord.js";
import {
  collabManagerRoleId,
  handleCheckIfCmReachedOutCommand,
  handleCollabStatusCommand,
  handleCollabStatusSelect,
  handleSubmitCollabCommand,
} from "./collab-discord";
import type { CollabStore } from "./collab-store";

function interaction(project: string) {
  const calls: Array<{ method: string; payload?: unknown }> = [];
  return {
    guildId: "test-guild",
    user: {
      id: "123456789012345678",
      username: "TestCM",
      globalName: "Test CM",
    },
    member: { roles: [collabManagerRoleId], displayName: "Test CM" },
    memberPermissions: null,
    options: {
      getString: () => project,
      getInteger: () => {
        throw new Error("submitcollab must not read a Spots option");
      },
    },
    calls,
    async deferReply(payload: unknown) {
      calls.push({ method: "deferReply", payload });
    },
    async editReply(payload: unknown) {
      calls.push({ method: "editReply", payload });
    },
    async followUp(payload: unknown) {
      calls.push({ method: "followUp", payload });
    },
  };
}

function lastContent(calls: Array<{ method: string; payload?: unknown }>) {
  const payload = calls.at(-1)?.payload;
  return typeof payload === "string"
    ? payload
    : (payload as { content?: string } | undefined)?.content;
}

test("submitcollab accepts only the project and posts no Spots line", async () => {
  const submissions: Array<Record<string, unknown>> = [];
  const updatedAt = new Date("2026-12-05T10:00:14Z");
  const store = {
    async createSubmission(input: Record<string, unknown>) {
      const submission = {
        id: 1,
        guildId: input.guildId,
        submitterUserId: input.submitterUserId,
        submitterUsername: input.submitterUsername,
        projectIdentity: input.projectIdentity,
        projectUrl: input.projectUrl,
        status: "pending",
        messageChannelId: null,
        messageId: null,
        createdAt: updatedAt,
        updatedAt,
      };
      submissions.push(submission);
      return {
        submission,
        duplicate: false,
        existingDistinctSubmitters: 0,
      };
    },
    async setMessageReference() {},
    async findByProject(guildId: string, identity: string) {
      return submissions.filter(
        (submission) =>
          submission.guildId === guildId &&
          submission.projectIdentity === identity,
      );
    },
  } as unknown as CollabStore;
  const publicPosts: Array<{ content: string }> = [];
  const client = {
    channels: {
      async fetch(channelId: string) {
        assert.equal(channelId, "1578778236068823163");
        return {
          guildId: "test-guild",
          isTextBased: () => true,
          async send(payload: { content: string }) {
            publicPosts.push(payload);
            return { id: "local-test-message" };
          },
        };
      },
    },
  };
  const logger = { error() {}, warn() {} };

  const submit = interaction("https://x.com/Quackiezzz");
  await handleSubmitCollabCommand(
    submit as never,
    client as never,
    "test-guild",
    store,
    logger as never,
    "1578778236068823163",
  );
  assert.deepEqual(submit.calls[0], {
    method: "deferReply",
    payload: { flags: MessageFlags.Ephemeral },
  });
  assert.equal(
    publicPosts[0]?.content,
    "📋 New Collab Submission!\nProject: https://x.com/quackiezzz\nSubmitted by: Test CM",
  );
  assert.equal(lastContent(submit.calls), "Your Collab submission was posted.");

  const status = interaction("https://x.com/Quackiezzz");
  await handleCollabStatusCommand(status as never, "test-guild", store);
  assert.deepEqual(status.calls[0], {
    method: "deferReply",
    payload: { flags: MessageFlags.Ephemeral },
  });
  assert.equal(
    lastContent(status.calls),
    "Collab Outreach Updated\n\nProject: https://x.com/quackiezzz\nCM: <@123456789012345678>\nStatus: pending",
  );

  const quackiezzz = interaction("https://x.com/Quackiezzz");
  await handleCheckIfCmReachedOutCommand(
    quackiezzz as never,
    "test-guild",
    store,
  );
  assert.match(lastContent(quackiezzz.calls) ?? "", /<@123456789012345678> — pending/);
  assert.match(
    lastContent(quackiezzz.calls) ?? "",
    /Project: https:\/\/x\.com\/quackiezzz/,
  );
  assert.match(lastContent(quackiezzz.calls) ?? "", /Updates: <t:1796464814:R>/);

  const afterbyteunits = interaction("https://x.com/Afterbyteunits");
  await handleCheckIfCmReachedOutCommand(
    afterbyteunits as never,
    "test-guild",
    store,
  );
  assert.equal(lastContent(afterbyteunits.calls), "None. GO ATTACK!!!");
  assert.ok(
    afterbyteunits.calls.some(
      (call) =>
        call.method === "deferReply" &&
        (call.payload as { flags?: number }).flags === MessageFlags.Ephemeral,
    ),
  );
});

test("submitcollab denies members without manager or moderation access before side effects", async () => {
  const denied = interaction("https://x.com/Quackiezzz");
  denied.member.roles = [];
  let storeCalls = 0;
  let channelCalls = 0;
  const store = {
    async createSubmission() {
      storeCalls++;
      throw new Error("should not reach storage");
    },
  } as unknown as CollabStore;
  const client = {
    channels: {
      async fetch() {
        channelCalls++;
        throw new Error("should not fetch for unauthorized member");
      },
    },
  };
  await handleSubmitCollabCommand(
    denied as never,
    client as never,
    "test-guild",
    store,
    { error() {}, warn() {} } as never,
    "1578778236068823163",
  );
  assert.equal(storeCalls, 0);
  assert.equal(channelCalls, 0);
  assert.match(
    lastContent(denied.calls) ?? "",
    /Only Collab Managers or members with moderation permissions/,
  );
});

test("completed Collab status invokes the target-embed synchronization callback", async () => {
  const calls: string[] = [];
  const submission = {
    id: 7,
    guildId: "test-guild",
    submitterUserId: "123456789012345678",
    submitterUsername: "Test CM",
    projectIdentity: "quackiezzz",
    projectUrl: "https://x.com/quackiezzz",
    status: "pending",
    messageChannelId: null,
    messageId: null,
    createdAt: new Date("2026-12-05T10:00:00Z"),
    updatedAt: new Date("2026-12-05T10:00:00Z"),
  };
  const interaction = {
    guildId: "test-guild",
    user: { id: submission.submitterUserId },
    customId: "alpha-collab:status-select:7",
    values: ["completed"],
    async reply(payload: unknown) { calls.push(`reply:${JSON.stringify(payload)}`); },
    async deferUpdate() { calls.push("deferUpdate"); },
    async editReply(payload: unknown) { calls.push(`edit:${JSON.stringify(payload)}`); },
  };
  const store = {
    async getById() { return submission; },
    async updateStatus(_id: number, _guildId: string, _userId: string, status: string) {
      assert.equal(status, "completed");
      return true;
    },
  } as unknown as CollabStore;
  await handleCollabStatusSelect(
    interaction as never,
    "test-guild",
    store,
    async (updated, status) => {
      calls.push(`target-sync:${updated.projectIdentity}:${status}`);
    },
  );
  assert.ok(calls.includes("target-sync:quackiezzz:completed"));
  assert.match(calls.at(-1) ?? "", /Collab status was updated privately/);
});
