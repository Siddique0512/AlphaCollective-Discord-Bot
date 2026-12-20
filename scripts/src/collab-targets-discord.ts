import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import type { Logger } from "pino";
import { collabManagerRoleId } from "./collab-discord";
import {
  buildCollabTargetEmbed,
  buildCollabTargetTestPreviewEmbed,
  buildPrivateTargetLine,
  collabTargetAddButtonId,
  collabTargetAddModalId,
  collabTargetOwnerId,
  collabTargetPrefix,
  collabTargetTestPreviewChannelId,
  collabTargetUpdateButtonId,
  parseCollabTargetEntries,
  parseCollabTargetEdit,
} from "./collab-targets-domain";
export { collabTargetPrefix } from "./collab-targets-domain";
import type {
  CollabTargetStore,
  CollabTargetWithStatus,
  TargetMessageReference,
} from "./collab-targets-store";

const targetPageSize = 4;
const targetIdentityPattern = /^[a-z0-9_]{1,15}$/;
const knownMissingMessageCodes = new Set([10003, 10008]);

function discordErrorCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = Number(error.code);
  return Number.isSafeInteger(code) ? code : undefined;
}

function targetButtonRow() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(collabTargetAddButtonId)
      .setLabel("Add Target")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(collabTargetUpdateButtonId)
      .setLabel("Update Targets")
      .setStyle(ButtonStyle.Secondary),
  );
}

function targetModal() {
  const projects = new TextInputBuilder()
    .setCustomId("projects")
    .setLabel("X projects and optional contacts")
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder(
      "1. https://x.com/project | Discord: <@123...>\n2. @project2 | X: @contact\n3. https://x.com/project3",
    )
    .setRequired(true)
    .setMaxLength(4000);
  return new ModalBuilder()
    .setCustomId(collabTargetAddModalId)
    .setTitle("Add Collab targets")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(projects));
}

function privateTargetComponents(
  targets: readonly CollabTargetWithStatus[],
  page: number,
  isOwnerView: boolean,
  viewerUserId: string,
) {
  const pageCount = Math.max(1, Math.ceil(targets.length / targetPageSize));
  const safePage = Math.min(Math.max(0, page), pageCount - 1);
  const selected = targets.slice(
    safePage * targetPageSize,
    safePage * targetPageSize + targetPageSize,
  );
  const rows = selected.map((target) => {
    const buttons: ButtonBuilder[] = [];
    if (isOwnerView) {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:edit:${target.projectIdentity}:${safePage}`)
          .setLabel("Edit Target")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:assign:${target.projectIdentity}:${safePage}`)
          .setLabel(target.claimedByUserId ? "Reassign / release" : "Assign CM")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:remove:${target.projectIdentity}:${safePage}`)
          .setLabel("Remove Target")
          .setStyle(ButtonStyle.Danger),
      );
    } else if (!target.claimedByUserId) {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:claim:${target.projectIdentity}:${safePage}`)
          .setLabel("Claim Target")
          .setStyle(ButtonStyle.Primary),
      );
    } else if (target.claimedByUserId === viewerUserId) {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:unclaim:${target.projectIdentity}:${safePage}`)
          .setLabel("Unclaim Target")
          .setStyle(ButtonStyle.Secondary),
      );
    } else {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:claimed:${target.projectIdentity}:${safePage}`)
          .setLabel("Already Claimed")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
      );
    }
    return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
  });
  if (pageCount > 1) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:page:${safePage - 1}`)
          .setLabel("Previous")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage === 0),
        new ButtonBuilder()
          .setCustomId(`${collabTargetPrefix}:page:${safePage + 1}`)
          .setLabel("Next")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage >= pageCount - 1),
      ),
    );
  }
  const lines = selected.map(
    (target) => `• ${buildPrivateTargetLine(target)}`,
  );
  const header = targets.length
    ? `Current targets (${safePage * targetPageSize + 1}–${safePage * targetPageSize + selected.length} of ${targets.length}):`
    : "There are no active targets.";
  return {
    page: safePage,
    components: rows,
    content: [header, ...lines].join("\n"),
  };
}

type TargetTextChannel = {
  id: string;
  guildId: string;
  type: ChannelType.GuildText;
  messages: {
    fetch(messageId: string): Promise<EditableTargetMessage>;
    fetch(options: { limit: number }): Promise<TargetMessageCollection>;
  };
  send(payload: unknown): Promise<{ id: string }>;
};

type ExistingTargetMessage = {
  id: string;
  author: { id: string };
  embeds: Array<{ title?: string; description?: string }>;
  edit(payload: unknown): Promise<unknown>;
  delete(): Promise<unknown>;
};

type TargetMessageCollection = {
  values(): IterableIterator<ExistingTargetMessage>;
};

type EditableTargetMessage = {
  edit(payload: unknown): Promise<unknown>;
  delete(): Promise<unknown>;
};

/*
 * The visual preview may exist before the first database reference is saved.
 * Adopt one matching bot-authored preview on first setup instead of posting a
 * second panel. Multiple matches are ambiguous and require manual cleanup.
 */
async function findUntrackedTargetPreview(
  channel: TargetTextChannel,
  botUserId: string | null,
) {
  if (!botUserId) return null;
  const result = await channel.messages.fetch({ limit: 100 });
  if (!result || typeof result !== "object" || !("values" in result)) return null;
  const messages = [
    ...(result as TargetMessageCollection).values(),
  ];
  const matches = messages.filter(
    (message) =>
      message.author?.id === botUserId &&
      message.embeds?.some(
        (embed) =>
          embed.title === "🎯 Collab Targets" &&
          embed.description?.startsWith(
            "Hi Collective Managers, you're so washed you can't secure these easy projects. Be professional 🧌",
          ),
      ),
  );
  if (matches.length > 1) {
    throw new Error("Multiple target embeds need manual review before setup.");
  }
  return matches[0] ?? null;
}

async function fetchGuildTextChannel(
  client: Client,
  channelId: string,
  guildId: string,
): Promise<TargetTextChannel> {
  const channel = await client.channels.fetch(channelId);
  if (
    !channel ||
    channel.type !== ChannelType.GuildText ||
    !("guildId" in channel) ||
    channel.guildId !== guildId ||
    !("messages" in channel) ||
    !("send" in channel)
  ) {
    throw new Error("The selected target channel is unavailable.");
  }
  return channel as unknown as TargetTextChannel;
}

async function clearPreviousMessage(
  client: Client,
  store: CollabTargetStore,
  reference: TargetMessageReference,
) {
  if (!reference.previousChannelId || !reference.previousMessageId) return;
  try {
    const channel = await client.channels.fetch(reference.previousChannelId);
    if (
      channel &&
      "messages" in channel &&
      channel.messages &&
      typeof channel.messages.fetch === "function"
    ) {
      const message = await channel.messages.fetch(reference.previousMessageId);
      if (message && "delete" in message) await message.delete();
    }
  } catch (error) {
    if (!knownMissingMessageCodes.has(discordErrorCode(error) ?? -1)) {
      throw error;
    }
  }
  await store.clearPreviousMessageReference(reference.guildId);
}

function targetMessagePayload(targets: CollabTargetWithStatus[]) {
  return {
    embeds: [buildCollabTargetEmbed(targets)],
    components: [targetButtonRow()],
    allowedMentions: { parse: [] },
  };
}

export async function syncCollabTargetEmbed(
  client: Client,
  store: CollabTargetStore,
  guildId: string,
  destinationChannelId?: string,
) {
  return store.withSetupLock(guildId, async () => {
    let reference = await store.getMessageReference(guildId);
    if (reference?.previousChannelId && reference.previousMessageId) {
      await clearPreviousMessage(client, store, reference);
      reference = await store.getMessageReference(guildId);
    }

    const channelId = destinationChannelId ?? reference?.channelId;
    if (!channelId) {
      if (destinationChannelId) {
        throw new Error("A destination channel is required to create the target embed.");
      }
      return { updated: false, cleanupComplete: true };
    }

    const channel = await fetchGuildTextChannel(client, channelId, guildId);
    const targets = await store.listTargets(guildId);
    const payload = targetMessagePayload(targets);

    if (reference?.channelId === channelId) {
      try {
        const message = await channel.messages.fetch(reference.messageId);
        await message.edit(payload);
        return { updated: true, cleanupComplete: true };
      } catch (error) {
        if (discordErrorCode(error) !== 10008) throw error;
      }
    }

    if (!reference) {
      const existingPreview = await findUntrackedTargetPreview(
        channel,
        client.user?.id ?? null,
      );
      if (existingPreview) {
        await existingPreview.edit(payload);
        await store.saveMessageReference({
          guildId,
          channelId,
          messageId: existingPreview.id,
        });
        return { updated: true, cleanupComplete: true };
      }
    }

    const oldReference =
      reference && reference.channelId !== channelId
        ? { channelId: reference.channelId, messageId: reference.messageId }
        : null;
    const message = await channel.send({
      ...payload,
      nonce: `target-${guildId}`.slice(0, 25),
      enforceNonce: true,
    });
    try {
      await store.saveMessageReference({
        guildId,
        channelId,
        messageId: message.id,
        previousChannelId: oldReference?.channelId ?? null,
        previousMessageId: oldReference?.messageId ?? null,
      });
    } catch (error) {
      await channel.messages.fetch(message.id).then((created) => created.delete())
        .catch(() => undefined);
      throw error;
    }

    if (oldReference) {
      const movedReference = await store.getMessageReference(guildId);
      if (movedReference) {
        try {
          await clearPreviousMessage(client, store, movedReference);
          return { updated: true, cleanupComplete: true };
        } catch {
          return { updated: true, cleanupComplete: false };
        }
      }
    }
    return { updated: true, cleanupComplete: true };
  });
}

export async function reconcileCollabTargetEmbed(
  client: Client,
  store: CollabTargetStore,
  guildId: string,
) {
  await store.pruneCompletedTargets(guildId);
  return syncCollabTargetEmbed(client, store, guildId);
}

function isOwner(interaction: { user: { id: string } }) {
  return interaction.user.id === collabTargetOwnerId;
}

async function isCollabManager(interaction: ButtonInteraction | ModalSubmitInteraction) {
  try {
    const member = await interaction.guild?.members.fetch(interaction.user.id);
    return member?.roles.cache.has(collabManagerRoleId) ?? false;
  } catch {
    return false;
  }
}

function editTargetModal(projectIdentity: string, page: number) {
  const project = new TextInputBuilder()
    .setCustomId("project")
    .setLabel("Project X link or handle")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("https://x.com/project")
    .setRequired(true)
    .setMaxLength(500);
  const contactType = new TextInputBuilder()
    .setCustomId("contact-type")
    .setLabel("Contact type (DC or X)")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("DC or X; leave both contact fields blank to clear")
    .setRequired(false)
    .setMaxLength(8);
  const contactValue = new TextInputBuilder()
    .setCustomId("contact-value")
    .setLabel("Contact handle or Discord mention")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("@handle or <@DiscordUserId>")
    .setRequired(false)
    .setMaxLength(100);
  return new ModalBuilder()
    .setCustomId(`${collabTargetPrefix}:edit-modal:${projectIdentity}:${page}`)
    .setTitle("Edit Collab target")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(project),
      new ActionRowBuilder<TextInputBuilder>().addComponents(contactType),
      new ActionRowBuilder<TextInputBuilder>().addComponents(contactValue),
    );
}

function ownerClaimModal(projectIdentity: string, page: number) {
  const member = new TextInputBuilder()
    .setCustomId("cm")
    .setLabel("CM Discord mention or user ID")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Leave blank to release this claim")
    .setRequired(false)
    .setMaxLength(30);
  return new ModalBuilder()
    .setCustomId(`${collabTargetPrefix}:assign-modal:${projectIdentity}:${page}`)
    .setTitle("Assign or release target")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(member));
}

async function replyWithPrivateTargets(
  interaction: ButtonInteraction,
  client: Client,
  guildId: string,
  store: CollabTargetStore,
  page: number,
  ownerView: boolean,
  defer = true,
  postTestPreview = false,
) {
  if (defer) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let publicSyncFailed = false;
  try {
    await syncCollabTargetEmbed(client, store, guildId);
  } catch {
    publicSyncFailed = true;
  }
  const targets = await store.listTargets(guildId);
  const view = privateTargetComponents(targets, page, ownerView, interaction.user.id);
  let previewPostFailed = false;
  if (postTestPreview) {
    try {
      const previewChannel = await fetchGuildTextChannel(
        client,
        collabTargetTestPreviewChannelId,
        guildId,
      );
      await previewChannel.send({
        embeds: [buildCollabTargetTestPreviewEmbed(targets)],
        allowedMentions: { parse: [] },
      });
    } catch {
      previewPostFailed = true;
    }
  }
  const notes = [
    publicSyncFailed
      ? "The persistent target embed could not refresh. Press Update Targets to retry."
      : "",
    postTestPreview
      ? previewPostFailed
        ? "The test preview could not be posted to #collab-suggestions."
        : "A separate test preview was posted to #collab-suggestions."
      : "",
  ].filter(Boolean);
  await interaction.editReply({
    content: [view.content, ...notes].join("\n\n"),
    components: view.components,
    allowedMentions: { parse: [] },
  });
}

export async function handleCollabTargetSetupCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  guildId: string,
  store: CollabTargetStore,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!isOwner(interaction)) {
    await interaction.editReply("Only the configured owner can manage Collab targets.");
    return;
  }
  if (interaction.guildId !== guildId) {
    await interaction.editReply("Collab targets can only be managed in the configured server.");
    return;
  }
  const channel = interaction.options.getChannel("channel", true);
  if (channel.type !== ChannelType.GuildText) {
    await interaction.editReply("Choose a text channel in the configured server.");
    return;
  }
  try {
    const result = await syncCollabTargetEmbed(
      client,
      store,
      guildId,
      channel.id,
    );
    await interaction.editReply(
      result.cleanupComplete
        ? "The persistent Collab target embed is ready in the selected channel."
        : "The target embed was moved, but the previous message could not be deleted yet. Run setup again to retry cleanup.",
    );
  } catch {
    await interaction.editReply(
      "The Collab target embed could not be updated. Check the bot's channel permissions and try again.",
    );
  }
}

export async function handleCollabTargetButton(
  interaction: ButtonInteraction,
  client: Client,
  guildId: string,
  store: CollabTargetStore,
) {
  if (interaction.guildId !== guildId) {
    await interaction.reply({
      content: "Collab targets can only be managed in the configured server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const [, action, identity, pageText] = interaction.customId.split(":");
  const requestedPage = Number(action === "page" ? identity : pageText ?? "0");
  const page = Number.isSafeInteger(requestedPage) && requestedPage >= 0
    ? requestedPage
    : 0;
  if (interaction.customId === collabTargetAddButtonId) {
    if (!isOwner(interaction)) {
      await interaction.reply({
        content: "Only the configured owner can add Collab targets.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.showModal(targetModal());
    return;
  }
  if (
    action === "edit" ||
    action === "assign" ||
    action === "remove"
  ) {
    if (!isOwner(interaction)) {
      await interaction.reply({
        content: "Only the configured owner can edit, assign, or remove targets.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!identity || !targetIdentityPattern.test(identity)) {
      await interaction.reply({
        content: "That Collab target action is no longer available.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (action === "edit") {
      await interaction.showModal(editTargetModal(identity, page));
      return;
    }
    if (action === "assign") {
      await interaction.showModal(ownerClaimModal(identity, page));
      return;
    }
    await interaction.deferUpdate();
    const removed = await store.removeTarget(guildId, identity);
    let syncFailed = false;
    try {
      await syncCollabTargetEmbed(client, store, guildId);
    } catch {
      syncFailed = true;
    }
    const targets = await store.listTargets(guildId);
    const view = privateTargetComponents(
      targets,
      page,
      true,
      interaction.user.id,
    );
    const message = removed
      ? syncFailed
        ? `${view.content}\n\nThe target was removed, but the public embed could not refresh. Press Update Targets to retry.`
        : view.content
      : `${view.content}\n\nThat target was already removed.`;
    await interaction.editReply({
      content: message,
      components: view.components,
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (action === "claim" || action === "unclaim") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!identity || !targetIdentityPattern.test(identity)) {
      await interaction.editReply({
        content: "That Collab target action is no longer available.",
        components: [],
      });
      return;
    }
    if (!await isCollabManager(interaction)) {
      await interaction.editReply({
        content: "Only Collab Managers can claim or unclaim targets.",
        components: [],
      });
      return;
    }
    const result = action === "claim"
      ? await store.claimTarget(guildId, identity, interaction.user.id)
      : await store.unclaimTarget(guildId, identity, interaction.user.id);
    const targets = await store.listTargets(guildId);
    const view = privateTargetComponents(
      targets,
      page,
      false,
      interaction.user.id,
    );
    let notice = "";
    if (result === "missing") notice = "That target is no longer available.";
    if (result === "already_claimed") {
      notice = "Another CM has already claimed this target.";
    }
    if (result === "not_claimant") {
      notice = "Only the current claimant can unclaim this target.";
    }
    let publicSyncFailed = false;
    try {
      await syncCollabTargetEmbed(client, store, guildId);
    } catch {
      publicSyncFailed = true;
    }
    await interaction.editReply({
      content: [
        view.content,
        notice,
        publicSyncFailed ? "The public target embed could not refresh; ask the owner to retry Update Targets." : "",
      ].filter(Boolean).join("\n\n"),
      components: view.components,
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (
    interaction.customId === collabTargetUpdateButtonId ||
    action === "page"
  ) {
    if (isOwner(interaction)) {
      const isPageInteraction = action === "page";
      if (isPageInteraction) await interaction.deferUpdate();
      await replyWithPrivateTargets(
        interaction,
        client,
        guildId,
        store,
        action === "page" ? page : 0,
        true,
        !isPageInteraction,
        interaction.customId === collabTargetUpdateButtonId,
      );
      return;
    }
    if (action === "page") await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await isCollabManager(interaction)) {
      await interaction.editReply({
        content: "Only the configured owner or a Collab Manager can view targets.",
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    await replyWithPrivateTargets(
      interaction,
      client,
      guildId,
      store,
      action === "page" ? page : 0,
      false,
      false,
    );
    return;
  }

  await interaction.reply({
    content: "That Collab target action is no longer available.",
    flags: MessageFlags.Ephemeral,
  });
}

export async function handleCollabTargetModal(
  interaction: ModalSubmitInteraction,
  client: Client,
  guildId: string,
  store: CollabTargetStore,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (interaction.guildId !== guildId) {
    await interaction.editReply("Collab targets can only be managed in the configured server.");
    return;
  }
  const [, action, identity] = interaction.customId.split(":");
  if (action === "edit-modal") {
    if (!isOwner(interaction)) {
      await interaction.editReply("Only the configured owner can edit Collab targets.");
      return;
    }
    if (!identity || !targetIdentityPattern.test(identity)) {
      await interaction.editReply("That target is no longer available.");
      return;
    }
    const parsedEdit = parseCollabTargetEdit(
      interaction.fields.getTextInputValue("project"),
      interaction.fields.getTextInputValue("contact-type"),
      interaction.fields.getTextInputValue("contact-value"),
    );
    if (!parsedEdit.ok) {
      await interaction.editReply(parsedEdit.error);
      return;
    }
    const edit = parsedEdit.targets[0]!;
    const result = await store.updateTarget(guildId, identity, edit);
    if (result === "missing") {
      await interaction.editReply("That target was already removed.");
      return;
    }
    if (result === "conflict") {
      await interaction.editReply("Another active target already uses that X account.");
      return;
    }
    if (result === "completed") {
      await interaction.editReply("That X account is already marked completed and cannot be added as an active target.");
      return;
    }
    try {
      await syncCollabTargetEmbed(client, store, guildId);
      await interaction.editReply("Target updated. The public Collab Targets embed is current.");
    } catch {
      await interaction.editReply(
        "Target updated, but the public embed could not refresh. Use Update Targets to retry.",
      );
    }
    return;
  }

  if (action === "assign-modal") {
    if (!isOwner(interaction)) {
      await interaction.editReply("Only the configured owner can reassign or release claims.");
      return;
    }
    if (!identity || !targetIdentityPattern.test(identity)) {
      await interaction.editReply("That target is no longer available.");
      return;
    }
    const rawMember = interaction.fields.getTextInputValue("cm").trim();
    let claimantId: string | null = null;
    if (rawMember) {
      const memberMatch = rawMember.match(/^(?:<@!?(\d{15,22})>|(\d{15,22}))$/);
      claimantId = memberMatch?.[1] ?? memberMatch?.[2] ?? null;
      if (!claimantId) {
        await interaction.editReply("Enter a CM Discord mention or numeric user ID, or leave it blank to release the claim.");
        return;
      }
      try {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch(claimantId);
        if (!member.roles.cache.has(collabManagerRoleId)) {
          await interaction.editReply("That member does not have the Collab Manager role.");
          return;
        }
      } catch {
        await interaction.editReply("That member could not be found in this server.");
        return;
      }
    }
    const updated = await store.assignTargetClaim(guildId, identity, claimantId);
    if (!updated) {
      await interaction.editReply("That target was already removed.");
      return;
    }
    try {
      await syncCollabTargetEmbed(client, store, guildId);
      await interaction.editReply({
        content: claimantId
          ? `Claim assigned to <@${claimantId}>. The public embed is current.`
          : "Claim released. The public embed is current.",
        allowedMentions: { parse: [] },
      });
    } catch {
      await interaction.editReply(
        "Claim saved, but the public embed could not refresh. Use Update Targets to retry.",
      );
    }
    return;
  }

  if (interaction.customId !== collabTargetAddModalId) {
    await interaction.editReply("That Collab target form is no longer available.");
    return;
  }
  if (!isOwner(interaction)) {
    await interaction.editReply("Only the configured owner can add Collab targets.");
    return;
  }
  const parsed = parseCollabTargetEntries(
    interaction.fields.getTextInputValue("projects"),
  );
  if (!parsed.ok) {
    await interaction.editReply(parsed.error);
    return;
  }
  try {
    const completed = await store.completedProjectIdentities(
      guildId,
      parsed.targets.map((target) => target.projectIdentity),
    );
    const existing = await store.listTargets(guildId);
    const candidateMap = new Map(
      existing.map((target) => [target.projectIdentity, target]),
    );
    for (const target of parsed.targets) {
      if (completed.has(target.projectIdentity)) continue;
      const prior = candidateMap.get(target.projectIdentity);
      candidateMap.set(target.projectIdentity, {
        id: prior?.id ?? 0,
        guildId,
        projectIdentity: target.projectIdentity,
        projectUrl: target.projectUrl,
        contactType: target.contactType ?? prior?.contactType ?? null,
        contactValue: target.contactValue ?? prior?.contactValue ?? null,
        claimedByUserId: prior?.claimedByUserId ?? null,
        statusSnapshot: prior?.statusSnapshot ?? null,
        createdByUserId: prior?.createdByUserId ?? interaction.user.id,
        createdAt: prior?.createdAt ?? new Date(),
        updatedAt: new Date(),
        status: prior?.status ?? null,
      });
    }
    buildCollabTargetEmbed([...candidateMap.values()]);
    const result = await store.upsertTargets(
      guildId,
      interaction.user.id,
      parsed.targets,
    );
    let failed = false;
    try {
      await syncCollabTargetEmbed(client, store, guildId);
    } catch {
      failed = true;
    }
    await interaction.editReply(
      failed
        ? "Targets were saved, but the public embed could not be updated. Press Update Targets to retry."
        : `${result.saved} target entries saved. The target embed is up to date.`,
    );
  } catch {
    await interaction.editReply(
      "Targets could not be saved or the embed exceeds Discord's display limit. No submitted account details were shown publicly.",
    );
  }
}

export async function refreshCollabTargetEmbedAfterStatus(
  client: Client,
  store: CollabTargetStore,
  guildId: string,
  logger: Logger,
) {
  try {
    await store.pruneCompletedTargets(guildId);
    await syncCollabTargetEmbed(client, store, guildId);
  } catch (error) {
    logger.error(
      { guildId, err: error },
      "Could not refresh the Collab target embed after a status change.",
    );
    throw error;
  }
}
