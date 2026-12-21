import {
  EmbedBuilder,
  type GuildMember,
  type MessageCreateOptions,
} from "discord.js";
import { embedBorderColor } from "./embed-theme";

export const memberWelcomeDestinationChannelId = "1584568104611090514";
export const memberWelcomeAccessChannelId = "1505082151861747844";
export const memberWelcomeAccountDetailsChannelId = "1574753624134000750";

export function buildMemberWelcomePayload(
  member: GuildMember,
): MessageCreateOptions {
  const mention = member.toString();
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("Welcome To AlphaCollective")
    .setDescription(
      `Hey ${mention}\n\nHead to <#${memberWelcomeAccessChannelId}> to unlock access.\n\nSubmit your account details here <#${memberWelcomeAccountDetailsChannelId}>`,
    )
    .setThumbnail(member.displayAvatarURL({ extension: "png", size: 128 }));

  return {
    content: mention,
    embeds: [embed],
    allowedMentions: { users: [member.id], parse: [] },
  };
}

export async function sendHumanMemberWelcome(
  member: GuildMember,
  send: (payload: MessageCreateOptions) => Promise<unknown>,
): Promise<boolean> {
  if (member.user.bot) return false;

  await send(buildMemberWelcomePayload(member));
  return true;
}
