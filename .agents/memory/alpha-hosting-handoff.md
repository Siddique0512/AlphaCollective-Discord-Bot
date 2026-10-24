---
name: AlphaCollective hosting handoff
description: Why first publishing needs an explicit frozen-economy handoff
---

Treat the current development economy as real community data, not disposable test data. First publishing must preserve the whole economy, including history and unsettled work, not just account balances.

**Why:** The bot was already serving Discord from development before always-on hosting was prepared. Separate development and production databases cannot share the same-database gateway lock.

**How to apply:** Follow the cutover runbook in `docs/always-on-hosting.md`; stop and disable the development gateway before copying data. Do not publish until the user confirms. Later development needs its own Discord application and test guild.

Compare the frozen full-data copy before enabling the production gateway, not
after it starts processing overdue auctions or raids. Use an approved standby
handoff and require a demonstrated backup restore before cutover.

**Why:** Startup background tasks can legitimately change the copied economy,
making a later comparison with the frozen source misleading.

Orihost Tier 3 is also a preparation target, not authorization to deploy, purchase,
move data, or shut down Replit. Keep Replit intact until a separately approved
exclusive-gateway handoff. Provider/runtime and database-access questions are in
`docs/orihost-tier-3.md`.

**Why:** The user requested compatibility preparation while preserving all existing
features/data and explicitly prohibited deployment, purchases, or shutting down Replit.

Keep infrastructure readiness separate from exclusive Discord gateway ownership
during Reserved VM replacement.

**Why:** Replit keeps the old VM running until the candidate passes its health
probe. Requiring gateway ownership before serving that probe can deadlock a
republish: the old owner cannot stop until the candidate is ready, while the
candidate cannot obtain the old owner's lock. Runtime logs may be unavailable,
so distinguish this confirmed design risk from an unobserved startup exception.

**How to apply:** Allow candidate health readiness while it waits for exclusive
ownership; never remove the lock, connect another gateway while waiting, or
interpret HTTP readiness as evidence the bot is connected to Discord.
