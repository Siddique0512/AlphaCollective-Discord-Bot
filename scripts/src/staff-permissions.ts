import {
  PermissionFlagsBits,
  type PermissionsBitField,
} from "discord.js";

export const staffDefaultMemberPermissions =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ModerateMembers;

export function hasAuthorizedStaffPermissions(
  permissions: Readonly<PermissionsBitField> | null,
) {
  return Boolean(
    permissions?.has(PermissionFlagsBits.Administrator) ||
      permissions?.has(PermissionFlagsBits.ManageGuild) ||
      permissions?.has(PermissionFlagsBits.ManageMessages) ||
      permissions?.has(PermissionFlagsBits.ModerateMembers),
  );
}
