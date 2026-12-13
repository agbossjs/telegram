---
section: Changed
issue: 1565
---

**Notices edit the card by the event's `externalRef`, on any pod** (agbossjs/agboss#1565): `TelegramChannel` reads
the `chat:message` the core tells every notice with and edits that card, so a pod that did not send it no longer
leaves the edit to another pod; a notice with no (or an unreadable) ref is a no-op, logged at debug through an optional
`TelegramLog` (a fourth constructor argument). `TelegramNoticeMemory` keeps only the `deliveryId` dedupe and the cards a
replacing `send` takes the buttons off. Needs `@agboss/core` with #1565. The contract suite runs with `secretHeader`, the
binding check and the second-pod cases.
