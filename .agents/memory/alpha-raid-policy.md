---
name: Alpha$ raid policy
description: User-selected reward funding and verification rules for AlphaCollective raids.
---

Raid rewards mint new Alpha$ only after staff approval, and the configured total reward pool is a hard cap for that raid. Each raid selects its own Like, Comment, and/or Repost task combination and asks only for relevant proof. A submitted URL or X username alone is never proof of completion. Until X API access is connected and verified as sufficient, staff must manually check the original post, reply/repost relationship, member identity, and required engagement before approval. Staff moderation buttons require Discord moderation permissions. Each raid is publicly posted to its selected channel; proof links and decision controls remain staff-only, and decision notifications go by DM.

**Why:** The user selected newly minted Alpha$ per approved reward, accepted staff review when automated X verification is unavailable, and requested configurable Like/Comment/Repost tasks, public raid announcements, private proof review, and member notifications.

**How to apply:** Keep approval, balance credit, reward ledger entry, and pool decrement atomic and idempotent. Do not pay pending or rejected claims, do not expose proof links in member-facing views, and do not claim URL parsing proves authorship or task completion. Prefer button-based review over separate review/approve/reject slash commands.
