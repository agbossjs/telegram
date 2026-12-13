# telegram

Telegram channel and listener for AGBoss HarnessDSL: inline approval buttons, threaded replies, signed webhooks and NAT-free polling over plain HTTPS, with no Telegram SDK. npm: @agboss/telegram.

```ts
import { Channel } from "@agboss/core";
import {
  TelegramApiClient,
  TelegramChannel,
  TelegramChannelOptions,
  TelegramNoticeMemory,
} from "@agboss/telegram";

// the transport half of a channel, bound to your target
@Channel({
  name: "refund-telegram",
  target: RefundApproval,
  ttl: hours(24),
  deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions],
})
class RefundTelegram extends TelegramChannel {}
```

List `TelegramSettings({ botToken })`, `TelegramApiClient`, `TelegramNoticeMemory` and `TelegramChannelOptions({ chatId })` in the application's `services`. The settings never print the token.

## Answers come back one of two ways

**Signed webhook** — `setWebhook` with a `secret_token` (16 to 256 of `A-Za-z0-9_-`):

```ts
const listener = telegramWebhookListener(app, { secretToken });
http.createServer(listener.handler).listen(8080);
// on shutdown: server.close(); await listener.settled(); await app.close();
```

A request without the exact `X-Telegram-Bot-Api-Secret-Token` is `401` before its body is read; the compare is constant time and fails closed. Telegram signs nothing else and stamps no time, so a redelivered update (the same `update_id`) is answered `200` and runs once.

**NAT-free `getUpdates`** — no inbound port, nothing to expose:

```ts
const polling = startTelegramPolling(app);
// on shutdown: await polling.stop(); await app.close();
```

Start it on every instance. One instance holds a single leader slot in the application's `RateLimitRepository` (a 15 s lease renewed every 5 s, keyed by a digest of the token) and polls; the others stand by, so a rolling deploy makes zero `409 Conflict` calls. `stop()` aborts the long poll in flight, waits for the update being handled, confirms the offset and frees the slot at once. Delete a webhook before polling.

## What a person can do

- Tap **Approve** or **Reject** (or a choice you add: `TelegramChannelOptions({ choices: [{ key, label, decision }] })`).
- Reply to the card in a thread: the text goes to the pause's `@ChannelInterpreter` as `app.resume({ pauseId, reply })`.

The person is `PauseActor { id: String(from.id) }`; the pause's `permitAnswer` decides whether they may answer (a refusal is `403` and a toast, nothing recorded). A button carries `agb:<action>:<22-char pause id>` (28 bytes of Telegram's 64) and nothing else: the tenant is read from the pause itself, so a button cannot answer another tenant's pause.

## Cards

The card shows the tool call and its input (escaped, truncated), and is edited, once per `deliveryId`, when the pause closes (`Approved`, `Rejected`, `Expired`, `Cancelled`, ...), gets a new deadline, is about to expire or is reassigned. An edit that changes nothing (`message is not modified`) counts as done. A send with `ask.replaces` takes the replaced card's buttons off.

## Offset and duplicates

The offset lives at Telegram: the poller asks for `offset = update_id + 1` only after the update has been handled, so a restart or a new leader is served exactly the updates not yet confirmed. An update served twice is harmless — its pause is closed and the handler says so.

## Limits

- A notice edits the card its `externalRef` (`chat:message`, as `send` returned it) names, on any pod; a pause with no ref is a no-op (logged at debug when the channel is given a `TelegramLog`). The per-pod `TelegramNoticeMemory` only dedupes by `deliveryId` and remembers the cards a replacing `send` takes the buttons off (its ask names the old pause by id alone).
- Needs `@agboss/core` `0.1.3`.
