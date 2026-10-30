import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import {
  checkProduction,
  compareSessionSecretFingerprint,
  productionGatewayEnabled,
  runSessionSecretFingerprintCheck,
} from "./production.mjs";

const supervisor = new URL("./production.mjs", import.meta.url).href;

async function runFixture(t, bot, api, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "alpha-supervisor-"));
  const botFile = join(dir, "bot.mjs");
  const apiFile = join(dir, "api.mjs");
  const marker = join(dir, "api-started");
  const botMarker = join(dir, "bot-started");
  await writeFile(botFile, bot.replaceAll("BOT_MARKER", JSON.stringify(botMarker)));
  await writeFile(apiFile, api.replaceAll("MARKER", JSON.stringify(marker)));
  const runner = join(dir, "runner.mjs");
  await writeFile(runner, `import { startProduction } from ${JSON.stringify(supervisor)};
startProduction(${JSON.stringify({ botFile, apiFile, startupMs: 5000, shutdownMs: 200, gatewayEnabled: true, ...options })});`);
  const child = spawn(process.execPath, [runner], { stdio: "ignore" });
  t.after(async () => { child.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); });
  return { child, marker, botMarker, exit: once(child, "exit") };
}

test("opens health API before bot ready and still fails if the bot exits", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    "setTimeout(()=>process.exit(1),300);",
    "import {writeFileSync} from 'node:fs'; writeFileSync(MARKER,'started'); setInterval(()=>{},1000);");
  const [code] = await f.exit;
  assert.equal(code, 1);
  assert.equal(await readFile(f.marker, "utf8"), "started");
});

test("candidate serves HTTP health while waiting for handoff, then gateway reports ready", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    `import {existsSync,writeFileSync} from 'node:fs';
writeFileSync(BOT_MARKER,'waiting');
const poll = setInterval(()=>{
  if (!existsSync(BOT_MARKER+'.release')) return;
  clearInterval(poll);
  process.send({type:'alpha-bot-ready'});
  writeFileSync(BOT_MARKER,'ready');
},10);
setInterval(()=>{},1000);`,
    `import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
const server=createServer((req,res)=>{
  res.writeHead(req.url==='/api/healthz'?200:404);
  res.end('ok');
});
server.listen(0,'127.0.0.1',()=>{
  writeFileSync(MARKER,String(server.address().port));
});`);
  const waitForFile = async (path, value) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const result = await readFile(path, "utf8");
        if (!value || result === value) return result;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error("Fixture did not reach expected handoff state");
  };
  const port = await waitForFile(f.marker);
  await waitForFile(f.botMarker, "waiting");
  const health = await fetch(`http://127.0.0.1:${port}/api/healthz`);
  assert.equal(health.status, 200);
  assert.equal(await readFile(f.botMarker, "utf8"), "waiting");
  await writeFile(f.botMarker + ".release", "previous instance stopped");
  await waitForFile(f.botMarker, "ready");
  f.child.kill("SIGTERM");
  const [code] = await f.exit;
  assert.equal(code, 0);
});

test("stops the bot on API failure", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    "process.send({type:'alpha-bot-ready'}); setInterval(()=>{},1000);",
    "await import('node:fs/promises').then(fs => fs.writeFile(MARKER, 'started')); process.exit(2);");
  const [code] = await f.exit;
  assert.equal(code, 1);
  assert.equal(await readFile(f.marker, "utf8"), "started");
});

test("times out a bot that never becomes ready", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t, "setInterval(()=>{},1000)", "setInterval(()=>{},1000)", { startupMs: 150 });
  const [code] = await f.exit;
  assert.equal(code, 1);
});

test("production preflight runs only the check entry point and returns its status", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "alpha-preflight-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const botFile = join(dir, "check.mjs");
  await writeFile(botFile, "if (!process.argv.includes('--preflight') || process.env.NODE_ENV !== 'production') process.exit(2);");
  assert.equal(await checkProduction({ botFile }), 0);
  await writeFile(botFile, "process.exit(9);");
  assert.equal(await checkProduction({ botFile }), 9);
});

test("supervisor forces termination when a stalled child ignores SIGTERM", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000);",
    "setInterval(()=>{},1000)",
    { startupMs: 150, shutdownMs: 100 });
  const [code] = await f.exit;
  assert.equal(code, 1);
});

test("handoff standby starts only the API, never the gateway or its timers", { timeout: 10_000 }, async (t) => {
  const f = await runFixture(t,
    "import {writeFileSync} from 'node:fs'; writeFileSync(BOT_MARKER,'unexpected gateway'); process.exit(9);",
    "import {writeFileSync} from 'node:fs'; writeFileSync(MARKER,'standby api'); process.exit(0);",
    { gatewayEnabled: false });
  const [code] = await f.exit;
  assert.equal(code, 1); // Even in standby an unexpectedly stopped API is a failure.
  assert.equal(await readFile(f.marker, "utf8"), "standby api");
  await assert.rejects(readFile(f.botMarker), { code: "ENOENT" });
});

test("gateway mode preserves normal startup and rejects mistyped configuration", () => {
  assert.equal(productionGatewayEnabled(undefined), true);
  assert.equal(productionGatewayEnabled("true"), true);
  assert.equal(productionGatewayEnabled("false"), false);
  assert.throws(() => productionGatewayEnabled("fasle"), /must be true or false/);
  assert.throws(() => productionGatewayEnabled(""), /must be true or false/);
});

test("SESSION_SECRET comparison emits only status and consumes the temporary fingerprint", async () => {
  const { createHmac } = await import("node:crypto");
  const secret = "isolated-test-session-secret-value";
  const expected = createHmac(
    "sha256",
    secret,
  ).update("AlphaCollective SESSION_SECRET continuity check v1").digest("hex");
  assert.equal(compareSessionSecretFingerprint(secret, expected), "MATCH");
  assert.equal(compareSessionSecretFingerprint(secret, "0".repeat(64)), "MISMATCH");
  assert.equal(compareSessionSecretFingerprint(undefined, expected), "MISMATCH");

  const env = {
    SESSION_SECRET: secret,
    ALPHA_SESSION_SECRET_EXPECTED_FINGERPRINT: expected,
  };
  const messages = [];
  assert.equal(runSessionSecretFingerprintCheck({ env, log: (message) => messages.push(message) }), "MATCH");
  assert.deepEqual(messages, ["SESSION_SECRET fingerprint comparison: MATCH"]);
  assert.equal("ALPHA_SESSION_SECRET_EXPECTED_FINGERPRINT" in env, false);
});

test("one-time fingerprint startup skips Discord command sync without forwarding its fingerprint", { timeout: 10_000 }, async (t) => {
  const { createHmac } = await import("node:crypto");
  const dir = await mkdtemp(join(tmpdir(), "alpha-fingerprint-supervisor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const botFile = join(dir, "bot.mjs");
  const apiFile = join(dir, "api.mjs");
  const marker = join(dir, "bot-env.json");
  const runner = join(dir, "runner.mjs");
  const testSecret = "isolated-production-supervisor-test-secret";
  const expected = createHmac(
    "sha256",
    testSecret,
  ).update("AlphaCollective SESSION_SECRET continuity check v1").digest("hex");
  await writeFile(botFile, `
    import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
      skipCommandSync: process.env.ALPHA_SKIP_COMMAND_SYNC,
      fingerprintForwarded: process.env.ALPHA_SESSION_SECRET_EXPECTED_FINGERPRINT !== undefined
    }));
    process.send({ type: "alpha-bot-ready" });
    setInterval(() => {}, 1000);
  `);
  await writeFile(apiFile, "setInterval(() => {}, 1000);");
  await writeFile(runner, `
    import { startProduction } from ${JSON.stringify(supervisor)};
    process.env.SESSION_SECRET = ${JSON.stringify(testSecret)};
    process.env.ALPHA_SESSION_SECRET_EXPECTED_FINGERPRINT = ${JSON.stringify(expected)};
    startProduction(${JSON.stringify({
      botFile,
      apiFile,
      startupMs: 5000,
      shutdownMs: 200,
      gatewayEnabled: true,
    })});
  `);
  const child = spawn(process.execPath, [runner], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  let markerContent;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      markerContent = await readFile(marker, "utf8");
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.ok(markerContent, "diagnostic bot process should start");
  assert.deepEqual(JSON.parse(markerContent), {
    skipCommandSync: "true",
    fingerprintForwarded: false,
  });
  child.kill("SIGTERM");
  await once(child, "exit");
});
