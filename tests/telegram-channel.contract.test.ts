import { vi, expect } from "vitest";
import { channelTransportContract, TransportUser } from "@agboss/core/testing/contracts";
import type { ChannelTransportHarness } from "@agboss/core/testing/contracts";
import { TelegramChannel } from "../src/channel/telegram-channel.js";
import { TelegramChannelOptions } from "../src/channel/telegram-channel-options.js";
import { TelegramNoticeMemory } from "../src/channel/telegram-notice-memory.js";
import { parseRef } from "../src/client/bot-methods.js";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { FakeRateLimits } from "./support/fake-leases.js";
import { FakeTelegram } from "./support/fake-telegram.js";
import { instanceOf } from "./support/stack.js";
import { approve } from "./support/updates.js";

const PAUSE = "0123456789abcdef0123456789abcdef";
const REPLACED = "fedcba9876543210fedcba9876543210";
const SECRET = "contract-secret-token-0123456789";
const USERS = { [TransportUser.Authorized]: 1001, [TransportUser.Unauthorized]: 2002 };

/**
 * `channelTransportContract` over the real channel, webhook listener and poller, on the fake Bot API. Telegram signs no
 * body and stamps no time: its one secret rides in a header, so `replayWindow` is absent (a redelivery is refused by its
 * `update_id`), and a "tampered" request is one forged by someone who does not hold the secret.
 */
channelTransportContract({
  name: "Telegram",
  harness: async ({ app, clock }) => {
    const telegram = new FakeTelegram();
    const limits = new FakeRateLimits(clock);
    const cards = new Map<string, number>();
    // as the core keeps what `send` returned: the pause's externalRef is its card's message
    const board = {
      resume: (...args: Parameters<typeof app.resume>) => app.resume(...args),
      listPauses: async (query: Parameters<typeof app.listPauses>[0]) => {
        const page = await app.listPauses(query);
        return {
          items: page.items.map((item) => ({
            ...item,
            externalRef: `100:${String(cards.get(item.pauseId ?? "") ?? -1)}`,
          })),
        };
      },
    };
    const one = instanceOf({ board, telegram, clock, limits });
    const channel = new TelegramChannel(
      one.client,
      new TelegramNoticeMemory(),
      new TelegramChannelOptions({ chatId: "100" }),
    );
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET });
    for (const pauseId of [PAUSE, REPLACED]) {
      const sent = await channel.send({ pauseId, input: { amount: 10 } });
      const at = parseRef(sent.externalRef ?? "");
      cards.set(pauseId, at?.messageId ?? -1);
    }
    const issued = new Set<string>();
    let sequence = 0;
    const updateOf = (pauseId: string, approves: boolean, user: TransportUser) => {
      sequence += 1;
      return approve(sequence, pauseId, USERS[user], approves, cards.get(pauseId));
    };
    const polling: { stop(): Promise<void> }[] = [];
    const harness: ChannelTransportHarness = {
      channel: channel,
      actorOf: (user) => ({ id: String(USERS[user]) }),
      webhookRequest: (answer) => {
        const body = JSON.stringify(updateOf(answer.pauseId, answer.approve, answer.user));
        issued.add(body);
        return { headers: { "x-telegram-bot-api-secret-token": SECRET }, body };
      },
      // a body Telegram never sent can only come from a party without the secret
      handle: (request) =>
        listener.handle({
          headers: issued.has(request.body) ? request.headers : {},
          body: request.body,
        }),
      natFree: async (answer) => {
        telegram.enqueue(updateOf(answer.pauseId, answer.approve, answer.user));
        const handle = startTelegramPolling(one.app);
        polling.push(handle);
        await vi.waitFor(() => {
          expect(telegram.callsOf("answerCallbackQuery")).toHaveLength(1);
        });
        await handle.stop();
        return undefined;
      },
      upstreamEdits: (pauseId) => telegram.editsOf(cards.get(pauseId) ?? -1),
      isReplaced: (pauseId) => telegram.hasNoButtons(cards.get(pauseId) ?? -1),
      close: async () => {
        await Promise.all(polling.map((handle) => handle.stop()));
        await listener.settled();
      },
    };
    return harness;
  },
});
