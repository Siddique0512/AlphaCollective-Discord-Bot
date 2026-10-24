# AlphaCollective bot audit and repair report

Date: 24 October 2026

## Scope and safety

Reviewed the bot entry point, command definitions, Discord interaction handlers,
embed/view builders, auction and raid services, database schemas, dependency
configuration, scheduled work, and existing tests. Also checked the workspace API
dependency changes with its build and health endpoint.

- Recovery branch: `audit-before-repairs`, pointing to the pre-repair code.
- No database schema migration, balance reset, production publish, or production
  database write was performed.
- Automated database tests used unique synthetic guild IDs and cleaned up their
  own records.
- Four existing overdue raids were correctly marked ended by the new deadline
  worker. This did not award or deduct Alpha$.
- Normal live bot operations continued during the audit. After the final restart,
  the existing auction worker also successfully settled a due auction using its
  normal rules; the audit did not manually alter that auction or its balances.
- Secret values were not displayed. The bot continues to read its existing secrets.

## Confirmed issues repaired

| Issue | Repair |
| --- | --- |
| Expired raids could remain active indefinitely. Four overdue rows were found. | Added startup and periodic expiry processing, scoped to the configured server and safe to repeat. |
| Public raid announcements stayed stale after edits, endings, or payouts. | Refresh the persisted announcement after these actions and deadline closure. Ended embeds show ENDED and disable proof submission while retaining entries access. |
| A failed entries-view refresh after rejection could prevent the rejection DM attempt. | Isolated view refresh errors from the saved decision and subsequent DM delivery. |
| Some raid handlers waited on database work before acknowledging Discord. | Defer private proof prompts, entries views, pagination, and rejection processing before database work. Modal-opening paths still must respond directly, as required by Discord. |
| New balance credits could fill the available balance without accounting for reserved bids, making a later refund overflow the database integer. | Owner credits and raid rewards now include reserved bids in their cap checks while holding the account lock. Owner success responses use the reservation snapshot from that transaction instead of another fallible post-commit query. |
| Auction refunds and Treasury accumulation had no explicit overflow guard. | Added conditional atomic credits and clear errors. An over-limit settlement/refund rolls back rather than partially applying. The existing supported maximum remains 2,147,483,647 Alpha$. |
| A raid's original X post could be replaced after proof submissions. | Reject post changes once submissions exist, preserving what those proofs refer to. |
| Service boundaries accepted unsupported raid task values or invalid date objects. Entries page sizes were insufficiently constrained. | Added runtime task, finite-date, and page-size validation. Also reinforced server matching when loading an approved submission's raid. |
| Some asynchronously dispatched handlers could reject outside their local error handling. | Added centralized rejection handling with a safe private fallback response. |
| Shutdown did not await Discord client destruction and could run twice for different signals. | Made shutdown shared/idempotent and awaited it; shutdown failures are caught. |
| Guild-level embed-title reconciliation retained possible duplicate registrations. | Keep one intended guild command and remove extra copies; preserve the existing removal of legacy/global embed commands. |
| Discord logged a deprecation warning for the old `ephemeral` response option. | Replaced it throughout the bot with `MessageFlags.Ephemeral`. |
| Raw Discord/database errors can carry callback URLs, request bodies, or SQL parameters. | Added an allowlisted error serializer that records diagnostic error type/code rather than raw sensitive payloads. |
| Environment files were not explicitly excluded from Git/deployment inputs. | Added `.env` ignore rules while allowing `.env.example`. |
| Dependency scans found vulnerable package versions. | Updated Zod and compatible resolutions for body-parser, undici, and fast-uri. Final dependency scans report zero advisories. |

## Files changed

All script paths below are under `scripts/src/`.

- `alpha-bot.ts`: guarded interaction dispatch, command deduplication, raid worker
  lifecycle, current private-response API, shared shutdown, safe logger.
- `bot-logging.ts` (new): error-payload allowlisting.
- `raid-service.ts`: expiry processing, proof-target immutability, validation,
  reserved-balance-aware reward cap, server consistency.
- `raid-discord.ts`: public-message refreshes, deadline worker, early
  acknowledgments, rejection/DM failure isolation, current response flags.
- `raid-view.ts`: accurate ended appearance and disabled proof controls.
- `auction-service.ts`: atomic overflow guards and invalid-date validation.
- `auction-discord.ts`: current private-response flags.
- `owner-balance-commands.ts`: transaction-consistent reserved-balance cap and
  response values, current response flags.
- `owner-balance-commands.test.ts`: updated expectations for the reservation
  snapshot returned by the service.
- `audit-regression.test.ts` (new): expiry, validation, concurrent approval,
  financial limits/rollback, authorization, safe logging, and handler failure
  regressions.
- `pnpm-workspace.yaml`, `pnpm-lock.yaml`: dependency security updates.
- `.gitignore`, `.replitignore`: environment-file protection.

## Executed verification

| Check | Actual result |
| --- | --- |
| Baseline scripts typecheck and test suite | Passed; 26 tests before repairs. |
| Final `pnpm run typecheck` | Passed for workspace libraries, scripts, API server, and mockup sandbox. |
| Final `pnpm --filter @workspace/scripts test` | 33 passed, 0 failed, 0 skipped. |
| API server build | Passed after dependency updates. |
| `git diff --check` | Passed. |
| Full pnpm dependency audit | Zero vulnerabilities reported. |
| Final Replit dependency scan | Zero critical/high/moderate/low/info findings. |
| Final static-code scan | Complete; zero findings. |
| Final privacy/dataflow scan | Zero findings. |
| Bot restart and database reconnection | Observed successful startup and command synchronization. |
| Existing auction deadline worker | Observed a successful automatic settlement after the final restart. |
| API health endpoint | HTTP 200 with `{"status":"ok"}`. |
| Discord REST inspection | Seven intended guild commands, no duplicate command names/types, no global commands. |
| Database integrity queries after maintenance | Zero negative balances, expired-active raids, Treasury/ledger mismatches, or leftover audit-test accounts. |

The expanded tests exercise the existing auction workflow, bid reservation and
refund, burn rounding/Treasury settlement, duplicate settlement protection,
insufficient balances, owner authorization, owner adjustments and transaction
logs, leaderboard pagination, optional embed-title fields, raid task-specific
forms, separate raids, proof persistence, individual decisions, insufficient
pools, duplicate/concurrent approval, and error paths.

A handler-level regression approves one member, rejects another, leaves a third
pending, simulates a blocked approval DM and a failed rejection-view update, and
checks that only one reward is paid. Those Discord transport failures are mocked;
they are not claims of live delivery.

## Verified Discord command state

- `/balance`
- `/leaderboard`
- `/embedtitle`
- `/addbalance`
- `/removebalance`
- `/auction create|edit|end|cancel|list|results|treasury`
- `/raid create|edit|end`

The old `/embed` and retired raid review/status/active subcommands are absent.
No separate raid submissions slash command exists; review remains button-based.

## Remaining limitations and unexecuted tests

1. **Live Discord acceptance:** I did not invoke every command, click every button,
   or submit modals through a signed-in human Discord client. Real member
   permission combinations, mobile rendering, and actual DM delivery/blocking
   still need a controlled live acceptance pass. Registration was verified via
   Discord's REST API; financial and handler behavior was tested automatically.
2. **X verification:** There is no connected X API verification. A valid-looking
   URL does not prove authorship, the reply/repost relationship, or a Like.
   Authorized staff must inspect these before approval.
3. **Failure injection:** No real database outage, abrupt kill during a
   transaction, gateway/network partition, or sustained rate-limit/load test was
   induced against the running server. Clean restart was exercised.
4. **Notification crash window:** A crash after committing a decision but before
   sending its DM can lose that notification. Payouts remain persisted and
   idempotent, but there is not yet a durable DM retry/outbox queue. Public-message
   refresh failures are logged rather than durably retried.
5. **Whitelist fulfillment:** Winning bids and winners are recorded and settled.
   Delivery of a project's actual whitelist entitlement remains a staff/project
   process; there is no external whitelist-provider integration.
6. **Linting:** No lint script/configuration is defined. Type checks, tests, diff
   whitespace checks, and static scans were used; no lint pass is claimed.
7. **Publishing:** No deployment is currently published. The root deployment
   setting still targets autoscale. A continuously connected Discord bot needs
   an always-running deployment configuration before it is considered ready for
   unattended operation.

## Manual steps and readiness

- No new secret is needed for these repairs. Keep the existing bot token,
  owner ID, database configuration, and Discord Server Members intent.
- Staff must continue manual X proof verification.
- Complete a controlled live Discord acceptance pass before relying on the bot
  for important community events.
- Configure always-on publishing separately; this audit did not publish anything.

**Assessment:** The repaired bot is running and all executed automated checks
pass. Financial safeguards, permissions, and persistence have stronger evidence
than before. It is not a guarantee of an error-free bot or a complete production
certification: live acceptance, outage testing, durable notification retries,
and always-on deployment setup remain outstanding.
