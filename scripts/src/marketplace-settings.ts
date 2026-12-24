import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type StringSelectMenuInteraction, type ModalSubmitInteraction, type Client } from "discord.js";
import { alphaMarketplaceItemsTable, db } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { archiveMarketplaceItem, getMarketplaceItem, listMarketplaceItemsForRefresh, MarketplaceError } from "./marketplace-service";
import { buildMarketplaceRemoveConfirmation } from "./marketplace-view";
import { hasMarketplaceStaffPermission, syncMarketplaceMenuMessage } from "./marketplace-discord";
import type { createBotLogger } from "./bot-logging";

type Logger = ReturnType<typeof createBotLogger>;
const prefix = "alpha-marketplace:settings";

function allowed(interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction, guildId: string, actor?: string) {
  return interaction.guildId === guildId && (!actor || actor === interaction.user.id) && hasMarketplaceStaffPermission(interaction.memberPermissions);
}

function actionRow(id: number, actor: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}:edit:${id}:${actor}`).setLabel("Update Item").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${prefix}:remove:${id}:${actor}`).setLabel("Remove Item").setStyle(ButtonStyle.Danger),
  );
}

export async function openMarketplaceSettings(interaction: ButtonInteraction, guildId: string) {
  if (!allowed(interaction, guildId)) {
    await interaction.reply({ content: "Marketplace settings require Manage Server permission.", flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const items = await listMarketplaceItemsForRefresh(guildId);
  if (!items.length) {
    await interaction.editReply("There are no current items to manage.");
    return;
  }
  await interaction.editReply({
    content: "**Marketplace settings**\nSelect an item to update or remove. Existing purchase records are preserved.",
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(`${prefix}:select:${interaction.user.id}`).setPlaceholder("Choose an item")
        .addOptions(items.slice(-25).map(item => new StringSelectMenuOptionBuilder()
          .setLabel(`#${item.id} ${item.name}`.slice(0, 100)).setValue(String(item.id))
          .setDescription(`${item.price} Alpha$ · ${item.status}`.slice(0, 100)))),
    )],
  });
}

export async function selectMarketplaceSettingsItem(interaction: StringSelectMenuInteraction, guildId: string) {
  const actor = interaction.customId.split(":")[3];
  if (!allowed(interaction, guildId, actor)) {
    await interaction.reply({ content: "Only the staff member who opened these settings can continue.", flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferUpdate();
  const id = Number(interaction.values[0]);
  const item = Number.isSafeInteger(id) ? await getMarketplaceItem(guildId, id) : null;
  if (!item || !["active", "sold_out"].includes(item.status)) {
    await interaction.editReply({ content: "That item is no longer available.", components: [] });
    return;
  }
  await interaction.editReply({
    content: `**#${item.id} ${item.name}**\nPrice ${item.price} Alpha$ · Stock ${item.quantity ?? "Unlimited"}\n${item.description ?? "No description"}`,
    components: [actionRow(item.id, interaction.user.id)],
  });
}

export async function marketplaceSettingsAction(interaction: ButtonInteraction, client: Client, guildId: string, logger: Logger) {
  const [, , action, textId, actor] = interaction.customId.split(":");
  if (!allowed(interaction, guildId, actor)) {
    await interaction.reply({ content: "Only the staff member who opened these settings can continue.", flags: MessageFlags.Ephemeral });
    return;
  }
  const id = Number(textId);
  if (!Number.isSafeInteger(id) || id < 1) throw new MarketplaceError("Invalid item.");
  const item = await getMarketplaceItem(guildId, id);
  if (!item || !["active", "sold_out"].includes(item.status)) {
    await interaction.reply({ content: "That item is no longer available.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (action === "remove") {
    await interaction.reply({ ...buildMarketplaceRemoveConfirmation(item, interaction.user.id), flags: MessageFlags.Ephemeral });
    return;
  }
  if (action !== "edit") return;
  const field = (key: string, label: string, value: string, max: number) =>
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(key).setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(max).setValue(value));
  await interaction.showModal(new ModalBuilder().setCustomId(`${prefix}:save:${id}:${actor}`).setTitle(`Update item #${id}`).addComponents(
    field("name", "Item name", item.name, 100),
    field("price", "Price in Alpha$", String(item.price), 10),
    field("quantity", "Stock (0 sold out, -1 unlimited)", String(item.quantity ?? -1), 10),
    field("description", "Description (use - for none)", item.description ?? "-", 1000),
  ));
}

export async function saveMarketplaceSettings(interaction: ModalSubmitInteraction, client: Client, guildId: string, logger: Logger) {
  const [, , , textId, actor] = interaction.customId.split(":");
  if (!allowed(interaction, guildId, actor)) {
    await interaction.reply({ content: "Only the staff member who opened these settings can continue.", flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const id = Number(textId);
  const name = interaction.fields.getTextInputValue("name").trim();
  const description = interaction.fields.getTextInputValue("description").trim();
  const price = Number(interaction.fields.getTextInputValue("price"));
  const rawStock = Number(interaction.fields.getTextInputValue("quantity"));
  if (!Number.isSafeInteger(id) || id < 1 || !name || !Number.isSafeInteger(price) || price < 1 || !Number.isSafeInteger(rawStock) || rawStock < -1) {
    await interaction.editReply("Enter a name, a positive whole-number price, and stock of -1 or greater. Nothing was changed.");
    return;
  }
  const quantity = rawStock === -1 ? null : rawStock;
  const [updated] = await db.update(alphaMarketplaceItemsTable).set({
    name, description: description === "-" ? null : description, price, quantity,
    status: quantity === 0 ? "sold_out" : "active", updatedAt: new Date(),
  }).where(and(eq(alphaMarketplaceItemsTable.guildId, guildId), eq(alphaMarketplaceItemsTable.id, id), inArray(alphaMarketplaceItemsTable.status, ["active", "sold_out"]))).returning({ id: alphaMarketplaceItemsTable.id });
  if (!updated) {
    await interaction.editReply("This item is no longer available. Nothing was changed.");
    return;
  }
  try {
    await syncMarketplaceMenuMessage(client, guildId, logger);
    await interaction.editReply(`Item #${id} updated in the marketplace.`);
  } catch {
    await interaction.editReply(`Item #${id} was saved, but the public menu could not refresh. Use the existing retry control or run /marketplace setup.`);
  }
}
