import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";

const maxAlpha = 2_147_483_647;

export function marketplaceCommand() {
  return new SlashCommandBuilder()
    .setName("marketplace")
    .setDescription("Manage AlphaCollective Marketplace listings and purchases.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("setup")
        .setDescription("Choose the channel for the Alpha$ marketplace.")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Channel for marketplace listings")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommandGroup((group) =>
      group
        .setName("add")
        .setDescription("Add marketplace content.")
        .addSubcommand((subcommand) =>
          subcommand
            .setName("item")
            .setDescription("Add an item listing.")
            .addStringOption((option) =>
              option
                .setName("name")
                .setDescription("Item name")
                .setMaxLength(100)
                .setRequired(true),
            )
            .addIntegerOption((option) =>
              option
                .setName("price")
                .setDescription("Price in Alpha$")
                .setMinValue(1)
                .setMaxValue(maxAlpha)
                .setRequired(true),
            )
            .addStringOption((option) =>
              option
                .setName("description")
                .setDescription("Optional item details")
                .setMaxLength(1_000),
            )
            .addIntegerOption((option) =>
              option
                .setName("quantity")
                .setDescription("Finite stock; omit for unlimited stock")
                .setMinValue(1)
                .setMaxValue(maxAlpha),
            )
            .addRoleOption((option) =>
              option
                .setName("role")
                .setDescription("Role awarded after a successful purchase"),
            )
            .addStringOption((option) =>
              option
                .setName("chain")
                .setDescription("Wallet network to validate (not a payment method)")
                .addChoices(
                  { name: "ETH / EVM", value: "ETH" },
                  { name: "SOL", value: "SOL" },
                  { name: "BTC", value: "BTC" },
                ),
            )
            .addRoleOption((option) =>
              option
                .setName("role_gate")
                .setDescription("Only members with this role can buy"),
            )
            .addIntegerOption((option) =>
              option
                .setName("multiple_buy")
                .setDescription("Maximum units per member (defaults to 1)")
                .setMinValue(1)
                .setMaxValue(1_000),
            )
            .addStringOption((option) =>
              option
                .setName("captcha_code")
                .setDescription("Optional private buyer code: exactly six digits")
                .setMinLength(6)
                .setMaxLength(6),
            ),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("history")
        .setDescription("Privately view recent successful purchases.")
        .addIntegerOption((option) =>
          option
            .setName("item_id")
            .setDescription("Optional item ID filter")
            .setMinValue(1),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("wallet")
        .setDescription("Privately view a buyer's wallet address.")
        .addIntegerOption((option) =>
          option
            .setName("purchase_id")
            .setDescription("Purchase record ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("retry_role")
        .setDescription("Retry a failed marketplace role assignment.")
        .addIntegerOption((option) =>
          option
            .setName("purchase_id")
            .setDescription("Purchase record ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .toJSON();
}
