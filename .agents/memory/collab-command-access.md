---
name: Collab command access
description: Authorization rule for the AlphaCollective Collab slash commands.
---

All three commands — `/submitcollab`, `/collabstatus`, and `/checkifcmreachedout` — require either the Collab Manager role `1510022601261711440` or a moderation permission recognized by the bot's existing staff permission check.

**Why:** the user explicitly clarified this access policy after the audit.

**How to apply:** enforce the rule server-side in each command handler; do not make `/submitcollab` public in this bot.
