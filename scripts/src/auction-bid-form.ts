import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle } from "discord.js";
import { auctionButtonPrefix } from "./auction-view";
import type { WalletNetwork } from "./auction-wallet";

export function buildWalletNetworkMessage(auctionId: number, winner = false) {
  return {
    content: winner ? "Choose your network to provide or confirm your required winning-auction receiving wallet. Never share a seed phrase or private key." :
      "Choose your receiving wallet network. The next form requires your bid and wallet address. Never provide a seed phrase or private key.",
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...(["evm", "solana", "btc"] as const).map(network =>
        new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:${winner ? "winner-network" : "bid-wallet"}:${network}:${auctionId}`)
          .setLabel(network === "btc" ? "BTC (mainnet)" : network === "evm" ? "EVM" : "Solana")
          .setStyle(ButtonStyle.Secondary)),
    )],
    allowedMentions: { parse: [] as const },
  };
}

export function buildWinnerWalletModal(auctionId: number, network: WalletNetwork) {
  return new ModalBuilder().setCustomId(`${auctionButtonPrefix}:winner-submit:${network}:${auctionId}`)
    .setTitle(`Winner Wallet · ${network.toUpperCase()}`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder().setCustomId("wallet").setLabel("Your EVM, Solana, or BTC address")
        .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(14).setMaxLength(90),
    ));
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
