# Railway AlphaCollective deployment

Run the AlphaCollective Discord bot, API, and status website from one Railway
application service at the monorepo root. Do not set the service root to
`/artifacts/api-server`: doing so skips the root workspace build and leaves the
status website absent when the API starts.

## Application service

Connect the `NFTGuro/AlphaCollective` repository and configure:

| Setting | Value |
| --- | --- |
| Root directory | `/` (repository root) |
| Build command | `pnpm build:railway` |
| Start command | `pnpm start:railway` |
| Replicas | `1` |
| Restart policy | `On Failure` |
| Health-check path | `/api/healthz` |

Use Node.js 24 and pnpm 10.26.1, as declared in the root package manifest. The
root build typechecks the workspaces, builds the status site, verifies its
published files and local asset references, builds the API server, and bundles
the bot. The API serves the generated site from
`artifacts/alpha-status/dist/public/`. The start command runs the existing
supervisor, which starts the API and one Discord bot process together.

Railway supplies `PORT`; the API binds to `0.0.0.0` and serves `/api/healthz`.
The supervisor handles SIGTERM/SIGINT and uses a PostgreSQL advisory lock to
prevent another instance using the same database and Discord application from
running the workers concurrently. `/api/healthz` confirms the API is serving;
it does not by itself prove the Discord gateway has connected. Check the
supervisor logs for its gateway-ready message as well.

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

Configure these on the single Railway application service:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL containing the bot's required schema and existing records. |
| `DISCORD_BOT_TOKEN` | Yes, secret | Authenticates the bot with Discord. |
| `DISCORD_CLIENT_ID` | Yes | Identifies the Discord application and advisory-lock namespace. |
| `DISCORD_GUILD_ID` | Yes | AlphaCollective server used for commands and database preflight. |
| `BOT_OWNER_ID` | Yes | Required configured bot-owner identity. |
| `SESSION_SECRET` | Yes, secret | Must remain exactly compatible with existing encrypted wallet records; do not rotate it. |
| `NODE_ENV` | Yes | Set to `production` to enable production database preflight. |
| `PORT` | Railway-provided | Port used by the API server and Railway health check. |
| `OPENSEA_API_KEY` | For Mint Alerts | Enables OpenSea monitoring; without it the rest of the bot can run, but Mint Alerts are unavailable. |

The combined service needs an HTTP health check at `/api/healthz`. A public
domain is optional unless users need to visit the status website directly.

Enable Discord's required Server Members and Message Content intents in the
Discord Developer Portal. The bot registers guild commands after it connects;
starting it is therefore also a live command-registration action.

## Safe activation sequence

1. Configure one Railway service at repository root with the build and start
   commands above; do not use `/artifacts/api-server` as the root directory.
2. Provision or connect PostgreSQL, but do not use a new empty database for the
   existing economy. Verify the schema, balances, transaction history, and
   encrypted-wallet compatibility before switching `DATABASE_URL`.
3. Copy the existing `SESSION_SECRET` securely and unchanged. Never commit
   secrets or database connection strings.
4. Confirm the existing production bot is stopped or uses the same database
   advisory lock. Keep one Railway replica.
5. Start the Railway bot service in an approved window. Confirm logs show the
   Discord gateway ready, workers start once, and the bot responds in Discord.

## Optional standalone Alpha Status service

The status site is already built and served by the combined root service above.
Only if you intentionally keep a separate web service, configure that Railway
service at the repository root (not the `artifacts/alpha-status` directory):

| Setting | Value |
| --- | --- |
| Root directory | `/` |
| Build command | `pnpm --filter @workspace/alpha-status run build` |
| Start command | `pnpm --filter @workspace/alpha-status run start` |
| Health-check path | `/healthz` |

The standalone start command serves only the built static site; do not use the
`dev` script in Railway. Railway supplies `PORT`. `BASE_PATH` is optional and
defaults to `/`, which is the expected path for a Railway domain. Set it only
when a deliberate path-prefix route is configured.

This guide does not migrate data, apply schema changes, configure Railway
services, or start the production bot.
