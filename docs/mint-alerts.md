# AlphaCollective mint alerts

## Source and destination

- OpenSea REST v2: `/chains`, `/events?event_type=mint`, collection metadata,
  collection offers, collection statistics, and (when available) collection drops.
- Networks: `ethereum`, `robinhood`, `ink`; startup checks OpenSea's live chain list.
- Channel: `1556955145198116884`. Role: `1556174531922759701`.
- Secret: `OPENSEA_API_KEY`. Optional off switch: `ALPHA_MINT_ALERTS_ENABLED=false`.
- No extra package or Discord gateway is required. The worker runs only inside the
  existing gateway, after its existing exclusive database lock is acquired.

## Eligibility and accurate display

Discover recent mint events across the three networks, not a hand-maintained list
of wallets. OpenSea represents mints as either `mint` or `transfer` events with
`transfer_type=mint`. Validate recipient, NFT flags and collection contract.

Both NFT and collection must explicitly be non-disabled and non-NSFW. Require at
least four distinct, unexpired ACTIVE offers with positive remaining quantity on
the same network (up to three pages of 100 offers). Unknown fields, disabled
collections, and 0–3 qualifying offers suppress alerts. Four offers are **not**
a scam detector, liquidity guarantee, or proof offers can still be filled at the
instant the user trades. OpenSea can lag chain state; eligibility is a snapshot.
Offer status is OpenSea's status, not independent on-chain simulation.

Recent market activity is mandatory. Require exactly one matching OpenSea stats
interval with finite volume in a configured currency and a whole-number sale
count above the configured minimum. Missing/404 stats, unsupported currencies,
missing intervals, negligible volume and low sales suppress the alert. Upstream
errors stop that poll rather than bypassing the checks. No lifetime volume is
used as a substitute for recent activity.

Default thresholds (no environment changes are required):

| Optional setting | Default |
| --- | --- |
| `ALPHA_MINT_ACTIVITY_WINDOW` | `one_day` (24h); also supports `one_hour` |
| `ALPHA_MINT_MIN_SALES` | `5` sales in that interval |
| `ALPHA_MINT_MIN_ACTIVE_OFFERS` | `4` (cannot be below 4) |
| `ALPHA_MINT_MIN_VOLUME_JSON` | `{"ETH":0.1,"WETH":0.1,"USDC":100,"USDT":100,"USDG":100}` |
| `ALPHA_MINT_BLOCKED_COLLECTIONS` | Empty; comma-separated collection slugs or `chain:0xcontract` |

Volume thresholds are in the API-reported currency, not converted dollar
estimates. Changing to a one-hour window uses the same configured minimums;
adjust them deliberately if needed. Invalid configuration disables this optional
worker rather than silently reducing its thresholds. Known rugged projects can
be excluded with the blocklist. Explicit suspicious/rugged flags, if supplied,
also suppress alerts, but OpenSea does **not** guarantee these fields or provide
a complete rug registry. Market activity can be manipulated, including wash
trades; these checks cannot certify a project is rug-free. No separate verified
rug-intelligence feed is currently connected.

Wallet counts and addresses describe events in the processed batch, not all
wallets ever minting, verified “smart wallets”, wallet quality, or a success rate.
Each displayed wallet links to the appropriate Ethereum, Ink or Robinhood Chain
explorer. The embed supports sourced tracking names and historical metrics, but
no reliable wallet-performance provider is currently connected. Consequently
real alerts show **Insufficient wallet history**, not invented wins, profits or
scam-exposure statistics. A source URL and valid metrics are required to display
history; OpenSea mint activity alone does not establish profitability.
The collection contract is no longer displayed. The footer contains only
AlphaCollective branding and OpenSea attribution, alongside the timestamp.
Only report a positive floor with its API-supplied currency symbol.
Supply progress and stage/tier come only from a matching live OpenSea drop.
Collection `total_supply` alone is NOT a maximum supply.
There is no fabricated project grade. Unknown fields are omitted.

“Mint Now” links only to the API's matching, currently live OpenSea drop URL.
An ordinary `project_url` is not assumed to be a mint link. OpenSea and X buttons
appear when validated URLs are available. Without drop data an alert reports
**recent mint activity**, not a guarantee that minting remains open.

## Permissions and role pings

The bot needs View Channel, Send Messages and Embed Links in the target channel.
The role must exist and either be mentionable or the bot must have Mention
Everyone in that channel. Existing Discord permissions are checked, not changed.
The message contains the exact role mention, and allowedMentions permits ONLY
that role, never @everyone, users, or mentions supplied by project metadata.
Discord members' notification preferences may still suppress push notifications.

## Duplicate protection, persistence and recovery

Existing `alpha_mint_alert_state` and `alpha_mint_alerts` records remain intact.
Two additional tables, `alpha_mint_delivery_history` (append-only attempts) and
`alpha_mint_send_cooldown` (per-server send schedule), form the delivery history.
These tables are managed in development and promoted by Publish, not created or
altered during production startup. Missing tables fail closed for this optional
worker. No economy tables are altered, seeded, reset or deleted. Include all four
alert tables and the two quality tables in future backups. The production change
takes effect only on an approved republish.

Every successful alert blocks the same collection for **24 hours**, including
different contracts/networks sharing the same OpenSea collection slug. Contract
identity is also checked, preventing a slug rename from bypassing protection on
the same chain. Both legacy records and new history are consulted; records are
never deleted to permit a repeat. A repeat is possible after 24h only if a
**fresh mint event** passes all current eligibility checks.

Each send reserves one server-wide slot with a cryptographically random
**900–1800 second** cooldown in an atomic SQL statement. It applies across all
collections and chains, survives restarts and is measured again from successful
delivery. Concurrent claim attempts cannot reserve another unexpired slot.
Only one alert is attempted per poll. The one-minute polling interval may make
delivery later than its scheduled eligibility time, never earlier. Polling pauses
during cooldown: this intentionally drops old mints rather than building a
backlog of stale pings. Existing recent legacy sends use a conservative 30-minute
initial gap on upgrade. Each appended delivery gets its own Discord nonce with
enforceNonce, allowing legitimate alerts on later days.

Discord and PostgreSQL cannot share a transaction. A crash after reservation,
an ambiguous send, or failed delivery leaves `sending`/`uncertain`, suppressing
automatic retries to prioritize avoiding duplicate pings. An operator must inspect
the channel and the saved payload/message ID before any deliberate manual retry.
No automatic deletion of alert records or resend command is provided.
Ambiguous claims remain blocked even beyond 24h until manually reviewed; 24h is
a minimum duplicate-protection period, not permission to retry uncertain sends.

The poller runs once a minute with no overlapping ticks. The fixed time window and
page cursor survive restart. It processes up to five pages per tick and resumes
remaining pages later. A two-minute overlap accommodates indexing delays; events
older than 15 minutes are consumed without stale pings. Very delayed indexing or
an outage longer than 15 minutes can cause missed alerts. This is discovery through
OpenSea's indexed events, not a complete independent blockchain indexer.
Ineligible collections are briefly cached for five minutes to limit API traffic.
Busy networks can exceed the key's quota: rate-limit failures retain checkpoints
and retry at the next interval. Request failures are logged without secrets.

## Activation

1. Confirm the production deployment has `OPENSEA_API_KEY`, without showing it.
2. Keep the development bot off; do not start a second gateway.
3. Approve republishing the existing Reserved VM when ready. Do not copy development
   data over the live production database.
4. Look for “OpenSea mint alerts scheduled.” in bot logs. Check channel/role
   permissions if initialization fails. Other bot features remain available.
5. Wait for a real eligible new mint. No test role pings or production messages
   were sent during implementation. Live notification delivery still needs this
   post-release observation.

Tests use mocked APIs/Discord sends and transaction-rolled-back, session-local
PostgreSQL temporary tables. No test awards, balance changes or economy resets.

## Mandatory quality gate

Every candidate now goes through `QualityMintProvider` before a send slot can be
claimed. The send function independently requires a passing assessment less than
five minutes old. No missing or failed check may be overridden by a high score.
Missing essential evidence results in **Manual review required**; confirmed
critical findings and failed mandatory thresholds result in **Rejected**.
Neither status posts a public message or pings the role. Manual review is a
hold, not a hidden approval path. These commands cannot bypass it.

| Check | Maximum points | Mandatory |
| --- | ---: | --- |
| Verified mint start no more than 48 hours ago | 0 (hard gate) | Yes |
| Contract security, rug/scam/impersonator/permission warnings | 25 | Yes |
| Independently matched contract, official mint and social identity | 20 | Yes |
| Genuine recent trading and anti-wash screening | 20 | Yes |
| Collection age, holder distribution and wallet clustering | 15 | Yes |
| Independently verified executable liquidity | 10 | Yes |
| Verified wallet track record | 10 | No; unknown earns zero |

Each component awards its full weight only for a verified pass, otherwise zero.
The sum is the score out of 100, not a probability of safety or future profits.
Default and lowest effective minimum score: **65**. Existing stored/environment
thresholds below 65 are treated as 65 at runtime without rewriting their records.
Stricter configured scores remain effective. Mandatory evidence gates still apply
regardless of score. All essential passes with unknown optional wallet history
score 90; a minimum above 90 then requires adequate wallet history as well.

Default collection criteria: age at least 24 hours, at least 25 holders, largest
holder at most 20%, top ten at most 60%, no detected suspicious clusters. Evidence
must be from the exact chain/contract, no more than 60 minutes old, with a
traceable HTTPS source. Provider omissions, contradictory identities, unsupported
networks, stale results and provider failures are never converted into clearance.

### Verified mint age: hard 48-hour maximum

Mint age is measured in elapsed milliseconds against current UTC time:
`0 <= now - verified_mint_start <= 48 hours`. Exactly 48 hours passes; any older
start fails. At October 24, 17:00 UTC, October 22, 17:00 UTC is the inclusive
cutoff. A high quality score cannot bypass this rule.

For supported OpenSea drops, use the earliest `start_time` across the **complete**
`stages` array returned by `/api/v2/drops/{slug}` (including presales). The API
does not sort stages chronologically. Verify chain, contract, collection slug,
currently-live stage identity and stage start/end consistency. Explicit ISO 8601
timezones are required and normalized to UTC. Store the verified start and source
provenance in the existing assessment/delivery payloads; no schema change is needed.

Never substitute collection creation, contract deployment, a recently observed
mint, the current public stage alone, bot startup, or first detection time.
Missing, invalid, contradictory, unsupported or stale schedules require manual
review and cannot auto-alert. The final send guard rechecks age after destination
lookup, so a project that crosses 48 hours during processing is blocked.

This relies on the provider's complete drop schedule. If it cannot establish the
project's actual initial mint start reliably, the candidate stays held; no
heuristic timestamp is invented.

### Available providers and deliberate limitations

- OpenSea supplies observed mints, collection metadata, active offer status and
  aggregate recent activity. These are **not** proof of genuine non-wash volume,
  executable liquidity or rug-free status.
- The read-only public GoPlus NFT security API is connected for Ethereum. A
  live read-only response was inspected during implementation; it includes
  malicious-contract and privileged-permission findings, but omits some required
  checks and can return unknown values (`null` or `-1`).
- No Ethereum findings are reused on Robinhood or Ink: NFT security coverage for
  those networks has not been established. They remain eligible for discovery but
  require manual review when coverage is missing.
- There is currently **no connected complete rug/scam registry, verified
  anti-wash/ownership-clustering analysis, or executable-order simulation feed**.
  Wallet success/profit/scam-interaction analytics also remain unavailable.
  Adapters must be added against documented, reliable provider coverage before
  those essential findings can clear.

**Consequently, with the currently connected sources, otherwise active projects
will be held for manual review rather than automatically alerted.** This is the
requested fail-closed policy, not evidence that every inspected project is unsafe.
Do not fabricate evidence, lower the threshold to bypass holds, or treat a pasted
URL, missing API field, trust-list absence or an administrator's opinion as an
automated security clearance. No claim of being “100% scam-free” is made.

### Administrator commands and audit history

The additive `/mintquality` command has these subcommands:

- `settings`: privately show the current thresholds.
- `configure`: change minimum score, minimum age/holders, maximum single/top-ten
  holder share, or maximum evidence age. Settings persist across restarts.
- `review`: privately show recent decisions and reasons. Complete evidence,
  component scores and observations are retained in the audit table.

Only Discord **Administrator** permission in the configured server is accepted,
with a server-side check as well as default command visibility. Manage Server or
raid-moderation permission alone does not grant access.

`alpha_mint_quality_config` stores per-server settings;
`alpha_mint_quality_audit` records candidate decisions and configuration edits
with actor, reason codes, scores, evidence provenance and timestamps. An audit
write failure prevents an alert. Settings changes and their audit rows are
atomic. There is no allowlist/approve/bypass command.

New quality tables have been added in development, not production. The normal
whole-schema Drizzle push currently detects unrelated Treasury key drift; a
table-filtered push also incorrectly proposes unrelated sequence removals.
Those operations were not forced. PostgreSQL rejected the dependent-sequence
drop, and all nine economy sequences remain present. Do not use `--force` or
`CASCADE` to get past this. Review any Publish schema diff; stop if it proposes
deleting/changing existing economy tables, keys or sequences. Do not copy
development data over production.
