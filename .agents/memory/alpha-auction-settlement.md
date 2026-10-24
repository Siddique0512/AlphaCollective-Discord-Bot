---
name: Alpha$ auction settlement
description: User-specified economic rules for AlphaCollective whitelist auctions.
---

Auction bids reserve the full bid while active. Losing, cancelled, and withdrawn bids are returned. Winning bids are charged in full; the configured percentage is burned and the remainder is credited to the persistent server Treasury. The default split is 40% burn and 60% Treasury. Burn amounts round down to whole Alpha$, with the remainder assigned to Treasury so the two amounts always equal the winning bid. Settled winners are recorded and shown as awarded the configured spot type.

**Why:** The user explicitly specified this settlement model and the 200 Alpha$ example (80 burned, 120 to Treasury).

**How to apply:** Keep settlement atomic and idempotent. Do not refund winning bids or credit auction creators; only winning bids create Treasury and burn transactions.
