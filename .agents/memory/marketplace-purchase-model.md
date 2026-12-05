---
name: Marketplace purchase model
description: Product rule for AlphaCollective Marketplace purchases and wallet data.
---

AlphaCollective Marketplace purchases use the member's Alpha$ balance and do not ask for wallet submission or connection. Preserve existing marketplace wallet values and historical records for prior transactions.

**Why:** the user explicitly requested balance-only purchases while preserving existing marketplace data.

**How to apply:** Keep the public Marketplace flow wallet-free. Schema changes must retain existing wallet values and all purchase, balance, and transaction history.
