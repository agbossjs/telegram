/**
 * The channel, the webhook and the core together, with nothing faked but Telegram: the hold policy asks for a missing input
 * through the real channel, a person's reply to the card answers it, and a worker pays the order. The application masks
 * phones, which the id of a group reads like.
 */
import { Channel, HoldMissingInputTask, Injectable, PauseStatus } from "@agboss/core";
import { testWith, type TestApp } from "@agboss/core/testing";
import { findChannelPauses } from "@agboss/core/channel-transport";
import { days, seconds } from "@agboss/core/units";
import { beforeEach, describe, expect } from "vitest";
import {
  TelegramApiClient,
  TelegramChannel,
  TelegramChannelOptions,
  TelegramNoticeMemory,
  TelegramSettings,
  telegramWebhookListener,
} from "../src/index.js";
import { askApplication, askedApp, sqliteFilePerTest, world } from "./support/ask-application.js";
import { FakeTelegram } from "./support/fake-telegram.js";
import { click, reply } from "./support/updates.js";
import { SECRET, SECRET_HEADER } from "./support/world.js";
import { CallbackAction, encodeCallback } from "../src/codec/callback-data.js";

const GROUP = -1_001_234_567_890;
const ORDER = { orderId: "o-1", amount: 7 };
const SUPPLY = { key: "supply", label: "Supply", decision: { order: ORDER } };
const telegram = new FakeTelegram();

@Channel({
  name: "missing-input-telegram",
  description: "Asks for a missing node input in Telegram",
  target: HoldMissingInputTask,
  ttl: days(1),
  deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions],
})
class MissingInputTelegram extends TelegramChannel {}

@Injectable({ effect: "pure" })
class BotSettings extends TelegramSettings {
  constructor() {
    super({ botToken: telegram.token, fetch: telegram.fetch });
  }
}

@Injectable({ effect: "pure" })
class GroupOptions extends TelegramChannelOptions {
  constructor() {
    super({ chatId: String(GROUP), choices: [SUPPLY] });
  }
}

sqliteFilePerTest();
const test = testWith(
  askApplication(MissingInputTelegram, [
    TelegramApiClient,
    TelegramNoticeMemory,
    BotSettings,
    GroupOptions,
  ]),
);
beforeEach(() => {
  telegram.calls.length = 0;
});

/** The asking application, its webhook, and the card the group was sent. */
async function asked(app: TestApp, recoverApp: () => Promise<TestApp>) {
  const { restarted, askStatus } = await askedApp(app, recoverApp);
  const listener = telegramWebhookListener(restarted, {
    secretToken: SECRET,
    channel: "missing-input-telegram",
    choices: [SUPPLY],
  });
  const { items } = await findChannelPauses(restarted, { channel: "missing-input-telegram" });
  const { pauseId = "", externalRef = "" } = items[0] ?? {};
  const card = Number(externalRef.split(":")[1]);
  const post = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return {
    restarted,
    askStatus,
    externalRef,
    say: (updateId: number, text: string) =>
      post(reply({ updateId, fromId: 1001, text, chatId: GROUP, replyTo: card })),
    supply: (updateId: number) => {
      const data = encodeCallback({ action: CallbackAction.Choice, pauseId, key: SUPPLY.key });
      return post(click({ updateId, fromId: 1001, data, chatId: GROUP, messageId: card }));
    },
    told: async () => {
      await listener.settled();
      return (
        telegram.calls
          // the start asks whether the default chat is public: that is told to nobody
          .filter((call) => call.method !== "editMessageText" && call.method !== "getChat")
          .map((call) => call.params.text)
          .slice(1)
      );
    },
  };
}

describe("a missing input asked in Telegram, on a real application", () => {
  test("the card says what is missing and what to write, with no Approve / Reject; the reply pays the order", async ({
    app,
    recoverApp,
    clock,
  }) => {
    const ask = await asked(app, recoverApp);
    expect(ask.externalRef).toMatch(/^-1001234567890:\d+$/u);
    const card = telegram.sent[0]?.params;
    expect(card?.text).toContain("orderId: the order id; amount: the amount");
    expect(card?.text).toContain("To answer, reply to this message with a JSON object: {");
    expect(JSON.stringify(card?.reply_markup)).not.toMatch(/Approve|Reject/u);

    expect(await ask.say(1, JSON.stringify({ order: ORDER }))).toBe(200);
    expect(await ask.askStatus()).not.toBe(PauseStatus.Pending);
    expect(world.paid).toStrictEqual([]); // recorded, and run by nobody yet

    await clock.advance(seconds(31));
    await expect.poll(() => world.paid).toStrictEqual([ORDER]);
    expect(await ask.told()).toStrictEqual([]);
  });

  test("a reply nobody can read is told what to write and leaves the pause open for the next one", async ({
    app,
    recoverApp,
  }) => {
    const ask = await asked(app, recoverApp);
    expect(await ask.say(1, "amount 12, currency EUR")).toBe(200);
    expect(await ask.askStatus()).toBe(PauseStatus.Pending);
    expect(await ask.told()).toStrictEqual([
      'I could not read that as an answer. Please write a JSON object: {"order": {"orderId": &lt;text&gt;, "amount": &lt;whole number&gt;}}.',
    ]);
    expect(await ask.say(2, JSON.stringify({ order: ORDER }))).toBe(200);
    expect(await ask.askStatus()).not.toBe(PauseStatus.Pending);
  });

  test("a button is acknowledged once its answer is recorded, whatever the run does after; a second tap is told so", async ({
    app,
    recoverApp,
    clock,
  }) => {
    const ask = await asked(app, recoverApp);
    let runs = 0;
    world.onPay = () => {
      runs += 1;
      throw new Error("bank down");
    };
    expect(await ask.supply(1)).toBe(200);
    expect(await ask.supply(2)).toBe(200);
    expect(await ask.told()).toStrictEqual(["Recorded.", "This request was already answered."]);
    await clock.advance(seconds(31));
    await expect.poll(() => runs).toBeGreaterThan(0);
    expect(await ask.askStatus()).not.toBe(PauseStatus.Pending);
  });
});
