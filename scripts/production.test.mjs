import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const supervisor = new URL("./production.mjs", import.meta.url).href;

async function runFixture(t, bot, api, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "alpha-supervisor-"));
  const botFile = join(dir, "bot.mjs");
  const apiFile = join(dir, "api.mjs");
  const marker = join(dir, "api-started");
  await writeFile(botFile, bot);
  await writeFile(apiFile, api.replaceAll("MARKER", JSON.stringify(marker)));
  const runner = join(dir, "runner.mjs");
  await writeFile(runner, `import { startProduction } from ${JSON.stringify(supervisor)};
startProduction(${JSON.stringify({ botFile, apiFile, startupMs: 5000, shutdownMs: 200, ...options })});`);
  const child = spawn(process.execPath, [runner], { stdio: "ignore" });
  t.after(async () => { child.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); });
  return { child, marker, exit: once(child, "exit") };
}

test("does not open API before bot ready and fails if bot exits", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t, "process.exit(1)", "await import('node:fs/promises').then(fs => fs.writeFile(MARKER, 'started'))");
  const [code] = await f.exit;
  assert.equal(code, 1);
  await assert.rejects(readFile(f.marker), { code: "ENOENT" });
});

test("starts API after readiness and stops bot on API failure", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    "process.send({type:'alpha-bot-ready'}); setInterval(()=>{},1000);",
    "await import('node:fs/promises').then(fs => fs.writeFile(MARKER, 'started')); process.exit(2);");
  const [code] = await f.exit;
  assert.equal(code, 1);
  assert.equal(await readFile(f.marker, "utf8"), "started");
});

test("times out a bot that never becomes ready", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t, "setInterval(()=>{},1000)", "", { startupMs: 150 });
  const [code] = await f.exit;
  assert.equal(code, 1);
});
