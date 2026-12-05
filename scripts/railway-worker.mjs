import { configureRailwayBotEnvironment } from "./railway-config.mjs";

configureRailwayBotEnvironment();
await import("./dist/alpha-bot.mjs");
