export const railwayBotIds = Object.freeze({
  DISCORD_CLIENT_ID: "1557041241730846830",
  BOT_OWNER_ID: "1541106547990470762",
  DISCORD_GUILD_ID: "1505079950317715589",
});

const requiredSecrets = ["DISCORD_BOT_TOKEN", "DATABASE_URL", "SESSION_SECRET"];

export function configureRailwayBotEnvironment(env = process.env) {
  const missing = requiredSecrets.filter((name) => !env[name]?.trim());
  if (missing.length) {
    throw new Error(`Missing required Railway variables: ${missing.join(", ")}.`);
  }

  const botEnabled = env.ALPHA_BOT_ENABLED?.trim().toLowerCase() ?? "";
  if (botEnabled && botEnabled !== "true" && botEnabled !== "false") {
    throw new Error("ALPHA_BOT_ENABLED must be either true or false.");
  }

  for (const [name, expected] of Object.entries(railwayBotIds)) {
    const configured = env[name]?.trim();
    if (configured && configured !== expected) {
      throw new Error(`${name} does not match the configured AlphaCollective ID.`);
    }
    env[name] = expected;
  }

  env.NODE_ENV = "production";
  env.ALPHA_BOT_ENABLED = botEnabled || "false";
  return env;
}
