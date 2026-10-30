# Raid entries privacy and raider leaderboard

## Staff-only entry review

Public raid announcements keep the `Verify Completion` button. They do not include a `View Entries` control. Staff with the raid moderation permission set can run `/raid submition raid_id:<ID>` (or the retained `/raid submissions` alias) to view that raid's entries privately. The permission check is repeated by the slash-command handler and by every legacy entries/page button handler. Approval and rejection controls remain on the private staff response; legacy public messages are never edited to reveal proof data.

The permission set is Administrator, Manage Server, Manage Messages, or Moderate Members. These same moderation permissions gate raid creation, edit, end, and submission review.

## `/raids leaderboard`

The command reports the top 100 participants for one configured Discord server. Its rolling calendar window is computed in UTC when each response is generated:

- Start: current UTC calendar date/time minus three calendar months, inclusive.
- If the target month does not contain the current day, use that target month's final day while preserving UTC time and milliseconds.
- End: the generation timestamp, exclusive.
- The exact ISO UTC start and end are shown in every page.

For example, a response generated at `2026-10-26T17:00:00.000Z` includes activity from `2026-07-26T17:00:00.000Z` through, but not including, the generation timestamp.

### Column sources

- **Participated Raids:** distinct `raid_id` values in `alpha_raid_submissions` for the server and original `submitted_at` within the window. The database's unique `(raid_id, user_id)` key makes the first accepted entry the single participation record.
- **Approved Raids:** those participation records whose current state is `approved` or `reward_paid`. Review decisions remain in `alpha_raid_submission_events`; a later decision does not move the participation out of the original submission-time window.
- **Rejected Raids:** those participation records whose current state is `rejected`, attributed to the original `submitted_at`.
- **Total Alpha$ Earned — All Activities:** positive credited rewards in `alpha_chat_reward_messages` plus `alpha_raid_rewards`, by their credit-record timestamps. Both sources are committed atomically with the Alpha$ balance transaction, and their message/submission keys prevent duplicate awards. The current source audit found these as the bot's earning paths. Owner/admin balance adjustments and transfers are recorded separately in `alpha_balance_transactions` and are intentionally excluded; pending raid entries have no reward row and are excluded. Future earning systems must add an equally durable, idempotent source record and be explicitly included here.

Resubmission does not create another attempt today: the unique member/raid key rejects a second proof submission. It does not replace the original timestamp or proof. Pending, approved/reward-paid, and rejected entries remain represented by that one participation record; decision history stays in the event table. There is no separate proof-edit/resubmission workflow.

Results are computed in one parameterized, server-scoped SQL query. Rank order is participation count descending, approved count descending, actual earned Alpha$ descending, then Discord user ID ascending for a stable tie-break. The response uses 10 rows per page, caps at 100, includes all six requested columns, and never includes proof links or staff notes. The page controls are limited to the invoking user.

## Schema impact

No records, balances, sequences, or existing raid IDs are rewritten. The application schema declares two additive lookup indexes:

- `(guild_id, submitted_at)` on `alpha_raid_submissions`.
- `(guild_id, created_at)` on `alpha_chat_reward_messages`.

The existing raid-reward index on `(guild_id, created_at)` is reused. No database migration was executed while implementing this feature; the two new indexes will be applied through the project's normal schema/deployment flow when approved.
