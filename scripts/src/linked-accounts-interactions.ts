import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import {
  decryptLinkedAccounts,
  encryptLinkedAccounts,
  LinkedAccountsEncryptionError,
  LinkedAccountsValidationError,
  type LinkedAccounts,
} from "./linked-accounts-crypto";
import type { LinkedAccountsStore } from "./wallets-store";

export const linkedAccountsButtonPrefix = "alpha-linked-accounts";
export const linkedAccountsEditButtonId = `${linkedAccountsButtonPrefix}:edit`;
export const linkedAccountsInformationButtonId = `${linkedAccountsButtonPrefix}:info`;
export const linkedAccountsModalId = `${linkedAccountsButtonPrefix}:modal`;

function buildLinkedAccountsModal() {
  const fields: Array<[string, string, string, number]> = [
    ["x_username", "X / Twitter username", "@yourhandle or yourhandle", 16],
    ["ethereum_address", "Ethereum / EVM wallet", "0x followed by 40 hex characters", 42],
    ["solana_address", "Solana wallet", "Your 32-byte SOL address", 44],
    ["bitcoin_address", "Bitcoin wallet", "Your Bitcoin public address", 90],
  ];
  const modal = new ModalBuilder()
    .setCustomId(linkedAccountsModalId)
    .setTitle("Link your accounts");
  for (const [customId, label, placeholder, maxLength] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(customId)
      .setLabel(label)
      .setPlaceholder(placeholder)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(maxLength);
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(input),
    );
  }
  return modal;
}

async function privateReply(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  content: string,
) {
  if (interaction.deferred) {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  } else if (interaction.replied) {
    await interaction.followUp({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } else {
    await interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }
}

function isLinkedAccountsButton(customId: string) {
  return customId === linkedAccountsEditButtonId ||
    customId === linkedAccountsInformationButtonId;
}

function ownInformationContent(accounts: LinkedAccounts) {
  return [
    "👤 **Your linked accounts**",
    "",
    `𝕏  **X** — \`${accounts.xUsername}\``,
    `⟠  **Ethereum** — \`${accounts.ethereumAddress}\``,
    `◎  **Solana** — \`${accounts.solanaAddress}\``,
    `₿  **Bitcoin** — \`${accounts.bitcoinAddress}\``,
    "",
    "Press **Link / update my accounts** to change any of it.",
  ].join("\n");
}

function accountFormValues(interaction: ModalSubmitInteraction): LinkedAccounts {
  return {
    xUsername: interaction.fields.getTextInputValue("x_username"),
    ethereumAddress: interaction.fields.getTextInputValue("ethereum_address"),
    solanaAddress: interaction.fields.getTextInputValue("solana_address"),
    bitcoinAddress: interaction.fields.getTextInputValue("bitcoin_address"),
  };
}

export async function handleLinkedAccountsButton(
  interaction: ButtonInteraction,
  guildId: string,
  store: LinkedAccountsStore,
  secret?: string,
) {
  if (!isLinkedAccountsButton(interaction.customId)) return false;
  if (interaction.guildId !== guildId) {
    await privateReply(interaction, "This account link is only available in the configured server.");
    return true;
  }

  if (interaction.customId === linkedAccountsEditButtonId) {
    try {
      await interaction.showModal(buildLinkedAccountsModal());
    } catch {
      // Do not log interaction payloads or account data from this private flow.
      if (!interaction.deferred && !interaction.replied) {
        await privateReply(interaction, "The account form could not be opened. Please try again.");
      }
    }
    return true;
  }

  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const encrypted = await store.getForUser(interaction.user.id);
    if (!encrypted ||
        !encrypted.xUsernameCiphertext ||
        !encrypted.ethereumAddressCiphertext ||
        !encrypted.solanaAddressCiphertext ||
        !encrypted.bitcoinAddressCiphertext) {
      await privateReply(
        interaction,
        "You haven’t linked your accounts yet. Use **🔗 Link / update my accounts** to add them.",
      );
      return true;
    }
    const accounts = decryptLinkedAccounts(encrypted, interaction.user.id, secret);
    await privateReply(interaction, ownInformationContent(accounts));
  } catch {
    try {
      await privateReply(
        interaction,
        "Your linked accounts could not be loaded securely. Please try again later.",
      );
    } catch {
      // Expired Discord interaction tokens cannot be safely recovered here.
    }
  }
  return true;
}

export async function handleLinkedAccountsModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  store: LinkedAccountsStore,
  secret?: string,
) {
  if (interaction.customId !== linkedAccountsModalId) return false;
  if (interaction.guildId !== guildId) {
    await privateReply(interaction, "This account form is only available in the configured server.");
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const encrypted = encryptLinkedAccounts(
      accountFormValues(interaction),
      interaction.user.id,
      secret,
    );
    await store.upsertForUser(interaction.user.id, encrypted);
    await privateReply(
      interaction,
      "Your linked accounts were saved securely. Use **👤 My Information** to view them privately.",
    );
  } catch (error) {
    const content = error instanceof LinkedAccountsValidationError
      ? error.message
      : error instanceof LinkedAccountsEncryptionError
        ? "Secure account storage is not configured. Contact an administrator."
        : "Your linked accounts could not be saved securely. Please try again later.";
    try {
      await privateReply(interaction, content);
    } catch {
      // Avoid sending private values or database errors to bot logs.
    }
  }
  return true;
}
