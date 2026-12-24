# @agboss/telegram

**Version 0.1.3 · Released 2026-12-17 · Maintained by [Pavel Ravvich](https://github.com/PavelRavvich)** · [What changed in 0.1.3](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/CHANGELOG.md)

## What is @agboss/telegram?

`@agboss/telegram` is the Telegram transport for [AGBoss](https://github.com/agbossjs/agboss), a typed language for agent harnesses (HarnessDSL) embedded in TypeScript and compiled to LangGraph. When an agent pauses for a human, the package sends the question to a Telegram chat as a card with inline buttons, keeps the card current, and brings the person's tap or threaded reply back as the pause's answer. It talks to the Bot API over plain HTTPS with no Telegram SDK.

What the package gives an application:

- **Cards.** `TelegramChannel` sends a pause as a card with Approve and Reject buttons and any buttons you add.
- **Two ways back.** A signed webhook (`telegramWebhookListener`) or `getUpdates` polling (`startTelegramPolling`).
- **One poller.** Polling holds a single leader slot, so instances of one bot never poll against each other.
- **Verified people.** The answering actor is Telegram's own `from.id`, never text from the button.

## What is new in @agboss/telegram 0.1.3?

`@agboss/telegram` 0.1.3 is the first release of the package on npm, so there is nothing to upgrade from. It passes the core's `channelTransportContract` on `@agboss/core` 0.1.3 and is the first version in which a notice edits the card named by the event's `externalRef`. The full list is in the [changelog](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/CHANGELOG.md).

- **Notices on any pod:** a notice edits the card its `externalRef` (`chat:message`, as `send` returned it) names, so a pod that did not send the card can still edit it.
- **No guessing:** a notice with no readable `externalRef` edits nothing and is logged at debug level when a `TelegramLog` is given.
- **Public package:** the package is no longer private, and CI and the release workflow are in the repository.

## How do I install @agboss/telegram?

`@agboss/telegram` installs from npm next to `@agboss/core`. Version 0.1.3 declares the peer dependency `@agboss/core` `^0.1.3`, has no runtime dependencies of its own, and runs on Node.js 22.16 or newer, as its [`package.json`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/package.json) states. You need a bot token from @BotFather and the id of a chat the bot can write to.

```sh
npm install @agboss/core @agboss/telegram
```

## How do I send a pause to Telegram?

To send a pause to Telegram, subclass `TelegramChannel` under `@Channel` and bind it to the pause target (a `@ToolApproval` or an `@ExternalTask`). The subclass lists the three classes `TelegramChannel` takes. Give the settings and the options as subclasses with a constructor of no parameters, since the container creates every class it is given (`provide(TelegramSettings, new TelegramSettings(…))` is refused), and list them with the client and the memory in the application's `services`. The settings print no token, and the options are checked once, when they are built.

```ts
import { Channel, Injectable } from "@agboss/core";
import type { ServiceEntry } from "@agboss/core";
import { hours } from "@agboss/core/units";
import {
  TelegramApiClient,
  TelegramChannel,
  TelegramChannelOptions,
  TelegramNoticeMemory,
  TelegramSettings,
} from "@agboss/telegram";
import { RefundApproval } from "./refund.tool-approval.js";

@Channel({
  name: "refund-telegram",
  description: "Asks a manager in Telegram",
  target: RefundApproval,
  ttl: hours(24),
  deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions],
})
export class RefundTelegram extends TelegramChannel {}

@Injectable({ effect: "pure" })
class BotSettings extends TelegramSettings {
  constructor() {
    super({ botToken: process.env.TELEGRAM_BOT_TOKEN ?? "" });
  }
}

@Injectable({ effect: "pure" })
class CardOptions extends TelegramChannelOptions {
  constructor() {
    super({ chatId: "-1001234567890" });
  }
}

export const telegramServices: ServiceEntry[] = [
  BotSettings,
  CardOptions,
  TelegramApiClient,
  TelegramNoticeMemory,
];
```

### Where does a card go?

A card goes to the first group the pause is assigned to, else to the first assignee that is a chat, else to the `chatId` of `TelegramChannelOptions`. To ask one person, assign their numeric user id: it is the id of their private chat with the bot too. To ask a group, assign `{ group: "-1001234567890" }`, the group's numeric id as text: the card goes there, and whoever answers in that chat may answer. A plain text is always a person, so a group's id without `{ group }` lets nobody answer, and a group by its name (`@refund_desk`) fails at the ask, because an answer never says that name. With several groups only the first gets the card, so the others cannot answer; a pause that is reassigned to another group keeps its card in the old chat, where it no longer answers. Assign one group for each pause, and ask again instead of reassigning to another chat. With none of the three, `send` throws `TelegramChannel: no chatId and no assignee that is a chat`. The card shows the tool call and its input (escaped, cut at 2,000 characters) and the deadline when there is one. Every part has a limit, so a card always fits Telegram's 4,096 characters.

The ask of the core's `HoldMissingInputTask` needs a value, so its card has one line per missing field, with what it means, says what to write (the core's own `expectedReply`: a plain value, or a JSON object of the missing fields) and has no Approve and Reject. The core reads such a reply without a model; one that nobody can read is answered with what it waits for.

### How do I add buttons besides Approve and Reject?

Give `TelegramChannelOptions` a `choices` list. Each choice has a `key` (1 to 35 of `A-Za-z0-9_-`, unique), a `label` and the `decision` that `app.enqueueResume` answers the pause with. Each choice is one more row under Approve and Reject. The same list must also be passed as `choices` to `telegramWebhookListener` or `startTelegramPolling`; a tap on a choice those do not know is answered "This button is not valid." and ignored.

```ts
import { TelegramChannelOptions } from "@agboss/telegram";

export const choices = [{ key: "hold", label: "Hold", decision: { approved: false, reason: "hold" } }];
export const options = new TelegramChannelOptions({ chatId: "@refund_desk", choices });
```

## How do answers come back from Telegram?

`@agboss/telegram` accepts answers in one of two ways, and both end in the same handler: a signed webhook that Telegram calls, or `getUpdates` polling that needs no inbound port. A button tap answers the pause with its decision. A reply to the card is passed on as `app.enqueueResume({ pauseId, reply })` and read by the pause's `@ChannelInterpreter`. Only what the person typed is passed on: the block quotes and code blocks above the words and the mention of the bot the reply opens with are left out, a reply's quote is never read, and a forwarded message is never an answer. A quote or a code block below the words may take them back, so such a reply is no answer. Write a value as plain text: one in a code block is not read. The person is told in both cases. When the pause names assignees, only one of them may answer it (the core compares Telegram's numeric user id, as text) or somebody in an assigned group, unless the target's `permitAnswer` decides otherwise. The proof of the group is the chat Telegram says the tap or the reply came from, so everybody whom Telegram lets act in that chat may answer. See [Can anybody in a group approve?](#can-anybody-in-a-group-approve). A reply sent on behalf of a chat (an anonymous administrator) names no person, so it is never recorded.

Give the webhook or the poller the application that `createApp` returned, not an object that wraps it. A pause is found by its card's exact reference with the core's `findChannelPauses`, which works on the instance; `app.listPauses` masks that reference by the application's PII policies, and a group's id reads like a phone number.

An answer is recorded with `app.enqueueResume`, and Telegram is acknowledged as soon as it is durable: an instance that runs work (`ExecutionRole.All` or `Worker`) continues the run, so no answer waits for one and an `Ingress` instance can take answers. Both functions throw at the start on an instance whose recorded answers nobody would continue (the core's `assertTakesChannelAnswers`); there is no fallback to `app.resume`. Keep at least one instance that runs work, or recorded answers wait for it.

### How do I run the signed webhook?

Call `setWebhook` with a `secret_token` of 16 to 256 characters from `A-Za-z0-9_-`, then pass the same secret to `telegramWebhookListener`. It is `{ kind: "node-http", handle, settled }`, the listener `@agboss/core/http` takes in `webhooks`, so an application served by it mounts this one as it is; `settled()` covers the work that outlives its answer, and the drain waits for it. A request without the exact `X-Telegram-Bot-Api-Secret-Token` header is answered `401` before its body is read; the comparison hashes both sides and uses `timingSafeEqual`, and an absent or repeated header fails closed.

```ts
import { createServer } from "node:http";
import { telegramWebhookListener } from "@agboss/telegram";
import type { TelegramApp } from "@agboss/telegram";
import { choices } from "./choices.js";

export async function serveWebhook(app: TelegramApp, secretToken: string) {
  const channel = "refund-telegram"; // the @Channel name: only pauses asked through it are answered
  const listener = telegramWebhookListener(app, { secretToken, channel, choices });
  const server = createServer(listener.handle).listen(8080);
  return async () => {
    server.close();
    await listener.settled(); // the requests in flight and the words to the people, before closing the application
  };
}
```

The listener answers `405` to anything but POST, `413` to a body over `maxBodyBytes` (256 KiB by default), `400` to a body that is not JSON, `500` when the answer could not be recorded or checked (Telegram then delivers the update again, for five minutes at most: see below), and `200` otherwise. A `200` means that the answer is recorded, never can be, or could not be confirmed for five minutes: a pause already closed or on hold, a person who may not answer, a reply that cannot be read and an answer the pause does not take are acknowledged, and the person is told. A redelivery that arrives while the first is handled ends as the first does.

### How do I poll with getUpdates instead?

Call `startTelegramPolling(app, { channel })` on every instance; it opens no port. One instance holds the leader slot, a lease of 15 seconds renewed every 5 seconds in the application's `RateLimitRepository`, keyed by a digest of the token, and polls. The others stand by and take over when the lease frees or expires, so no two instances poll one bot at once. Delete the bot's webhook first.

```ts
import { startTelegramPolling } from "@agboss/telegram";
import type { TelegramApp } from "@agboss/telegram";
import { choices } from "./choices.js";

export function poll(app: TelegramApp) {
  const channel = "refund-telegram"; // the @Channel name: only pauses asked through it are answered
  const polling = startTelegramPolling(app, { channel, choices, longPollSeconds: 10 });
  return () => polling.stop(); // abort the long poll, finish the update, confirm the offset, free the slot
}
```

### How are duplicates and restarts handled?

`@agboss/telegram` asks Telegram for `offset = update_id + 1` only after the update has been handled, so a restart or a new leader is served exactly the updates that were not confirmed. An `update_id` handled before (by the webhook or the poller of the same process) is a duplicate and answered without a call, and a pause that is already answered says "This request was already answered."

An update whose answer could not be recorded (the store is down) is not confirmed. The poller asks for it again after 1, 2, 4, 8, 16 and then every 30 seconds, logs `telegram.update-held` each time, and tells a person who tapped a button "Your answer is being checked." The updates after it are handled meanwhile. Telegram itself keeps an unconfirmed update for 24 hours.

Sometimes nobody can say whether an answer is good: during a rolling deployment the instance that got it may not know the pause's channel, while another one does, or `permitAnswer`, a directory or an interpreter failed. The person is told once: "We could not check your answer yet. We keep trying for a few minutes and it may still count; you need not answer again." The update is tried again in the same way, and the answers of everybody else are taken meanwhile, with a wait of a second at most.

An answer is tried again for five minutes (the core's `ANSWER_RETRY_FOR`), counted from its first failure in this process, because Telegram puts no time on a tap. Then it is let go, by the webhook with a `200` and by the poller with the next offset: it is logged as the error `telegram.answer-unconfirmed`, counted as `failed`, and the person reads "We could not confirm your answer. Look at the card before you answer again." It may be recorded all the same, when the store failed after its write, so no text says that it was not. The poller keeps every answer while the application cannot look a pause up at all: a long outage of the store loses none.

Telegram serves at most 100 updates from the first unconfirmed one on, so an update that always fails (a `permitAnswer` that throws for one person, for example) would stop the bot for everybody. When 100 are served and the first of them keeps failing, it is given up at its next failure if somebody else's answer was recorded since it began to fail, without waiting for the five minutes. It is then confirmed, logged as the error `telegram.update-given-up`, counted as `failed`, and the person reads the same last text. A store that can be read but not written to for more than five minutes looks like answers that fail by themselves, so then they are let go too, with that text.

### Which metrics and traces are reported?

The webhook and the poller tell the application's meter of each delivery once, through the core's `reportChannelInbound`: the channel (the `channel` option, the `@Channel` name; the core reports a name the application does not declare as `unknown`), the transport (`webhook` or `bot-poll`), the outcome and the seconds it took. No text, id or person is reported, and an application without a `meterProvider` records nothing.

- **`accepted`:** the answer was recorded, whatever the run does later.
- **`duplicate`:** the `update_id` was handled before in this process, or together with this delivery, or the pause was already answered.
- **`ignored`:** nothing to answer: another update, a button or a chat that is not ours, a pause that is gone or was closed otherwise than by an answer, an unreadable reply or body, an answer the pause does not take, a body over the limit.
- **`unauthorized`:** the secret is not the webhook's, or the person may not answer.
- **`failed`:** the answer could not be recorded or confirmed. The poller counts an update once, when it has ended: `failed` when it was let go, or when the poller stopped first.

A `traceparent` (and `tracestate`) header on a webhook request is handed to `app.enqueueResume` as `traceContext`, so the resume joins that trace. Telegram sends none itself; a proxy or collector in front of the webhook may. Polled updates have none.

## Who can answer a pause?

Only a person Telegram has identified, through a button or a reply that belongs to the card. The button carries `agb:<action>:<22-character pause id>` (28 bytes of Telegram's 64) and nothing else; the tenant is read from the pause itself, so a button cannot answer another tenant's pause. The actor is `PauseActor { id: String(from.id) }`, and the tap must come from the card the pause was posted as.

- **Wrong card:** a tap whose chat and message are not the pause's `externalRef` is refused as "This button is not valid."
- **Refused person:** the pause is assigned to somebody else, or its `permitAnswer` or respondent rule says no; the person is told, Telegram is acknowledged, and nothing is recorded.
- **One bot, one channel:** `channel`, which each listener and poller requires, is the name of the `@Channel` whose cards that bot posts. Only pauses asked through it are answered; with several bots, start one listener or poller for each. Telegram counts the messages of a private chat per bot, so the cards of two bots can have the same chat and message number.
- **A late reply:** somebody who replies to the card itself after its request closed is told "This request is closed.", once for a person and a request. Other talk in the chat gets no word.
- **More than one match:** a reply that fits more than one open pause answers none, and the person is told to use the buttons.
- **Limits you can set:** `allowedChatIds` counts only taps and replies from those chats.
- **Tenants:** in an application with a `tenantContext`, give the webhook and the poller `tenantId` (only pauses of that tenant are answered) or `allTenants: true` (the pause found says whose it is). With neither, both functions throw at the start (`[channel.tenant-not-named]`).
- **Forged data:** `callback_data` is decoded only from the one canonical spelling the package writes; any other text is dropped.

### Can anybody in a group approve?

Yes. A pause for a group, or for nobody in particular, is answered by whoever can act in the chat its card is in. Everybody in that chat also reads the card with the pause's input, as far as the core did not mask it. Only people the pause names (or the target's `permitAnswer`) limit who answers, and that holds between tenants too: tenants whose cards go to one chat share the people who can answer. **In a public group that is everybody who finds it**: they can join it, tap Approve, and the answer counts. The package does not ask Telegram who is a member or an administrator. Limit it in one of these ways:

- **Named people:** assign their numeric user ids (`["123456789"]`) and no group. The card goes to the private chat of the first, and only the people named can answer.
- **A private group:** one with no public name. It is as closed as its invite link: whoever has the link can join, and whoever is in it may answer.
- **A rule of your own:** the target's `permitAnswer` decides instead of the list.

When the webhook or the poller starts, it looks at the chats it knows: the `chatId` of the application's `TelegramChannelOptions` and the groups in `allowedChatIds`. For each public one (`@name`, or a chat for which `getChat` gives a public name) it logs the warning `telegram.public-chat`, and it starts all the same. A group that only an `assign()` names is not known at the start: list your groups in `allowedChatIds`, and they are checked too. When Telegram does not say, the log has `telegram.chat-unchecked` at debug level.

## What does a card look like as the pause moves on?

`TelegramChannel` edits the card once per `deliveryId` when the pause closes, gets a new deadline, is about to expire or is reassigned. A closed card shows `Approved`, `Rejected`, `Answered`, `Expired`, `Cancelled`, `Withdrawn`, `Closed: the run ended` or `Reassigned` and loses its buttons; the other edits keep the buttons. An edit that changes nothing (`message is not modified`) counts as done. A send with `ask.replaces` takes the replaced card's buttons off. Telegram has no idempotency key for `sendMessage`, so a send the core repeats after a crash may post a second card; the pause is bound to the one its `externalRef` names.

## What does the package remember in memory?

`TelegramNoticeMemory` keeps, per pod, at most 10,000 `deliveryId` values and, for a replacing `send` only, the message of each pause the pod sent. It is not read to find a card to edit: notices use the event's `externalRef`. A pod that restarts forgets both, so a repeated notice edits the card once more, harmlessly.

The webhook and the poller remember in their own process, too, which updates were handled (10,000), since when an answer has been failing, and who was told. After a restart or on another instance an answer may be tried for five minutes again and a person may read the same words twice. No answer is recorded twice for it, because the core records one answer for each pause. Telegram takes one pop-up for each tap and none for an old one, so when a pop-up fails its text is sent as a message under the card.

A message is read as it was when Telegram first delivered it. When an answer waits to be tried again, the package does not ask whether the person has edited or deleted the reply meanwhile, so the first words count.

## What does @agboss/telegram never print?

`@agboss/telegram` never puts the bot token, the webhook secret, a message body, a callback's data or a pause id in a log line or an error. `TelegramSettings` keeps the token in a private field, so `JSON.stringify`, `util.inspect` and `String` show only the API base URL. A failed `fetch` is reported as `no answer`, because its cause could print the URL, which holds the token. A `429` from Telegram waits `Retry-After` on the runtime clock, at most 60 seconds, and asks again twice at most.

## How is @agboss/telegram tested?

`@agboss/telegram` is tested on fakes only: a fake Bot API as a `fetch`, a fake board of pauses, a fake leader slot and the core's `VirtualClock`. There is no network and no Docker. `npm test` passes the core's `channelTransportContract`, including its shared-secret header cases, its binding check and its second-pod cases.

```sh
npm ci
npm run check                      # root, format, suppressions, lint, types, knip, the tests
MUTATION_SHARD=auth npm run test:mutation
```

### Which checks guard the package?

Every pull request runs `npm run check` and a changelog check; two Stryker mutation shards (`auth` and `offset`, defined in [`scripts/mutation-shards.mjs`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/scripts/mutation-shards.mjs)) gate at 100 % killed or justified, and a cold run of both repeats every night. The workflows are [`ci.yml`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/.github/workflows/ci.yml) and [`mutation-nightly.yml`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/.github/workflows/mutation-nightly.yml).

- **`auth` shard:** the secret token, the order of checks in the webhook, the body limit and the button data.
- **`offset` shard:** the leader lease, the loop that confirms an update only after it is handled, retries and the once-per-delivery notices.

## Which licence covers @agboss/telegram?

`@agboss/telegram` 0.1.3 is licensed under Apache-2.0, a permissive open-source licence that allows commercial use, modification and redistribution with attribution, as its [`LICENSE`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/LICENSE) file and its [`package.json`](https://github.com/agbossjs/telegram/blob/telegram-v0.1.3/package.json) state.
