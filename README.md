# AlphaCollective Discord Bot

## Railway setup

1. Create one Railway service from `Siddique0512/AlphaCollective-Discord-Bot` on `main`, using the repository root (`/`).
2. Use the checked-in `railway.json` configuration, or set the same build and start commands:
   - Build: `pnpm build:railway:bot`
   - Start: `node --enable-source-maps scripts/railway-worker.mjs`
3. Keep the service to **one replica** with sleep/scale-to-zero disabled. No public domain, port, website, or HTTP health check is needed.
4. Set these Railway variables:
   - `DISCORD_BOT_TOKEN` — secret; the bot token.
   - `DATABASE_URL` — secret; connection string for the existing AlphaCollective PostgreSQL database.
   - `SESSION_SECRET` — secret; keep the exact existing value so encrypted wallet records remain readable.
   - `OPENSEA_API_KEY` — optional secret; required for OpenSea mint monitoring.
   - `ALPHA_BOT_ENABLED` — non-secret safety switch; defaults to `false`. Keep it false until the production database connection, wallet-key continuity, and single-gateway handoff are verified. Set it to `true` only when the bot is approved to connect.
5. In the Discord Developer Portal, enable the bot's **Server Members** and **Message Content** privileged Gateway intents, and ensure the bot is invited to the target server.
6. The worker configures and validates these non-secret IDs:
   - Application/bot: `DISCORD_CLIENT_ID=1557041241730846830`
   - Owner: `BOT_OWNER_ID=1541106547990470762`
   - Server: `DISCORD_GUILD_ID=1505079950317715589`

The worker sets `NODE_ENV=production` and starts the compiled Discord bot directly only when `ALPHA_BOT_ENABLED=true`. It does not start a website, Vite, HTTP API, or database migration. Startup checks the existing database schema read-only and uses a PostgreSQL advisory lock to prevent a second bot instance using the same database and application ID.

Use the existing database containing AlphaCollective balances, transactions, auctions, raids, marketplace purchases, wallet records, and alert state. Do not point Railway at a new empty database or run migrations as part of deployment. Schema definitions are in `lib/db/src/schema`; the additive SQL references in `docs/sql/` are for review only and are not run automatically.

The Node.js version is constrained by `package.json` (`>=24 <25`), and pnpm is pinned to `10.26.1`. After Railway starts the worker, confirm its logs report `AlphaCollective bot is ready.` The project is not considered online until the Discord Gateway connection succeeds.
