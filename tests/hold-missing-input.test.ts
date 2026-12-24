import { Channel, HoldMissingInputTask, PauseError } from "@agboss/core";
import { days } from "@agboss/core/units";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TelegramChannel } from "../src/channel/telegram-channel.js";
import { TelegramChannelOptions } from "../src/channel/telegram-channel-options.js";
import { TelegramNoticeMemory } from "../src/channel/telegram-notice-memory.js";
import { parseRef } from "../src/client/bot-methods.js";
import { TelegramApiClient } from "../src/client/telegram-api-client.js";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import type { Instance } from "./support/stack.js";
import { reply } from "./support/updates.js";
import { CHANNEL, PAUSE_A, SECRET, SECRET_HEADER, World } from "./support/world.js";
import { escapeHtml } from "../src/channel/card-text.js";

// #1571: the hold policy's ask for a node's missing required input — a pause of the built-in HoldMissingInputTask
// that a person answers with the value, in words, as a reply to the card
@Channel({
  name: "missing-input-telegram",
  description: "Asks for a missing node input in Telegram",
  target: HoldMissingInputTask,
  ttl: days(1),
  deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions],
})
class MissingInputTelegram extends TelegramChannel {}

const INPUT = {
  workflow: "refund-flow",
  node: "pay",
  fields: ["amount", "currency"],
  expected: [
    {
      field: "amount",
      slot: "pay.amount",
      dtoName: "Money",
      description: "value: how much",
      producers: ["quote"],
    },
    {
      field: "currency",
      slot: "pay.currency",
      dtoName: "Text",
      description: "code: in which currency",
      producers: ["quote", "fx"],
    },
  ],
  expectedReply: 'a JSON object: {"amount": {"value": <number>}, "currency": {"code": <text>}}',
};
const REPLY = "amount 12, currency EUR";
const RESUMED = {
  request: { pauseId: PAUSE_A, reply: REPLY },
  options: { tenantId: "tenant-1", actor: { id: "1001" } },
};

let world: World;
let one: Instance;
let card: number;

/** Sends the card, and opens its pause under the reference `send` returned. */
beforeEach(async () => {
  world = new World();
  one = world.instance();
  const options = new TelegramChannelOptions({ chatId: "100" });
  const channel = new MissingInputTelegram(one.client, new TelegramNoticeMemory(), options);
  const { externalRef } = await channel.send({ pauseId: PAUSE_A, input: INPUT });
  card = parseRef(externalRef ?? "")?.messageId ?? -1;
  world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef });
});

const answer = (updateId: number, text: string) =>
  reply({ updateId, fromId: 1001, text, replyTo: card });
const post = (listener: ReturnType<typeof telegramWebhookListener>, update: object) =>
  listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
const pending = async () =>
  (await world.board.findPauses({ channel: CHANNEL, externalRef: `100:${String(card)}` })).items
    .length;

describe("the ask for a missing input (HoldMissingInputTask, #1571)", () => {
  it("shows every expected field on its own line and how to answer, with no Approve / Reject", () => {
    expect(world.telegram.sent).toHaveLength(1);
    const params = world.telegram.sent[0]?.params;
    expect(params?.text).toContain(
      "\namount: value: how much (Money, slot pay.amount, from quote)\n",
    );
    expect(params?.text).toContain("To answer, reply to this message with a JSON object: {");
    expect(params?.reply_markup).toStrictEqual({ inline_keyboard: [] });
  });

  it("takes a person's free-text answer by webhook: their words are recorded for the pause", async () => {
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET, channel: CHANNEL });
    expect(await post(listener, answer(1, REPLY))).toBe(200);
    expect(world.board.seen).toStrictEqual([RESUMED]);
    expect(await pending()).toBe(0);
  });

  it("takes it by polling", async () => {
    world.telegram.enqueue(answer(1, REPLY));
    const handle = startTelegramPolling(one.app, { channel: CHANNEL });
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    await handle.stop();
    expect(world.board.seen).toStrictEqual([RESUMED]);
    expect(await pending()).toBe(0);
  });

  it("a reply the interpreter cannot read is told so and leaves the pause pending; the next one answers it", async () => {
    world.board.fail(
      new PauseError.UninterpretableReply({ message: "no value", expected: INPUT.expectedReply }),
    );
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET, channel: CHANNEL });
    expect(await post(listener, answer(1, "hm, let me think"))).toBe(200);
    expect(await pending()).toBe(1);
    expect(world.telegram.sent.at(-1)?.params.text).toBe(
      // as Telegram takes it: with parse_mode HTML a bare `<` is refused
      `I could not read that as an answer. Please write ${escapeHtml(INPUT.expectedReply)}.`,
    );
    expect(await post(listener, answer(2, REPLY))).toBe(200);
    expect(world.board.seen.at(-1)).toStrictEqual(RESUMED);
    expect(await pending()).toBe(0);
  });
});
