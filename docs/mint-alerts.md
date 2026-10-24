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
`alpha_mint_send_cooldown` (per-server send schedule), are created only when the
enabled gateway initializes the updated worker. No economy tables are altered,
seeded, reset or deleted. Include all four alert tables in future backups. The
production change takes effect only on an approved republish.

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
