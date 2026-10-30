import { spawn } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";

const sessionSecretFingerprintContext =
  "AlphaCollective SESSION_SECRET continuity check v1";
const sessionSecretFingerprintEnv =
  "ALPHA_SESSION_SECRET_EXPECTED_FINGERPRINT";

export function compareSessionSecretFingerprint(secret, expectedFingerprint) {
  if (
    typeof secret !== "string" ||
    !secret ||
    typeof expectedFingerprint !== "string" ||
    !/^[\da-f]{64}$/i.test(expectedFingerprint)
  ) {
    return "MISMATCH";
  }
  const actual = createHmac("sha256", secret)
    .update(sessionSecretFingerprintContext)
    .digest();
  const expected = Buffer.from(expectedFingerprint, "hex");
  return timingSafeEqual(actual, expected) ? "MATCH" : "MISMATCH";
}

export function runSessionSecretFingerprintCheck({
  env = process.env,
  log = console.info,
} = {}) {
  const expected = env[sessionSecretFingerprintEnv];
  if (expected === undefined) return null;
  const result = compareSessionSecretFingerprint(env.SESSION_SECRET, expected);
  delete env[sessionSecretFingerprintEnv];
  log(`SESSION_SECRET fingerprint comparison: ${result}`);
  return result;
}

// One supervised gateway and one health API, not two independent bot workflows.
// If either exits, fail the service so hosting can restart the complete pair.
export function productionGatewayEnabled(value) {
  if (value === undefined || value === "true") return true;
  if (value === "false") return false;
  throw new Error("ALPHA_PRODUCTION_GATEWAY_ENABLED must be true or false.");
}

export function startProduction({
  botFile = fileURLToPath(new URL("./dist/alpha-bot.mjs", import.meta.url)),
  apiFile = fileURLToPath(new URL("../artifacts/api-server/dist/index.mjs", import.meta.url)),
  startupMs = 120_000,
  shutdownMs = 15_000,
  gatewayEnabled = productionGatewayEnabled(process.env.ALPHA_PRODUCTION_GATEWAY_ENABLED),
} = {}) {
  const sessionSecretDiagnostic = runSessionSecretFingerprintCheck();
  const children = new Set();
  let stopping = false;
  let exitCode = 0;
  let killTimer;
  const finish = () => {
    if (children.size) return;
    clearTimeout(killTimer);
    clearTimeout(startupTimer);
    process.exitCode = exitCode;
  };
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    clearTimeout(startupTimer);
    for (const child of children) child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      for (const child of children) child.kill("SIGKILL");
    }, shutdownMs);
    finish();
  };
  const launch = (file, ipc = false, extraEnv = {}) => {
    const child = spawn(process.execPath, ["--enable-source-maps", file], {
      stdio: ipc ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
      env: { ...process.env, NODE_ENV: "production", ALPHA_BOT_ENABLED: "true",
        ALPHA_WAIT_FOR_GATEWAY_LOCK: ipc ? "true" : "false", ...extraEnv },
    });
    children.add(child);
    child.once("error", () => stop(1));
    child.once("close", () => {
      children.delete(child);
      if (!stopping) stop(1);
      finish();
    });
    return child;
  };
  const startupTimer = setTimeout(() => stop(1), startupMs);
  // Reserved VM publishes keep the old VM alive until this API is ready.
  // Serve the infrastructure probe before waiting for exclusive gateway
  // ownership; otherwise old ownership and new readiness deadlock each other.
  // API health is process health, NOT proof of a Discord gateway connection.
  launch(apiFile);
  if (gatewayEnabled) {
    console.info("Production health API starting; Discord connection is pending exclusive gateway ownership.");
    const bot = launch(
      botFile,
      true,
      sessionSecretDiagnostic ? { ALPHA_SKIP_COMMAND_SYNC: "true" } : {},
    );
    bot.on("message", (message) => {
      if (stopping || message?.type !== "alpha-bot-ready") return;
      clearTimeout(startupTimer);
      console.info("Production Discord gateway reported ready.");
    });
  } else {
    console.info("Production gateway is disabled for data-handoff verification. API health does not mean the bot is online.");
    clearTimeout(startupTimer);
  }
  process.once("SIGTERM", () => stop(0));
  process.once("SIGINT", () => stop(0));
}

export async function checkProduction({
  botFile = fileURLToPath(new URL("./dist/alpha-bot.mjs", import.meta.url)),
} = {}) {
  const child = spawn(process.execPath, ["--enable-source-maps", botFile, "--preflight"], {
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production" },
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  return new Promise((resolve) => {
    child.once("error", () => resolve(1));
    child.once("close", (code) => resolve(code ?? 1));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) process.exitCode = await checkProduction();
  else startProduction();
}
