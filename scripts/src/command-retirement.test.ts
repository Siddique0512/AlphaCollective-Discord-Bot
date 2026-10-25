import assert from "node:assert/strict";
import { test } from "node:test";
import { retiredCommandPatch, syncRetiredCommands, commandPaths,
  type CommandDefinition, type CommandRest } from "./command-retirement";

const sub = (name: string) => ({ name, type: 1, description: name });
test("retirement targets only requested auction and quality paths, preserving unknown commands", () => {
  assert.deepEqual(retiredCommandPatch({ id: "a", name: "auction", type: 1,
    options: ["create", "list", "result", "results", "end", "treasury", "future"].map(sub) }),
  ["create", "end", "treasury", "future"].map(sub));
  assert.equal(retiredCommandPatch({ id: "b", name: "mintquality", type: 1,
    options: ["settings", "configure", "review"].map(sub) }), null);
  assert.deepEqual(retiredCommandPatch({ id: "c", name: "mint", type: 1,
    options: [{ name: "quality", type: 2, options: ["review", "settings", "configure", "future"].map(sub) }, sub("alerts")] }),
  [{ name: "quality", type: 2, options: [sub("future")] }, sub("alerts")]);
  for (const command of [
    { id: "d", name: "mint", type: 1 }, { id: "e", name: "balance", type: 1 },
    { id: "f", name: "auction", type: 2 }, { id: "g", name: "raid", type: 1, options: [sub("create")] },
  ]) assert.equal(retiredCommandPatch(command), undefined);
});

test("guild/global synchronization uses targeted patches/deletes and verifies live definitions after changes", async () => {
  const data: Record<string, CommandDefinition[]> = {
    "/applications/app/guilds/guild/commands": [
      { id: "auction-id", name: "auction", type: 1, options: [sub("create"), sub("list"), sub("results")] },
      { id: "quality-id", name: "mintquality", type: 1, options: [sub("settings"), sub("review"), sub("configure")] },
      { id: "raid-id", name: "raid", type: 1, options: [sub("create")] },
    ],
    "/applications/app/commands": [
      { id: "mint-id", name: "mint", type: 1, options: [
        { name: "quality", type: 2, options: [sub("review")] }, sub("alerts")] },
      { id: "balance-id", name: "balance", type: 1 },
    ],
  };
  const calls: string[] = [];
  const rest: CommandRest = {
    async get(route) { return structuredClone(data[route]); },
    async patch(route, { body }) {
      calls.push(`patch ${route}`);
      const base = route.slice(0, route.lastIndexOf("/"));
      const command = data[base]?.find(item => item.id === route.split("/").at(-1));
      assert.ok(command); command.options = body.options;
    },
    async delete(route) {
      calls.push(`delete ${route}`);
      const base = route.slice(0, route.lastIndexOf("/"));
      data[base] = data[base]!.filter(item => item.id !== route.split("/").at(-1));
    },
  };
  const preview = await syncRetiredCommands(rest, "app", "guild");
  assert.equal(calls.length, 0);
  assert.equal(preview[0]?.remainingTargets, 2);
  const result = await syncRetiredCommands(rest, "app", "guild", true);
  assert.deepEqual(result.map(item => item.remainingTargets), [0, 0]);
  assert.deepEqual(calls, [
    "patch /applications/app/guilds/guild/commands/auction-id",
    "delete /applications/app/guilds/guild/commands/quality-id",
    "patch /applications/app/commands/mint-id",
  ]);
  assert.deepEqual(commandPaths(data["/applications/app/guilds/guild/commands"]!), ["auction create", "raid create"]);
  assert.deepEqual(commandPaths(data["/applications/app/commands"]!), ["mint alerts", "balance"]);
  await syncRetiredCommands(rest, "app", "guild", true);
  assert.equal(calls.length, 3);
});
