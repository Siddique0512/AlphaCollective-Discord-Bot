---
name: Auction banner source
description: Use the saved auction image for results; never replace it with an automatic X banner
---

Winner announcements and winning-bid details must reuse the exact image URL
saved in that auction's `image` field. Do not fetch a banner from X, require an
X token, or ask the owner to provide the image again for the results.

**Why:** The user explicitly chose the original auction image rather than the
previous automatic-X approach.

**How to apply:** Reload the correct auction record after restarts; do not use
a shared latest-project banner. If the image is missing or unusable, send the
announcement without an image, but retain the saved database value.
