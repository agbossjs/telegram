import {
  ConfigError,
  ExecutionError,
  LimitError,
  PauseClosedReason,
  PauseError,
  ValidationError,
} from "@agboss/core";
import { usd } from "@agboss/core/units";
import { FakeTransportApp } from "@agboss/core/testing/contracts";
import { describe, expect, it } from "vitest";
import { escapeHtml } from "../src/channel/card-text.js";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import type { TelegramApp } from "../src/support/telegram-app.js";
import {
  telegramWebhookListener,
  type TelegramWebhookOptions,
} from "../src/webhook/telegram-webhook.js";
import { approve, reply } from "./support/updates.js";
import { CHANNEL, PAUSE_A, PAUSE_B, SECRET, SECRET_HEADER, World } from "./support/world.js";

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
    channel: CHANNEL,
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
    expect(toasts(world)).toStrictEqual(["This button is not valid any more."]);
    await payout.send(approve(2, PAUSE_B));
    expect(world.board.seen).toMatchObject([
      { request: { pauseId: PAUSE_B }, options: { tenantId: "tenant-2" } },
    ]);
  });

  it("more than one open match of its own answers nothing, and the person is told", async () => {
    const world = worldOf(REFUND, { ...PAYOUT, channel: REFUND.channel });
    expect(await listen(world).send(say())).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(messages(world)).toStrictEqual([
      "More than one open request has this card, so your reply was not recorded. Please use its buttons.",
    ]);
  });

  it("the tenant alone tells two cards apart too", async () => {
    const world = worldOf(REFUND, { ...PAYOUT, channel: REFUND.channel });
    await listen(world, { tenantId: "tenant-2" }).send(say());
    expect(world.board.seen).toMatchObject([{ request: { pauseId: PAUSE_B } }]);
  });
});

describe("a listener starts only on an application whose recorded answers somebody continues", () => {
  it.each([
    [
      "the webhook",
      (app: TelegramApp) => telegramWebhookListener(app, { secretToken: SECRET, channel: CHANNEL }),
    ],
    ["the poller", (app: TelegramApp) => startTelegramPolling(app, { channel: CHANNEL })],
  ])("%s refuses any other, and a wrapper of an application", (_name, start) => {
    const idle = new FakeTransportApp(undefined, { unansweredWhy: "no worker shares its stores" });
    expect(() => start(idle)).toThrow(ConfigError.Option);
    const wrapper = {
      resolve: idle.resolve.bind(idle),
      enqueueResume: idle.enqueueResume.bind(idle),
    };
    expect(() => start(wrapper)).toThrow("not an application instance");
  });
});

describe("only a person answers", () => {
  const sentBy = (from: object, extra: object = {}) => {
    const { update_id, message } = say();
    return { update_id, message: { ...message, from, ...extra } };
  };

  it("a reply of an anonymous administrator names a stand-in: nothing is recorded, and it is told so", async () => {
    const world = worldOf(REFUND);
    const stand = sentBy({ id: 1087968824, is_bot: true }, { sender_chat: { id: 100 } });
    expect(await listen(world).send(stand)).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(messages(world)).toStrictEqual([
      "Your reply was sent on behalf of a chat, so I cannot tell who you are, and it was not recorded. Please use the buttons, or reply as yourself.",
    ]);
  });

  it("another bot's reply answers nothing and is told nothing", async () => {
    const world = worldOf(REFUND);
    expect(await listen(world).send(sentBy({ id: 7, is_bot: true }))).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(world.telegram.calls).toStrictEqual([]);
  });
});

const ANSWERED = "This request was already answered.";
const CLOSED = "This request is closed.";
const UNREAD = "I could not read that as an answer.";
const UNFIT = "This request does not take that answer.";
const closed = { pauseId: PAUSE_A, tenantId: "tenant-1" };

describe("a refusal that no redelivery can mend is acknowledged, and the person is told why", () => {
  it.each([
    [
      "Closed, for it was answered",
      new PauseError.Closed({ ...closed, reason: PauseClosedReason.Answered }),
      ANSWERED,
    ],
    [
      "Closed, for it expired",
      new PauseError.Closed({ ...closed, reason: PauseClosedReason.Expired }),
      CLOSED,
    ],
    ["UnknownPause", new PauseError.UnknownPause({ message: "x" }), CLOSED],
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
      UNREAD,
    ],
    ["DtoInvalid", new ValidationError.DtoInvalid({ message: "x", dto: "D", issues: [] }), UNFIT],
    [
      "PermissionDenied",
      new PauseError.PermissionDenied({ message: "x" }),
      "You may not answer this request.",
    ],
    [
      "Held",
      new ExecutionError.Held({ message: "x" }),
      "This request is on hold. Please answer again later.",
    ],
    [
      "LimitError",
      new LimitError.Steps({
        message: "x",
        path: ["wf"],
        spentUsd: usd(0),
        limit: 1,
        actual: 2,
        workflow: "wf",
      }),
      "Your answer was not recorded: this run has reached one of its limits.",
    ],
  ])("%s: 200, once, for a reply and for a click", async (_name, error, text) => {
    const world = worldOf(REFUND);
    const { send } = listen(world);
    world.board.fail(error, 2);
    expect(await send(say(1))).toBe(200);
    expect(await send(approve(2, PAUSE_A))).toBe(200);
    expect([messages(world), toasts(world)]).toStrictEqual([[escapeHtml(text)], [text]]);
    expect(world.telegram.sent).toHaveLength(1); // Telegram took it
    expect(world.board.seen).toHaveLength(2);
  });

  it("a person who may not answer is told so for a reply too; the redelivery is acknowledged", async () => {
    const world = worldOf(REFUND);
    world.board.refuse("1001");
    const { send } = listen(world);
    expect([await send(say()), await send(say())]).toStrictEqual([200, 200]);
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
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET, channel: CHANNEL });
    const body = JSON.stringify(approve(1, PAUSE_A));
    expect(await listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body })).toBe(200);
    expect(toasts(world)).toStrictEqual([]);
    let isSettled = false;
    const settled = listener.settled().then(() => {
      isSettled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(isSettled).toBe(false);
    arrive();
    await settled;
    expect(isSettled).toBe(true);
    expect(toasts(world)).toStrictEqual(["Recorded."]);
  });

  it("a click that could not be recorded stops its spinner once; its end is then told under the card", async () => {
    const world = worldOf(REFUND);
    world.board.fail(new Error("store down"), 2);
    const { send } = listen(world);
    const tap = approve(1, PAUSE_A);
    expect([await send(tap), await send(tap), await send(tap)]).toStrictEqual([500, 500, 200]);
    expect(toasts(world)).toStrictEqual(["Your answer is being checked."]);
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
