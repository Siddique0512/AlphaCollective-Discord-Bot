import assert from "node:assert/strict";
import test from "node:test";
import { EmbedBuilder, type GuildMember } from "discord.js";
import { embedBorderColor } from "./embed-theme";
import {
  buildMemberWelcomePayload,
  memberWelcomeAccountDetailsChannelId,
  memberWelcomeAccessChannelId,
  memberWelcomeDestinationChannelId,
  sendHumanMemberWelcome,
} from "./member-welcome";

function memberFixture(bot = false): GuildMember {
  return {
    id: "123456789012345678",
    user: { bot },
    displayAvatarURL: (options: { extension: string; size: number }) => {
      assert.deepEqual(options, { extension: "png", size: 128 });
      return "https://cdn.example.test/avatar.png";
    },
    toString: () => "<@123456789012345678>",
  } as unknown as GuildMember;
}

test("welcome payload uses the existing dark embed style and exact welcome copy", () => {
  const member = memberFixture();
  const payload = buildMemberWelcomePayload(member);
  const embed = EmbedBuilder.from(payload.embeds![0] as never).toJSON();

  assert.equal(memberWelcomeDestinationChannelId, "1584568104611090514");
  assert.equal(memberWelcomeAccessChannelId, "1505082151861747844");
  assert.equal(memberWelcomeAccountDetailsChannelId, "1574753624134000750");
  assert.equal(payload.content, "<@123456789012345678>");
  assert.deepEqual(payload.allowedMentions, {
    users: ["123456789012345678"],
    parse: [],
  });
  assert.equal(embed.title, "Welcome To AlphaCollective");
  assert.equal(
    embed.description,
    `Hey <@123456789012345678>\n\nHead to <#${memberWelcomeAccessChannelId}> to unlock access.\n\nSubmit your account details here <#${memberWelcomeAccountDetailsChannelId}>`,
  );
  assert.equal(embed.color, embedBorderColor);
  assert.deepEqual(embed.thumbnail, {
    url: "https://cdn.example.test/avatar.png",
  });
  assert.equal(embed.footer, undefined);
  assert.equal(embed.fields, undefined);
  assert.equal(embed.image, undefined);
});

test("a human member join sends exactly one welcome message", async () => {
  const sent: unknown[] = [];
  const didSend = await sendHumanMemberWelcome(memberFixture(), async (payload) => {
    sent.push(payload);
  });

  assert.equal(didSend, true);
  assert.equal(sent.length, 1);
});

test("bot accounts are ignored and never receive a welcome message", async () => {
  let sendCount = 0;
  const didSend = await sendHumanMemberWelcome(memberFixture(true), async () => {
    sendCount += 1;
  });

  assert.equal(didSend, false);
  assert.equal(sendCount, 0);
});
