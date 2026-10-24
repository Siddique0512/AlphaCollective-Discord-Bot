import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptsDir, "..");
const apiRequire = createRequire(join(root, "artifacts/api-server/package.json"));
const { build } = apiRequire("esbuild");
const parent = join(root, "generated-artifacts");
// Never clear or overwrite an earlier release, backup, or application directory.
const output = join(parent, `orihost-${randomUUID()}`);
await mkdir(parent, { recursive: true });
await mkdir(output);

const dependencies = {};
for (const name of ["discord.js", "pino"]) {
  // Read metadata through the installed package path, not an unexported subpath.
  const metadata = JSON.parse(await readFile(join(scriptsDir, "node_modules", name, "package.json"), "utf8"));
  dependencies[name] = metadata.version;
}
const result = await build({
  absWorkingDir: root,
  entryPoints: ["scripts/src/alpha-bot.ts"],
  outfile: join(output, "alpha-bot.mjs"),
  platform: "node",
  target: "node22.12",
  bundle: true,
  format: "esm",
  sourcemap: "linked",
  metafile: true,
  external: ["discord.js", "pino", "pg-native"],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
await copyFile(join(scriptsDir, "orihost-entry.mjs"), join(output, "index.js"));
await writeFile(join(output, "package.json"), JSON.stringify({
  name: "alphacollective-orihost",
  version: "1.0.0",
  private: true,
  type: "module",
  engines: { node: ">=22.12.0" },
  scripts: { start: "node index.js", preflight: "node index.js --preflight" },
  dependencies,
}, null, 2) + "\n");
await writeFile(join(output, ".env.example"), [
  "# Reference only: use private Orihost environment settings. Never upload real secrets to Git.",
  "# Node does not automatically load this file.",
  "NODE_ENV=production",
  "ALPHA_ORIHOST_GATEWAY_ENABLED=false",
  "DISCORD_BOT_TOKEN=",
  "BOT_OWNER_ID=",
  "DISCORD_CLIENT_ID=1557041241730846830",
  "DISCORD_GUILD_ID=1505079950317715589",
  "DATABASE_URL=",
  "",
].join("\n"));
await copyFile(join(root, "docs/orihost-tier-3.md"), join(output, "README.md"));
await writeFile(join(output, "orihost-settings.json"), JSON.stringify({
  note: "Reference configuration, not an Orihost-importable panel preset.",
  runtime: "Node.js",
  recommendedVersion: "24 LTS",
  minimumVersion: "22.12.0",
  installCommand: "npm install --omit=dev --ignore-scripts",
  startupCommand: "node index.js",
  readOnlyCheckCommand: "node index.js --preflight",
  gatewayEnabledByDefault: false,
  requiredDatabase: "Existing complete PostgreSQL economy; external connectivity must be verified.",
  pythonRequired: false,
}, null, 2) + "\n");

const files = ["index.js", "alpha-bot.mjs", "alpha-bot.mjs.map", "package.json", ".env.example", "README.md", "orihost-settings.json"];
const hashes = {};
for (const name of files) {
  hashes[name] = createHash("sha256").update(await readFile(join(output, name))).digest("hex");
}
await writeFile(join(output, "release-manifest.json"), JSON.stringify({
  sourceEntry: "scripts/src/alpha-bot.ts",
  builtWithNode: process.version,
  dependencies,
  botSources: Object.keys(result.metafile.inputs).filter((name) => name.startsWith("scripts/src/")).sort(),
  sha256: hashes,
  databaseCopied: false,
  secretsIncluded: false,
}, null, 2) + "\n");
console.info(`Orihost release prepared at ${output}`);
console.info("No gateway started, secrets exported, database copied, or hosting activated.");
