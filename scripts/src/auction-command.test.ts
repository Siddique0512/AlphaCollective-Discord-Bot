import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";
import { auctionCommand } from "./auction-command";

test("auction management preserves needed tools and removes list/result/results", () => {
  const command = auctionCommand().toJSON();
  const subcommands = command.options ?? [];

  assert.equal(command.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
  assert.deepEqual(
    subcommands.map((subcommand) => subcommand.name),
    ["create", "edit", "end", "cancel"],
  );
});

test("create collects auction details without a burn option", () => {
  const command = auctionCommand().toJSON();
  const create = command.options?.find((subcommand) => subcommand.name === "create");
  const edit = command.options?.find((subcommand) => subcommand.name === "edit");
  const options = (create as { options?: Array<{ name: string; required?: boolean }> } | undefined)?.options ?? [];
  const editOptions = (edit as { options?: Array<{ name: string; required?: boolean }> } | undefined)?.options ?? [];

  assert.deepEqual(
    options.map((option) => option.name),
    [
      "title",
      "project_x",
      "description",
      "spots",
      "spot_type",
      "end_time",
      "image",
      "rules",
    ],
  );
  assert.equal(options.some((option) => /minimum.?bid|minimum.?increment/i.test(option.name)), false);
  assert.equal(editOptions.some((option) => /minimum.?bid|minimum.?increment/i.test(option.name)), false);
  assert.equal(editOptions.some((option) => option.name === "burn_percentage"), false);
});

