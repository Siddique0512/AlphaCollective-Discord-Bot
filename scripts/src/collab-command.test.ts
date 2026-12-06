import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkIfCmReachedOutCommand,
  collabCommands,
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
  ]);
  assert.deepEqual(
    submitCollabCommand().options?.map((option) => [option.name, option.required]),
    [["project", true], ["spots", true]],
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
});
