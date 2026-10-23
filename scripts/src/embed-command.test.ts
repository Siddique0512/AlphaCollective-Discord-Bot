import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEmbedTitleMessage, embedTitleCommand } from "./embed-command";

test("embedtitle declares both title and text optional", () => {
  const options = embedTitleCommand().toJSON().options ?? [];

  assert.deepEqual(
    options.map((option) => ({ name: option.name, required: option.required })),
    [
      { name: "title", required: false },
      { name: "text", required: false },
    ],
  );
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
