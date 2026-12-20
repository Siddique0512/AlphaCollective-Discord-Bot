import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkIfCmReachedOutCommand,
  collabCommands,
  collabTargetSetupCommand,
  collabStatusCommand,
  deleteCollabsInformationCommand,
  submitCollabCommand,
} from "./collab-command";

test("Collab commands register the required names and inputs", () => {
  const commands = collabCommands();
  assert.deepEqual(commands.map((command) => command.name), [
    "submitcollab",
    "collabstatus",
    "checkifcmreachedout",
    "deletecollabsinformation",
    "collab",
  ]);
  assert.deepEqual(
    submitCollabCommand().options?.map((option) => [option.name, option.required]),
    [["project", true]],
  );
  assert.deepEqual(
    collabStatusCommand().options?.map((option) => [option.name, option.required]),
    [["project", true]],
  );
  assert.deepEqual(
    checkIfCmReachedOutCommand().options?.map((option) => [
      option.name,
      option.required,
    ]),
    [["project", true]],
  );
  assert.deepEqual(deleteCollabsInformationCommand().options, []);
  assert.deepEqual(
    collabTargetSetupCommand().options?.map((option) => option.name),
    ["target"],
  );
  const targetGroup = collabTargetSetupCommand().options?.[0];
  assert.deepEqual(
    targetGroup && "options" in targetGroup
      ? targetGroup.options?.map((option) => option.name)
      : [],
    ["setup"],
  );
});
