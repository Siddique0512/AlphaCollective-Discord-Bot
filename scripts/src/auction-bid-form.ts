import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle } from "discord.js";
import { auctionButtonPrefix } from "./auction-view";
import type { WalletNetwork } from "./auction-wallet";

export function buildWalletNetworkMessage(auctionId: number) {
  return {
    content: "Choose your receiving wallet network. The next form requires your bid and wallet address. Never provide a seed phrase or private key.",
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...(["evm", "solana", "btc"] as const).map(network =>
        new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:bid-wallet:${network}:${auctionId}`)
          .setLabel(network === "btc" ? "BTC (mainnet)" : network === "evm" ? "EVM" : "Solana")
          .setStyle(ButtonStyle.Secondary)),
    )],
    allowedMentions: { parse: [] as const },
  };
}

export function buildBidModal(auctionId: number, network: WalletNetwork) {
  const amount = new TextInputBuilder().setCustomId("amount")
    .setLabel("Your bid in whole Alpha$").setPlaceholder("For example 200")
    .setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(10).setRequired(true);
  const wallet = new TextInputBuilder().setCustomId("wallet")
    .setLabel("Your EVM, Solana, or BTC address")
    .setPlaceholder(`${network.toUpperCase()} receiving address only — never a private key`)
    .setStyle(TextInputStyle.Short).setMinLength(14).setMaxLength(90).setRequired(true);
  return new ModalBuilder().setCustomId(`${auctionButtonPrefix}:submit:${network}:${auctionId}`)
    .setTitle(`Bid · ${network.toUpperCase()} wallet`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(amount),
      new ActionRowBuilder<TextInputBuilder>().addComponents(wallet));
}
