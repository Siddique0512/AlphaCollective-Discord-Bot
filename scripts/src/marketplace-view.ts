import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { AlphaMarketplaceItem } from "@workspace/db";
import type {
  listMarketplaceItemBuyers,
  listMarketplaceItemWallets,
} from "./marketplace-service";

type MarketplaceBuyer = Awaited<ReturnType<typeof listMarketplaceItemBuyers>>[number];
type MarketplaceBuyerWallet = Awaited<
  ReturnType<typeof listMarketplaceItemWallets>
>[number];

export const marketplaceButtonPrefix = "alpha-marketplace";
export const marketplaceItemsSelectId = `${marketplaceButtonPrefix}:items`;
const marketplaceWalletsPageSize = 10;

export function buildMarketplaceHeaderEmbed() {
  return new EmbedBuilder()
    .setColor(0x111111)
    .setTitle("AlphaCollective Marketplace")
    .setDescription(
      [
        "━━━━━━━━━━━━━━━━━━━━",
        "Purchase community items with Alpha$.",
      ].join("\n"),
    )
    .setFooter({ text: "AlphaCollective" })
    .setTimestamp();
}

export function buildMarketplaceItemEmbed(item: AlphaMarketplaceItem) {
  const soldOut = item.status === "sold_out" || item.quantity === 0;
  const available = soldOut
    ? "Sold Out"
    : item.quantity === null
      ? "Unlimited stock"
      : `${item.quantity.toLocaleString()} available`;
  const description: string[] = [];
  if (item.description) description.push(item.description);
  description.push(`**Price**\n${item.price.toLocaleString()} Alpha$`);
  description.push(`**Availability**\n${available}`);
  if (item.chain) description.push(`**Wallet network**\n${item.chain}`);
  if (item.roleGateId) description.push(`**Required role**\n<@&${item.roleGateId}>`);
  if (item.awardRoleId) description.push(`**Purchase role**\n<@&${item.awardRoleId}>`);
  description.push("━━━━━━━━━━━━━━━━━━━━");
  description.push("AlphaCollective");

  return new EmbedBuilder()
    .setColor(0x111111)
    .setTitle(escapeMarkdown(item.name))
    .setDescription(description.join("\n\n"))
    .setFooter({ text: `AlphaCollective • Item #${item.id}` })
    .setTimestamp();
}

export function buildMarketplaceItemComponents(item: AlphaMarketplaceItem) {
  if (item.status !== "active" && item.status !== "sold_out") return [];
  const soldOut = item.status === "sold_out" || item.quantity === 0;
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:buy:${item.id}`)
        .setLabel("🛒 Buy Item")
        .setStyle(soldOut ? ButtonStyle.Secondary : ButtonStyle.Success)
        .setDisabled(soldOut),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:buyers:${item.id}`)
        .setLabel("🛍️ Buyers")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`${marketplaceButtonPrefix}:wallets:${item.id}`)
        .setLabel("💼 Wallets")
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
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
