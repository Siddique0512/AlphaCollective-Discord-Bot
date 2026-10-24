---
name: Discord command comparisons
description: Avoid false mismatches when comparing Discord REST registrations with nested builders
---

JSON-serialize and parse the expected command payload before comparing it with
Discord REST output. Normalize omitted optional defaults such as false required
flags and null/undefined default permissions.

**Why:** Nested discord.js subcommand builders can emit their type through JSON
serialization rather than enumerable properties. Traversing Object.entries first
can incorrectly report missing types and deployment drift on a matching command.

**How to apply:** Use read-only REST GETs for inventories. Compare serialized
payloads before proposing repairs; a comparison artifact is not authorization to
re-register or delete a command.
