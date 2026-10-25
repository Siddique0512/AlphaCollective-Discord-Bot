---
name: Auction wallet protection
description: Privacy, legacy-bid compatibility and encryption-key continuity for receiving wallets
---

Do not request wallets while bidding. After settlement, the winner must be able
to open a private Submit Wallet button and validate an EVM/Solana/BTC address.
Add a Winner Wallet button to winner announcements; only authorized staff may
retrieve networks and addresses, and only ephemerally. Recheck the settled
winner and guild/auction/member association on every submission. Keep addresses
out of public auction and winner embeds. Preserve existing bids and encrypted
wallets rather than clearing or inventing addresses.

**Why:** The user explicitly changed the requirement back to post-win private
collection and staff-only retrieval, superseding mandatory bid-time collection.
Publishing wallet-to-member associations is not necessary for winner announcements.

**How to apply:** Preserve legacy awards without inventing addresses. Format
validation is not proof that a member controls a wallet. Never request private
keys or seed phrases.

Keep the original wallet encryption secret available across deployments and
restores; a secret rotation needs an explicit re-encryption/key-retention plan.

**Why:** Changing the key without retaining it makes previously collected
receiving addresses unreadable, even when the database is fully preserved.

**How to apply:** Do not regenerate the shared session secret as a hosting or
restart cleanup step. Review encryption continuity before any future rotation.

Core bid, refund, entry, and settlement paths must explicitly select/write only
the established bid columns. Do not use whole-row ORM inserts or selects there
while the additive wallet migration is pending; keep wallet-column access inside
the winner wallet feature.

**Why:** The deployed database can validly lack the new nullable wallet columns
until the migration is approved. ORM whole-row operations may still reference
those columns (including as `DEFAULT`), which can block ordinary auctions.

**How to apply:** Test core auction operations against a temporary bid table
without wallet columns. Never auto-migrate or make unrelated commands depend on
wallet storage.
