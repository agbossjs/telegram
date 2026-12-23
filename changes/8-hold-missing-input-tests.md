---
section: Changed
issue: 8
---

**The ask for a missing input is tested end to end** (agbossjs/telegram#8, agbossjs/agboss#1571, #1628): a channel of the core's `HoldMissingInputTask` renders the node and every expected field (slot, shape, producers) in its card, and a person's free-text reply to the card resumes the pause by the webhook and by polling, for the pause's interpreter to read. No change to the package.
