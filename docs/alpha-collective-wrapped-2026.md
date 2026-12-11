# AlphaCollective Wrapped 2026

## Usage and access

Run `/wrapped generate` in the configured AlphaCollective server. Only members
with the Discord **Administrator** permission can run it; the command checks
that permission again in the handler. The response and its files are
ephemeral/private.

The optional `as_of_date` value is an inclusive calendar date in 2026, formatted
as `YYYY-MM-DD`. When omitted, the bot uses the current UTC date (clamped to
2026). The configured `ALPHA_WRAPPED_TIMEZONE` must be an IANA timezone for
Night Owls; if unset, the default is `UTC`.

The bot returns a ZIP containing individual 1080×1350 PNG pages, a JSON source
manifest, and this run's detailed methodology. It also attaches the overview
PNG separately. The renderer uses the AlphaCollective shield mark cropped from
the project's provided AlphaCollective brand artwork and colors present in that
mark: black `#000000`, red `#E90000`, silver `#D8D8D8`, and white `#FFFFFF`.
It does not use Imperial Alpha branding.

This command performs read-only database queries. It does not create tables,
change balances, edit existing records, or store generated exports.

## Image pages

The pack includes a community overview, Chat Legends, Alpha Hunters, Wins Wall,
Event Warriors, GM Champions, Night Owls, Rising Stars, Community Connections,
All-Year Members, Community MVPs, and a data-coverage page. Raid, Alpha$,
auction, collab, and tracked launch-post pages are included only when their
source can be read. There is no giveaway page because the inspected application
schema has no giveaway participation or winner ledger.

Every page uses source state labels. **Unavailable** means the source could not
be read or does not exist; it is never rendered as zero. **Partial coverage**
means the reported number is observed data only and must not be treated as a
complete annual total. The ZIP manifest and methodology include source,
coverage, exclusions, and confidence for each metric.

## Metric definitions and sources

| Metric | Source and definition | Important limits |
| --- | --- | --- |
| Human messages / Chat Legends | Retained human messages read from standard guild text and announcement channels. One Discord message ID counts once. | Excludes bots, webhooks, system posts, deleted messages, threads, forums, media posts, inaccessible channels, and messages outside the period. Per-channel history is capped at 30,000 messages and the run is capped at 200,000 messages total. Channel permission failures and caps mark the result partial. |
| Alpha Hunters | Human messages in Alpha Chat, channel `1510311541403287593`. | Same history limits; unavailable if that channel cannot be found or read. |
| Wins Wall / Wins Shared | Human messages in Alpha Wins, channel `1510671295401033738`. | This counts messages in that channel, not a semantic interpretation of each post as a unique win. |
| Event Warriors / Event proofs | `public.alpha_raid_submissions`, grouped by submitter. All statuses count as proof submissions; `approved` and `reward_paid` are separately shown as approved completions. Active event days use the configured timezone. | Does not infer proofs from chat messages. |
| Alpha$ earned | Sum of positive recorded chat reward credits in `alpha_chat_reward_messages.reward` and raid reward credits in `alpha_raid_rewards.amount`. | Not current balance, manual adjustment, refund, transfer, or auction reservation. These are actual reward credits recorded by the bot. |
| Auction participation and wins | `alpha_auction_bids` joined to `alpha_auctions`; each unique user-auction bid row is one participation, and wins use settled `won` records. | A raised bid does not create another participation row. Only stored bid and auction records are counted. |
| Collab contributions | `alpha_collab_submissions` grouped by original `submitter_user_id` and creation time. | Status changes are not counted as new submissions. |
| Tracked launch posts | Recorded destination message IDs in `alpha_tessera_daily_mint_posts` plus project announcement IDs in `alpha_tessera_mints`. | These are verified Tessera announcement records, not every AlphaCollective post or social-media drop. |
| GM Champions | Retrieved message content beginning with exactly `GM` or `Good morning`, case-insensitive. | This is a narrow, transparent text rule; other greetings are not classified as GM. |
| Night Owls | Retrieved messages from 00:00 through 05:59 in `ALPHA_WRAPPED_TIMEZONE`. | Uses message timestamps and the configured IANA timezone. Defaults to UTC if unset. |
| Rising Stars | Current members with a 2026 Discord join date and at least one observed message; ranked by observed messages per elapsed day since joining. | Former members or unavailable historical join dates cannot be included. Incomplete roster/history makes this metric partial. |
| Community Connections | Discord reply references resolved to two different human authors in retrieved history. | Unresolved, deleted, bot, or unavailable reply targets are omitted. |
| All-Year Members | At least one observed message in every UTC calendar month of 2026. | Unavailable before the final day of 2026. A final result is still partial if message history is partial. |
| Community MVPs | Equal-weight mean of percentile ranks across available components: messages, event proofs, earned Alpha$, auction wins, and collab submissions. | Missing sources are omitted for all members rather than treated as zero. Each available component contributes zero for members with no records. Ties resolve by display name and Discord user ID. |
| Giveaway participation | No source table or feature was found in the inspected application schema. | Unavailable; no values are inferred. Add timestamped participation/winner records before reporting this metric. |

## Member and privacy scope

The calculation includes all retrievable current server members, regardless of
role or Citizen status, plus human authors and attributed bot-record users who
are not in the current roster. Bots are excluded from human-member leaderboards.
When a profile cannot be resolved, the report uses “Unknown member” rather than
inventing a name. Current display names, usernames, and avatars are used when
Discord can provide them.

The collector reads only channels where the bot has both **View Channel** and
**Read Message History**. The bot also needs the Guild Members intent for the
current roster and the Message Content intent to classify GM messages. Discord
history retrieval respects the API's normal rate limits.

The export does not read or include linked X handles, wallet addresses, wallet
submissions, private account fields, or message bodies. Message text is held
only in memory while deriving counts and the narrow GM classification.

Discord history cannot restore deleted messages, inaccessible channels, or
messages older than the platform retains. The configured channel IDs and
permission state are checked during generation, not during this code change.
The first run should therefore be reviewed for the source states in the
manifest before anyone shares its totals as full-year results.

## Calendar handling

All reports start at `2026-01-01T00:00:00Z` and include the selected `as_of_date`
through its final millisecond. Database queries use an exclusive end timestamp
at midnight after that date. All-Year month membership uses UTC calendar months;
event active days and Night Owls use the configured timezone as documented
above.
