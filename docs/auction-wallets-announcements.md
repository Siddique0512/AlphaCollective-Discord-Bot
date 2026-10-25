# Auction wallet collection and winner announcements

## Behavior

Bid → amount-only modal → existing auction/balance checks and fund reservation.
No wallet is requested, validated, or saved while bidding.

After settlement, **Submit Wallet** on the winner announcement opens a private
response containing the wallet submission controls. Winners can also use **Show My Bid** on
the original auction message. Submit Wallet → private network choice
(EVM / Solana / BTC mainnet) → required “Your EVM, Solana, or BTC address” field.
Both button clicks and form submission recheck the authenticated member's
winning bid and the correct completed auction. EVM checksums,
Solana base58/32-byte keys, and Bitcoin mainnet Base58Check/SegWit/Taproot are
validated. This is format validation, **not proof of wallet ownership**.
Never enter a seed phrase or private key.

Addresses are authenticated-encrypted at rest, bound to guild, auction and
member. They are never included in public embeds or winner posts. The public
**Winner Wallet** button is usable only by authorized Manage Server staff and
returns networks and addresses ephemerally, paginated for multiple winners.
Discord cannot hide individual public buttons by role; permission is enforced
on the server for every click. Winners cannot retrieve wallet lists through it
unless they also have staff permission.

The existing **Entries → Staff Results / Wallets** private attachment is retained.
Missing wallets show “No wallet has been submitted yet.” Existing encrypted
wallets are preserved. Repeated submissions cannot overwrite a stored wallet;
contact staff if an address needs correcting. A wallet submission and its audit
event commit atomically without changing balances, bids, or settlement.

**Keep SESSION_SECRET unchanged and backed up securely.** It must be at least
32 characters and available in the gateway environment. Changing it without a
planned re-encryption process makes previously stored wallets unreadable. Never
commit this secret or put it into a support message. Ordinary restarts do not
change encryption keys.

## Database preparation — do not deploy before approval

`docs/sql/auction-wallets-announcements.sql` is a reviewed additive migration:
two nullable bid columns and one new announcement-outbox table/index. There are
no balance updates, data resets, dropped columns, sequence replacements, or
historical announcement backfills. Application startup does not execute DDL.

### Missing-schema bidding failures

The wallet-enabled application requires both bid wallet columns and the outbox
table from this migration. Publishing the source alone does not install them.
A read-only production inspection on 2026-10-25 found both wallet columns and
the outbox absent. Do not treat passing tests with prepared temporary tables as
evidence that production has been migrated.

The bid button opens an amount-only modal without changing balances. A valid
amount then enters a transaction that locks the auction, reserves funds, saves
the bid, and records its event. Wallet collection is a separate, winner-only
transaction after settlement; it cannot affect bidding or rewards. Missing
schema must never trigger automatic DDL or unencrypted wallet storage.

All financial database operations succeed or roll back together. Public message
refresh and private confirmation happen after commit and are separate Discord
operations: their failure must not be reported as "no balance changes." Check
**Show My Bid** rather than blindly retrying when delivery is uncertain.

The pending wallet/outbox migration has **not been run here**. Production schema
changes must use the reviewed Replit Publish schema-diff flow after explicit
approval and backup/schema review, never startup DDL or custom production
migration scripts. Do not copy development data over live production records.
Do not run a broad Drizzle push: this project's schema-diff safety guidance
documents unrelated key/sequence drift.

## Winner delivery

Successful settlement with at least one winner writes an announcement to the outbox in the **same
transaction** as the existing burn/Treasury/refund operations. Repeated
settlement cannot create another announcement or debit. Cancellations create
no winner announcement. Historical completed auctions are not replayed.
Auctions with no valid bids close and update their original auction message
without posting a winner announcement. Legacy empty outbox rows are suppressed.

The existing maintenance loop sends pending announcements to channel
`1563771405957337198`; grant the bot View Channel, Send Messages and Embed Links.
Winners are mentioned using `<@USER_ID>` and only those users may be pinged.
Other auction/entries mentions render without adding notification spam.
The announcement includes the saved title/banner, winning amounts and top valid bids.
Wallets are collected only after winning, through private responses and forms.
Old bid-network buttons now open an amount-only modal. Already-open legacy bid
forms ignore wallet fields and accept only the amount. Winner forms always
recheck eligibility, including if their custom IDs were forged.
Automatic settlement, delivery deduplication, saved banners, and channel are unchanged.
Up to 100 winners are delivered as four bounded pages, with progress persisted
per page. The next page is sent on a later maintenance tick.

Missing channel access leaves the queue pending for retry. A timeout, process
crash after a claim, or uncertain post-send database write must **not** trigger
blind replay: rows marked `sending`/`uncertain` need owner review against the
Discord channel before an approved state correction. This prioritizes avoiding
duplicate winner pings. It does not roll back a completed financial settlement.

## Saved auction banners — no X access required

The `image` command option is saved as `alpha_auctions.image_url`. Auction embeds,
winner announcements, internal staff results, and a winner's **Show My Bid** details
reuse that auction's exact saved URL. There is no X lookup, API token, image
replacement, or request to upload the image again. The worker reloads the correct
auction by guild and auction ID after restarts; it does not use a global banner.

An optional read-only image probe checks HTTPS, a successful image response and
bounded redirects before displaying it. DNS/socket pinning rejects private,
loopback, link-local and reserved addresses to prevent server-side request forgery.
Only headers are inspected; the full image is not downloaded. Missing images,
HTTP failures, timeouts and unsafe URLs omit the image without blocking delivery.
The saved database field is never cleared or overwritten after a failed probe.

`/auction list`, `/auction result`/`results`, and the `/mintquality` settings,
configure and review commands are retired. Automatic deadline checks and pending
announcement delivery run at startup and every 15 seconds; no slash command is
required. The remaining auction management commands are create, edit, end, cancel
and treasury. A targeted REST cleanup checks both guild and global definitions
without bulk replacing unrelated commands.
The old published version could re-register retired commands if that version
restarts before the approved code publish. The updated startup path prunes them
again and no longer registers the retired quality UI.

If Discord definitively rejects an image URL before creating the message, the
announcement retries once without an image. Timeouts/ambiguous sends are never
retried automatically, preserving duplicate protection.

## Testing

Wallet and announcement tests use mocked Discord destinations. The PostgreSQL
integration test uses session-local temporary tables, temporary sequences and
an intentional outer rollback. It does not change existing economy records or
public sequence values. No live announcements or role pings are sent.
