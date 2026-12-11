import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const entryPoint = fileURLToPath(new URL("./src/alpha-bot.ts", import.meta.url));
const outfile = fileURLToPath(new URL("./dist/alpha-bot.mjs", import.meta.url));

await build({
  entryPoints: [entryPoint],
  outfile,
  platform: "node",
  bundle: true,
  format: "esm",
  sourcemap: "linked",
  external: ["discord.js", "pino", "pg-native", "sharp"],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
