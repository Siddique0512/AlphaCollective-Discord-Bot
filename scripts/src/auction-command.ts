import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type SlashCommandSubcommandBuilder,
} from "discord.js";

function addCreateFields(subcommand: SlashCommandSubcommandBuilder) {
  return subcommand
    .addStringOption((option) =>
      option
        .setName("title")
        .setDescription("Title shown on this auction")
        .setMaxLength(256)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("project_x")
        .setDescription("Project name or X (Twitter) link")
        .setMaxLength(256)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("description")
        .setDescription("Project description")
        .setMaxLength(3000)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("spots")
        .setDescription("Number of whitelist winners")
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("spot_type")
        .setDescription("WL, Guaranteed WL, OG, or any custom spot type")
        .setMaxLength(100)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("end_time")
        .setDescription("Duration like 10h or ISO date-time with timezone")
        .setMaxLength(100)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("minimum_bid")
        .setDescription("Starting bid in whole Alpha$")
        .setMinValue(1)
        .setMaxValue(2_147_483_647)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("minimum_increment")
        .setDescription("Minimum increase over the current highest bid")
        .setMinValue(1)
        .setMaxValue(2_147_483_647)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("burn_percentage")
        .setDescription("Winning-bid percentage to burn (default 40%; remainder to Treasury)")
        .setMinValue(0)
        .setMaxValue(100)
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("image")
        .setDescription("Optional HTTPS project banner URL")
        .setMaxLength(500)
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("rules")
        .setDescription("Optional auction rules")
        .setMaxLength(1000)
        .setRequired(false),
    );
}

function addEditFields(subcommand: SlashCommandSubcommandBuilder) {
  return subcommand
    .addIntegerOption((option) =>
      option
        .setName("auction_id")
        .setDescription("Auction ID to edit")
        .setMinValue(1)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option.setName("title").setDescription("New auction title").setMaxLength(256),
    )
    .addStringOption((option) =>
      option
        .setName("project_x")
        .setDescription("New project name or X link")
        .setMaxLength(256),
    )
    .addStringOption((option) =>
      option
        .setName("description")
        .setDescription("New project description")
        .setMaxLength(3000),
    )
    .addIntegerOption((option) =>
      option
        .setName("spots")
        .setDescription("New number of winners")
        .setMinValue(1)
        .setMaxValue(100),
    )
    .addStringOption((option) =>
      option
        .setName("spot_type")
        .setDescription("New spot type")
        .setMaxLength(100),
    )
    .addStringOption((option) =>
      option
        .setName("end_time")
        .setDescription("New duration or ISO date-time with timezone")
        .setMaxLength(100),
    )
    .addIntegerOption((option) =>
      option
        .setName("minimum_bid")
        .setDescription("New starting bid; only before the first bid")
        .setMinValue(1)
        .setMaxValue(2_147_483_647),
    )
    .addIntegerOption((option) =>
      option
        .setName("minimum_increment")
        .setDescription("New minimum bid increment")
        .setMinValue(1)
        .setMaxValue(2_147_483_647),
    )
    .addIntegerOption((option) =>
      option
        .setName("burn_percentage")
        .setDescription("New burn percentage; the remainder goes to Treasury")
        .setMinValue(0)
        .setMaxValue(100),
    )
    .addStringOption((option) =>
      option
        .setName("image")
        .setDescription("New HTTPS URL, or 'none' to remove it")
        .setMaxLength(500),
    )
    .addStringOption((option) =>
      option
        .setName("rules")
        .setDescription("New rules, or 'none' to remove them")
        .setMaxLength(1000),
    );
}

export function auctionCommand() {
  return new SlashCommandBuilder()
    .setName("auction")
    .setDescription("Create and manage AlphaCollective whitelist auctions.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) =>
      addCreateFields(
        subcommand
          .setName("create")
          .setDescription("Create a customizable Alpha$ whitelist auction"),
      ),
    )
    .addSubcommand((subcommand) =>
      addEditFields(
        subcommand
          .setName("edit")
          .setDescription("Edit an active auction before it ends"),
      ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("end")
        .setDescription("End an active auction and settle the winners")
        .addIntegerOption((option) =>
          option
            .setName("auction_id")
            .setDescription("Auction ID to end")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("cancel")
        .setDescription("Cancel an auction and refund all held bids")
        .addIntegerOption((option) =>
          option
            .setName("auction_id")
            .setDescription("Auction ID to cancel")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName("list").setDescription("List active auctions"),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("results")
        .setDescription("View an auction's final results")
        .addIntegerOption((option) =>
          option
            .setName("auction_id")
            .setDescription("Auction ID")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("treasury")
        .setDescription("View AlphaCollective Treasury balance and recent credits"),
    );
}
