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
Production database inspection was not available in the task workspace; do not
treat that as proof it is empty.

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
3. Take a current database backup/checkpoint. Record row counts for all eleven
   Alpha$ tables plus total balances, active auction bid holds, and Treasury.
   Compare the production copy to that frozen snapshot before reopening activity.
4. Enable the first-publish development-data copy described above, inspect the
   schema plan, verify production secrets, and publish only after user confirmation.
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

During replacement deployments, stop the old production instance before the new
one needs the lock. A duplicate fails closed rather than processing interactions.
If a replacement fails because the old instance still holds the lock, let the old
instance stop and retry publishing/restart. Do not remove the guard to force it.

For rollback, stop production first; never start development alongside it.
Once real activity has reached production, do not resume from the old development
database: that would discard newer balances and settlement history. Restore code
against the current production database or plan an approved, reconciled recovery.
