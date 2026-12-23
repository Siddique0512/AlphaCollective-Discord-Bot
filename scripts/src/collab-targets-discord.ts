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
) {
  const pageCount = Math.max(1, Math.ceil(targets.length / targetPageSize));
  const safePage = Math.min(Math.max(0, page), pageCount - 1);
  const selected = targets.slice(
    safePage * targetPageSize,
    safePage * targetPageSize + targetPageSize,
  );
  const rows = selected.map((target) => {
    return isOwnerView
      ? new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${collabTargetPrefix}:remove:${target.projectIdentity}:${safePage}`)
            .setLabel("Remove Target")
            .setStyle(ButtonStyle.Danger),
        )
      : null;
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
    components: rows.filter(
      (row): row is ActionRowBuilder<ButtonBuilder> => row !== null,
    ),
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
  const view = privateTargetComponents(targets, page, ownerView);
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
  } catch (error) {
    const code = error instanceof Object && "code" in error ? String(error.code) : "";
    if (code === "42P01" || code === "42703") {
      await interaction.editReply("Collab target storage needs the database migration in docs/sql/alpha-collab-targets.sql.");
      return;
    }
    if (code === "50001" || code === "50013") {
      await interaction.editReply("Check View Channel, Read Message History, Send Messages and Embed Links for the bot in that channel.");
      return;
    }
    await interaction.editReply("The Collab target embed could not be updated. Check the selected channel and retry.");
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
  if (action === "remove") {
    if (!isOwner(interaction)) {
      await interaction.reply({
        content: "Only the configured owner can remove targets.",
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
