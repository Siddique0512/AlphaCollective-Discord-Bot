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
least three distinct, unexpired ACTIVE OpenSea offers with positive remaining
quantity on the same network. Count all offer pages and show the actual verified
count; five to ten is preferred, but three is sufficient. Also require an exact
OpenSea `total_supply` and count of distinct active, token-specific listings.
Active listings must be at least 3% of that supply; there is no upper percentage
limit. Missing, malformed or incomplete offer/listing/supply data suppresses the
alert. OpenSea can lag chain state; these are marketplace observations, not
independent on-chain order simulation or a safety guarantee.

An alert also requires a matching OpenSea drop from `/drops/{slug}` with
`is_minting=true`, matching chain/contract/slug, a verified active schedule and
an OpenSea URL for that same collection. A collection listing, contract, or mint
on another website is not sufficient. The actual initial mint start remains a
private eligibility check: unknown or older than 48 hours is rejected.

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
| `ALPHA_MINT_MIN_ACTIVE_OFFERS` | `3` (the legacy variable is ignored; the floor is fixed at 3) |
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
The verified collection contract is displayed. The footer contains AlphaCollective
branding and OpenSea attribution only. The embed does not display the mint start,
mint countdown, stage/tier timing, or a mint-time timestamp.
Only report a positive floor with its API-supplied currency symbol.
Mint progress, when available, comes only from a matching live OpenSea drop.
Collection `total_supply` alone is NOT a maximum supply for mint progress.
There is no fabricated project grade. Unknown fields are omitted.

“Mint Now” links only to the API's matching, currently live OpenSea drop URL.
An ordinary `project_url` is not assumed to be a mint link. OpenSea and X buttons
appear when validated URLs are available. Without a verified live OpenSea drop,
no alert is sent.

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
Authentication failures are logged as a safe category plus HTTP status and retry
after five minutes. HTTP 429 responses honor a bounded `Retry-After` value (or
use a five-minute delay when the header is absent). Temporary service, network,
and invalid-response failures use exponential backoff from one minute to fifteen
minutes. These failures do not advance the current page checkpoint; an initial
`/chains` API failure also leaves the optional worker scheduled to retry instead
of disabling it until a bot restart. Logs never include API keys, response bodies,
or raw exception messages. Retry backoff is process-local; the page checkpoint
and duplicate-send claims remain durable across restarts.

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
claimed. Eligibility is automatic and does not wait for staff approval. The send
function independently requires a recent assessment and rechecks the hard
OpenSea requirements, actual mint start age, and known critical findings. Missing
core OpenSea evidence rejects the candidate; it is not placed in a manual-review
queue.

| Check | Maximum points | Mandatory |
| --- | ---: | --- |
| Verified OpenSea live mint, collection identity and start age ≤48 hours | 0 (hard gate) | Yes |
| At least three distinct active OpenSea offers | 0 (hard gate) | Yes |
| Verified active listings / exact total supply ≥3% | 0 (hard gate) | Yes |
| Contract security and known rug/scam/impersonator/permission findings | 25 | Known critical flags reject |
| Independently matched project identity | 20 | Informational |
| Genuine recent trading / anti-wash screening | 20 | Known failures reject |
| Collection age, holder distribution and wallet clustering | 15 | Known failures reject |
| OpenSea offer/listing activity | 10 | Also subject to hard gates above |
| Verified wallet track record | 10 | No; unknown earns zero |

Each component awards its full weight only for a verified pass; unknown optional
evidence earns zero points. The sum is the actual score out of 100, not a
probability of safety or future profits. **There is no score cutoff**: a score
below 50 does not by itself reject an alert. Core OpenSea requirements and known
critical risk findings still take precedence. Legacy stored `minScore` settings
remain readable for compatibility but no longer gate automatic alerts. Scores
are not safety ratings; the embed retains the disclaimer.

Known explicit malicious/rug/scam flags, identity contradictions, suspicious
permissions, existing blocklist matches, or verified anti-wash/ownership failures
still reject. Optional provider failures and unknown checks contribute no score
but do not create a staff-approval hold. This means the score and available risk
sources are limited observations, not proof that a project is safe. No claim of
being “100% scam-free” is made.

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
This timestamp is internal only and is not rendered in the alert.

Never substitute collection creation, contract deployment, a recently observed
mint, the current public stage alone, bot startup, or first detection time.
Missing, invalid, contradictory, unsupported or stale schedules reject the alert.
The final send guard rechecks age after destination lookup, so a project that
crosses 48 hours during processing is blocked.

This relies on the provider's complete drop schedule. If it cannot establish the
project's actual initial mint start reliably, the candidate is skipped; no
heuristic timestamp is invented.

### Available providers and deliberate limitations

- OpenSea supplies observed mints, collection metadata, active offer/listing
  status, supply and aggregate recent activity. These are **not** proof of genuine
  non-wash volume, executable liquidity or rug-free status.
- The read-only public GoPlus NFT security API is connected for Ethereum. A
  live read-only response was inspected during implementation; it includes
  malicious-contract and privileged-permission findings, but omits some required
  checks and can return unknown values (`null` or `-1`).
- No Ethereum findings are reused on Robinhood or Ink: NFT security coverage for
  those networks has not been established. Unknown coverage earns no risk points
  and does not create a manual-review queue.
- There is currently **no connected complete rug/scam registry, verified
  anti-wash/ownership-clustering analysis, or executable-order simulation feed**.
  Wallet success/profit/scam-interaction analytics also remain unavailable.
  Adapters must be added against documented, reliable provider coverage before
  those essential findings can clear.

**Consequently, alerts are automatic when the hard OpenSea and activity checks
pass.** Missing offer, listing, supply, mint-page, or mint-start evidence always
skips an alert. Other unknown risk data is disclosed through the low informational
score and disclaimer; it is never described as clearance. Do not fabricate
evidence, offer counts, listing percentages, grades, or wallet history.

### Retired command UI and preserved audit history

The `/mintquality settings`, `/mintquality configure`, and `/mintquality review`
slash commands have been removed at the owner's request. The application no
longer registers them or handles these slash interactions. Targeted command
cleanup also handles equivalent nested `/mint quality` registrations, if present.
This removal does **not** disable automated quality gates, erase stored settings,
or remove historical audits. No member-facing configuration bypass is added.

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
