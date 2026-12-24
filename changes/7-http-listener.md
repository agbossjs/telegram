---
section: Breaking
issue: 7
---

**The webhook listener is mounted by `@agboss/core/http` as it is** (agbossjs/telegram#7, agbossjs/agboss#1617, #1628): `telegramWebhookListener` returns `{ kind: "node-http", handle, settled }`, so an application served by the core's HTTP adapter lists it in `webhooks` with no wrapper. `handler` is now `handle`, and the `handle` that took a request and gave its status is now `statusOf`. `settled()` covers the work that outlives its answer, a message to a person included, and the adapter's drain waits for it.
