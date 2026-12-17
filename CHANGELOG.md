# Changelog

## [0.1.3] — 2026-12-17

### Changed

- **Notices edit the card by the event's `externalRef`, on any pod** (agbossjs/telegram#3, agbossjs/agboss#1565): `TelegramChannel` reads
  the `chat:message` the core tells every notice with and edits that card, so a pod that did not send it no longer
  leaves the edit to another pod; a notice with no (or an unreadable) ref is a no-op, logged at debug through an optional
  `TelegramLog` (a fourth constructor argument). `TelegramNoticeMemory` keeps only the `deliveryId` dedupe and the cards a
  replacing `send` takes the buttons off. Needs `@agboss/core` with #1565. The contract suite runs with `secretHeader`, the
  binding check and the second-pod cases.
- **`@agboss/telegram` is published to npm** (agbossjs/telegram#4, agbossjs/agboss#1535): the package is no longer `private`, CI and a release workflow
  (a tag `telegram-vX.Y.Z` publishes with provenance after the release plan and a green CI on that commit) are in the repository,
  and `@agboss/core` is the published 0.1.3 from npm (peer `^0.1.3`, devDependency `0.1.3`), no longer a tarball of `main`.

### Added

- **`@agboss/telegram`: the Telegram channel and listener** (agbossjs/telegram#1): `TelegramChannel` sends a pause as a card with inline Approve and Reject buttons (and your own choices) and edits it once per `deliveryId` as the pause closes, expires, changes deadline or is reassigned; `ask.replaces` takes the old card's buttons off. Answers come back two ways, both over plain HTTPS with no Telegram SDK: `telegramWebhookListener(app, { secretToken })` — a request without the exact `X-Telegram-Bot-Api-Secret-Token` is `401` and nothing is read or run — and `startTelegramPolling(app)`, which needs no inbound port and holds one leader slot in the application's `RateLimitRepository`, so a rolling deploy never makes Telegram answer `409 Conflict`. A button's `callback_data` (`agb:<action>:<22-char id>`, 28 bytes) names only the pause; its tenant is read from the pause, its actor is Telegram's own `from.id`, and a threaded reply to a card is read by the pause's `@ChannelInterpreter`. Passes `channelTransportContract`. Needs `@agboss/core` 0.1.3.
