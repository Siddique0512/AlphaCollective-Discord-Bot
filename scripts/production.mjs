import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  const children = new Set();
  let stopping = false;
  let apiStarted = false;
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
  const launch = (file, ipc = false) => {
    const child = spawn(process.execPath, ["--enable-source-maps", file], {
      stdio: ipc ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
      env: { ...process.env, NODE_ENV: "production", ALPHA_BOT_ENABLED: "true" },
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
  if (gatewayEnabled) {
    const bot = launch(botFile, true);
    bot.on("message", (message) => {
      if (stopping || apiStarted || message?.type !== "alpha-bot-ready") return;
      apiStarted = true;
      clearTimeout(startupTimer);
      launch(apiFile);
    });
  } else {
    console.info("Production gateway is disabled for data-handoff verification. API health does not mean the bot is online.");
    apiStarted = true;
    clearTimeout(startupTimer);
    launch(apiFile);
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
