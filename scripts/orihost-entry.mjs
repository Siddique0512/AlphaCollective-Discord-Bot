// Copied to index.js in the standalone Orihost release. No Python is needed.
const preflight = process.argv.includes("--preflight");
const enabled = process.env.ALPHA_ORIHOST_GATEWAY_ENABLED;

if (!preflight && enabled !== undefined && enabled !== "true" && enabled !== "false") {
  console.error("ALPHA_ORIHOST_GATEWAY_ENABLED must be true or false. Gateway not started.");
  process.exitCode = 1;
} else if (preflight || enabled === "true") {
  process.env.NODE_ENV = "production";
  process.env.ALPHA_BOT_ENABLED = "true";
  try {
    // The existing entry point handles --preflight before any gateway login.
    await import("./alpha-bot.mjs");
  } catch {
    console.error("Could not load the bot. Check installed dependencies and required configuration; no credentials are logged.");
    process.exitCode = 1;
  }
} else {
  console.info("Orihost standby: gateway disabled. Replit and database records have not been changed.");
  // A panel may restart an exited process; stay idle without importing the bot,
  // connecting to PostgreSQL, registering commands, or running deadline tasks.
  const idle = setInterval(() => {}, 60_000);
  const stop = () => clearInterval(idle);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
