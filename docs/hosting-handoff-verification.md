# AlphaCollective: publishing access and protected handoff

## Current status

Inspected on 24 October 2026. Publishing metadata reports no active deployment;
the production database inspector reports no production database. The configured
project target is `vm` (Reserved VM). The API artifact runs
`node --enable-source-maps scripts/production.mjs`; its build includes the gateway.
The static companion is not a Static-only deployment of the bot.

No production settings, secrets, database records, workflows, command registrations,
or running gateway state were changed by this inspection.

## Opening the real Publishing tool

The supported project-scoped Publishing settings action can be rendered in chat.
It opens workspace settings when the user selects it; it does not publish.
No verified raw HTTPS URL to this project's publishing page is exposed by the
available metadata. Do not construct one from the bot ID, app title, or dev URL.

Documented editor navigation:

1. Open this existing project in the Replit Project Editor.
2. Tap **Tools**, then **Publishing** under **Replit Cloud**. In the tab-based
   editor, use **+ → Tools & files**, search **Publishing**, and select it.
3. Open **Adjust settings** if shown; first-publish screens may show setup first.
4. Inspect the deployment type and **Advanced** options for machine configuration,
   secrets, geography, and the actual pricing estimate. Do not confirm Publish.

The agent cannot inspect or tap the user's Android screen. Native/mobile layouts
can differ. If those tools are unavailable in the Android app, open the same
project in Chrome, select **⋮ → Desktop site**, and follow the editor steps above.
Opening settings is not approval to save production changes or start paid hosting.

Account-specific machine size, selected geography, price, credits, transfer/storage
rates, and database estimate are not returned by deployment metadata. Only the UI
can confirm that quote. A reference starting price is not the user's bill.
Geography must be checked before first publish because it becomes fixed.

## Commands: read-only inventory

Discord currently exposes seven server slash commands and no global commands:

- `/balance`
- `/leaderboard`
- `/embedtitle` — both title and text optional
- `/addbalance` and `/removebalance` — runtime owner-ID authorization
- `/auction create`, `edit`, `end`, `cancel`, `list`, `results`, `treasury`
- `/raid create`, `edit`, `end`

Compare live REST GET results with the current builders, including required
options, task choices, numeric limits, and default permissions. Do not use a bulk
registration PUT or delete any command as an inventory operation.
This read-only comparison passed for all seven current commands after serializing
the builders to their actual Discord JSON payloads. No unexpected commands were
found, and no registration writes were made.

`/raid submissions`, `active`, `status`, `review`, `approve`, and `/embed` are not
currently registered or declared by the command builders. Entries/moderation use
the existing View Entries buttons. This inspection does not add or remove them.
Startup still contains the previously requested cleanup of `/embed` and duplicate
global `/embedtitle`; neither currently exists in live registration. Do not expand
that cleanup or treat unknown future commands as disposable.

## Entire database inventory

The inspected database contains these eleven application tables in `public`:

| Tables | Records and relationships to preserve |
| --- | --- |
| `alpha_balances` | Account key `(guild_id, user_id)` and available balances |
| `alpha_balance_transactions` | Member adjustments and balance history; logical member/guild references |
| `alpha_auctions` | Full settings, Discord message/channel IDs, deadlines and settlement state |
| `alpha_auction_bids` | Auction FK, member, held amount and bid state; unique auction/member |
| `alpha_auction_bid_events` | Auction FK and complete bid history |
| `alpha_treasuries` | Treasury account keyed by guild |
| `alpha_treasury_transactions` | Auction FK, burn/treasury split history; unique auction/member |
| `alpha_raids` | Task settings, reward/pool, deadline and announcement IDs |
| `alpha_raid_submissions` | Raid FK, member, proofs/status; unique raid/member |
| `alpha_raid_rewards` | Raid and submission FKs, paid amount; unique submission |
| `alpha_raid_submission_events` | Raid and submission FKs and review/payment history |

Eight foreign keys and nine serial sequences were found. Preserve original IDs,
sequence state, indexes, constraints, timestamps and all rows—not just balances.
Existing Discord buttons resolve those original raid/auction/submission IDs.
Foreign keys include ON DELETE CASCADE: never delete parent rows for testing.
There is no separate settings table: per-feature settings are in auction/raid
rows; deployment configuration and Secrets are managed separately and must remain.

The server and installed pg_dump/pg_restore tools are PostgreSQL 16.10.
Current database access can SELECT all public tables. This is a tools/access
precheck, not evidence that an actual dump or restore has passed.
Sequence read access also passed. Read-only integrity checks found zero negative
account/Treasury balances, zero paid submissions missing their reward records,
zero reward/submission identity or status mismatches, and zero raid-pool/payout
mismatches. These checks do not certify a future backup or copy.

## Full backup procedure — not executed; requires separate approval

1. Approve a maintenance window and a disposable restore-test target. Do not
   create a production database or spend money to test restoration without approval.
2. Stop and disable the development gateway and every other writer. Wait for
   in-flight interactions and transactions to finish. Record the freeze time.
   Keep both gateways off; block any administrative database edits.
3. Record a consistent read-only source manifest: schema, every table's row count
   and deterministic full-row digest, all nine sequence values, totals of available
   balances, active bid holds, Treasury and burns, raid payouts/pool totals, and
   all status distributions. Include every schema/object discovered at backup time.
   Do not print per-member records or credentials in chat/logs.
4. Use matching pg_dump in **custom archive format**, covering the entire application
   database with schema AND data, not `--schema-only`, `--data-only`, or selected
   tables. Omit managed ownership/ACL replay using `--no-owner --no-privileges`.
   Supply the source connection privately using libpq environment settings, not a
   password pasted into a command, source file, log, or process argument.
5. Store the archive privately outside deployment assets/Git; `.local/private-backups`
   is already excluded from Git and publishing. Use restrictive file permissions.
   Compute SHA-256, verify `pg_restore --list` succeeds, and download an encrypted
   copy to durable private storage. The workspace copy alone is not a durable backup.
6. Prove restoration on an explicitly approved **empty disposable database** with
   pg_restore, `--single-transaction --exit-on-error --no-owner --no-privileges`.
   Do not use `--clean`, restore against the current live DATABASE_URL, disable
   constraints, or overwrite an existing target. Never point a test gateway at it.
7. Compare restored rows/digests, schema, relationships, sequences and economic
   invariants with the frozen manifest. A checksum/archive listing alone does not
   prove restorability. Do not discard the backup or test target without approval.

A code checkpoint, per-table CSVs, and screenshots are not substitutes for this
full, successfully restored database archive. No backup archive or restoration
was created during this stage. Therefore restorability remains unverified and
cutover is blocked pending approval and a successful rehearsal.

## Approved first production copy: two-stage handoff

Only perform this after backup restoration passes and explicit authorization:

1. Recheck production status immediately before copying. A new/empty target must
   be positively confirmed. If it has any records, stop—do not overwrite it.
2. Keep development disabled via development-only `ALPHA_BOT_ENABLED=false`.
   Production-only `ALPHA_PRODUCTION_GATEWAY_ENABLED=false` selects API-only
   standby in the supervisor. This setting has NOT been applied in this stage.
   Its default remains the existing normal gateway startup; invalid values fail.
3. In the supported first-publish flow, select **Set up your production database
   with your current development data**. Review the schema plan for unexpected
   drops, renames, or destructive operations. Copy the whole frozen database with
   schema, data, sequences, constraints and indexes. Do not write a custom
   production migration script or replace the runtime-managed DATABASE_URL.
4. Verify the resulting production database against the frozen source manifest
   while the production gateway remains disabled. Database inspector access is
   read-only; compare counts, full-row digests, relationships, sequences and totals.
   An API HTTP 200 in standby is NOT proof the gateway is online.
5. Only after verification and approval, enable the production gateway flag.
   Restart/republish without another development-data copy. Confirm one gateway
   ready log, working `/balance`, `/leaderboard`, auction results/Treasury, raid
   entries and preserved old buttons. Do not mint points, bid, approve rewards,
   or end real auctions simply to test.

Preserving all bid holds and statuses avoids refunds/double reservations; copying
the payout/settlement ledgers and unique constraints together preserves existing
idempotency. Existing payout code locks rows in transactions and refuses already
reviewed/settled records. Do not infer that a partial copy is safe from those
guards. Expired auctions/raids may process legitimately when the gateway resumes,
so perform the frozen comparison BEFORE enabling its background tasks.

## Future releases and verification

Production becomes the sole authoritative economy once it accepts activity.
Publish code against that existing production database; review any supported
schema diff, with separate approval for risky changes. Never import an older
development snapshot over production, even for a code rollback. Keep development
on a different Discord application/test guild while production owns this one.

Check production-scoped token/owner Secret existence, shared client/guild IDs,
runtime-managed production database connectivity, explicit gateway flag state,
logs, Discord command responses and economic invariants. Do not post secret
values or database dumps publicly. Confirm the live URL through deployment
metadata, never from the development preview URL.

## Checks actually executed in this stage

- Full workspace typecheck: passed.
- API and gateway production build: passed.
- Static companion build with its configured PORT/BASE_PATH: passed, with the
  existing non-fatal tooltip sourcemap warning.
- Seven instance-lock/read-only database-preflight tests: passed.
- Seven supervisor/configuration tests: passed, including API-only standby and
  rejecting invalid gateway flag values. Fake child processes were used; no test
  Discord gateway, economy writes, or reward payments were made.
- Compiled production-mode preflight against the existing development database:
  passed, finding all eleven tables and 574 server accounts and authenticating
  read-only Discord REST access.
- Live command inventory/definition comparison and read-only database checks
  described above: passed.
- Backup export, restore rehearsal, production data copy, actual production launch
  and account-specific hosting quote: NOT executed/verified. These remain gates,
  not completed checks.
