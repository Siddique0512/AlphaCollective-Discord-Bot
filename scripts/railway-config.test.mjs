import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const rootPackage = new URL("../package.json", import.meta.url);
const statusPackage = new URL("../artifacts/alpha-status/package.json", import.meta.url);

test("Railway root service builds and starts the API, status site, and one bot supervisor", async () => {
  const pkg = JSON.parse(await readFile(rootPackage, "utf8"));

  assert.equal(pkg.packageManager, "pnpm@10.26.1");
  assert.equal(pkg.engines.node, ">=24 <25");
  assert.equal(
    pkg.scripts["build:railway"],
    "pnpm run build",
  );
  assert.equal(
    pkg.scripts["start:railway"],
    "node --enable-source-maps scripts/production.mjs",
  );
  assert.match(pkg.scripts.build, /@workspace\/alpha-status run build/);
  assert.match(pkg.scripts.build, /node scripts\/verify-status-assets\.mjs/);
  assert.match(pkg.scripts.build, /@workspace\/api-server run build/);
  assert.match(pkg.scripts.build, /@workspace\/scripts run build:bot/);
  assert.ok(
    pkg.scripts.build.indexOf("@workspace/alpha-status run build") <
      pkg.scripts.build.indexOf("node scripts/verify-status-assets.mjs"),
  );
  assert.ok(
    pkg.scripts.build.indexOf("node scripts/verify-status-assets.mjs") <
      pkg.scripts.build.indexOf("@workspace/api-server run build"),
  );
});

test("standalone Alpha Status deployment builds production assets and never starts Vite dev", async () => {
  const pkg = JSON.parse(await readFile(statusPackage, "utf8"));
  assert.equal(pkg.scripts.build, "vite build --config ./vite.config.ts");
  assert.equal(pkg.scripts.start, "node ./serve.mjs");
  assert.match(pkg.scripts.dev, /vite --config \.\/vite\.config\.ts --host 0\.0\.0\.0/);
  assert.doesNotMatch(pkg.scripts.start, /\bdev\b|vite --config/);
});
