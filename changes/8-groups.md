---
section: Added
issue: 8
---

**A pause can be assigned to a Telegram group, and one bot can serve every tenant** (agbossjs/telegram#8, agbossjs/agboss#1628): `{ group: "-1001234567890" }` sends the card to that chat, and an answer counts when Telegram says it came from there. A plain text is always a person. A group by its name fails at the ask. `telegramWebhookListener` and `startTelegramPolling` take `allTenants: true`, for an application with a `tenantContext`; there one of `tenantId` and `allTenants` is needed, or the core refuses the lookup. Needs the core of agbossjs/agboss#1832.
