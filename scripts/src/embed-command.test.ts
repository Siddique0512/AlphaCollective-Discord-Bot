import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import {
  buildEmbedTitleMessage,
  embedTitleCommand,
  handleEmbedTitleCommand,
} from "./embed-command";
import { staffDefaultMemberPermissions } from "./staff-permissions";

test("embedtitle declares both title and text optional", () => {
  const definition = embedTitleCommand().toJSON();
  const options = definition.options ?? [];
  assert.equal(definition.default_member_permissions, String(staffDefaultMemberPermissions));

  assert.deepEqual(
    options.map((option) => ({ name: option.name, required: option.required })),
    [
      { name: "title", required: false },
      { name: "text", required: false },
    ],
  );
});

test("embedtitle rejects nonstaff server-side before reading content", async () => {
  const replies: Array<Record<string, unknown>> = [];
  const interaction = {
    guildId: "guild",
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    async reply(payload: Record<string, unknown>) {
      replies.push(payload);
    },
    options: {
      getString() {
        throw new Error("nonstaff must be rejected before reading options");
      },
    },
  };
  await handleEmbedTitleCommand(interaction as never, "guild");
  assert.equal(replies.length, 1);
  assert.equal(replies[0]?.flags, MessageFlags.Ephemeral);
  assert.match(String(replies[0]?.content), /authorized staff/i);
});

test("embedtitle can send a title without text", () => {
  const embed = buildEmbedTitleMessage("Community update", null).toJSON();

  assert.equal(embed.color, 0x111111);
  assert.equal(embed.title, "Community update");
  assert.equal(embed.description, undefined);
});

test("embedtitle can send text without a title", () => {
  const embed = buildEmbedTitleMessage(null, "Welcome").toJSON();

  assert.equal(embed.title, undefined);
  assert.equal(embed.description, "Welcome");
});

test("embedtitle can be invoked without either option", () => {
  const embed = buildEmbedTitleMessage(null, null).toJSON();

  assert.equal(embed.title, undefined);
  assert.equal(embed.description, "\u200b");
});
