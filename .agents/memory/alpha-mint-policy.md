---
name: AlphaCollective mint alert policy
description: User's network, source and low-activity exclusions for community mint alerts
---

The user wants OpenSea-backed mint discovery for Ethereum, Robinhood Chain and
Ink. Require at least 3 verified active OpenSea offers and active listings worth
at least 3% of verified collection supply; prefer 5–10 offers. Require a live,
matching OpenSea mint drop, not merely a collection listing or another site's
mint.

Mint alerts must wait a random 15–30 minutes between sends, with persistent
24-hour collection duplicate protection. Do not display “One alert per
collection/network” footer text, mint-start time, countdown or stage timing.
Display the verified contract and exact offer/listing counts. Wallet history must
be verifiable, otherwise display “Insufficient wallet history”. Exclude known
rugged and inactive projects, and skip alerts when required OpenSea supply,
listing, offer, activity or live mint data is unavailable.

Alerts are automatic; do not require staff approval per alert. The 0–100 quality
score is informational with no minimum score cutoff, so a low score alone must
not block an otherwise eligible alert. Known critical risk flags, contradictory
identity, suspicious permissions, blocklist matches and verified market failures
still reject. Unknown optional risk evidence earns no points and must never be
described as safe or scam-free. The owner explicitly removed the mint quality
settings/configure/review slash menus; do not re-register them. Preserve the
shared quality engine, stored policies and audits despite removing that UI.

Mint alerts must use the actual verified initial mint start in UTC and reject
mints older than 48 hours (exactly 48 hours passes). Never substitute collection
creation, first detection or a newly opened public stage; unknown starts must
not trigger automatic alerts.

**Why:** The user specified automatic alerts with a low offer/listing threshold
and an informational score; hard OpenSea evidence still prevents unverified
links and fabricated marketplace statistics. Offer counts alone do not prove safety.

**How to apply the quality rule:** Apply the hard OpenSea mint, exact offer/listing,
supply, activity, age and known-risk checks before claiming a send slot. Never
add a minimum score or staff approval gate without a new user request.

**How to apply:** Preserve these exclusions when changing detection providers or
eligibility rules. Never describe passing the offer threshold as scam screening
or invent grades, wallet performance, live mint destinations or supply caps to
match the reference screenshot. Follow the delivery/recovery limits documented
in `docs/mint-alerts.md` before changing duplicate-alert behavior.

**Observed wallet-history provider limitation (2026-10-29):** Ethereum
Blockscout's V2 address token-transfer endpoint returned structured data in this
workspace. The Robinhood Chain Blockscout endpoint returned a Cloudflare challenge,
and OpenSea's account-events endpoint returned 404; neither is currently a
verified substitute for missing Robinhood wallet history.

**Why:** A blocked or unavailable history endpoint cannot substantiate a wallet
label, and a collection's current mint time does not prove early behavior across
prior launches.

**How to apply:** Use `Wallet` unless chain-specific evidence is available.
Do not label a wallet `Sniper` without verified launch-start evidence across
multiple launches; keep provider failures non-blocking for mint alerts.
