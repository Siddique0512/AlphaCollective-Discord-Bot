import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { AlphaMarketplaceItem } from "@workspace/db";
import type {
  listMarketplaceItemBuyers,
  listMarketplaceItemWallets,
} from "./marketplace-service";
import type { MarketplaceHistoryEntry } from "./marketplace-service";

type MarketplaceBuyer = Awaited<ReturnType<typeof listMarketplaceItemBuyers>>[number];
type MarketplaceBuyerWallet = Awaited<
  ReturnType<typeof listMarketplaceItemWallets>
>[number];

export const marketplaceButtonPrefix = "alpha-marketplace";
export const marketplaceItemsSelectId = `${marketplaceButtonPrefix}:items`;
export const marketplaceSettingsButtonId = `${marketplaceButtonPrefix}:settings`;
export const marketplaceRetryMenuButtonId = `${marketplaceButtonPrefix}:retry-menu`;
export const marketplaceMenuTitle = "🛒 Marketplace";
export const marketplaceHistoryPageSize = 5;
const marketplaceWalletsPageSize = 10;
const maxDropdownOptions = 25;

export function buildMarketplaceHeaderEmbed() {
  return new EmbedBuilder()
    .setColor(0x111111)
    .setTitle(marketplaceMenuTitle)
    .setDescription(
      [
        "Buy items with the Alpha you've earned from raids!",
        "",
        "▸ Getting Started",
        "• Pick an item from the dropdown below",
        "• Confirm your purchase",
        "• That's it!",
        "",
        "◇ Where do points come from?",
        "• Earn Alpha by participating in raids",
        "• Chat to earn Alpha",
        "• Get approved by a mod",
        '• Check "/balance" anytime',
      ].join("\n"),
    );
}

export function buildMarketplaceMenuComponents(
  items: readonly AlphaMarketplaceItem[],
) {
  const uniqueAvailable = new Map<number, AlphaMarketplaceItem>();
  for (const item of items) {
    if (item.status !== "active" && item.status !== "sold_out") continue;
    if (!uniqueAvailable.has(item.id)) {
      uniqueAvailable.set(item.id, item);
    }
  }
  const availableItems = [...uniqueAvailable.values()]
    .sort((left, right) => left.id - right.id)
    .slice(-maxDropdownOptions);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(marketplaceItemsSelectId)
    .setMinValues(1)
    .setMaxValues(1);

  if (availableItems.length === 0) {
    menu
      .setPlaceholder("Nothing in stock right now. Check back later.")
      .setDisabled(true)
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel("Nothing in stock right now")
          .setValue("empty")
          .setDescription("Check back later."),
      );
  } else {
    menu
      .setPlaceholder("Choose an item to view and buy...")
      .addOptions(
        availableItems.map((item) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(formatMarketplaceOptionLabel(item))
            .setValue(`item:${item.id}`)
            .setDescription(formatMarketplaceOptionDescription(item)),
        ),
      );
  }

  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(marketplaceSettingsButtonId)
        .setLabel("Settings").setEmoji("⚙️").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

export function buildMarketplaceMenuMessage(
  items: readonly AlphaMarketplaceItem[],
) {
  return {
    embeds: [buildMarketplaceHeaderEmbed()],
    components: buildMarketplaceMenuComponents(items),
    allowedMentions: { parse: [] as const },
  };
}

export function buildMarketplaceRetryMenuRows() {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(marketplaceRetryMenuButtonId)
        .setLabel("Retry Menu Update")
        .setStyle(ButtonStyle.Primary),
    ),
  ];
}

export function buildMarketplaceRemoveConfirmation(
  item: AlphaMarketplaceItem,
  userId: string,
) {
  const content = [
    "**Confirm Marketplace item removal**",
    "",
    `**${escapeMarkdown(item.name)}** • Item #${item.id}`,
    `Price: **${item.price.toLocaleString()} Alpha$**`,
    "",
    "This archives the item and removes it from the public dropdown. Existing purchase history will be kept.",
  ].join("\n");
  const components = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:remove-confirm:${item.id}:${userId}`)
        .setLabel("Confirm")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:remove-cancel:${item.id}:${userId}`)
        .setLabel("Cancel")
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
  return {
    content,
    components,
    allowedMentions: { parse: [] as const },
  };
}

export function buildMarketplaceRemoveSearchRows(
  items: readonly AlphaMarketplaceItem[],
  userId: string,
) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${marketplaceButtonPrefix}:remove-select:${userId}`)
    .setPlaceholder("Choose the item to archive")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      items.slice(0, 25).map((item) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`#${item.id} ${formatMarketplaceOptionLabel(item)}`.slice(0, 100))
          .setValue(String(item.id))
          .setDescription(`${item.price.toLocaleString()} Alpha$ • ${item.status}`.slice(0, 100)),
      ),
    );
  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)];
}

export function buildMarketplaceHistoryContent(
  entries: readonly MarketplaceHistoryEntry[],
  page: number,
  totalPages: number,
  filteredItem?: Pick<AlphaMarketplaceItem, "id" | "name">,
) {
  const heading = filteredItem
    ? `**Marketplace History — ${escapeMarkdown(filteredItem.name)} (#${filteredItem.id})**`
    : "**Marketplace History — All Items**";
  if (entries.length === 0) {
    return `${heading}\n\nNo marketplace activity was found.`;
  }
  const lines = entries.map((entry) => {
    const timestamp = `<t:${Math.floor(entry.occurredAt.getTime() / 1000)}:f>`;
    const who = `<@${entry.actorId}>`;
    const name = `**${escapeMarkdown(entry.itemName)} (#${entry.itemId})**`;
    if (entry.eventType === "purchase") {
      return `🛒 Purchase • ${name}\nQuantity: ${entry.quantity} • Paid: ${entry.alphaPaid?.toLocaleString() ?? 0} Alpha$\nBy ${who} • ${timestamp}`;
    }
    if (entry.eventType === "removed") {
      return `🗃️ Removed • ${name}\nBy ${who} • ${timestamp}`;
    }
    return `➕ Added • ${name}\nBy ${who} • ${timestamp}`;
  });
  return `${heading}\n\n${lines.join("\n\n")}\n\nPage ${page} of ${totalPages}`;
}

export function buildMarketplaceHistoryPageRows(
  page: number,
  totalPages: number,
  filterItemId?: number,
) {
  if (totalPages <= 1) return [];
  const filter = filterItemId === undefined ? "all" : String(filterItemId);
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:history:${page - 1}:${filter}`)
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:history:${page}:${filter}`)
        .setLabel(`${page}/${totalPages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:history:${page + 1}:${filter}`)
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
    ),
  ];
}

function formatMarketplaceOptionLabel(item: AlphaMarketplaceItem) {
  const cleaned = item.name.replace(/\s+/g, " ").trim();
  const label = cleaned || `Item #${item.id}`;
  return label.length <= 100 ? label : `${label.slice(0, 99)}…`;
}

function formatMarketplaceOptionDescription(item: AlphaMarketplaceItem) {
  const stock = item.status === "sold_out" || item.quantity === 0
    ? "Sold out"
    : item.quantity === null
      ? "Unlimited"
      : `${item.quantity.toLocaleString()} left`;
  const summary = `${item.price.toLocaleString()} Alpha$ • ${stock}`;
  const note = item.description?.replace(/\s+/g, " ").trim();
  if (!note) return summary.slice(0, 100);
  const combined = `${summary} • ${note}`;
  return combined.length <= 100 ? combined : `${combined.slice(0, 99)}…`;
}

export function formatMarketplaceBuyers(
  itemName: string,
  purchases: MarketplaceBuyer[],
) {
  const name = escapeMarkdown(itemName.replace(/\s+/g, " ").trim().slice(0, 100));
  if (!purchases.length) return `${name}\nNo buyers yet.`;
  return [
    name,
    ...purchases
      .slice(0, 10)
      .map(
        (purchase) =>
          `<@${purchase.userId}> • ${purchase.totalPrice.toLocaleString()} Alpha$`,
      ),
  ].join("\n");
}

export function buildPrivateMarketplaceBuyersReply(
  itemName: string,
  purchases: MarketplaceBuyer[],
) {
  return {
    content: formatMarketplaceBuyers(itemName, purchases),
    flags: MessageFlags.Ephemeral as const,
    allowedMentions: { parse: [] as const },
  };
}

export function buildPrivateMarketplaceWalletsReply(
  itemId: number,
  itemName: string,
  wallets: MarketplaceBuyerWallet[],
  requestedPage = 1,
) {
  const pageCount = Math.max(1, Math.ceil(wallets.length / marketplaceWalletsPageSize));
  const page = Math.max(1, Math.min(pageCount, Math.floor(requestedPage)));
  const first = (page - 1) * marketplaceWalletsPageSize;
  const selectedWallets = wallets.slice(first, first + marketplaceWalletsPageSize);
  const name = escapeMarkdown(itemName.replace(/\s+/g, " ").trim().slice(0, 100));
  const details = selectedWallets.length
    ? selectedWallets
        .map(
          (wallet) =>
            `<@${wallet.userId}> • "\`${escapeInlineCode(wallet.address)}\`"`,
        )
        .join("\n")
    : "No buyer wallets recorded yet.";
  const components =
    pageCount > 1
      ? [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(
                `${marketplaceButtonPrefix}:wallets-page:${itemId}:${page - 1}`,
              )
              .setLabel("‹")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page <= 1),
            new ButtonBuilder()
              .setCustomId(
                `${marketplaceButtonPrefix}:wallets-page:${itemId}:${page}`,
              )
              .setLabel(`${page}/${pageCount}`)
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true),
            new ButtonBuilder()
              .setCustomId(
                `${marketplaceButtonPrefix}:wallets-page:${itemId}:${page + 1}`,
              )
              .setLabel("›")
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page >= pageCount),
          ),
        ]
      : [];

  return {
    content: `${name} — Buyer Wallets\n\n${details}`,
    components,
    flags: MessageFlags.Ephemeral as const,
    allowedMentions: { parse: [] as const },
  };
}

export function buildNetworkChoiceRows(itemId: number) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${marketplaceButtonPrefix}:network:${itemId}:evm`)
      .setLabel("EVM")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${marketplaceButtonPrefix}:network:${itemId}:solana`)
      .setLabel("Solana")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${marketplaceButtonPrefix}:network:${itemId}:btc`)
      .setLabel("BTC")
      .setStyle(ButtonStyle.Secondary),
  );
  return [row];
}

export function buildMarketplacePurchaseModal(
  itemId: number,
  network: "evm" | "solana" | "btc",
) {
  const networkLabel =
    network === "evm" ? "EVM" : network === "solana" ? "Solana" : "BTC";
  const modal = new ModalBuilder()
    .setCustomId(`${marketplaceButtonPrefix}:form:${itemId}:${network}`)
    .setTitle("Confirm marketplace details");
  const wallet = new TextInputBuilder()
    .setCustomId("wallet")
    .setLabel(`${networkLabel} wallet address`)
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true);
  const quantity = new TextInputBuilder()
    .setCustomId("quantity")
    .setLabel("Quantity")
    .setPlaceholder("1")
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(6)
    .setRequired(true);
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(wallet),
    new ActionRowBuilder<TextInputBuilder>().addComponents(quantity),
  );
  return modal;
}

export function buildMarketplaceConfirmationEmbed(
  item: AlphaMarketplaceItem,
  quantity: number,
  totalCost: number,
) {
  return new EmbedBuilder()
    .setColor(0x111111)
    .setTitle("Review your purchase")
    .setDescription(
      [
        `**${escapeMarkdown(item.name)}**`,
        `Quantity: ${quantity}`,
        `Total: **${totalCost.toLocaleString()} Alpha$**`,
        "",
        "Confirm to complete the purchase. Your wallet address remains private.",
      ].join("\n"),
    )
    .setFooter({ text: "AlphaCollective Marketplace" });
}

export function buildMarketplaceItemsConfirmationEmbed(
  item: AlphaMarketplaceItem,
) {
  const details = [
    item.description,
    `**Price**\n${item.price.toLocaleString()} Alpha$`,
    item.quantity === null
      ? "**Availability**\nUnlimited stock"
      : `**Availability**\n${item.quantity.toLocaleString()} available`,
  ].filter((value): value is string => Boolean(value));
  return new EmbedBuilder()
    .setColor(0x111111)
    .setTitle(`Confirm ${escapeMarkdown(item.name)}`)
    .setDescription(details.join("\n\n"))
    .setFooter({ text: "AlphaCollective Marketplace" });
}

export function buildConfirmPurchaseRows(checkoutId: string) {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:confirm:${checkoutId}`)
        .setLabel("Confirm Purchase")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:cancel:${checkoutId}`)
        .setLabel("Cancel")
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function escapeMarkdown(value: string) {
  return value.replace(/[\\*_~`|>]/g, "\\$&");
}

function escapeInlineCode(value: string) {
  return value.replace(/[`\\]/g, "\\$&");
}
