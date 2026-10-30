import { ChannelType, SlashCommandBuilder } from "discord.js";
import { staffDefaultMemberPermissions } from "./staff-permissions";

const maxAlpha = 2_147_483_647;

export function raidCommand() {
  return new SlashCommandBuilder()
    .setName("raid")
    .setDescription("Create and participate in AlphaCollective X raids.")
    .setDefaultMemberPermissions(staffDefaultMemberPermissions)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("create")
        .setDescription("Create an X engagement raid")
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
            .setDescription("Tasks members must complete")
            .addChoices(
              { name: "Like", value: "LIKE" },
              { name: "Like + Comment", value: "LIKE+COMMENT" },
              { name: "Like + Repost (RT)", value: "LIKE+REPOST" },
              { name: "Like + Comment + Repost (RT)", value: "LIKE+COMMENT+REPOST" },
            )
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
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Public channel for this raid (defaults to this channel)")
            .addChannelTypes(ChannelType.GuildText),
        )
        .addRoleOption((option) =>
          option
            .setName("assign_role")
            .setDescription("Optional role to assign after a member's proof is approved"),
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
        )
        .addRoleOption((option) =>
          option
            .setName("assign_role")
            .setDescription("Role to assign after approval"),
        )
        .addBooleanOption((option) =>
          option
            .setName("clear_assign_role")
            .setDescription("Remove the raid's currently assigned role"),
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
      subcommand
        .setName("submissions")
        .setDescription("Privately review submissions for a raid (staff only)")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Raid ID to review")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("submission")
        .setDescription("Privately review submissions for a raid (staff only)")
        .addIntegerOption((option) =>
          option
            .setName("raid_id")
            .setDescription("Raid ID to review")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .toJSON();
}
