import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  escapeMarkdown, type MessageCreateOptions } from "discord.js";
import { embedBorderColor } from "./embed-theme";
import { mintRoleId, type MintAlert, type MintWalletClassification } from "./mint-provider";
import { walletExplorer } from "./mint-policy";

function walletLine(
  chain: string,
  address: string,
  classification: MintWalletClassification | undefined,
): string | undefined {
  const explorer = walletExplorer(chain, address);
  if (!explorer) return;
  const shortened = `${address.slice(0, 6)}.....${address.slice(-8)}`;
  const label = classification === "Degen" || classification === "Sniper"
    ? classification : "Wallet";
  // The full address exists only in the clickable explorer destination.
  return `\`${label}\` - [${shortened}](${explorer})`;
}

function walletCoverage(alert: MintAlert): string {
  const window = alert.observationWindow;
  const validWindow = window && Number.isSafeInteger(window.start) &&
    Number.isSafeInteger(window.end) && window.start >= 0 &&
    window.end >= window.start ? window : undefined;
  if (!validWindow) return "Unavailable";
  const hours = Math.floor((validWindow.end - validWindow.start) / 3600);
  return `${hours}h`;
}

function unverifiedMintLink(alert: MintAlert): string | undefined {
  if (!alert.mintUrl) return;
  try {
    const url = new URL(alert.mintUrl);
    if (url.protocol !== "https:" || url.username || url.password) return;
    const hostname = url.hostname.toLowerCase();
    if (hostname === "opensea.io" || hostname.endsWith(".opensea.io")) return;
    const markdownUrl = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
    return `⚠️ [Mint Link](${markdownUrl}) *unverified - confirm via the project's official channels before minting*`;
  } catch {
    return;
  }
}

function floorPrice(alert: MintAlert): string {
  const match = alert.floor?.match(/^(\d+(?:\.\d+)?)\s+([A-Z0-9]{1,20})$/i);
  if (!match) return "Unavailable (no verified floor price)";
  const usd = typeof alert.floorUsd === "number" && Number.isFinite(alert.floorUsd) &&
    alert.floorUsd > 0 ? `≈ $${alert.floorUsd.toLocaleString("en-US", {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    })}` : "≈ USD unavailable";
  return `${escapeMarkdown(match[1]!)} ${escapeMarkdown(match[2]!)} (${usd})`;
}

function chainLabel(chain: string): string {
  const labels: Record<string, string> = {
    robinhood: "Robinhood Chain",
    ethereum: "Ethereum",
    ink: "Ink",
  };
  return escapeMarkdown(labels[chain] ?? chain);
}

function insight(alert: MintAlert): string {
  if (Number.isSafeInteger(alert.observedMints) && alert.observedMints > 0) {
    const value = `OpenSea recorded ${alert.observedMints} mint events`;
    if (value.length >= 20 && value.length <= 40) return value;
  }
  return "OpenSea mint activity observed";
}

const PREFERRED_WALLET_COUNT = 3;
const MAX_WALLET_COUNT = 6;

export function buildMintAlert(alert: MintAlert): MessageCreateOptions {
  const seenWallets = new Set<string>();
  const walletLines: string[] = [];
  for (const wallet of alert.wallets) {
    const normalized = wallet.toLowerCase();
    if (seenWallets.has(normalized)) continue;
    const line = walletLine(alert.chain, wallet, alert.walletClassifications?.[wallet]);
    if (!line) continue;
    seenWallets.add(normalized);
    walletLines.push(line);
    if (walletLines.length >= Math.min(PREFERRED_WALLET_COUNT, MAX_WALLET_COUNT)) break;
  }
  const mintWarning = unverifiedMintLink(alert);
  const description = [
    [
      "**Mint Wallets**",
      walletLines.length ? walletLines.join("\n") :
        alert.wallets.length ? "Wallet details unavailable." : "No wallets detected in this alert.",
    ].join("\n"),
    `**⏱️ Wallet Coverage:** ${walletCoverage(alert)}`,
    ...(mintWarning ? [mintWarning] : []),
    `**🔥 ${escapeMarkdown(insight(alert))}**`,
    [
      "**💰 Floor Price**",
      floorPrice(alert),
    ].join("\n"),
    [
      "**🎟️ Mint Progress**",
      escapeMarkdown(alert.progress ?? "Unavailable (verified mint progress unavailable)"),
    ].join("\n"),
    [
      "**⛓️ Chain**",
      chainLabel(alert.chain),
    ].join("\n"),
  ].join("\n\n");
  if (description.length > 4096) {
    throw new Error("Mint alert exceeds Discord's embed limit; refusing to send an oversized embed.");
  }

  const embed = new EmbedBuilder().setColor(embedBorderColor)
    .setTitle(`🔔 ${escapeMarkdown(alert.name).slice(0, 230)}`)
    .setURL(alert.openseaUrl)
    .setDescription(description)
    .setFooter({ text: "AlphaCollective · NFA & DYOR" });

  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (alert.mintUrl) buttons.addComponents(new ButtonBuilder()
    .setLabel("Mint Now").setURL(alert.mintUrl).setStyle(ButtonStyle.Link));
  buttons.addComponents(new ButtonBuilder().setLabel("OpenSea")
    .setURL(alert.openseaUrl).setStyle(ButtonStyle.Link));
  if (alert.twitterUrl) buttons.addComponents(new ButtonBuilder()
    .setLabel("X / Twitter").setURL(alert.twitterUrl).setStyle(ButtonStyle.Link));
  return { content: `<@&${mintRoleId}>`, embeds: [embed], components: [buttons],
    // Metadata can contain @everyone or mentions: allow only this exact role.
    allowedMentions: { parse: [], roles: [mintRoleId], users: [], repliedUser: false } };
}
