---
section: Breaking
issue: 8
---

**A pause can be assigned to a Telegram group, and one bot can serve every tenant** (agbossjs/telegram#8, agbossjs/agboss#1628): `{ group: "-1001234567890" }` sends the card to that chat, and an answer counts when Telegram says it came from there. A plain text is always a person. A group by its name fails at the ask. `telegramWebhookListener` and `startTelegramPolling` take `allTenants: true`, for an application with a `tenantContext`; there one of `tenantId` and `allTenants` is needed, or neither starts. In a public group everybody who can act there can approve: use a private group or named people. At the start the bot warns (`telegram.public-chat`) of its default chat and of the groups in `allowedChatIds` that are public. Migration: in an application with a `tenantContext`, name the tenants.
