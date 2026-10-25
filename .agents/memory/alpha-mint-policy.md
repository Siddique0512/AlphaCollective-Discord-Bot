---
name: AlphaCollective mint alert policy
description: User's network, source and low-activity exclusions for community mint alerts
---

The user wants OpenSea-backed mint discovery for Ethereum, Robinhood Chain and
Ink. In their words: “don't send any suspicious mint that only have 2-3 offers
and also don't send when the trading is disabled”.

Mint alerts must wait a random 15–30 minutes between sends, with persistent
24-hour collection duplicate protection. Do not display the collection contract
or “One alert per collection/network” footer text. Wallet history must be
verifiable, otherwise display “Insufficient wallet history”. Exclude known rugged
and inactive projects, and skip alerts when reliable recent activity data is
unavailable.

The user requires fail-closed quality filtering: no critical risk flags and all
mandatory safety checks passed before any public
alert. Essential missing or contradictory evidence must reject or require manual
review, never imply safety. Prefer fewer high-confidence alerts. Never describe
results as 100% scam-free. The owner explicitly removed the mint quality settings,
configure and review slash menus; do not re-register them. Preserve the shared
quality engine, stored policies and audits despite removing that command UI.

Mint alerts must use the actual verified initial mint start in UTC and reject
mints older than 48 hours (exactly 48 hours passes). Never substitute collection
creation, first detection or a newly opened public stage; unknown starts must
not trigger automatic alerts.

**Why:** The user specified these exclusions and pacing rules to reduce spam and
avoid low-activity, misleading or non-tradable alerts. Offer counts alone are not
evidence a collection is safe.

**How to apply the quality rule:** Do not relax evidence gates just because
current data providers cannot cover all three networks. Clearly disclose when
that means no automatic alerts can pass. Manual review is a hold, not permission
to bypass essential checks.

**How to apply:** Preserve these exclusions when changing detection providers or
eligibility rules. Never describe passing the offer threshold as scam screening
or invent grades, wallet performance, live mint destinations or supply caps to
match the reference screenshot. Follow the delivery/recovery limits documented
in `docs/mint-alerts.md` before changing duplicate-alert behavior.
