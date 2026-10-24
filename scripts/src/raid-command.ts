import { SlashCommandBuilder } from "discord.js";

const maxAlpha = 2_147_483_647;

export function raidCommand() {
  return new SlashCommandBuilder()
    .setName("raid")
    .setDescription("Create and participate in AlphaCollective X raids.")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("create")
        .setDescription("Create a LIKE+COMMENT raid")
        .addStringOption((option) =>
          option
            .setName("post_url")
            .setDescription("Direct X post URL")
            .setMaxLength(500)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("task")
            .setDescription("Task members must complete")
            .addChoices({ name: "LIKE+COMMENT", value: "LIKE+COMMENT" })
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("reward")
            .setDescription("Minted Alpha$ reward per approved member")
            .setMinValue(1)
            .setMaxValue(maxAlpha)
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("pool")
            .setDescription("Maximum total Alpha$ minted for this raid")
            .setMinValue(1)
            .setMaxValue(maxAlpha)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("deadline")
            .setDescription("Duration such as 6h, 2d, or ISO date-time with timezone")
            .setMaxLength(100)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("edit")
        .setDescription("Edit an active raid")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Raid ID to edit")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("post_url")
            .setDescription("New direct X post URL")
            .setMaxLength(500),
        )
        .addIntegerOption((option) =>
          option
            .setName("reward")
            .setDescription("New Alpha$ reward per approved member")
            .setMinValue(1)
            .setMaxValue(maxAlpha),
        )
        .addIntegerOption((option) =>
          option
            .setName("pool")
            .setDescription("New total pool; cannot be below rewards already paid")
            .setMinValue(1)
            .setMaxValue(maxAlpha),
        )
        .addStringOption((option) =>
          option
            .setName("deadline")
            .setDescription("New duration or ISO date-time with timezone")
            .setMaxLength(100),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("end")
        .setDescription("End a raid and stop new proof submissions")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Raid ID to end")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName("active").setDescription("Show active raids"),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("status")
        .setDescription("Privately view your raid submission status")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Optional raid ID")
            .setMinValue(1),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("review")
        .setDescription("List pending proof submissions for staff review")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Optional raid ID")
            .setMinValue(1),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("approve")
        .setDescription("Approve proof after manually verifying it on X")
        .addIntegerOption((option) =>
          option
            .setName("submission_id")
            .setDescription("Submission ID from /raid review")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("reject")
        .setDescription("Reject a pending proof submission")
        .addIntegerOption((option) =>
          option
            .setName("submission_id")
            .setDescription("Submission ID from /raid review")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("reason")
            .setDescription("Reason shown to the member in /raid status")
            .setMaxLength(500)
            .setRequired(true),
        ),
    )
    .toJSON();
}
