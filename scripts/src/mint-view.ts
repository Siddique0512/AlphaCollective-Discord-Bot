import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  escapeMarkdown, type MessageCreateOptions } from "discord.js";
import { embedBorderColor } from "./embed-theme";
import { mintRoleId, type MintAlert } from "./mint-provider";

export function buildMintAlert(alert: MintAlert): MessageCreateOptions {
  const embed = new EmbedBuilder().setColor(embedBorderColor)
    .setTitle(`🔔 ${escapeMarkdown(alert.name).slice(0, 230)}`)
    .setURL(alert.openseaUrl)
    .setDescription("**NFT Mint Activity Detected**\nLive observations from OpenSea. Not a safety rating or financial advice.")
    .addFields(
      { name: "⛓ Network", value: escapeMarkdown(alert.chain), inline: true },
      { name: "👛 Observed activity", value: `${alert.wallets.length} wallet(s) · ${alert.observedMints} mint event(s) in this batch`, inline: true },
      { name: "Wallet address", value: alert.wallets.slice(0, 5).map(wallet => `\`${wallet}\``).join("\n") },
      { name: "Collection contract", value: `\`${alert.contract}\`` },
      { name: "OpenSea offers", value: `At least ${alert.activeOffers} active offers observed · does not guarantee safety` },
    )
    .setFooter({ text: "AlphaCollective · OpenSea data · One alert per collection/network" })
    .setTimestamp(alert.timestamp * 1000);
  if (alert.logoUrl) embed.setThumbnail(alert.logoUrl);
  if (alert.tier) embed.addFields({ name: "Mint stage / tier", value: escapeMarkdown(alert.tier).slice(0, 200), inline: true });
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
