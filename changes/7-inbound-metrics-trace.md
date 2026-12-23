---
section: Added
issue: 7
---

**The webhook and the poller report every delivery, and the webhook continues the caller's trace** (agbossjs/telegram#7, agbossjs/agboss#1612, #1611, #1628): each delivery is told to the application's meter once through `reportChannelInbound` (`accepted`, `duplicate`, `ignored`, `unauthorized` or `failed`, with the seconds it took — never a text, an id or a person; the channel's name is the new `channel` option of `telegramWebhookListener` and `startTelegramPolling`, default `"telegram"`), an update the poller tries again counting once. A `traceparent` / `tracestate` request header (Telegram sends none; a proxy or collector may) is handed to `app.enqueueResume` as `traceContext`, so the resume joins that trace.
