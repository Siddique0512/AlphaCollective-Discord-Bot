---
name: Alpha$ auction settlement
description: User-specified economic rules for AlphaCollective whitelist auctions.
---

Auction bids reserve the full bid while active. Losing, cancelled, and withdrawn bids are returned. Winning bids are charged in full; the configured percentage is burned and the remainder is credited to the persistent server Treasury. The default split is 40% burn and 60% Treasury. Burn amounts round down to whole Alpha$, with the remainder assigned to Treasury so the two amounts always equal the winning bid. Settled winners are recorded and shown as awarded the configured spot type.

**Why:** The user explicitly specified this settlement model and the 200 Alpha$ example (80 burned, 120 to Treasury).

**How to apply:** Keep settlement atomic and idempotent. Do not refund winning bids or credit auction creators; only winning bids create Treasury and burn transactions.

Announce settled winners automatically, never require a manual results command.
Close empty auctions without a winner announcement. The owner explicitly removed
the auction list/result(s) slash menus; retain staff results only through the
permission-checked internal interface. Wallet collection is post-settlement and
private; see [Auction wallet protection](auction-wallet-protection.md).

**Why:** The user requested automatic auction completion instead of manual
announcement commands, while preserving the existing economy.

**How to apply:** Recover persisted pending work on startup without resettling
already completed auctions or blindly replaying uncertain Discord sends.
