---
name: Railway deployment scope
description: The user's standing scope for AlphaCollective hosting.
---

The user wants AlphaCollective hosted on Railway as a Discord bot worker only. They do not want a website, frontend, dashboard, landing page, Vite app, or HTTP API deployed.

**Why:** The user explicitly said the only hosted deliverable should be the always-on Discord bot worker.

**How to apply:** Keep bot commands, economy, database schemas/data, and business rules intact. Exclude confirmed website-only components from the Railway production package; do not add a web server or health endpoint just for Railway.
