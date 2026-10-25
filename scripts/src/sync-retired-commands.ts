import { REST, Routes } from "discord.js";
import { syncRetiredCommands } from "./command-retirement";

async function main() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new Error("Discord bot secret is missing.");
  const applicationId = "1557041241730846830";
  const guildId = "1505079950317715589";
  const rest = new REST({ version: "10" }).setToken(token);
  const application = await rest.get(Routes.oauth2CurrentApplication()) as { id: string };
  if (application.id !== applicationId) throw new Error("Discord application identity mismatch; no commands changed.");
  const apply = process.argv.includes("--apply");
  console.log(JSON.stringify({ apply, scopes: await syncRetiredCommands(rest, applicationId, guildId, apply) }, null, 2));
}
main().catch(() => {
  console.error("Command synchronization failed. Check Discord access; no database or gateway was started.");
  process.exitCode = 1;
});
