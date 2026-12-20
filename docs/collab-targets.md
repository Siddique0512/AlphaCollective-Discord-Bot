# Collab targets

`/collab target setup` is restricted in the interaction handler to Discord user
`1541106547990470762`. It creates or updates one target embed for the configured
server. Its Add Target modal accepts up to 20 numbered or unnumbered X profile
links, with an optional per-line contact such as
`| Discord: <@123456789012345678>` or `| X: @handle`.

The target list is separate from Collab submissions. It reads the newest
submission status for each project and removes a project when any submission
records `completed`. Add requests skip projects that already have a completed
submission. Public message IDs and a pending old-message reference are stored
so channel moves can remove the former post and restarts edit, rather than
recreate, the target embed.

Before enabling this feature against a database, review and apply
`docs/sql/alpha-collab-targets.sql` through the project's approved schema-change
process. The bot does not run schema migrations at startup. Until the two new
tables exist, the bot keeps existing commands running and target operations
report that they could not be completed.
