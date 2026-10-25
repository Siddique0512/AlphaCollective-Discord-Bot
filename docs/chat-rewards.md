# Alpha$ chat rewards

Chat rewards use the existing Alpha$ balances and transaction history. They do
not create a separate currency or modify auction reservations.

| Channel | Discord channel ID | Reward |
| --- | --- | --- |
| General Chat | `1505079951676801132` | 1 Alpha$ for every 5 valid messages |
| Alpha Chat | `1510311541403287593` | 1 Alpha$ for every 3 valid messages |
| Alpha Wins | `1510671295401033738` | 2 Alpha$ for every valid message |

The IDs, including Alpha Wins, were confirmed using the configured Discord
server's channel list, not inferred from names.

## What counts

- A new member message in one of these exact channels in the configured server.
- At least 15 Unicode characters after trimming surrounding whitespace.
- Bots, webhooks, system messages, DMs, and messages elsewhere are ignored.
- Edits do not generate rewards. Repeated delivery of the same Discord message
  ID cannot increment progress or pay again.
- No historical backfill or catch-up for messages missed while the bot is
  offline, unable to read the channel, or unable to save to PostgreSQL.
- There is no additional content-based spam filter: distinct qualifying message
  IDs count even if their text is identical.

## Persistence and financial integrity

Two additive tables track unspent progress per server/member/channel and the
processed message IDs. Message bodies are not stored. Do not purge the message
ID journal without a separately reviewed replay policy.

Every qualifying message uses one transaction. Its journal entry, progress,
reward credit, and existing balance transaction log either commit together or
roll back together. Database uniqueness prevents duplicate messages, while row
locks prevent concurrent messages from losing progress or overwriting credits.

Unused progress is retained. For example, 7 General Chat messages earn 1 Alpha$
and leave 2 messages toward the next reward. Channel progress stays separate.
There is no daily reset. Previously earned balances are not reset.

The existing maximum balance also includes funds reserved by auction bids.
If that limit or a database error prevents a credit, the entire transaction
rolls back and an operational error is logged without message contents.

## Release requirements

1. Discord Developer Portal → the existing application → Bot → Privileged
   Gateway Intents → Message Content Intent must be enabled. The gateway also
   requests Guild Messages. The application was read-only checked and its
   Message Content Intent is already enabled.
2. The bot must have View Channel permission for the three channels. No channel
   message or reward DM is sent by this feature.
3. The new development tables must reach production through the reviewed
   Replit Publish schema-diff flow after approval. Do not add startup DDL,
   copy development data over production, or force unrelated schema changes.
4. Missing chat storage disables only chat rewards and logs a warning; it does
   not intentionally disable existing commands.
5. Keep development's gateway disabled while production owns the Discord bot.

Shutdown detaches the message listener and waits for in-flight reward
transactions before releasing the gateway lock and closing the database pool.

## Verification

The chat tests cover exact rates, character boundaries, independent users and
channels, ignored events, concurrent duplicate deliveries and new messages,
atomic failure/retry, reserved balance limits, listener shutdown, missing
storage, and persistence/replay using a separate Node process.

Database tests use a uniquely named scratch schema and their own sequences,
then remove only those test fixtures. They never send Discord messages.
