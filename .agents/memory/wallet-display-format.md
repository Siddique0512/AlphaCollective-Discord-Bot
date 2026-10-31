---
name: Wallet display format
description: AlphaCollective wallet addresses should remain complete and easy to copy in bot displays.
---

For Discord output, show the complete wallet address in inline code rather than truncating it. Preserve any existing explorer link by making the full code-formatted address its link text. Keep wallet views behind their existing permission checks. In spreadsheet exports, retain the complete address as a cell value.

**Why:** the user specified complete, copyable addresses for wallet displays.

**How to apply:** when adding or changing a wallet display, show the full address and preserve the existing privacy boundary; do not expose private wallets in public messages.
