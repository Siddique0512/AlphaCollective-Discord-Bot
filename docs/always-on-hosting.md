# AlphaCollective always-on hosting

## Prepared, not published

Use **Reserved VM** (`vm`), not Autoscale, Static-only, or Scheduled hosting.
The bot uses Discord's persistent outbound gateway connection. A development
workflow is not always-on hosting. Reserved VM has an ongoing compute charge;
review the current price and machine size in Publishing before confirming.

The project now includes a minimal static companion page because API + Canvas
alone were not publishable. That page is information only, not live monitoring.
The API artifact's production build also builds the existing bot, and its
production run command supervises exactly one gateway process and the health API.
The API only starts after the bot reports initialization complete. Failure of
either process stops the pair. No startup or build command migrates or resets data.
Exception: the optional, explicitly configured production standby mode starts only
the API for first-copy verification; it never starts the gateway or bot timers.
See [the detailed handoff procedure](hosting-handoff-verification.md). Do not
enable hosting, change environment settings, or copy data without approval.

## Data and secrets

The bot uses Replit-managed PostgreSQL via runtime-managed `DATABASE_URL`.
Development and production are separate databases, not automatically shared
balances. No database/schema/data changes are needed for this hosting preparation.
Do not replace `DATABASE_URL` manually or copy credentials into source files.

Before first publish, stop the development gateway so no balances, auction bids,
raid approvals, or treasury transactions can change during the copy. In Publishing,
enable **Set up your production database with your current development data**.
Copy the entire database, not only balances: auctions, bids/events, raids,
submissions/rewards/events, treasury, and transaction history must stay together.
Schema-only publishing would leave the live economy empty.

This first-publish copy can overwrite production data. Only use it when the target
is new and empty. On later publishes, preserve production data and let Publishing
apply schema changes; never re-copy the development economy over the live one.
If production unexpectedly contains data, stop and reconcile before continuing.
Main-workspace inspection on 24 October 2026 confirmed that no deployment is
published and no production database has been provisioned. This is not an empty
production database ready to use: it still needs the approved first-publish copy.

Existing shared settings provide `DISCORD_CLIENT_ID` and `DISCORD_GUILD_ID`.
`DISCORD_BOT_TOKEN` and `BOT_OWNER_ID` were confirmed present in the production
secret scope without reading their values. Check they remain present in Publishing.
Keep Discord's Server Members privileged intent enabled.

## Cutover checklist — only after explicit approval

1. Review Reserved VM pricing, size, and publishing region. Geography is fixed
   after first publish. Confirm the target is Reserved VM and not Autoscale.
2. Stop **AlphaCollective Bot** and set the **development-only**
   `ALPHA_BOT_ENABLED=false` setting in Environment Variables. Leave it disabled
   while production uses this Discord application. Restarting the workflow then
   logs that it is disabled and exits without connecting to Discord.
3. Take a full database backup and rehearse its restore on an approved disposable
   target. A code checkpoint alone is not a portable database backup.
   Record row counts for all eleven
   Alpha$ tables plus total balances, active auction bid holds, and Treasury.
   Compare the production copy to that frozen snapshot before reopening activity.
4. Only after approval, use production-only `ALPHA_PRODUCTION_GATEWAY_ENABLED=false`
   for the first publish. Enable the first-publish full development-data copy,
   inspect the schema plan, and verify secrets. Keep development stopped and the
   production gateway disabled until a complete frozen-data comparison passes.
   Then, with explicit approval, set the production gateway flag to `true` and
   restart/republish without copying development data again.
5. Confirm publishing succeeds, `/api/healthz` responds, logs show
   `AlphaCollective bot is ready.`, and there is one gateway startup. Check Discord
   commands and compare balances, auctions, raids, and Treasury with the snapshot.
   `/api/healthz` confirms the API is serving, not continuous Discord connectivity;
   use Discord responses and gateway logs to confirm the bot remains connected.
6. Keep the development gateway off. For future live development, use a separate
   Discord application/token and a test guild, never this production bot token.

## Duplicate prevention and recovery

A dedicated PostgreSQL advisory lock prevents two copies using the same database
and Discord application from logging in. Lock loss kills the bot immediately.
The lock releases when its connection closes, including after a crash.
It cannot coordinate separate development/production databases or another host
using a different database: the cutover step to disable development is mandatory.
Do not launch the gateway in API dev startup, multiple services, or replica loops.

During a Reserved VM replacement, the platform keeps the old VM running until
the candidate passes its HTTP health probe. The supervisor therefore starts the
health API immediately. Its candidate gateway waits for the old gateway's database
lock without connecting to Discord or processing economy maintenance. After
promotion stops the old VM and releases its lock, the new gateway acquires it and
starts normally. Other entry points still reject duplicate ownership by default.
Do not remove the lock or start the development gateway to force recovery.

An HTTP 200 proves process readiness, not a Discord connection. Confirm the
`AlphaCollective bot is ready.` / `Production Discord gateway reported ready.`
log before calling the bot online. The supervisor still fails both children if
either exits or the gateway does not become ready within its startup timeout.

For rollback, stop production first; never start development alongside it.
Once real activity has reached production, do not resume from the old development
database: that would discard newer balances and settlement history. Restore code
against the current production database or plan an approved, reconciled recovery.

## Non-mutating production checks

Build the API and bundled gateway with:

```sh
pnpm --filter @workspace/api-server run build
```

The companion artifact's build requires its configured environment:

```sh
PORT=24151 BASE_PATH=/ pnpm --filter @workspace/alpha-status run build
```

Then run:

```sh
pnpm --filter @workspace/scripts run check:production
```

This runs the compiled gateway's preflight entry point under `NODE_ENV=production`.
It checks all eleven economy tables in a read-only transaction, requires accounts
for the configured server, validates the bot token's application and guild access
through read-only Discord REST requests, and exits. It does not acquire the live
gateway lock, connect a second Discord gateway, seed data, settle auctions, or pay
raid rewards. Do not use `start:production` as a test beside the development bot.

The real production startup also rejects a missing/empty economy before login.
This is an empty-database safeguard, not proof that a partial copy matches the
source: the frozen full-copy comparison in the cutover checklist is still required.
The supervisor times out unready startup, terminates both children if either fails,
and escalates stalled shutdown to SIGKILL after 15 seconds. The gateway also stops
if its supervisor IPC connection disappears.

The post-merge setup script now only installs frozen dependencies. It does not run
`drizzle-kit push`. The timeout is 120 seconds to allow dependency installation.
Future schema changes need explicit development review; production schema changes
must continue through the supported publishing flow.

## Preparation verification — 24 October 2026

- Full workspace typecheck passed.
- API/gateway production bundles built successfully.
- Static companion production build passed with its artifact environment. Vite
  emitted a non-fatal sourcemap warning for the tooltip dependency.
- Seven lock/database-inspection tests and five supervisor tests passed (12 total).
  These include a real PostgreSQL lock exclusion/reacquisition test using a unique
  test key, empty/missing-data rejection, child failure, startup timeout, shutdown
  escalation, and read-only check-mode behavior.
- Production-mode preflight passed against the **current development database**,
  not a future production database. It observed 574 server accounts. This database
  is still live and changing; these observations are not a frozen cutover snapshot.
- Production-scoped secret existence checks confirmed the bot token and owner ID.
  Client and guild IDs are shared settings. `DATABASE_URL` is runtime-managed;
  actual production connectivity cannot be checked until that database exists.
- The failed post-merge setup was corrected and rerun successfully.
- Financial integration tests were not rerun for this preparation: no test rewards
  or gateway logins were needed for these checks.

## Cost and approval gate

Official documentation currently lists a starting Reserved VM configuration of
0.5 vCPU / 2 GiB at **$15/month**. This is a reference starting price, not an account
quote. Review the actual Publishing estimate, included credits, database usage,
transfer charges, selected region, and machine size before approving anything:
https://docs.replit.com/billing/about-usage-based-billing

No VM, production database, or paid hosting was activated by preparation.
Keep all of these unchecked until the user explicitly authorizes cutover:

- [ ] User approves the hosting cost, region, and first publish.
- [ ] Development gateway is stopped and development-only `ALPHA_BOT_ENABLED=false`.
- [ ] A frozen full-economy backup/snapshot is taken.
- [ ] First-publish full development-data copy is selected and reviewed.
- [ ] Production secrets and copied data are checked before community use.
- [ ] One production gateway, health endpoint, and Discord command response are
      verified; development remains disabled.

Remaining limits: no real production launch, production database connection,
production restart/crash test, or billed capacity/load test has been performed.
The static companion is informational; `/api/healthz` is API/startup health, not
continuous Discord or database monitoring. Durable retry of post-commit raid DMs
and public announcement updates remains a separate improvement.
