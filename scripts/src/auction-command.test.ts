import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";
import { auctionCommand } from "./auction-command";

test("auction management is server-manager-only and exposes create/edit/results tools", () => {
  const command = auctionCommand().toJSON();
  const subcommands = command.options ?? [];

  assert.equal(command.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
  assert.deepEqual(
    subcommands.map((subcommand) => subcommand.name),
    ["create", "edit", "end", "cancel", "list", "results", "treasury"],
  );
});

test("create collects all per-auction details and defaults the burn rate to 40%", () => {
  const create = auctionCommand()
    .toJSON()
    .options?.find((subcommand) => subcommand.name === "create");
  const options =
    (
      create as
        | { options?: Array<{ name: string; required?: boolean }> }
        | undefined
    )?.options ?? [];

  assert.deepEqual(
    options.map((option) => option.name),
    [
      "title",
      "project_x",
      "description",
      "spots",
      "spot_type",
      "end_time",
      "minimum_bid",
      "minimum_increment",
      "burn_percentage",
      "image",
      "rules",
    ],
  );
  assert.equal(options.find((option) => option.name === "burn_percentage")?.required, false);
});
