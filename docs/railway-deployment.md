# Railway deployment guide

This repository is a shared pnpm workspace. Configure one Railway service with
the repository root as its source; do not choose `scripts/` or
`artifacts/api-server/` as the service root.

## One-service topology

Use one service connected to this repository and set its root directory to `/`.
That service builds the status frontend, API, and bot bundle, then runs the API
and (when explicitly enabled) one Discord bot child under the root supervisor.
Do not create separate runtime services for `alpha-status`, `api-server`,
`api-spec`, `api-client-react`, or `mockup-sandbox`; they are workspace packages
or Replit preview components, not separate production processes.

If Railway already contains package-specific services, leave them untouched
while checking their deployment status and start commands. Do not enable the
gateway on the root service until it is confirmed that no other live service or
host is logged into the same Discord application. Keep
`ALPHA_PRODUCTION_GATEWAY_ENABLED=false` during initial setup. This preserves
existing Railway resources while preventing this new root service from opening
a second gateway during configuration.

## Service settings

Set these in the Railway service's Settings:

| Setting | Value |
| --- | --- |
| Root directory | `/` |
| Build command | `pnpm build` |
| Start command | `pnpm start` |
| Healthcheck path | `/api/healthz` |
| Healthcheck timeout | `300` seconds |
| Replicas | `1` |
| Restart policy | `On Failure` |

The root build typechecks the production workspaces, builds the AlphaCollective
status website, then builds the API and production bot bundles. The Replit-only
mockup sandbox is excluded from Railway build and runtime. The root `start` script
runs `node --enable-source-maps scripts/production.mjs`; that supervisor starts
the API/site and exactly one bot child. The bot child uses the existing
PostgreSQL advisory lock before logging into Discord.

Railway supplies `PORT`. The API listens on `0.0.0.0`, serves the status website
at `/`, and serves the health endpoint at `/api/healthz`. The health endpoint
confirms the HTTP service is responding; it intentionally does not claim that
Discord is connected. Railway checks it during deployment, not continuously.
The supervisor separately fails the service if the API exits, the bot exits, or
the bot does not become ready before its startup timeout.

Allow at least 20 seconds for Railway deployment draining with the service
variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=20`; the supervisor sends
`SIGTERM` and allows up to 15 seconds for graceful child shutdown. Do not scale
above one replica. The advisory lock prevents two gateway sessions only when
both sessions use the same database and Discord application.

Railway's `railway.json` / `railway.toml` Config-as-Code feature is deprecated
and current Railway documentation says it will stop being read on December 1,
2026. This guide therefore uses the service dashboard rather than adding a
short-lived manifest. Railway's newer Infrastructure-as-Code requires a
Railway project/environment and an explicit plan/apply, which is not part of
this source-only preparation.

## Runtime variables

Configure these in the Railway service's Variables tab. Never commit a
`.env` file or copy secrets into this repository.

| Variable | Required? | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Connection string for the existing AlphaCollective PostgreSQL database, reachable from Railway. Do not point this at a new empty database. |
| `DISCORD_BOT_TOKEN` | Yes, secret | Bot login and guild command registration. |
| `DISCORD_CLIENT_ID` | Yes | Discord application ID associated with the token. |
| `DISCORD_GUILD_ID` | Yes | AlphaCollective server ID used by the bot and read-only startup preflight. |
| `BOT_OWNER_ID` | Yes | Configured owner identity; production startup and preflight fail if it is missing or invalid. |
| `SESSION_SECRET` | Yes, secret | Derives keys for the existing encrypted auction and collection-wallet records. It must be at least 32 characters and remain exactly compatible with the key used to encrypt existing data. Do not rotate it. |
| `OPENSEA_API_KEY` | Required for OpenSea mint alerts | Enables the existing OpenSea monitoring worker. Without it, the bot can run but mint alerts stay disabled. |
| `PORT` | Railway-provided | HTTP port; do not hardcode it. |

Set `ALPHA_PRODUCTION_GATEWAY_ENABLED=true` to run the production bot only after
the existing gateway owner has been identified and a handoff is approved.
Setting it to `false` starts the API/site in standby without a Discord gateway. The
supervisor sets `ALPHA_BOT_ENABLED=true` and `NODE_ENV=production` for its bot
child; do not use `ALPHA_BOT_ENABLED=false` to configure Railway.

Optional behavior/logging variables include `ALPHA_MINT_ALERTS_ENABLED`,
`ALPHA_MINT_MIN_QUALITY_SCORE`, `ALPHA_MINT_ACTIVITY_WINDOW`,
`ALPHA_MINT_MIN_SALES`, `ALPHA_MINT_MIN_VOLUME_JSON`,
`ALPHA_MINT_BLOCKED_COLLECTIONS`, `ALPHA_WAIT_FOR_GATEWAY_LOCK`, and
`LOG_LEVEL`. Defaults are provided by the application; configure these only
when intentionally changing mint-alert policy, gateway handoff behavior, or
log verbosity.

Enable the required Server Members and Message Content intents in the Discord
application settings. Do not start the Railway service while another bot
instance uses a different database: the PostgreSQL advisory lock cannot
coordinate across databases.

## Database and SSL safety

The bot's startup preflight performs read-only checks of the existing economy
tables, the auction announcement table, and server balance presence. It does
not run migrations. A missing table or empty server balance set stops startup;
review any required additive migration separately and obtain approval before
applying it.

The runtime uses node-postgres with a 10-connection maximum, a 10-second
connection timeout, a 30-second idle timeout, and TCP keepalive. TLS settings
are taken from `DATABASE_URL`; the application does not disable certificate
verification or override provider settings. With the current node-postgres
connection-string parser, legacy `sslmode=prefer`, `require`, and `verify-ca`
produce a security warning and currently behave as `verify-full`. Use
`sslmode=verify-full` when the database certificate supports hostname
verification. Do not add `uselibpqcompat=true` without reviewing its weaker
semantics for the selected mode.

Before activating the gateway, confirm that `DATABASE_URL` reaches the
preserved database and that its `SESSION_SECRET` matches the existing
encryption key. This code audit does not connect to Railway or inspect a live
production database.

## Manual activation sequence

1. Connect the existing GitHub repository and select `main`.
2. Set the service root and commands from the table above.
3. Add the runtime variables, referencing the preserved database and existing
   secrets through Railway's secure Variables UI.
4. Keep the service at one replica and gateway standby while reviewing the
   environment. Do not create/copy a database or run migrations as part of
   this setup.
5. In an approved maintenance window, ensure the existing gateway is stopped
   or shares the same database advisory lock, then set
   `ALPHA_PRODUCTION_GATEWAY_ENABLED=true` and start the service.
6. Check `/api/healthz` for HTTP readiness, then inspect Railway logs for
   `Production Discord gateway reported ready.` and confirm the bot responds in
   Discord. Health HTTP success by itself does not prove the gateway is online.

The bot registers its guild slash commands after connecting to Discord.
Starting it is therefore also a live command-registration action and should
only happen during the separately approved activation window.
