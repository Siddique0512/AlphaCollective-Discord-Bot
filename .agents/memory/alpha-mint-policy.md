---
name: AlphaCollective mint alert policy
description: User's network, source and low-activity exclusions for community mint alerts
---

The user wants OpenSea-backed mint discovery for Ethereum, Robinhood Chain and
Ink. In their words: “don't send any suspicious mint that only have 2-3 offers
and also don't send when the trading is disabled”.

**Why:** The user specified these exclusions to avoid low-activity and
non-tradable alerts. Offer counts alone are not evidence a collection is safe.

**How to apply:** Preserve these exclusions when changing detection providers or
eligibility rules. Never describe passing the offer threshold as scam screening
or invent grades, wallet performance, live mint destinations or supply caps to
match the reference screenshot. Follow the delivery/recovery limits documented
in `docs/mint-alerts.md` before changing duplicate-alert behavior.
