import {
  channelTransportContract,
  TRANSPORT_PAUSE,
  TransportDelivery,
  TransportUser,
} from "@agboss/core/testing/contracts";
import type { ChannelTransportHarness, TransportAnswer } from "@agboss/core/testing/contracts";
import { testSecret } from "@agboss/core/testing";
import { TelegramChannel } from "../src/channel/telegram-channel.js";
import { TelegramChannelOptions } from "../src/channel/telegram-channel-options.js";
import { TelegramNoticeMemory } from "../src/channel/telegram-notice-memory.js";
import { parseRef } from "../src/client/bot-methods.js";
import { LeaderLease } from "../src/polling/leader-lease.js";
import { TelegramPoller } from "../src/polling/telegram-poller.js";
import { UpdateBatch } from "../src/polling/update-batch.js";
import { TelegramLog } from "../src/support/telegram-log.js";
import { TelegramUpdateHandler } from "../src/update/update-handler.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import type { TelegramApp } from "../src/support/telegram-app.js";
import { FakeRateLimits } from "./support/fake-leases.js";
import { FakeTelegram } from "./support/fake-telegram.js";
import { instanceOf } from "./support/stack.js";
import { click } from "./support/updates.js";
import { CallbackAction, encodeCallback } from "../src/codec/callback-data.js";

/** What a tap is told that says nothing against the answer: the contract's `told()` is of the others. */
const NO_REFUSAL = ["Recorded.", "Your answer is being checked."];
const REPLACED = "fedcba9876543210fedcba9876543210";
const SECRET = testSecret("contract-secret-token-0123456789", "TELEGRAM_WEBHOOK_SECRET").reveal();
const USERS = { [TransportUser.Authorized]: 1001, [TransportUser.Unauthorized]: 2002 };
const CHAT = 100;
/** A chat and a message that are not the card's: where a forwarded or forged button is pressed. */
const ELSEWHERE = { chatId: 555, messageId: 9_999 };

/**
 * `channelTransportContract` over the real channel, webhook listener and poller, on the fake Bot API. Telegram signs no
 * body and stamps no time: its one secret rides in a header (`secretHeader`), so `replayWindow` is absent (a redelivery is
 * refused by its `update_id`), and a request without the secret is refused before its body is read.
 */
channelTransportContract({
  name: "Telegram",
  secretHeader: "X-Telegram-Bot-Api-Secret-Token",
  harness: async ({ app, clock, channel: name, isTenantNamed }) => {
    const telegram = new FakeTelegram();
    const limits = new FakeRateLimits(clock);
    // the core finds a pause by the application instance, so the fake one itself is given; the bot's client is added to it
    const board = {
      findPauses: () => Promise.reject(new Error("not asked")),
      enqueueResume: () => Promise.reject(new Error("not asked")),
    };
    const one = instanceOf({ board, telegram, clock, limits });
    const transport: TelegramApp = Object.assign(app, { resolve: one.app.resolve });
    const options = new TelegramChannelOptions({ chatId: String(CHAT) });
    const channel = new TelegramChannel(one.client, new TelegramNoticeMemory(), options);
    const scope = { channel: name, ...(isTenantNamed ? ({ allTenants: true } as const) : {}) };
    const listener = telegramWebhookListener(transport, { secretToken: SECRET, ...scope });
    // the card the contract's pause is answered on, and the one a later send replaces
    const cards = new Map<string, number>();
    for (const pauseId of [REPLACED, TRANSPORT_PAUSE]) {
      const sent = await channel.send({ pauseId, input: { amount: 10 } });
      cards.set(pauseId, parseRef(sent.externalRef ?? "")?.messageId ?? -1);
    }
    const card = cards.get(TRANSPORT_PAUSE) ?? -1;
    let sequence = 0;
    const updateOf = (answer: TransportAnswer) => {
      sequence += 1;
      const at =
        answer.delivery === TransportDelivery.OffCard
          ? ELSEWHERE
          : { chatId: CHAT, messageId: card };
      return click({
        updateId: sequence,
        fromId: USERS[answer.user],
        data: encodeCallback({
          action: answer.approve ? CallbackAction.Approve : CallbackAction.Reject,
          pauseId: answer.pauseId,
        }),
        ...at,
      });
    };
    /**
     * One leading of the same instance, as when its slot was gone and it took it again: it tries what waits at Telegram once, for the
     * clock stands still. What the instance knows of an answer that failed stays.
     */
    const log = new TelegramLog(one.logger, clock);
    const updates = new TelegramUpdateHandler(transport, one.client, log, scope, true);
    const source = { app: transport, clock, channel: name, transport: "bot-poll" } as const;
    const batch = new UpdateBatch(updates, source, log);
    const round = async (): Promise<undefined> => {
      const lease = new LeaderLease(limits, one.settings.botKey);
      const poller = new TelegramPoller(one.client, lease, batch, clock, log, 10);
      poller.start();
      for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
      await poller.stop();
      await updates.settled();
      return undefined;
    };
    const harness: ChannelTransportHarness = {
      channel,
      externalRef: `${String(CHAT)}:${String(card)}`,
      anotherPod: () => new TelegramChannel(one.client, new TelegramNoticeMemory(), options),
      actorOf: (user) => ({ id: String(USERS[user]) }),
      webhookRequest: (answer) => ({
        headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET },
        body: JSON.stringify(updateOf(answer)),
      }),
      redelivery: (request) => request, // Telegram stamps no delivery
      // a node server hands the listener its headers lower-cased
      handle: async (request) => {
        const status = await listener.statusOf({
          headers: Object.fromEntries(
            Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]),
          ),
          body: request.body,
        });
        await listener.settled(); // the person was told
        return status;
      },
      natFree: (answer) => {
        telegram.enqueue(updateOf(answer));
        return round();
      },
      natFreeAgain: round,
      // on the button, or under the card when the button had its toast
      told: () =>
        telegram.calls
          .filter(({ method, params }) =>
            method === "sendMessage"
              ? params.reply_parameters !== undefined
              : method === "answerCallbackQuery",
          )
          .map((call) => String(call.params.text))
          .filter((text) => !NO_REFUSAL.includes(text)),
      upstreamEdits: (pauseId) => telegram.editsOf(cards.get(pauseId) ?? -1),
      isReplaced: (pauseId) => telegram.hasNoButtons(cards.get(pauseId) ?? -1),
      close: () => listener.settled(),
    };
    return harness;
  },
});
