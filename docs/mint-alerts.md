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

Wallet counts and addresses describe events in the processed batch, not all
wallets ever minting, verified “smart wallets”, wallet quality, or a success rate.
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

Two additive tables, `alpha_mint_alert_state` and `alpha_mint_alerts`, are created
only when the enabled gateway initializes this feature. No economy tables are
altered, seeded, reset or deleted. Include the two new tables in future backups.
The production change takes effect only on an approved republish.

There is one lifetime alert per **guild + network + collection contract**.
Different tokens from the same collection do not cause repeated role pings.
The database unique key reserves the alert before sending. The Discord send also
uses a deterministic nonce with enforceNonce.

Discord and PostgreSQL cannot share a transaction. A crash after reservation,
an ambiguous send, or failed delivery leaves `sending`/`uncertain`, suppressing
automatic retries to prioritize avoiding duplicate pings. An operator must inspect
the channel and the saved payload/message ID before any deliberate manual retry.
No automatic deletion of alert records or resend command is provided.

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
