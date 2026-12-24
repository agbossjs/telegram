---
section: Breaking
issue: 8
---

**`telegramWebhookListener` and `startTelegramPolling` need `channel`, the name of the `@Channel` whose cards the bot posts** (agbossjs/telegram#8, agbossjs/agboss#1628): only pauses asked through it are answered, and the inbound metric names it (it was `telegram` when absent). Without it a tap or a reply could reach a pause of another bot, for message numbers of private chats repeat across bots. The options of `startTelegramPolling` are no longer optional. In the metric, a tap or a reply to a pause that is already answered is a `duplicate` (it was `ignored`), as in the other channels; to one closed otherwise it stays `ignored`. Migration: pass `channel`.
