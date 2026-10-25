# Auction wallet collection and winner announcements

## Behavior

Bid → private network choice (EVM / Solana / BTC mainnet) → required bid and
“Your EVM, Solana, or BTC address” fields. Nothing is reserved until both inputs
validate and the existing auction/balance checks succeed. EVM checksums,
Solana base58/32-byte keys, and Bitcoin mainnet Base58Check/SegWit/Taproot are
validated. This is format validation, **not proof of wallet ownership**.
Never enter a seed phrase or private key.

Addresses are authenticated-encrypted at rest, bound to guild, auction and
member. They are never included in public embeds or winner posts. Authorized
Manage Server staff can retrieve winners' addresses from the private
`/auction results` attachment. Legacy bids with no wallet remain valid and are
identified as “No wallet recorded”; do not invalidate or reset them.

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

The migration has **not been run on development or production**. Apply it only
to the approved target after backup/schema review, before publishing this code.
Do not run a broad Drizzle push: this project's schema-diff safety guidance
documents unrelated key/sequence drift.

## Winner delivery

Successful settlement writes an announcement to the outbox in the **same
transaction** as the existing burn/Treasury/refund operations. Repeated
settlement cannot create another announcement or debit. Cancellations create
no winner announcement. Historical completed auctions are not replayed.

The existing maintenance loop sends pending announcements to channel
`1563771405957337198`; grant the bot View Channel, Send Messages and Embed Links.
Winners are mentioned using `<@USER_ID>` and only those users may be pinged.
Other auction/entries mentions render without adding notification spam.
Up to 100 winners are delivered as four bounded pages, with progress persisted
per page. The next page is sent on a later maintenance tick.

Missing channel access leaves the queue pending for retry. A timeout, process
crash after a claim, or uncertain post-send database write must **not** trigger
blind replay: rows marked `sending`/`uncertain` need owner review against the
Discord channel before an approved state correction. This prioritizes avoiding
duplicate winner pings. It does not roll back a completed financial settlement.

## X banners

Automatic fetching is not active until the supported X connection is wired and
verified. No project identity is guessed from a plain project name. A supplied
HTTPS banner remains a fallback; unavailable banners must not block bids or
settlement. X connection setup is the remaining implementation step.

## Testing

Wallet and announcement tests use mocked Discord destinations. The PostgreSQL
integration test uses session-local temporary tables, temporary sequences and
an intentional outer rollback. It does not change existing economy records or
public sequence values. No live announcements or role pings are sent.
