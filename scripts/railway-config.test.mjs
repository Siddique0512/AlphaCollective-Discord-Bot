import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const rootPackage = new URL("../package.json", import.meta.url);

test("Railway root service builds the frontend, API, and bot without building Replit mockups", async () => {
  const pkg = JSON.parse(await readFile(rootPackage, "utf8"));

  assert.equal(pkg.packageManager, "pnpm@10.26.1");
  assert.equal(pkg.engines.node, ">=24 <25");
  assert.equal(pkg.scripts.start, "node --enable-source-maps scripts/production.mjs");
  assert.match(pkg.scripts.build, /pnpm run typecheck/);
  assert.match(pkg.scripts.build, /@workspace\/alpha-status run build/);
  assert.match(pkg.scripts.build, /@workspace\/api-server run build/);
  assert.doesNotMatch(pkg.scripts.build, /mockup-sandbox/);
});
