# AlphaCollective on Orihost Tier 3 — prepared, not deployed

## Correct runtime

The existing bot is TypeScript executed by Node.js, using discord.js. It is not a
Python bot and contains no Python runtime feature. Orihost's official Node.js and
Python guides describe alternative hosting setups, not a requirement for both.
Do not add main.py, requirements.txt, discord.py, a second bot, or a language rewrite.

Sources checked on 24 October 2026:
- https://orihost.com/blog/hosting-nodejs-discord-bot-247/
- https://orihost.com/blog/hosting-first-python-bot
- https://orihost.com/bot-hosting
- https://docs.replit.com/features/data-and-storage/connection-details

The bot-hosting page currently advertises Tier 3 at EUR 2.19/month, 150% CPU,
2.5 GB RAM, 7 GB storage. This is not a verified account quote, contract, region,
or guarantee of runtime/database compatibility. Offers elsewhere may differ.
Confirm the actual plan, renewal, tax, quotas and backups before purchasing.

## Source project commands

- Runtime: Node.js 24 used in Replit; TypeScript/tsx for development.
- Source entry: scripts/src/alpha-bot.ts.
- Development: pnpm --filter @workspace/scripts run alpha-bot.
- Existing complete API/gateway build: pnpm --filter @workspace/api-server run build.
- Existing Replit production supervisor: node scripts/production.mjs.
- Existing compiled gateway: scripts/dist/alpha-bot.mjs.

The monorepo has workspace:/catalog: dependencies. Do not upload its package.json
alone and run npm install: that is not a standalone npm package.

## Standalone Orihost release

In the source project run:

    pnpm --filter @workspace/scripts run prepare:orihost

This compiles the SAME bot entry and generates a NEW uniquely named directory
under generated-artifacts/orihost-... without replacing previous releases.
It does not connect a gateway, export Secrets, copy rows or execute migrations.

Files to upload into the Orihost server's working directory:

- index.js — safe launcher; gateway disabled by default
- alpha-bot.mjs and alpha-bot.mjs.map — compiled complete bot
- package.json — standalone npm manifest with the installed discord.js/pino versions
- .env.example — blank secret reference, not a real credentials file
- README.md, orihost-settings.json (reference only), release-manifest.json

Do not upload node_modules, real .env files, database backups, Git history, .replit,
or the full workspace merely to satisfy an assumed Python requirement. Keep this
release private: it includes compiled source/source maps, not just public assets.

Panel settings, pending confirmation from Orihost:

- Runtime/image: Node.js 24 LTS recommended and locally tested.
- Declared minimum: Node.js 22.12.0; Node 22 itself was not separately tested here.
- Install: npm install --omit=dev --ignore-scripts.
- Startup: node index.js (or npm start).
- Read-only check: node index.js --preflight (or npm run preflight).
- Working directory: folder containing index.js and package.json.
- Python entry: NONE.

The generated manifest has exact direct dependency versions. No fresh npm install
or portable npm lockfile is created during preparation; transitive resolution must
be reviewed and frozen in package-lock.json with an isolated install before live
use. Build-time tools stay in Replit; TypeScript, pnpm and esbuild are not required
by the standalone runtime. PostgreSQL pg, Drizzle and other imported application
code are bundled. Optional pg-native is not required; do not force native PG mode.

The portable release runs the gateway only. The existing Replit health API and
static information page remain unchanged in the source project; they are not
required for Discord commands. If you need them on Orihost too, confirm whether
one plan supports multiple processes and an HTTP allocation before packaging that
separate service. Do not run a second gateway from another startup entry.

## Private configuration

Use Orihost's private environment settings if available:

- DISCORD_BOT_TOKEN — existing bot token
- BOT_OWNER_ID — existing owner user ID
- DISCORD_CLIENT_ID — 1557041241730846830
- DISCORD_GUILD_ID — 1505079950317715589
- DATABASE_URL — approved reachable PostgreSQL connection containing the FULL economy
- NODE_ENV — production
- ALPHA_ORIHOST_GATEWAY_ENABLED — false until an approved exclusive handoff

Never paste credentials in a ticket/chat or embed them in source. index.js does not
automatically read .env. If private panel variables are unavailable, ask support
about a protected env file and Node's --env-file option; do not expose its content
or place it in Git. Keep Server Members intent enabled in Discord.

Standby keeps one idle Node process but never imports the bot or connects to the
database. --preflight delegates to the existing read-only schema/account and
Discord REST checks; it does not log a gateway in or mint rewards. Setting the
enable flag to true requires explicit handoff approval. Signals reach the existing
bot directly; use the panel's restart-on-failure policy rather than extra bot loops.

## PostgreSQL: do not change data to make hosting work

Orihost's Node guide advertises MySQL databases. That does NOT establish PostgreSQL
availability, and MySQL is not a compatible substitute for this economy.

Replit's current development databases are application-scoped; their credentials
cannot simply be reused from another host. Legacy Neon development databases have
different connection details and may permit external access. This project exposes
the legacy-style PG* variables, but that alone does not prove Orihost reachability.
Replit documents external client access for production databases. Do not assume
there is an existing production database or create one to bypass this restriction.

First determine with the providers whether the EXACT current database can be
reached securely from Orihost over TLS without migration. If yes, preserve the
same database and all eleven tables, IDs, history, nine sequences and constraints;
there is no reason to seed or copy records. Verify session-based PostgreSQL advisory
locks work with the selected endpoint (not a transaction-pooling-only endpoint).

If the existing database is not externally accessible, live hosting is BLOCKED
under the current no-database-change authorization. A separately approved,
restored-and-verified full-data transfer or supported externally accessible
database arrangement would be needed. Do not create an empty replacement, add
a Replit-to-Orihost proxy, convert to MySQL/SQLite, run schema pushes, or reset rows.

Follow docs/hosting-handoff-verification.md in the source project for backup,
restoration rehearsal, frozen-copy comparisons and idempotency protections.
Never test the package by minting rewards or settling real auctions.

## Beginner-friendly plan — no action authorized yet

1. Ask support the questions below BEFORE purchasing or uploading secrets.
2. Resolve PostgreSQL access without changing data; obtain explicit approval for
   any future database work. Keep Replit running during preparation.
3. Review the generated files and SHA-256 manifest. After approval, upload them to
   the selected Node.js instance, install/freeze dependencies, and leave the gateway
   enable flag false. Do not auto-start with the flag true.
4. Privately configure credentials only after destination trust/access is confirmed.
   Run read-only preflight from Orihost. It must pass against the intended full
   database; Replit's local success is not proof of Orihost connectivity.
5. After explicit cutover approval ONLY: disable/stop Replit's gateway, not the whole
   project; confirm no in-flight writers; take/verify the required backup. If reusing
   the same database, compare the source and destination connection's read-only
   identity/invariants rather than copying any data.
6. Confirm exclusive ownership, then enable Orihost once. The same-database lock
   rejects another cooperative bot, but separate database copies cannot share that
   protection. Keep the old gateway disabled. Validate old buttons, command inventory,
   balances/holds, Treasury, auctions, raid statuses/pools and transaction history.

Do NOT carry out these handoff steps during preparation. If rollback is needed
later, stop the new gateway first; never restart an old database snapshot as the
live economy after new activity has occurred.

## Questions for Orihost support

- Does Tier 3 offer Node.js 24 LTS (or at least 22.12), ESM .js/.mjs, npm installs
  and a configurable startup command of node index.js?
- Are Python and Node.js alternative images, or is there an actual documented
  requirement for both? If both, why, and does one instance contain both interpreters?
- Can the instance make persistent outbound Discord WebSocket/HTTPS connections
  and external PostgreSQL TCP/TLS connections? Any port/host/IP restrictions?
- Are included databases PostgreSQL or MySQL? What PostgreSQL/session-pooling
  endpoints are supported without converting the existing database?
- Are private environment variables supported? Does the panel automatically run
  npm install/start on upload? Can it remain safely in disabled standby?
- Are long-running non-HTTP bots supported without an HTTP health port? What are
  stop timeout, restart policy, suspension rules, process limits and extra costs?
- If a genuine Python helper is ever needed, can child processes run in the same
  instance, and does the chosen image include both runtimes? One supervisor must
  propagate signals and failures; never run duplicate bot implementations.
- Which region, actual Tier 3 quotas, renewal/tax charges, backup coverage and
  restore options apply? File backups are not automatically PostgreSQL backups.

## Existing workflow observation

The managed bot workflow reports a startup failure, while a read-only ownership
probe found an existing gateway-owner lock still held. This suggests another
owner/session; it does not by itself prove Discord responsiveness. The info-page
workflow also reports its configured port already in use. Neither process was
killed, restarted, or shut down during preparation. Resolve ownership/status
before an approved handoff; do not bypass the lock.

## Verification actually completed

- Workspace typechecks and launcher/build-script syntax checks passed.
- Standalone compilation included all 17 imported bot source modules, including
  auction, raid, owner balance, embed, leaderboard, locking and preflight handlers.
- Eighteen tests passed: four new Orihost launcher tests, seven production
  supervisor tests, and seven instance-lock/database-inspection tests.
- Release SHA-256 checks passed.
- The generated index.js/compiled bundle passed the existing read-only preflight
  with 574 server accounts using the installed workspace dependencies in a temporary
  isolated verification directory. No gateway, rows copied, or test payouts.
- No fresh standalone npm install, remote Orihost execution, external database
  connection test, dual-runtime image test, backup restore, or live cutover occurred.
- Replit workflows/Secrets/data were not changed, stopped or restarted.

Preparation is complete; live compatibility remains conditional on Orihost's
runtime, private configuration, process/network policies and PostgreSQL access.
