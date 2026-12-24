/** A public group lets everybody in it answer: whoever deploys the bot is warned when it starts, where the bot can see it. */
import { describe, expect, it } from "vitest";
import { TelegramChannelOptions } from "../src/channel/telegram-channel-options.js";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import type { TelegramApp } from "../src/support/telegram-app.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import type { Instance } from "./support/stack.js";
import { CHANNEL, SECRET, World } from "./support/world.js";

const DESK = -1_001_234_567_890;

/** The instance's application, with the options its channel is built from listed too. */
function listing(one: Instance, chatId: string): TelegramApp {
  const options: unknown = new TelegramChannelOptions({ chatId });
  return {
    ...one.app,
    resolve: (token) => (options instanceof token ? options : one.app.resolve(token)),
  };
}

function setup() {
  const world = new World();
  const one = world.instance();
  const start = (app: TelegramApp = one.app, allowedChatIds?: number[]) =>
    telegramWebhookListener(app, {
      secretToken: SECRET,
      channel: CHANNEL,
      ...(allowedChatIds === undefined ? {} : { allowedChatIds }),
    });
  const codes = () => one.logger.entries.map((entry) => entry.code);
  const asked = () => world.telegram.callsOf("getChat").map((call) => call.params.chat_id);
  return { world, one, start, codes, asked };
}

describe("a public chat is warned of at the start", () => {
  it("one named @name, without asking Telegram", () => {
    const { one, start, codes, asked } = setup();
    start(listing(one, "@refund_desk"));
    expect(codes()).toStrictEqual(["telegram.public-chat"]);
    expect(asked()).toStrictEqual([]);
  });

  it("the default chat and an allowed one, by the public name Telegram gives; each is asked for once", async () => {
    const { world, one, start, codes, asked } = setup();
    world.telegram.answerOnce("getChat", { id: DESK, type: "supergroup", username: "refund_desk" });
    world.telegram.answerOnce("getChat", { id: -5, type: "supergroup", username: "other_desk" });
    start(listing(one, String(DESK)), [DESK, -5]);
    await expect.poll(codes).toStrictEqual(["telegram.public-chat", "telegram.public-chat"]);
    expect(asked()).toStrictEqual([String(DESK), "-5"]);
    expect(one.logger.text).not.toContain(String(DESK));
    expect(one.logger.text).not.toContain("refund_desk");
  });

  it("the default chat alone is asked for when no allowedChatIds are given", async () => {
    const { world, one, start, codes, asked } = setup();
    world.telegram.answerOnce("getChat", { id: DESK, type: "supergroup", username: "refund_desk" });
    start(listing(one, String(DESK)));
    await expect.poll(codes).toStrictEqual(["telegram.public-chat"]);
    expect(asked()).toStrictEqual([String(DESK)]);
  });

  it("by the poller too, whose stop ends the question", async () => {
    const { world, one, codes } = setup();
    world.telegram.answerOnce("getChat", { id: DESK, type: "supergroup", username: "refund_desk" });
    const polling = startTelegramPolling(one.app, { channel: CHANNEL, allowedChatIds: [DESK] });
    await expect.poll(codes).toContain("telegram.public-chat");
    await polling.stop();
  });

  it("a private group and a person's chat are not", async () => {
    const { world, start, codes, asked } = setup();
    world.telegram.answerOnce("getChat", { id: DESK, type: "supergroup" });
    const listener = start(undefined, [DESK, 1001]);
    await expect.poll(asked).toStrictEqual([String(DESK)]);
    await listener.settled();
    expect(codes()).toStrictEqual([]);
  });

  it("a chat Telegram does not tell about stops nothing: only a debug entry", async () => {
    const { world, one, start, codes } = setup();
    world.telegram.failOnce("getChat", 400, "Bad Request: chat not found");
    start(undefined, [DESK]);
    await expect.poll(codes).toStrictEqual(["telegram.chat-unchecked"]);
    expect(one.logger.text).toContain("code 400");
  });

  it("a listener that is closed at once leaves no question and no entry behind", async () => {
    const { world, start, codes } = setup();
    world.telegram.failOnce("getChat", 429, "Too Many Requests", {
      parameters: { retry_after: 60 },
    });
    await start(undefined, [DESK]).settled();
    expect(codes()).toStrictEqual([]);
  });

  it("warns with the public-chat message, handles missing options and omitted allowedChatIds, and aborts pending checks on stop", async () => {
    const { world, one, codes, asked } = setup();
    const failing: TelegramApp = {
      ...one.app,
      resolve: (token) => {
        if (Object.is(token, TelegramChannelOptions)) throw new Error("missing options");
        return one.app.resolve(token);
      },
    };
    const listener = telegramWebhookListener(failing, { secretToken: SECRET, channel: CHANNEL });
    await listener.settled();
    expect(asked()).toStrictEqual([]);
    expect(codes()).toStrictEqual([]);

    const { PublicChats } = await import("../src/support/public-chats.js");
    const { TelegramLog } = await import("../src/support/telegram-log.js");
    const log = new TelegramLog(one.logger, world.clock);
    const chats = new PublicChats(listing(one, "@refund_desk"), log);
    expect(one.logger.entries[0]?.message).toContain("public");
    await chats.stop();

    const w2 = new World();
    const two = w2.instance();
    w2.telegram.answerOnce("getChat", { id: DESK, type: "supergroup", username: "desk" });
    const abortSignals: (AbortSignal | undefined)[] = [];
    const origCall = two.client.call.bind(two.client);
    two.client.call = (method, params, options) => {
      abortSignals.push(options?.signal);
      if (method === "getChat")
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      return origCall(method, params, options);
    };
    const pending = new PublicChats(two.app, new TelegramLog(two.logger, w2.clock), [DESK]);
    await pending.stop();
    expect(abortSignals[0]?.aborted).toBe(true);
  });
});
