import assert from "node:assert/strict";
import { test } from "node:test";
import { retiredCommandPatch, syncRetiredCommands, syncStaffCommandPermissions, commandPaths,
  type CommandDefinition, type CommandRest } from "./command-retirement";

const sub = (name: string) => ({ name, type: 1, description: name });
test("retirement removes only retired paths and preserves unrelated subcommands", () => {
  assert.deepEqual(retiredCommandPatch({ id: "a", name: "auction", type: 1,
    options: ["create", "list", "result", "results", "end", "treasury", "future"].map(sub) }),
  ["create", "end", "treasury", "future"].map(sub));
  assert.equal(retiredCommandPatch({ id: "b", name: "mintquality", type: 1,
    options: ["settings", "configure", "review"].map(sub) }), null);
  assert.deepEqual(retiredCommandPatch({ id: "raid", name: "raid", type: 1,
    options: ["create", "entries", "submission", "submissions", "submition"].map(sub) }),
  ["create", "submission"].map(sub));
  assert.deepEqual(retiredCommandPatch({ id: "collect", name: "collect", type: 1,
    options: [sub("wallet"), sub("future")] }), [sub("future")]);
  assert.deepEqual(retiredCommandPatch({ id: "remove", name: "remove", type: 1,
    options: [sub("balance"), sub("future")] }), [sub("future")]);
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
      { id: "raid-id", name: "raid", type: 1, options: [
        sub("create"), sub("entries"), sub("submission"), sub("submissions"), sub("submition"),
      ] },
      { id: "collect-id", name: "collect", type: 1, options: [sub("wallet")] },
      { id: "remove-id", name: "remove", type: 1, options: [sub("balance")] },
    ],
    "/applications/app/commands": [
      { id: "mint-id", name: "mint", type: 1, options: [
        { name: "quality", type: 2, options: [sub("review")] }, sub("alerts")] },
      { id: "balance-id", name: "balance", type: 1 },
    ],
  };
  data["/applications/app/commands"]!.push({
    id: "market-id", name: "marketplace", type: 1, options: [
      sub("setup"), sub("history"),
      { type: 2, name: "remove", options: [sub("item"), sub("future")] },
    ],
  });
  const calls: string[] = [];
  const rest: CommandRest = {
    async get(route) { return structuredClone(data[route]); },
    async patch(route, { body }) {
      calls.push(`patch ${route}`);
      const base = route.slice(0, route.lastIndexOf("/"));
      const command = data[base]?.find(item => item.id === route.split("/").at(-1));
      assert.ok(command);
      if (body.options) command.options = body.options;
      if (body.default_member_permissions) {
        command.default_member_permissions = body.default_member_permissions;
      }
    },
    async delete(route) {
      calls.push(`delete ${route}`);
      const base = route.slice(0, route.lastIndexOf("/"));
      data[base] = data[base]!.filter(item => item.id !== route.split("/").at(-1));
    },
  };
  const preview = await syncRetiredCommands(rest, "app", "guild");
  assert.equal(calls.length, 0);
  assert.equal(preview[0]?.remainingTargets, 5);
  const result = await syncRetiredCommands(rest, "app", "guild", true);
  assert.deepEqual(result.map(item => item.remainingTargets), [0, 0]);
  assert.deepEqual(calls, [
    "patch /applications/app/guilds/guild/commands/auction-id",
    "delete /applications/app/guilds/guild/commands/quality-id",
    "patch /applications/app/guilds/guild/commands/raid-id",
    "delete /applications/app/guilds/guild/commands/collect-id",
    "delete /applications/app/guilds/guild/commands/remove-id",
    "patch /applications/app/commands/mint-id",
    "patch /applications/app/commands/market-id",
  ]);
  assert.deepEqual(commandPaths(data["/applications/app/guilds/guild/commands"]!), [
    "auction create", "raid create", "raid submission",
  ]);
  assert.deepEqual(commandPaths(data["/applications/app/commands"]!), ["mint alerts", "balance", "marketplace setup", "marketplace remove future"]);
  await syncRetiredCommands(rest, "app", "guild", true);
  assert.equal(calls.length, 7);
});

test("staff visibility sync patches only the requested command roots in both scopes", async () => {
  const data: Record<string, CommandDefinition[]> = {
    "/applications/app/guilds/guild/commands": [
      { id: "raid-id", name: "raid", type: 1, options: [
        sub("create"), sub("entries"), sub("submission"), sub("submition"),
      ] },
      { id: "balance-id", name: "addbalance", type: 1 },
      { id: "public-id", name: "balance", type: 1 },
      { id: "remove-id", name: "remove", type: 1, options: [sub("balance")] },
    ],
    "/applications/app/commands": [
      { id: "collect-id", name: "collect", type: 1, options: [sub("wallet")] },
    ],
  };
  const calls: string[] = [];
  const rest: CommandRest = {
    async get(route) { return structuredClone(data[route]); },
    async patch(route, { body }) {
      calls.push(route);
      const base = route.slice(0, route.lastIndexOf("/"));
      const command = data[base]?.find(item => item.id === route.split("/").at(-1));
      assert.ok(command);
      Object.assign(command, body);
    },
    async delete() { throw new Error("visibility sync must not delete commands"); },
  };
  const preview = await syncStaffCommandPermissions(rest, "app", "guild");
  assert.equal(preview.length, 4);
  assert.equal(calls.length, 0);
  await syncStaffCommandPermissions(rest, "app", "guild", true);
  assert.deepEqual(calls, [
    "/applications/app/guilds/guild/commands/raid-id",
    "/applications/app/guilds/guild/commands/balance-id",
    "/applications/app/guilds/guild/commands/remove-id",
    "/applications/app/commands/collect-id",
  ]);
  assert.deepEqual(commandPaths(data["/applications/app/guilds/guild/commands"]!), [
    "raid create", "raid entries", "raid submission", "raid submition",
    "addbalance", "balance", "remove balance",
  ]);
});
