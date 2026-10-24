---
name: AlphaCollective hosting handoff
description: Why first publishing needs an explicit frozen-economy handoff
---

Treat the current development economy as real community data, not disposable test data. First publishing must preserve the whole economy, including history and unsettled work, not just account balances.

**Why:** The bot was already serving Discord from development before always-on hosting was prepared. Separate development and production databases cannot share the same-database gateway lock.

**How to apply:** Follow the cutover runbook in `docs/always-on-hosting.md`; stop and disable the development gateway before copying data. Do not publish until the user confirms. Later development needs its own Discord application and test guild.
