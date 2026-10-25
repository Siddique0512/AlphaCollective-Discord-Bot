---
name: Auction wallet protection
description: Privacy, legacy-bid compatibility and encryption-key continuity for receiving wallets
---

Collect receiving wallets privately for new bids, but do not invalidate existing
bids simply because they predate mandatory wallet collection. Keep addresses out
of public auction and winner embeds; authorized fulfillment staff can retrieve
them privately.

**Why:** The user requires mandatory collection while preserving existing bids,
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
