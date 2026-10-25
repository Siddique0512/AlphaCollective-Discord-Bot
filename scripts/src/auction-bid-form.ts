import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle } from "discord.js";
import { auctionButtonPrefix } from "./auction-view";
import type { WalletNetwork } from "./auction-wallet";

export function buildWalletNetworkMessage(auctionId: number) {
  return {
    content: "Choose the receiving network for your auction award. Submit only a public wallet address—never a seed phrase or private key.",
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...(["evm", "solana", "btc"] as const).map(network =>
        new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:winner-network:${network}:${auctionId}`)
          .setLabel(network === "btc" ? "BTC (mainnet)" : network === "evm" ? "EVM" : "Solana")
          .setStyle(ButtonStyle.Secondary)),
    )],
    allowedMentions: { parse: [] as const },
  };
}

export function buildBidModal(auctionId: number) {
  const amount = new TextInputBuilder().setCustomId("amount")
    .setLabel("Your bid in whole Alpha$").setPlaceholder("For example 200")
    .setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(10).setRequired(true);
  return new ModalBuilder().setCustomId(`${auctionButtonPrefix}:submit:${auctionId}`)
    .setTitle("Place an Alpha$ bid")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(amount));
}

export function buildWinnerWalletModal(auctionId: number, network: WalletNetwork) {
  const wallet = new TextInputBuilder().setCustomId("wallet")
    .setLabel("Your EVM, Solana, or BTC address")
    .setPlaceholder(`${network.toUpperCase()} receiving address only — never a private key`)
    .setStyle(TextInputStyle.Short).setMinLength(14).setMaxLength(90).setRequired(true);
  return new ModalBuilder().setCustomId(`${auctionButtonPrefix}:winner-submit:${network}:${auctionId}`)
    .setTitle(`Submit ${network.toUpperCase()} wallet`)
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(wallet));
}

export function buildPrivateSubmitWalletButton(auctionId: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${auctionButtonPrefix}:winner-wallet:${auctionId}`)
      .setLabel("Submit Wallet").setStyle(ButtonStyle.Primary),
  );
}
