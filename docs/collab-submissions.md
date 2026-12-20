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

## Collab Targets

The owner-managed target embed uses `alpha_collab_targets` and
`alpha_collab_target_settings`. Apply `docs/sql/alpha-collab-targets.sql` before
using target controls. To remove legacy claim/edit-only columns from a database
that already ran the original setup script, apply
`docs/sql/alpha-collab-targets-remove-claims.sql`. It drops only
`claimed_by_user_id`. The `status_snapshot` column is retained because it can be
the only saved status for a target whose identity was changed by the removed
Edit Target feature; current Collab submissions still take precedence. Target
rows, links, contacts, statuses, message settings, Collab submissions, and
status history remain unchanged.

Only Discord user ID `1541106547990470762` can add or remove targets and see
per-target Remove Target buttons. The owner or members with Collab Manager
role `1510022601261711440` can open the private Update Targets view.
