import { SlashCommandBuilder } from "discord.js";
import { maxCollabSpots } from "./collab-domain";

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
    .addIntegerOption((option) =>
      option
        .setName("spots")
        .setDescription("Number of collaboration spots")
        .setMinValue(1)
        .setMaxValue(maxCollabSpots)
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

export function collabCommands() {
  return [
    submitCollabCommand(),
    collabStatusCommand(),
    checkIfCmReachedOutCommand(),
    deleteCollabsInformationCommand(),
  ];
}
