---
name: Database schema diff safety
description: Existing economy schema drift and unsafe sequence proposals from filtered Drizzle pushes
---

Do not force whole-schema pushes or assume a Drizzle `tablesFilter` confines
sequence changes to the selected tables. This project's current tooling has
proposed unrelated Treasury primary-key changes and dependent economy sequence
removals even when adding only mint quality tables.

**Why:** A normal push stopped for a data-loss confirmation. A filtered push
created additive tables but then attempted to drop an unrelated dependent
sequence; PostgreSQL blocked the drop. Filtering tables did not isolate sequence
introspection. A failed push can therefore still have applied earlier additive
statements.

**How to apply:** Inspect actual schema after an interrupted push before retrying.
Never use `--force` or `CASCADE` to get past these warnings. Review all generated
SQL and preserve existing keys, sequence values, relationships and records.
Resolve schema representation drift separately with explicit, non-destructive
scope. Production schema changes must go through the reviewed Publish flow,
never application startup DDL or copying development data over live records.

Verify a feature's storage prerequisites against the actual target schema even
when the published build and unit tests pass.

**Why:** Prepared temporary test schemas can hide an unapplied production
migration; a wallet-enabled bid can fail although form serialization succeeds.

**How to apply:** Include missing-schema regressions and a read-only target
readiness check. Never auto-migrate or accept incomplete financial records to
make an unprepared deployment appear functional.
