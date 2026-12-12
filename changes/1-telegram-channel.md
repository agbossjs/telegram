---
section: Added
issue: 1
---

**`@agboss/telegram`: the Telegram channel and listener** (agbossjs/telegram#1): `TelegramChannel` sends a pause as a card with inline Approve and Reject buttons (and your own choices) and edits it once per `deliveryId` as the pause closes, expires, changes deadline or is reassigned; `ask.replaces` takes the old card's buttons off. Answers come back two ways, both over plain HTTPS with no Telegram SDK: `telegramWebhookListener(app, { secretToken })` — a request without the exact `X-Telegram-Bot-Api-Secret-Token` is `401` and nothing is read or run — and `startTelegramPolling(app)`, which needs no inbound port and holds one leader slot in the application's `RateLimitRepository`, so a rolling deploy never makes Telegram answer `409 Conflict`. A button's `callback_data` (`agb:<action>:<22-char id>`, 28 bytes) names only the pause; its tenant is read from the pause, its actor is Telegram's own `from.id`, and a threaded reply to a card is read by the pause's `@ChannelInterpreter`. Passes `channelTransportContract`. Needs `@agboss/core` 0.1.3.
