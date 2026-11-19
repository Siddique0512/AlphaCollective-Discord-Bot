import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { configureRailwayBotEnvironment, railwayBotIds } from "./railway-config.mjs";

const rootPackage = new URL("../package.json", import.meta.url);
const railwayConfig = new URL("../railway.json", import.meta.url);

test("Railway runs one bot worker without a website or HTTP health check", async () => {
  const pkg = JSON.parse(await readFile(rootPackage, "utf8"));
  const config = JSON.parse(await readFile(railwayConfig, "utf8"));

  assert.equal(pkg.packageManager, "pnpm@10.26.1");
  assert.equal(pkg.engines.node, ">=24 <25");
  assert.equal(config.build.builder, "RAILPACK");
  assert.equal(config.build.buildCommand, "pnpm build:railway:bot");
  assert.equal(config.deploy.startCommand, "node --enable-source-maps scripts/railway-worker.mjs");
  assert.equal(config.deploy.numReplicas, 1);
  assert.equal(config.deploy.sleepApplication, false);
  assert.equal(config.deploy.restartPolicyType, "ON_FAILURE");
  assert.equal(config.deploy.healthcheckPath, undefined);
  assert.equal(pkg.scripts.start, "node --enable-source-maps scripts/railway-worker.mjs");
  assert.equal(pkg.scripts["build:railway:bot"], "pnpm run typecheck && pnpm --filter @workspace/scripts run build:bot");
});

test("the Railway worker applies the exact non-secret Discord IDs and production mode", () => {
  assert.deepEqual(railwayBotIds, {
    DISCORD_CLIENT_ID: "1557041241730846830",
    BOT_OWNER_ID: "1541106547990470762",
    DISCORD_GUILD_ID: "1505079950317715589",
  });
  const env = {
    DISCORD_BOT_TOKEN: "test-token",
    DATABASE_URL: "postgres://test",
    SESSION_SECRET: "test-session-secret",
  };
  configureRailwayBotEnvironment(env);
  assert.deepEqual(
    Object.fromEntries(Object.keys(railwayBotIds).map((name) => [name, env[name]])),
    railwayBotIds,
  );
  assert.equal(env.NODE_ENV, "production");
  assert.equal(env.ALPHA_BOT_ENABLED, "false");
});

test("the Railway gateway remains disabled unless explicitly enabled", () => {
  const env = {
    DISCORD_BOT_TOKEN: "test-token",
    DATABASE_URL: "postgres://test",
    SESSION_SECRET: "test-session-secret",
    ALPHA_BOT_ENABLED: "TRUE",
  };
  configureRailwayBotEnvironment(env);
  assert.equal(env.ALPHA_BOT_ENABLED, "true");

  assert.throws(
    () => configureRailwayBotEnvironment({
      DISCORD_BOT_TOKEN: "test-token",
      DATABASE_URL: "postgres://test",
      SESSION_SECRET: "test-session-secret",
      ALPHA_BOT_ENABLED: "yes",
    }),
    /ALPHA_BOT_ENABLED must be either true or false/,
  );
});

test("the Railway worker rejects missing secrets without displaying secret values", () => {
  assert.throws(
    () => configureRailwayBotEnvironment({}),
    /DISCORD_BOT_TOKEN, DATABASE_URL, SESSION_SECRET/,
  );
});

test("the Railway worker rejects a conflicting non-secret Discord ID", () => {
  assert.throws(
    () => configureRailwayBotEnvironment({
      DISCORD_BOT_TOKEN: "test-token",
      DATABASE_URL: "postgres://test",
      SESSION_SECRET: "test-session-secret",
      DISCORD_GUILD_ID: "wrong-guild",
    }),
    /DISCORD_GUILD_ID does not match/,
  );
});
