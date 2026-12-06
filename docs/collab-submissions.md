# Collab submissions

The Collab feature uses two feature-owned tables:

- `alpha_collab_submissions`
- `alpha_collab_status_history`

Apply `docs/sql/alpha-collabs.sql` to the existing PostgreSQL database before
enabling the Collab commands. The bot does not run migrations at startup. The
script is additive and does not touch Alpha$, wallets, marketplace, raids, or
other bot tables.

Set `COLLAB_SUBMISSIONS_CHANNEL_ID` to the dedicated submissions channel. The
selected channel is `1578778236068823163`; the bot does not guess a channel.

`/submitcollab`, `/collabstatus`, and `/checkifcmreachedout` require the
Collab Manager role (`1510022601261711440`) or moderation permissions recognized
by the existing staff permission check. Status choices are private and are
recorded separately without editing the public submission message. Only the
original submitter can change their submission status.

`/deletecollabsinformation` is restricted to Discord user ID
`1541106547990470762`, requires confirmation, and deletes only Collab
submission records; the database foreign key removes associated status history.
