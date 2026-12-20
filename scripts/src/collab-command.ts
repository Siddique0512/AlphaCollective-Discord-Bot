import { ChannelType, SlashCommandBuilder } from "discord.js";

export function submitCollabCommand() {
  return new SlashCommandBuilder()
    .setName("submitcollab")
    .setDescription("Submit a collaboration opportunity.")
    .setDefaultMemberPermissions(null)
    .addStringOption((option) =>
      option
        .setName("project")
        .setDescription("The project's X handle or profile link")
        .setMaxLength(500)
        .setRequired(true),
    )
    .toJSON();
}

export function collabStatusCommand() {
  return new SlashCommandBuilder()
    .setName("collabstatus")
    .setDescription("Privately view Collab outreach statuses.")
    .addStringOption((option) =>
      option
        .setName("project")
        .setDescription("The project's X handle or profile link")
        .setMaxLength(500)
        .setRequired(true),
    )
    .toJSON();
}

export function checkIfCmReachedOutCommand() {
  return new SlashCommandBuilder()
    .setName("checkifcmreachedout")
    .setDescription("Privately check Collab outreach for an X project.")
    .addStringOption((option) =>
      option
        .setName("project")
        .setDescription("The project's X handle or profile link")
        .setMaxLength(500)
        .setRequired(true),
    )
    .toJSON();
}

export function deleteCollabsInformationCommand() {
  return new SlashCommandBuilder()
    .setName("deletecollabsinformation")
    .setDescription("Delete Collab submission data after confirmation.")
    .toJSON();
}

export function collabTargetSetupCommand() {
  return new SlashCommandBuilder()
    .setName("collab")
    .setDescription("Manage AlphaCollective collaboration targets.")
    .addSubcommandGroup((group) =>
      group
        .setName("target")
        .setDescription("Manage the Collab target list.")
        .addSubcommand((subcommand) =>
          subcommand
            .setName("setup")
            .setDescription("Create or move the persistent target embed.")
            .addChannelOption((option) =>
              option
                .setName("channel")
                .setDescription("Channel where the target embed should appear.")
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true),
            ),
        ),
    )
    .toJSON();
}

export function collabCommands() {
  return [
    submitCollabCommand(),
    collabStatusCommand(),
    checkIfCmReachedOutCommand(),
    deleteCollabsInformationCommand(),
    collabTargetSetupCommand(),
  ];
}
