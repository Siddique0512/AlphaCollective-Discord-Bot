import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, MessageFlags } from "discord.js";
import {
  collabTargetAddButtonId,
  collabTargetOwnerId,
  collabTargetUpdateButtonId,
} from "./collab-targets-domain";
import {
  handleCollabTargetButton,
  handleCollabTargetModal,
  handleCollabTargetSetupCommand,
  reconcileCollabTargetEmbed,
  syncCollabTargetEmbed,
} from "./collab-targets-discord";
import type {
  CollabTargetStore,
  CollabTargetWithStatus,
  TargetMessageReference,
} from "./collab-targets-store";

const baseTarget = (): CollabTargetWithStatus => ({
  id: 1,
  guildId: "guild",
  projectIdentity: "project",
  projectUrl: "https://x.com/project",
  contactType: "discord",
  contactValue: "<@123456789012345678>",
  createdByUserId: collabTargetOwnerId,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  status: "reached_out",
});

function mockStore(initialTargets: CollabTargetWithStatus[] = []) {
  let targets = [...initialTargets];
  let reference: TargetMessageReference | null = null;
  const calls: string[] = [];
  const completed = new Set(["alreadycomplete"]);
  const store = {
    calls,
    async listTargets() {
      return [...targets];
    },
    async completedProjectIdentities(_guildId: string, ids: readonly string[]) {
      return new Set(ids.filter((id) => completed.has(id)));
    },
    async upsertTargets(_guildId: string, userId: string, inputs: any[]) {
      calls.push(`upsert:${userId}`);
      for (const input of inputs) {
        if (completed.has(input.projectIdentity)) continue;
        const old = targets.find((target) => target.projectIdentity === input.projectIdentity);
        targets = targets.filter((target) => target.projectIdentity !== input.projectIdentity);
        targets.push({
          id: old?.id ?? targets.length + 1,
          guildId: "guild",
          ...input,
          contactType: input.contactType ?? old?.contactType ?? null,
          contactValue: input.contactValue ?? old?.contactValue ?? null,
          createdByUserId: old?.createdByUserId ?? userId,
          createdAt: old?.createdAt ?? new Date(),
          updatedAt: new Date(),
          status: old?.status ?? "pending",
        });
      }
      return { saved: inputs.filter((input) => !completed.has(input.projectIdentity)).length, skippedCompleted: 1 };
    },
    async removeTarget(_guildId: string, identity: string) {
      const previous = targets.length;
      targets = targets.filter((target) => target.projectIdentity !== identity);
      return previous !== targets.length;
    },
    async pruneCompletedTargets() {
      return 0;
    },
    async getMessageReference() {
      return reference;
    },
    async saveMessageReference(input: any) {
      reference = {
        guildId: input.guildId,
        channelId: input.channelId,
        messageId: input.messageId,
        previousChannelId: input.previousChannelId ?? null,
        previousMessageId: input.previousMessageId ?? null,
      };
    },
    async clearPreviousMessageReference() {
      if (reference) reference = { ...reference, previousChannelId: null, previousMessageId: null };
    },
    async withSetupLock(_guildId: string, action: () => Promise<unknown>) {
      return action();
    },
  };
  return { store: store as unknown as CollabTargetStore, calls, getTargets: () => targets, getReference: () => reference };
}

function fakeClient(options: { existingMessage?: boolean } = {}) {
  const calls: Array<{ kind: string; channelId: string; payload?: any }> = [];
  const channels = new Map<string, any>();
  const makeChannel = (id: string) => {
    const channel = {
      id,
      guildId: "guild",
      type: ChannelType.GuildText,
      messages: {
        async fetch(messageId: string) {
          calls.push({ kind: "fetch-message", channelId: id });
          if (options.existingMessage && messageId === "old-message" || messageId === "live-message") {
            return {
              async edit(payload: unknown) {
                calls.push({ kind: "edit", channelId: id, payload });
              },
              async delete() {
                calls.push({ kind: "delete", channelId: id });
              },
            };
          }
          const error = new Error("unknown message") as Error & { code: number };
          error.code = 10008;
          throw error;
        },
      },
      async send(payload: unknown) {
        calls.push({ kind: "send", channelId: id, payload });
        return { id: `sent-${id}` };
      },
    };
    channels.set(id, channel);
    return channel;
  };
  const client = {
    channels: {
      async fetch(id: string) {
        return channels.get(id) ?? makeChannel(id);
      },
    },
  };
  return { client, calls };
}

function interactionBase(userId = collabTargetOwnerId) {
  const calls: Array<{ method: string; payload?: any }> = [];
  return {
    calls,
    guildId: "guild",
    user: { id: userId },
    options: {
      getChannel: () => ({ id: "new-channel", type: ChannelType.GuildText }),
    },
    customId: "",
    fields: { getTextInputValue: () => "" },
    async deferReply(payload: unknown) { calls.push({ method: "deferReply", payload }); },
    async reply(payload: unknown) { calls.push({ method: "reply", payload }); },
    async editReply(payload: unknown) { calls.push({ method: "editReply", payload }); },
    async deferUpdate() { calls.push({ method: "deferUpdate" }); },
    async update(payload: unknown) { calls.push({ method: "update", payload }); },
    async showModal(payload: unknown) { calls.push({ method: "showModal", payload }); },
  };
}

test("target setup is owner-only, publishes one persistent embed, and deletes the old post when moved", async () => {
  const { store, getReference } = mockStore([baseTarget()]);
  const { client, calls } = fakeClient({ existingMessage: true });
  let deleted = 0;
  // The previous-channel fetch returns an old message to be deleted.
  (client.channels.fetch as any) = async (id: string) => ({
    id,
    guildId: "guild",
    type: ChannelType.GuildText,
    messages: {
      async fetch() {
        return {
          async edit() {},
          async delete() { deleted++; },
        };
      },
    },
    async send(payload: unknown) {
      calls.push({ kind: "send", channelId: id, payload });
      return { id: "new-message" };
    },
  });
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "old-channel",
    messageId: "old-message",
  });
  const owner = interactionBase();
  await handleCollabTargetSetupCommand(owner as never, client as never, "guild", store);
  assert.equal(owner.calls[0]?.method, "deferReply");
  assert.equal((owner.calls[0]?.payload as { flags: number }).flags, MessageFlags.Ephemeral);
  assert.equal(calls.filter((call) => call.kind === "send").length, 1);
  assert.equal(deleted, 1);
  assert.equal(getReference()?.channelId, "new-channel");
  assert.equal(getReference()?.previousMessageId, null);

  const denied = interactionBase("another-user");
  await handleCollabTargetSetupCommand(denied as never, client as never, "guild", store);
  assert.match(String(denied.calls.at(-1)?.payload), /Only the configured owner/);
});

test("Add Target opens a private modal; bulk add skips completed projects and stores optional contacts", async () => {
  const { store, calls: storeCalls, getTargets } = mockStore();
  const { client } = fakeClient();
  const add = interactionBase();
  add.customId = collabTargetAddButtonId;
  await handleCollabTargetButton(add as never, client as never, "guild", store);
  assert.equal(add.calls[0]?.method, "showModal");

  const modal = interactionBase();
  modal.fields = {
    getTextInputValue: () =>
      "1. https://x.com/ProjectA | Discord: <@123456789012345678>\n2. @alreadycomplete\n3. @ProjectB | X: @contact",
  };
  await handleCollabTargetModal(modal as never, client as never, "guild", store);
  assert.equal(modal.calls[0]?.method, "deferReply");
  assert.equal(storeCalls[0], `upsert:${collabTargetOwnerId}`);
  assert.deepEqual(getTargets().map((target) => target.projectIdentity), ["projecta", "projectb"]);
  assert.equal(getTargets()[0]?.contactType, "discord");
  assert.equal(getTargets()[1]?.contactType, "x");
  assert.doesNotMatch(String(modal.calls.at(-1)?.payload), /secured|already complete/i);
});

test("Update Targets is private and Remove Target refreshes the one existing public embed", async () => {
  const { store, getTargets } = mockStore([baseTarget()]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client, calls } = fakeClient();
  const update = interactionBase();
  update.customId = collabTargetUpdateButtonId;
  await handleCollabTargetButton(update as never, client as never, "guild", store);
  assert.equal((update.calls[0]?.payload as { flags: number }).flags, MessageFlags.Ephemeral);
  const privateReply = update.calls.at(-1)?.payload as { content: string; components: any[] };
  assert.match(privateReply.content, /https:\/\/x\.com\/project/);
  assert.match(privateReply.content, /Contact: Discord/);
  assert.equal(privateReply.components.length, 1);
  assert.equal(calls.filter((call) => call.kind === "edit").length, 1);
  assert.equal(calls.filter((call) => call.kind === "send").length, 0);

  const remove = interactionBase();
  remove.customId = "alpha-collab-target:remove:project:0";
  await handleCollabTargetButton(remove as never, client as never, "guild", store);
  assert.equal(getTargets().length, 0);
  assert.equal(calls.filter((call) => call.kind === "edit").length, 2);
  assert.equal(remove.calls[0]?.method, "deferUpdate");
  assert.match(
    String((remove.calls.at(-1)?.payload as { content: string }).content),
    /no active targets/i,
  );
});

test("startup reconciliation edits the saved target message instead of posting a duplicate", async () => {
  const { store } = mockStore([baseTarget()]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client, calls } = fakeClient();
  await reconcileCollabTargetEmbed(client as never, store, "guild");
  assert.equal(calls.filter((call) => call.kind === "edit").length, 1);
  assert.equal(calls.filter((call) => call.kind === "send").length, 0);
});

test("first setup adopts the existing visual preview instead of posting a second embed", async () => {
  const { store, getReference } = mockStore();
  const calls: string[] = [];
  const existing = {
    id: "preview-message",
    author: { id: "bot-user" },
    embeds: [{
      title: "🎯 Collab Targets",
      description:
        "Hi Collective Managers, you're so washed you can't secure these easy projects. Be professional 🧌\n\nNo active targets.",
    }],
    async edit() { calls.push("edit"); },
    async delete() {},
  };
  const client = {
    user: { id: "bot-user" },
    channels: {
      async fetch(id: string) {
        return {
          id,
          guildId: "guild",
          type: ChannelType.GuildText,
          messages: {
            async fetch(input: string | { limit: number }) {
              if (typeof input === "string") {
                const error = new Error("message missing") as Error & { code: number };
                error.code = 10008;
                throw error;
              }
              return new Map([[existing.id, existing]]);
            },
          },
          async send() { calls.push("send"); return { id: "unexpected-message" }; },
        };
      },
    },
  };
  await syncCollabTargetEmbed(client as never, store, "guild", "channel");
  assert.deepEqual(calls, ["edit"]);
  assert.equal(getReference()?.messageId, "preview-message");
});

test("unauthorized target buttons are rejected ephemerally", async () => {
  const { store } = mockStore();
  const { client } = fakeClient();
  const button = interactionBase("not-owner");
  button.customId = collabTargetAddButtonId;
  await handleCollabTargetButton(button as never, client as never, "guild", store);
  assert.equal(button.calls[0]?.method, "reply");
  assert.equal((button.calls[0]?.payload as { flags: number }).flags, MessageFlags.Ephemeral);
});
