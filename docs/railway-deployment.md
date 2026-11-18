# Railway Discord bot deployment

Deploy the Discord bot as one Railway application service. Do not create
separate Railway application services for workspace packages such as
`api-server`, `alpha-status`, `api-spec`, `api-client-react`, or
`mockup-sandbox`. The service is for the bot process only; it does not run the
website or HTTP API.

## Application service

Connect the `NFTGuro/AlphaCollective` repository and configure:

| Setting | Value |
| --- | --- |
| Root directory | `/` |
| Build command | `pnpm build:railway:bot` |
| Start command | `pnpm start:railway:bot` |
| Replicas | `1` |
| Restart policy | `On Failure` |
| Public domain / HTTP health check | Not required for a Discord worker |

Use Node.js 24 and pnpm 10.26.1, as declared in the root package manifest. The
bot-only build typechecks the bot workspace and produces
`scripts/dist/alpha-bot.mjs`; it does not build or start the API or website.
The bot handles SIGTERM/SIGINT and uses a PostgreSQL advisory lock to prevent a
second instance using the same database and Discord application from running
the workers concurrently.

Do not start this service while another live host is connected to the same
Discord application. The advisory lock only coordinates instances that use the
same PostgreSQL database. Keep one Railway replica.

## PostgreSQL

The bot requires PostgreSQL through `DATABASE_URL`. Add one Railway PostgreSQL
resource only if the existing database is not reachable from Railway. A newly
created Railway database is empty; do not point the bot at it until the existing
AlphaCollective schema and records have been migrated and verified. The bot
startup preflight checks expected economy tables and server balances; it does
not migrate or seed production data.

When using Railway PostgreSQL, set the app's `DATABASE_URL` from that
PostgreSQL resource's generated connection variable using Railway's variable
reference. Use the private/internal connection string when both services are
in the same Railway project and region. Keep database credentials in Railway
Variables, never in Git.

The application uses node-postgres with a 10-connection maximum, 10-second
connection timeout, 30-second idle timeout, and TCP keepalive. TLS settings
come from `DATABASE_URL`; certificate verification is not disabled. Prefer
`sslmode=verify-full` when supported by the database provider.

## Required variables

Configure these on the Railway bot service:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL containing the bot's required schema and existing records. |
| `DISCORD_BOT_TOKEN` | Yes, secret | Authenticates the bot with Discord. |
| `DISCORD_CLIENT_ID` | Yes | Identifies the Discord application and advisory-lock namespace. |
| `DISCORD_GUILD_ID` | Yes | AlphaCollective server used for commands and database preflight. |
| `BOT_OWNER_ID` | Yes | Required configured bot-owner identity. |
| `SESSION_SECRET` | Yes, secret | Must remain exactly compatible with existing encrypted wallet records; do not rotate it. |
| `NODE_ENV` | Yes | Set to `production` to enable production database preflight. |
| `ALPHA_BOT_ENABLED` | Yes | Set to `true` for the direct bot start command. |
| `OPENSEA_API_KEY` | For Mint Alerts | Enables OpenSea monitoring; without it the rest of the bot can run, but Mint Alerts are unavailable. |

Railway does not need to provide `PORT` because the bot-only service does not
listen for HTTP traffic. Do not configure a public domain or HTTP health check
for this worker.

Enable Discord's required Server Members and Message Content intents in the
Discord Developer Portal. The bot registers guild commands after it connects;
starting it is therefore also a live command-registration action.

## Safe activation sequence

1. Configure the single bot service at repository root with the commands above.
2. Provision or connect PostgreSQL, but do not use a new empty database for the
   existing economy. Verify the schema, balances, transaction history, and
   encrypted-wallet compatibility before switching `DATABASE_URL`.
3. Copy the existing `SESSION_SECRET` securely and unchanged. Never commit
   secrets or database connection strings.
4. Confirm the existing production bot is stopped or uses the same database
   advisory lock. Keep one Railway replica.
5. Start the Railway bot service in an approved window. Confirm logs show the
   Discord gateway ready, workers start once, and the bot responds in Discord.

This guide does not migrate data, apply schema changes, configure Railway
services, or start the production bot.
