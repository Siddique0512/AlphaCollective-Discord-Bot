import { Routes } from "discord.js";
import { staffDefaultMemberPermissions } from "./staff-permissions";

export type CommandOption = { name: string; type: number; options?: CommandOption[]; [key: string]: unknown };
export type CommandDefinition = {
  id: string;
  name: string;
  type: number;
  options?: CommandOption[];
  default_member_permissions?: string | null;
};
const auctionRemoved = new Set(["list", "result", "results"]);
const qualityRemoved = new Set(["configure", "review", "settings"]);
const raidRemoved = new Set(["entries", "submition", "submissions"]);

/** undefined: unchanged; null: delete only this command; array: patch only options. */
export function retiredCommandPatch(command: CommandDefinition): CommandOption[] | null | undefined {
  if (command.type !== 1) return;
  const before = command.options ?? [];
  let after: CommandOption[];
  if (command.name === "auction") {
    after = before.filter(option => !auctionRemoved.has(option.name));
  } else if (command.name === "raid") {
    after = before.filter(option => !raidRemoved.has(option.name));
  } else if (command.name === "remove" || command.name === "collect") {
    const retired = command.name === "remove" ? ["balance"] : ["wallet", "wallets"];
    after = before.filter(option => option.type !== 1 || !retired.includes(option.name));
  } else if (command.name === "marketplace") {
    after = before.flatMap(option => {
      if (option.type === 1 && option.name === "history") return [];
      if (option.type !== 2 || option.name !== "remove") return [option];
      const options = option.options?.filter(sub => sub.name !== "item") ?? [];
      return options.length ? [{ ...option, options }] : [];
    });
  } else if (command.name === "mintquality") {
    after = before.filter(option => !qualityRemoved.has(option.name));
  } else if (command.name === "mint") {
    after = before.flatMap(option => {
      if (option.name !== "quality" || option.type !== 2) return [option];
      const options = option.options?.filter(item => !qualityRemoved.has(item.name)) ?? [];
      return options.length ? [{ ...option, options }] : [];
    });
  } else return;
  if (JSON.stringify(before) === JSON.stringify(after) &&
    !(command.name === "mintquality" && before.length === 0)) return;
  if (command.name === "auction") {
    return before.length === after.length ? undefined : after;
  }
  if (command.name === "raid") {
    return before.length === after.length ? undefined : after.length ? after : null;
  }
  return after.length ? after : null;
}

type Route = `/${string}`;
export interface CommandRest {
  get(route: Route): Promise<unknown>;
  patch(route: Route, options: { body: {
    options?: CommandOption[];
    default_member_permissions?: string;
  } }): Promise<unknown>;
  delete(route: Route): Promise<unknown>;
}
const staffOnlyRootCommands = new Set([
  "addbalance",
  "collect",
  "embedtitle",
  "raid",
  "remove",
  "removebalance",
]);

/** Restricts any retained legacy/global copies without replacing their definitions. */
export async function syncStaffCommandPermissions(
  rest: CommandRest,
  applicationId: string,
  guildId: string,
  apply = false,
) {
  const updated: Array<{ scope: "guild" | "global"; commandName: string }> = [];
  for (const scope of ["guild", "global"] as const) {
    const route = scope === "guild"
      ? Routes.applicationGuildCommands(applicationId, guildId)
      : Routes.applicationCommands(applicationId);
    const commands = await rest.get(route) as CommandDefinition[];
    for (const command of commands) {
      if (command.type !== 1 || !staffOnlyRootCommands.has(command.name)) continue;
      if (
        command.name === "remove" &&
        (!command.options?.some((option) => option.name === "balance") ||
          command.options.some((option) => option.name !== "balance"))
      ) {
        continue;
      }
      const expected = String(staffDefaultMemberPermissions);
      if (command.default_member_permissions === expected) continue;
      updated.push({ scope, commandName: command.name });
      if (!apply) continue;
      const commandRoute = scope === "guild"
        ? Routes.applicationGuildCommand(applicationId, guildId, command.id)
        : Routes.applicationCommand(applicationId, command.id);
      await rest.patch(commandRoute, {
        body: { default_member_permissions: expected },
      });
    }
  }
  return updated;
}
export function commandPaths(commands: CommandDefinition[]): string[] {
  return commands.filter(command => command.type === 1).flatMap(command =>
    command.options?.some(option => [1, 2].includes(option.type))
      ? command.options.flatMap(option => option.type === 2
        ? (option.options ?? []).map(sub => `${command.name} ${option.name} ${sub.name}`)
        : [`${command.name} ${option.name}`])
      : [command.name]);
}

/** No bulk replacement, no gateway, no database access. Checks both Discord scopes. */
export async function syncRetiredCommands(rest: CommandRest, applicationId: string, guildId: string, apply = false) {
  const report: Array<{ scope: string; changed: number; remainingTargets: number; commands: string[] }> = [];
  for (const scope of ["guild", "global"] as const) {
    const route = scope === "guild" ? Routes.applicationGuildCommands(applicationId, guildId) :
      Routes.applicationCommands(applicationId);
    const before = await rest.get(route) as CommandDefinition[];
    let changed = 0;
    for (const command of before) {
      const options = retiredCommandPatch(command);
      if (options === undefined) continue;
      changed++;
      if (!apply) continue;
      const target = scope === "guild" ?
        Routes.applicationGuildCommand(applicationId, guildId, command.id) :
        Routes.applicationCommand(applicationId, command.id);
      if (options === null) await rest.delete(target);
      else await rest.patch(target, { body: { options } });
    }
    const after = apply ? await rest.get(route) as CommandDefinition[] : before;
    const remainingTargets = after.filter(command => retiredCommandPatch(command) !== undefined).length;
    const paths = commandPaths(after);
    const preserved = commandPaths(before).filter(path =>
      !/^auction (?:list|result|results)$/.test(path) &&
      path !== "raid entries" &&
      path !== "raid submition" &&
      path !== "raid submissions" &&
      path !== "remove balance" &&
      !/^collect wallets?$/.test(path) &&
      !/^marketplace (?:history|remove item)$/.test(path) &&
      !/^mintquality(?: (?:configure|review|settings))?$/.test(path) &&
      !/^mint quality (?:configure|review|settings)$/.test(path));
    if (apply && preserved.some(path => !paths.includes(path))) {
      throw new Error("An unrelated command is missing after synchronization; inspect definitions before continuing.");
    }
    report.push({ scope, changed, remainingTargets, commands: commandPaths(after) });
    if (apply && remainingTargets) throw new Error("Retired command definitions remain after synchronization.");
  }
  return report;
}
