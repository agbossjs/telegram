---
section: Fixed
issue: 7
---

**An answer reaches only the pause of its own bot, and is never lost or tied to a run** (agbossjs/telegram#7, agbossjs/agboss#1628):

- With `channel` given, a tap or a reply answers only a pause asked through that `@Channel`. Two bots of one application can post cards with the same chat and message number, and a reply to one could answer the other's pause, in the other's tenant. A reply that fits more than one open pause answers none, and the person is told.
- Answers are recorded with `app.enqueueResume` and acknowledged when they are durable; a worker continues the run. `accepted` counts then, whatever the run does later. `telegramWebhookListener` and `startTelegramPolling` throw at the start when the application has no `enqueueResume`; there is no fallback to `app.resume`.
- The poller no longer sets an update aside after three attempts: it is never confirmed until its answer is recorded, it is asked for again after a growing wait of at most 30 seconds, and the updates after it are handled meanwhile. `telegram.update-dropped` is replaced by `telegram.update-held`.
- A redelivery that arrives while the first is handled ends as the first does; it was confirmed with `200` before the outcome was known.
- An answer the pause can never take (no interpreter, or not a valid decision) is acknowledged with `200` and told to the person; it was a `500` on every delivery. A person who may not answer is told so for a reply too.
