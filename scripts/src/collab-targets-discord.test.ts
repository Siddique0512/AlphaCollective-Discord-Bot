import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, MessageFlags } from "discord.js";
import {
  collabTargetAddButtonId,
  collabTargetAddModalId,
  collabTargetOwnerId,
  collabTargetTestPreviewChannelId,
  collabTargetUpdateButtonId,
} from "./collab-targets-domain";
import { collabManagerRoleId as collabTargetManagerRoleId } from "./collab-discord";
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
  claimedByUserId: null,
  statusSnapshot: null,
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
          claimedByUserId: old?.claimedByUserId ?? null,
          statusSnapshot: old?.statusSnapshot ?? null,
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
    async updateTarget(_guildId: string, identity: string, input: any) {
      const old = targets.find((target) => target.projectIdentity === identity);
      if (!old) return "missing" as const;
      if (completed.has(input.projectIdentity)) return "completed" as const;
      if (targets.some((target) =>
        target.id !== old.id && target.projectIdentity === input.projectIdentity
      )) return "conflict" as const;
      targets = targets.map((target) => target.id === old.id
        ? {
          ...target,
          ...input,
          statusSnapshot: old.status ?? old.statusSnapshot,
          updatedAt: new Date(),
        }
        : target);
      return "updated" as const;
    },
    async claimTarget(_guildId: string, identity: string, userId: string) {
      const target = targets.find((candidate) => candidate.projectIdentity === identity);
      if (!target) return "missing" as const;
      if (target.claimedByUserId && target.claimedByUserId !== userId) {
        return "already_claimed" as const;
      }
      target.claimedByUserId = userId;
      return "claimed" as const;
    },
    async unclaimTarget(_guildId: string, identity: string, userId: string) {
      const target = targets.find((candidate) => candidate.projectIdentity === identity);
      if (!target) return "missing" as const;
      if (target.claimedByUserId !== userId) return "not_claimant" as const;
      target.claimedByUserId = null;
      return "unclaimed" as const;
    },
    async assignTargetClaim(_guildId: string, identity: string, userId: string | null) {
      const target = targets.find((candidate) => candidate.projectIdentity === identity);
      if (!target) return false;
      target.claimedByUserId = userId;
      return true;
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

function fakeClient(options: { existingMessage?: boolean; managerIds?: string[] } = {}) {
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
    guilds: {
      async fetch() {
        return {
          members: {
            async fetch(id: string) {
              return {
                id,
                roles: {
                  cache: {
                    has: (roleId: string) =>
                      roleId === collabTargetManagerRoleId &&
                      (options.managerIds ?? ["123456789012345678"]).includes(id),
                  },
                },
              };
            },
          },
        };
      },
    },
  };
  return { client, calls };
}

function interactionBase(userId = collabTargetOwnerId, roleIds: string[] = []) {
  const calls: Array<{ method: string; payload?: any }> = [];
  return {
    calls,
    guildId: "guild",
    guild: {
      members: {
        async fetch() {
          return { roles: { cache: { has: (roleId: string) => roleIds.includes(roleId) } } };
        },
      },
    },
    user: { id: userId },
    options: {
      getChannel: () => ({ id: "new-channel", type: ChannelType.GuildText }),
    },
    customId: "",
    fields: { getTextInputValue: (_id?: string) => "" },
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
  modal.customId = collabTargetAddModalId;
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
  const { store, getTargets, getReference } = mockStore([baseTarget()]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client, calls } = fakeClient();
  const update = interactionBase();
  update.customId = collabTargetUpdateButtonId;
  await handleCollabTargetButton(update as never, client as never, "guild", store);
  assert.equal(update.calls[0]?.method, "deferReply");
  assert.equal(
    (update.calls[0]?.payload as { flags: number }).flags,
    MessageFlags.Ephemeral,
  );
  const privateReply = update.calls.at(-1)?.payload as { content: string; components: any[] };
  assert.match(privateReply.content, /https:\/\/x\.com\/project/);
  assert.match(privateReply.content, /test preview was posted to #collab-suggestions/i);
  assert.match(privateReply.content, /Contact: Discord/);
  assert.equal(privateReply.components.length, 1);
  assert.deepEqual(
    privateReply.components[0]?.toJSON().components.map((component: any) => component.label),
    ["Edit Target", "Assign CM", "Remove Target"],
  );
  assert.equal(calls.filter((call) => call.kind === "edit").length, 1);
  const previewPosts = calls.filter((call) => call.kind === "send");
  assert.equal(previewPosts.length, 1);
  assert.equal(previewPosts[0]?.channelId, collabTargetTestPreviewChannelId);
  const previewPayload = previewPosts[0]?.payload as any;
  const previewEmbed = previewPayload.embeds[0].toJSON();
  assert.match(previewEmbed.title, /Test Preview/);
  assert.match(previewEmbed.description, /Reached out • Contact: Discord/);
  assert.match(previewEmbed.description, /Available/);
  assert.equal(previewPayload.components, undefined);
  assert.deepEqual(getReference(), {
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
    previousChannelId: null,
    previousMessageId: null,
  });

  const remove = interactionBase();
  remove.customId = "alpha-collab-target:remove:project:0";
  await handleCollabTargetButton(remove as never, client as never, "guild", store);
  assert.equal(getTargets().length, 0);
  assert.equal(calls.filter((call) => call.kind === "edit").length, 2);
  assert.equal(calls.filter((call) => call.kind === "send").length, 1);
  assert.equal(remove.calls[0]?.method, "deferUpdate");
  assert.match(
    String((remove.calls.at(-1)?.payload as { content: string }).content),
    /no active targets/i,
  );
});

test("owner can edit one target while preserving its row, status, and claim", async () => {
  const existing = { ...baseTarget(), claimedByUserId: "987654321098765432" };
  const { store, getTargets } = mockStore([existing]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client, calls } = fakeClient();
  const editButton = interactionBase();
  editButton.customId = "alpha-collab-target:edit:project:0";
  await handleCollabTargetButton(editButton as never, client as never, "guild", store);
  assert.equal(editButton.calls[0]?.method, "showModal");
  const modalPayload = editButton.calls[0]?.payload as any;
  assert.equal(modalPayload.data.custom_id, "alpha-collab-target:edit-modal:project:0");

  const modal = interactionBase();
  modal.customId = "alpha-collab-target:edit-modal:project:0";
  modal.fields = {
    getTextInputValue(id: string) {
      return ({
        project: "https://x.com/renamed",
        "contact-type": "X",
        "contact-value": "@newcontact",
      } as Record<string, string>)[id] ?? "";
    },
  };
  await handleCollabTargetModal(modal as never, client as never, "guild", store);
  const updated = getTargets()[0]!;
  assert.equal(updated.id, existing.id);
  assert.equal(updated.projectIdentity, "renamed");
  assert.equal(updated.status, "reached_out");
  assert.equal(updated.statusSnapshot, "reached_out");
  assert.equal(updated.claimedByUserId, existing.claimedByUserId);
  assert.equal(updated.contactType, "x");
  assert.equal(updated.contactValue, "@newcontact");
  const editReply = modal.calls.at(-1)?.payload as any;
  assert.match(
    typeof editReply === "string" ? editReply : String(editReply?.content),
    /Target updated/,
  );
  const publicEdits = calls.filter((call) => call.kind === "edit");
  assert.equal(publicEdits.length, 1);
});

test("Collab Managers can privately claim and unclaim; another CM cannot take an existing claim", async () => {
  const { store, getTargets } = mockStore([baseTarget()]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client, calls } = fakeClient();
  const managerId = "123456789012345678";
  const update = interactionBase(managerId, [collabTargetManagerRoleId]);
  update.customId = collabTargetUpdateButtonId;
  await handleCollabTargetButton(update as never, client as never, "guild", store);
  assert.equal(update.calls[0]?.method, "deferReply");
  assert.equal(
    (update.calls[0]?.payload as { flags: number }).flags,
    MessageFlags.Ephemeral,
  );
  const view = update.calls.at(-1)?.payload as any;
  assert.match(view.content, /Reached out/);
  assert.deepEqual(
    view.components[0].toJSON().components.map((component: any) => component.label),
    ["Claim Target"],
  );
  assert.equal(calls.filter((call) => call.kind === "send").length, 0);

  const claim = interactionBase(managerId, [collabTargetManagerRoleId]);
  claim.customId = "alpha-collab-target:claim:project:0";
  await handleCollabTargetButton(claim as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, managerId);
  assert.match(String((claim.calls.at(-1)?.payload as any).content), /Claimed by <@123456789012345678>/);
  const publicPayload = calls.filter((call) => call.kind === "edit").at(-1)?.payload as any;
  assert.match(
    publicPayload.embeds[0].toJSON().description,
    /Claimed by <@123456789012345678>/,
  );

  const secondId = "111111111111111111";
  const secondClaim = interactionBase(secondId, [collabTargetManagerRoleId]);
  secondClaim.customId = "alpha-collab-target:claim:project:0";
  await handleCollabTargetButton(secondClaim as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, managerId);
  assert.match(String((secondClaim.calls.at(-1)?.payload as any).content), /already claimed/i);

  const unclaim = interactionBase(managerId, [collabTargetManagerRoleId]);
  unclaim.customId = "alpha-collab-target:unclaim:project:0";
  await handleCollabTargetButton(unclaim as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, null);

  const unauthorized = interactionBase(secondId);
  unauthorized.customId = "alpha-collab-target:claim:project:0";
  await handleCollabTargetButton(unauthorized as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, null);
  assert.match(String((unauthorized.calls.at(-1)?.payload as any).content), /Only Collab Managers/);
});

test("private pagination and claim controls stay bound to the selected project", async () => {
  const initial = Array.from({ length: 5 }, (_, index) => ({
    ...baseTarget(),
    id: index + 1,
    projectIdentity: `project${index}`,
    projectUrl: `https://x.com/project${index}`,
  }));
  const { store, getTargets } = mockStore(initial);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client } = fakeClient();
  const managerId = "123456789012345678";
  const update = interactionBase(managerId, [collabTargetManagerRoleId]);
  update.customId = collabTargetUpdateButtonId;
  await handleCollabTargetButton(update as never, client as never, "guild", store);
  const firstPage = update.calls.at(-1)?.payload as any;
  assert.match(firstPage.content, /project0/);
  assert.equal(firstPage.components.length, 5);

  const nextPage = interactionBase(managerId, [collabTargetManagerRoleId]);
  nextPage.customId = "alpha-collab-target:page:1";
  await handleCollabTargetButton(nextPage as never, client as never, "guild", store);
  const secondPage = nextPage.calls.at(-1)?.payload as any;
  assert.match(secondPage.content, /project4/);
  assert.doesNotMatch(secondPage.content, /project0/);
  assert.match(
    secondPage.components[0].toJSON().components[0].custom_id,
    /claim:project4:1$/,
  );

  const claim = interactionBase(managerId, [collabTargetManagerRoleId]);
  claim.customId = "alpha-collab-target:claim:project4:1";
  await handleCollabTargetButton(claim as never, client as never, "guild", store);
  assert.deepEqual(
    getTargets().filter((target) => target.claimedByUserId).map((target) => target.projectIdentity),
    ["project4"],
  );
});

test("owner can reassign a claim to a CM or release it from the private modal", async () => {
  const { store, getTargets } = mockStore([baseTarget()]);
  await store.saveMessageReference({
    guildId: "guild",
    channelId: "channel",
    messageId: "live-message",
  });
  const { client } = fakeClient();
  const assign = interactionBase();
  assign.customId = "alpha-collab-target:assign:project:0";
  await handleCollabTargetButton(assign as never, client as never, "guild", store);
  assert.equal(assign.calls[0]?.method, "showModal");

  const assignedId = "123456789012345678";
  const assignModal = interactionBase();
  assignModal.customId = "alpha-collab-target:assign-modal:project:0";
  assignModal.fields = { getTextInputValue: () => `<@${assignedId}>` };
  await handleCollabTargetModal(assignModal as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, assignedId);

  const releaseModal = interactionBase();
  releaseModal.customId = "alpha-collab-target:assign-modal:project:0";
  releaseModal.fields = { getTextInputValue: () => "" };
  await handleCollabTargetModal(releaseModal as never, client as never, "guild", store);
  assert.equal(getTargets()[0]?.claimedByUserId, null);
});

test("only the owner can edit or remove, and only owners or CMs can open Update Targets", async () => {
  const { store, getTargets } = mockStore([baseTarget()]);
  const { client, calls } = fakeClient();

  const unauthorizedUpdate = interactionBase("not-owner");
  unauthorizedUpdate.customId = collabTargetUpdateButtonId;
  await handleCollabTargetButton(
    unauthorizedUpdate as never,
    client as never,
    "guild",
    store,
  );
  assert.match(
    String((unauthorizedUpdate.calls.at(-1)?.payload as any).content),
    /owner or a Collab Manager/,
  );

  for (const action of ["edit", "assign", "remove"]) {
    const denied = interactionBase("not-owner", [collabTargetManagerRoleId]);
    denied.customId = `alpha-collab-target:${action}:project:0`;
    await handleCollabTargetButton(denied as never, client as never, "guild", store);
    assert.match(
      String((denied.calls.at(-1)?.payload as any).content),
      /Only the configured owner/,
    );
  }
  assert.equal(getTargets().length, 1);
  assert.equal(calls.filter((call) => call.kind === "send").length, 0);
});

test("stale edit and claim actions report removed targets without changing another project", async () => {
  const { store, getTargets } = mockStore([
    baseTarget(),
    { ...baseTarget(), id: 2, projectIdentity: "second", projectUrl: "https://x.com/second" },
  ]);
  const { client } = fakeClient();
  await store.removeTarget("guild", "project");
  const staleEdit = interactionBase();
  staleEdit.customId = "alpha-collab-target:edit-modal:project:0";
  staleEdit.fields = {
    getTextInputValue(id: string) {
      return ({
        project: "https://x.com/changed",
        "contact-type": "",
        "contact-value": "",
      } as Record<string, string>)[id] ?? "";
    },
  };
  await handleCollabTargetModal(staleEdit as never, client as never, "guild", store);
  assert.match(String(staleEdit.calls.at(-1)?.payload), /already removed/i);
  const staleClaim = interactionBase("123456789012345678", [collabTargetManagerRoleId]);
  staleClaim.customId = "alpha-collab-target:claim:project:0";
  await handleCollabTargetButton(staleClaim as never, client as never, "guild", store);
  assert.deepEqual(getTargets().map((target) => target.projectIdentity), ["second"]);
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
