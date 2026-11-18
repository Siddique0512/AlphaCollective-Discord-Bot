import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const rootPackage = new URL("../package.json", import.meta.url);

test("Railway bot service builds and starts only the Discord bot", async () => {
  const pkg = JSON.parse(await readFile(rootPackage, "utf8"));

  assert.equal(pkg.packageManager, "pnpm@10.26.1");
  assert.equal(pkg.engines.node, ">=24 <25");
  assert.equal(
    pkg.scripts["start:railway:bot"],
    "node --enable-source-maps scripts/dist/alpha-bot.mjs",
  );
  assert.match(pkg.scripts["build:railway:bot"], /@workspace\/scripts run typecheck/);
  assert.match(pkg.scripts["build:railway:bot"], /@workspace\/scripts run build:bot/);
  assert.doesNotMatch(pkg.scripts["build:railway:bot"], /api-server|alpha-status|mockup-sandbox/);
});
