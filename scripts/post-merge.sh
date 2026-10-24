#!/bin/bash
set -euo pipefail
pnpm install --frozen-lockfile
# Hosting merges must not implicitly push schema changes into the live economy.
# Reviewed development schema changes are a separate, explicit operation.
