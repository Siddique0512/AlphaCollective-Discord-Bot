---
name: Auction wallet protection
description: Privacy, legacy-bid compatibility and encryption-key continuity for receiving wallets
---

Require a validated EVM/Solana/BTC receiving address on the same private form as
the bid amount, before accepting every new bid. Do not add winner-only wallet
buttons or post-win collection/update flows. Do not invalidate existing
bids simply because they predate mandatory wallet collection. Keep addresses out
of public auction and winner embeds; authorized fulfillment staff can retrieve
them privately.

**Why:** The user explicitly corrected post-win collection to mandatory bid-time
collection, while preserving existing bids,
balances and auction behavior. Publishing wallet-to-member associations is not
necessary for public winner announcements.

**How to apply:** Preserve legacy awards without inventing addresses. Format
validation is not proof that a member controls a wallet. Never request private
keys or seed phrases.

Keep the original wallet encryption secret available across deployments and
restores; a secret rotation needs an explicit re-encryption/key-retention plan.

**Why:** Changing the key without retaining it makes previously collected
receiving addresses unreadable, even when the database is fully preserved.

**How to apply:** Do not regenerate the shared session secret as a hosting or
restart cleanup step. Review encryption continuity before any future rotation.
