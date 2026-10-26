import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  escapeMarkdown, type MessageCreateOptions } from "discord.js";
import { embedBorderColor } from "./embed-theme";
import { httpsUrl, mintRoleId, type MintAlert } from "./mint-provider";
import { walletExplorer } from "./mint-policy";

function walletDetails(alert: MintAlert, wallet: string): string {
  const explorer = walletExplorer(alert.chain, wallet);
  const address = explorer ? `[\`${wallet}\`](${explorer})` : `\`${wallet}\``;
  const history = alert.walletHistory?.[wallet];
  if (!history || !httpsUrl(history.sourceUrl)) return `${address}\nInsufficient wallet history`;
  const lines: string[] = [];
  if (history.trackingName) lines.push(`Tracking: ${escapeMarkdown(history.trackingName).slice(0, 100)}`);
  for (const [label, value] of [
    ["Successful mints", history.successfulMints],
    ["Profitable trades", history.profitableTrades],
    ["Scam/rug exposures", history.scamRugExposures],
  ] as const) {
    if (Number.isSafeInteger(value) && value! >= 0) lines.push(`${label}: ${value}`);
  }
  if (typeof history.winRate === "number" && Number.isFinite(history.winRate) &&
      history.winRate >= 0 && history.winRate <= 100) lines.push(`Win rate: ${history.winRate}%`);
  if (lines.length === 0 || (lines.length === 1 && history.trackingName)) {
    lines.push("Insufficient wallet history");
  }
  lines.push(`[History source](${httpsUrl(history.sourceUrl)})`);
  return `${address}\n${lines.join("\n")}`;
}

export function buildMintAlert(alert: MintAlert): MessageCreateOptions {
  const embed = new EmbedBuilder().setColor(embedBorderColor)
    .setTitle(`🔔 ${escapeMarkdown(alert.name).slice(0, 230)}`)
    .setURL(alert.openseaUrl)
    .setDescription("**NFT Mint Activity Detected**\nLive observations from OpenSea. Not a safety rating or financial advice.")
    .addFields(
      { name: "⛓ Network", value: escapeMarkdown(alert.chain), inline: true },
       { name: "Collection contract", value: `\`${alert.contract}\``, inline: true },
      { name: "👛 Observed activity", value: `${alert.wallets.length} wallet(s) · ${alert.observedMints} mint event(s) in this batch`, inline: true },
       { name: "OpenSea offers", value: `${alert.activeOffers} distinct active offers verified · 5–10 preferred, 3 minimum` },
       { name: "Verified active listings", value: `${alert.activeListings} / ${alert.totalSupply} NFTs (${alert.listingPercent}%)` },
    )
     .setFooter({ text: "AlphaCollective · OpenSea data" });
  for (const wallet of alert.wallets.slice(0, 5)) {
    embed.addFields({ name: "Wallet address", value: walletDetails(alert, wallet) });
  }
  if (alert.activity) embed.addFields({ name: "Recent trading activity",
    value: `${alert.activity.window === "one_hour" ? "1h" : "24h"} · ${alert.activity.sales} sales · ${alert.activity.volume} ${escapeMarkdown(alert.activity.symbol)}` });
  if (alert.logoUrl) embed.setThumbnail(alert.logoUrl);
  if (alert.quality) embed.addFields({ name: "Opportunity score",
    value: `**${alert.quality.score}/100 · ${alert.quality.label}**\n` +
      alert.quality.components.filter(item => item.check !== "Mint start age").map(item => {
        const points = item.status === "pass" ? `${item.points}/${item.maximum}` :
          item.status === "unknown" ? `Unverified · 0/${item.maximum}` : `Failed · 0/${item.maximum}`;
        return item.maximum === 0 ? `${item.check}: ${item.status === "pass" ? "Passed" : "Not passed"}` :
          `${item.check}: ${points}`;
      }).join(" · ") +
      "\nAutomated screening only; not a guarantee against scams." });
  if (alert.floor) embed.addFields({ name: "Floor price", value: escapeMarkdown(alert.floor), inline: true });
  if (alert.progress) embed.addFields({ name: "Mint progress", value: alert.progress, inline: true });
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
