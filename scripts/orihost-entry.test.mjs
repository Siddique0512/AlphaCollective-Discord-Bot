import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, copyFile, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";

async function fixture(t, mode, args = []) {
  const dir = await mkdtemp(join(tmpdir(), "alpha-orihost-"));
  await copyFile(new URL("./orihost-entry.mjs", import.meta.url), join(dir, "index.mjs"));
  await writeFile(join(dir, "alpha-bot.mjs"), `
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./called.json', import.meta.url), JSON.stringify({
  preflight: process.argv.includes('--preflight'),
  nodeEnv: process.env.NODE_ENV,
  botEnabled: process.env.ALPHA_BOT_ENABLED
}));`);
  const env = { ...process.env };
  delete env.ALPHA_ORIHOST_GATEWAY_ENABLED;
  if (mode !== undefined) env.ALPHA_ORIHOST_GATEWAY_ENABLED = mode;
  const child = spawn(process.execPath, [join(dir, "index.mjs"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exit;
    }
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, child, exit };
}

test("default standby never imports the gateway and shuts down cleanly", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, undefined);
  await once(f.child.stdout, "data");
  await assert.rejects(readFile(join(f.dir, "called.json")), { code: "ENOENT" });
  f.child.kill("SIGTERM");
  assert.equal((await f.exit)[0], 0);
});

test("invalid enable flag fails closed without loading the bot", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, "fasle");
  assert.equal((await f.exit)[0], 1);
  await assert.rejects(readFile(join(f.dir, "called.json")), { code: "ENOENT" });
});

test("explicit enable runs the existing compiled entry in production mode", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, "true");
  assert.equal((await f.exit)[0], 0);
  assert.deepEqual(JSON.parse(await readFile(join(f.dir, "called.json"), "utf8")), {
    preflight: false, nodeEnv: "production", botEnabled: "true",
  });
});

test("preflight passes through to the read-only entry without enabling normal startup", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, "false", ["--preflight"]);
  assert.equal((await f.exit)[0], 0);
  assert.deepEqual(JSON.parse(await readFile(join(f.dir, "called.json"), "utf8")), {
    preflight: true, nodeEnv: "production", botEnabled: "true",
  });
});
