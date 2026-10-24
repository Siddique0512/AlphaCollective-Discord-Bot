---
name: Alpha$ raid policy
description: User-selected reward funding and verification rules for AlphaCollective raids.
---

Raid rewards mint new Alpha$ only after staff approval, and the configured total reward pool is a hard cap for that raid. A submitted URL alone is never proof of completion. Until X API access is connected and verified as sufficient, staff must manually check the original post, reply relationship, member identity, and LIKE+COMMENT task before approval. Staff actions use Manage Server permission.

**Why:** The user selected newly minted Alpha$ per approved reward and accepted staff review when automated X verification is unavailable.

**How to apply:** Keep approval, balance credit, reward ledger entry, and pool decrement atomic and idempotent. Do not pay pending or rejected claims, and do not claim URL parsing proves authorship or task completion.
