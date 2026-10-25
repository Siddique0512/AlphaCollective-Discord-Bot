import { MessageFlags, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { buildWalletNetworkMessage, buildWinnerWalletModal } from "./auction-bid-form";
import { AuctionError, getAuction, getAuctionBids, saveWinnerWallet } from "./auction-service";
import { validateAuctionWallet, WalletError, type WalletNetwork, type AuctionWallet } from "./auction-wallet";

type Interaction = ButtonInteraction | ModalSubmitInteraction;
export type WinnerWalletService = {
  isWinner(guildId: string, auctionId: number, userId: string): Promise<boolean>;
  save(guildId: string, auctionId: number, userId: string, wallet: AuctionWallet): Promise<unknown>;
};
const service: WinnerWalletService = {
  async isWinner(guildId, id, userId) {
    const auction = await getAuction(guildId, id);
    return auction?.status === "completed" &&
      (await getAuctionBids(id)).some(bid => bid.userId === userId && bid.status === "won");
  },
  save: saveWinnerWallet,
};
export async function handleWinnerWalletInteraction(
  interaction: Interaction, guildId: string, store = service,
): Promise<boolean> {
  const match = /^alpha-auction:(winner-wallet|winner-network|winner-submit):(?:(evm|solana|btc):)?(\d+)$/
    .exec(interaction.customId);
  if (!match) return false;
  try {
    const action = match[1]!;
    const network = match[2] as WalletNetwork | undefined;
    const auctionId = Number(match[3]);
    if (interaction.guildId !== guildId || interaction.user.bot) {
      throw new AuctionError("Winner wallets are only available to members of the configured server.");
    }
    if (!Number.isSafeInteger(auctionId) || auctionId < 1 || auctionId > 2147483647) {
      throw new AuctionError("Invalid auction ID.");
    }
    if ((action === "winner-submit") !== interaction.isModalSubmit() ||
      (action === "winner-wallet" ? network !== undefined : !network)) {
      throw new AuctionError("Reopen Provide Wallet to use a valid wallet form.");
    }
    if (action !== "winner-network") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await store.isWinner(guildId, auctionId, interaction.user.id)) {
      throw new AuctionError("Only this auction's winners can submit a receiving wallet.");
    }
    if (action === "winner-wallet") {
      await interaction.editReply(buildWalletNetworkMessage(auctionId, true));
    } else if (action === "winner-network" && interaction.isButton()) {
      await interaction.showModal(buildWinnerWalletModal(auctionId, network!));
    } else if (action === "winner-submit" && interaction.isModalSubmit()) {
      const wallet = validateAuctionWallet(network!, interaction.fields.getTextInputValue("wallet"));
      await store.save(guildId, auctionId, interaction.user.id, wallet);
      await interaction.editReply({ content: `Your ${wallet.network.toUpperCase()} receiving wallet for auction #${auctionId} was saved privately. No Alpha$ was deducted.`,
        components: [] });
    }
  } catch (error) {
    const content = error instanceof AuctionError || error instanceof WalletError ? error.message :
      "Your wallet could not be saved. Please try again; no Alpha$ was deducted.";
    if (interaction.deferred || interaction.replied) await interaction.editReply({ content, components: [] });
    else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
  return true;
}
