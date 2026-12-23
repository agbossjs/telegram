import { PauseClosedReason, PauseError, ValidationError } from "@agboss/core";
import { describe, expect, it } from "vitest";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import {
  telegramWebhookListener,
  type TelegramWebhookOptions,
} from "../src/webhook/telegram-webhook.js";
import { approve, reply } from "./support/updates.js";
import { PAUSE_A, PAUSE_B, SECRET, SECRET_HEADER, World } from "./support/world.js";

/** Two bots of one application wrote message 101 to the same person: both cards have the reference `100:101`. */
const REFUND = {
  pauseId: PAUSE_A,
  tenantId: "tenant-1",
  externalRef: "100:101",
  channel: "refund-telegram",
};
const PAYOUT = {
  pauseId: PAUSE_B,
  tenantId: "tenant-2",
  externalRef: "100:101",
  channel: "payout-telegram",
};

function listen(world: World, options: Partial<TelegramWebhookOptions> = {}) {
  const listener = telegramWebhookListener(world.instance().app, {
    secretToken: SECRET,
    ...options,
  });
  const send = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return { listener, send };
}
const worldOf = (...pauses: Parameters<World["board"]["open"]>[0][]): World => {
  const world = new World();
  for (const pause of pauses) world.board.open(pause);
  return world;
};
const say = (updateId = 1) => reply({ updateId, fromId: 1001, text: "yes", replyTo: 101 });
const toasts = (world: World) =>
  world.telegram.callsOf("answerCallbackQuery").map((call) => call.params.text);
const messages = (world: World) => world.telegram.sent.map((call) => call.params.text);

describe("two bots of one application, two tenants, one card reference", () => {
  it.each([
    [REFUND, PAYOUT],
    [PAYOUT, REFUND],
  ])("a reply to a bot's card answers that bot's pause, in its tenant", async (own, other) => {
    // whichever of the two is listed first
    for (const world of [worldOf(own, other), worldOf(other, own)]) {
      await listen(world, { channel: own.channel }).send(say());
      expect(world.board.seen).toStrictEqual([
        {
          request: { pauseId: own.pauseId, reply: "yes" },
          options: { tenantId: own.tenantId, actor: { id: "1001" } },
        },
      ]);
    }
  });

  it("a reply answers nothing when only the other bot's pause has the card", async () => {
    const world = worldOf(REFUND);
    expect(await listen(world, { channel: "payout-telegram" }).send(say())).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("a click on the other bot's pause answers nothing, though the message matches; its own bot's does", async () => {
    const world = worldOf(REFUND, PAYOUT);
    const payout = listen(world, { channel: "payout-telegram" });
    expect(await payout.send(approve(1, PAUSE_A))).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(toasts(world)).toStrictEqual(["This button is not valid."]);
    await payout.send(approve(2, PAUSE_B));
    expect(world.board.seen).toMatchObject([
      { request: { pauseId: PAUSE_B }, options: { tenantId: "tenant-2" } },
    ]);
  });

  it.each([
    ["no channel given", {}, PAYOUT],
    ["two of its own", { channel: REFUND.channel }, { ...PAYOUT, channel: REFUND.channel }],
  ])(
    "more than one open match answers nothing, and the person is told: %s",
    async (_name, options, other) => {
      const world = worldOf(REFUND, other);
      expect(await listen(world, options).send(say())).toBe(200);
      expect(world.board.seen).toStrictEqual([]);
      expect(messages(world)).toStrictEqual([
        "More than one open request has this card, so your reply was not recorded. Please use its buttons.",
      ]);
    },
  );

  it("the tenant alone tells two cards apart too", async () => {
    const world = worldOf(REFUND, PAYOUT);
    await listen(world, { tenantId: "tenant-2" }).send(say());
    expect(world.board.seen).toMatchObject([{ request: { pauseId: PAUSE_B } }]);
  });
});

describe("a listener starts only on an application that can queue an answer", () => {
  it.each([
    ["the webhook", (app: never) => telegramWebhookListener(app, { secretToken: SECRET })],
    ["the poller", (app: never) => startTelegramPolling(app)],
  ])("%s refuses one without enqueueResume, and never falls back to resume", (_name, start) => {
    const app = {
      ...new World().instance().app,
      enqueueResume: undefined,
      resume: () => undefined,
    };
    expect(() => start(app as never)).toThrow(
      "@agboss/telegram: the application has no enqueueResume, so it cannot take answers; use @agboss/core 0.1.4 or newer",
    );
  });
});

const CLOSED = "This request is already answered or closed.";
const UNFIT = "This request does not take that answer.";
const reason = PauseClosedReason.Answered;

describe("a refusal that no redelivery can mend is acknowledged, and the person is told why", () => {
  it.each([
    ["Closed", new PauseError.Closed({ pauseId: PAUSE_A, tenantId: "tenant-1", reason }), CLOSED],
    ["UnknownPause", new PauseError.UnknownPause({ message: "x" }), CLOSED],
    ["NotPaused", new PauseError.NotPaused({ message: "x" }), CLOSED],
    [
      "UninterpretableReply",
      new PauseError.UninterpretableReply({ message: "x" }),
      "I could not read that as an answer.",
    ],
    [
      "UninterpretableReply that knows what it waits for",
      new PauseError.UninterpretableReply({
        message: "x",
        expected: "a plain value: <whole number>",
      }),
      "I could not read that as an answer. Please write a plain value: <whole number>.",
    ],
    [
      "ChannelInterpreterMissing",
      new PauseError.ChannelInterpreterMissing({ message: "x" }),
      UNFIT,
    ],
    ["DtoInvalid", new ValidationError.DtoInvalid({ message: "x", dto: "D", issues: [] }), UNFIT],
  ])("%s: 200, once, for a reply and for a click", async (_name, error, text) => {
    const world = worldOf(REFUND);
    const { send } = listen(world);
    world.board.fail(error, 2);
    expect(await send(say(1))).toBe(200);
    expect(await send(approve(2, PAUSE_A))).toBe(200);
    expect([messages(world), toasts(world)]).toStrictEqual([[text], [text]]);
    expect(world.board.seen).toHaveLength(2);
  });

  it("a person who may not answer is told so for a reply too; the redelivery is acknowledged", async () => {
    const world = worldOf(REFUND);
    world.board.refuse("1001");
    const { send } = listen(world);
    expect([await send(say()), await send(say())]).toStrictEqual([403, 200]);
    expect(messages(world)).toStrictEqual(["You may not answer this request."]);
  });
});

describe("an acknowledgement means the answer is recorded", () => {
  it("a redelivery that arrives meanwhile ends as the first delivery does: a failure is confirmed by neither", async () => {
    const world = worldOf(REFUND);
    const release = world.board.hold();
    world.board.fail(new Error("store down"));
    const { send } = listen(world);
    const both = [send(approve(1, PAUSE_A)), send(approve(1, PAUSE_A))];
    release();
    expect(await Promise.all(both)).toStrictEqual([500, 500]);
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    expect(world.board.answered).toHaveLength(1);
  });

  it("does not wait for the words to arrive; settled() does", async () => {
    const world = worldOf(REFUND);
    const one = world.instance();
    let arrive: () => void = () => undefined;
    const call = one.client.call.bind(one.client);
    one.client.call = async (...args) => {
      await new Promise<void>((resolve) => (arrive = resolve));
      return call(...args);
    };
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET });
    const body = JSON.stringify(approve(1, PAUSE_A));
    expect(await listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body })).toBe(200);
    expect(toasts(world)).toStrictEqual([]);
    const settled = listener.settled();
    arrive();
    await settled;
    expect(toasts(world)).toStrictEqual(["Recorded."]);
  });

  it("a click that could not be recorded stops its spinner once; its end is then told under the card", async () => {
    const world = worldOf(REFUND);
    world.board.fail(new Error("store down"), 2);
    const { send } = listen(world);
    const tap = approve(1, PAUSE_A);
    expect([await send(tap), await send(tap), await send(tap)]).toStrictEqual([500, 500, 200]);
    expect(toasts(world)).toStrictEqual(["Not recorded yet. It will be tried again."]);
    expect(world.telegram.sent.map((one) => one.params)).toMatchObject([
      { chat_id: "100", text: "Recorded.", reply_parameters: { message_id: 101 } },
    ]);
  });

  it("a delayed click that names no message is told nothing more", async () => {
    const world = worldOf(REFUND);
    const { send } = listen(world);
    const { callback_query } = approve(1, PAUSE_A);
    for (const absent of [
      { message: undefined },
      { message: { message_id: 101 } },
      { message: { chat: { id: 100 } } },
    ]) {
      const tap = { update_id: 1, callback_query: { ...callback_query, ...absent } };
      world.board.failListings(1);
      expect(await send(tap)).toBe(500);
    }
    expect(
      await send({ update_id: 1, callback_query: { ...callback_query, message: undefined } }),
    ).toBe(200);
    expect(toasts(world)).toHaveLength(1);
    expect(world.telegram.sent).toStrictEqual([]);
  });
});
