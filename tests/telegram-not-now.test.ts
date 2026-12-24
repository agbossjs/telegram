/**
 * An answer nobody can check now and that may be taken soon (`mayPass`): during a rolling deployment the pause's channel may be
 * another build's. It is kept at Telegram and tried again for five minutes, the person is told, and nobody else waits for it.
 */
import { ExecutionError, PauseError } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startTelegramPolling,
  type TelegramPollingHandle,
} from "../src/polling/start-telegram-polling.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { approve, reply } from "./support/updates.js";
import { CHANNEL, PAUSE_A, PAUSE_B, SECRET, SECRET_HEADER, World } from "./support/world.js";

const reports = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("@agboss/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agboss/core")>()),
  reportChannelInbound: (_app: object, report: { outcome?: string }) =>
    reports.push(report.outcome),
}));

const NOT_NOW =
  "We could not check your answer yet. We keep trying for a few minutes and it may still count; you need not answer again.";
const UNCONFIRMED = "We could not confirm your answer. Look at the card before you answer again.";
const CHECKING = "Your answer is being checked.";
const PAUSE_C = "cccccccccccccccccccccccccccccccc";
const running: TelegramPollingHandle[] = [];
let world: World;

beforeEach(() => {
  reports.length = 0;
  world = new World();
  for (const pauseId of [PAUSE_A, PAUSE_B, PAUSE_C])
    world.board.open({ pauseId, tenantId: "tenant-1", externalRef: "100:101" });
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((handle) => handle.stop()));
});

const otherBuilds = () =>
  new ExecutionError.IncompatibleResume({ message: "another build" } as never);
/** This instance cannot take the answers to `PAUSE_A` until the returned function is called; how often it tried: `tries`. */
function anotherBuildHasA() {
  const record = world.board.enqueueResume.bind(world.board);
  const state = { isOther: true, tries: 0 };
  world.board.enqueueResume = async (request, options) => {
    if (request.pauseId !== PAUSE_A || !state.isOther) return record(request, options);
    state.tries += 1;
    throw otherBuilds();
  };
  return state;
}
function poll(name = "pod-a"): TelegramPollingHandle {
  const handle = startTelegramPolling(world.instance(name).app, { channel: CHANNEL });
  running.push(handle);
  return handle;
}
const turn = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
/** Lets `count` seconds pass in steps, so that the leader renews its slot meanwhile. */
const pass = async (count: number): Promise<void> => {
  for (let left = count; left > 0; left -= 1) {
    await world.clock.advance(seconds(1));
    await turn();
  }
};
const answered = () => world.board.answered.map((one) => one.request.pauseId);
const toasts = () => world.telegram.callsOf("answerCallbackQuery").map((one) => one.params.text);
const messages = () => world.telegram.sent.map((one) => one.params.text);

describe("polling keeps an answer another instance may take", () => {
  it("tells the person once, and records it when it can be taken; until then it is not confirmed", async () => {
    const other = anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    poll();
    await turn();
    await pass(20);
    expect(world.telegram.confirmedOffset).toBe(0);
    expect(toasts()).toStrictEqual([NOT_NOW]);
    expect(reports).toStrictEqual([]);
    other.isOther = false;
    await pass(30);
    expect(answered()).toStrictEqual([PAUSE_A]);
    expect(world.telegram.confirmedOffset).toBe(8);
    expect(reports).toStrictEqual(["accepted"]);
    expect(messages()).toStrictEqual(["Recorded."]);
  });

  it("tells a person who replied once too", async () => {
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:300" });
    anotherBuildHasA();
    world.telegram.enqueue(reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 300 }));
    poll();
    await turn();
    await pass(60);
    expect(messages()).toStrictEqual([NOT_NOW]);
  });

  it("tries it after 1, 2, 4, 8, 16 and then every 30 seconds, while a new answer of another chat waits a second at most", async () => {
    const other = anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    poll();
    await turn();
    let tries = 1;
    for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
      expect(other.tries).toBe(tries);
      await pass(wait - 1);
      expect(other.tries).toBe(tries);
      await pass(1);
      tries += 1;
    }
    expect(other.tries).toBe(8);
    world.telegram.enqueue(approve(8, PAUSE_B));
    await pass(1);
    expect(answered()).toStrictEqual([PAUSE_B]);
    expect(other.tries).toBe(8);
  });

  it("lets it go after five minutes: confirmed, logged, counted as failed, and the person reads the second text", async () => {
    anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    const one = world.instance();
    running.push(startTelegramPolling(one.app, { channel: CHANNEL }));
    await turn();
    await pass(299);
    expect(messages()).toStrictEqual([]);
    expect(world.telegram.confirmedOffset).toBe(0);
    await pass(31);
    expect(toasts()).toStrictEqual([NOT_NOW]);
    expect(messages()).toStrictEqual([UNCONFIRMED]);
    expect(world.telegram.confirmedOffset).toBe(8);
    expect(reports).toStrictEqual(["failed"]);
    expect(answered()).toStrictEqual([]);
    expect(one.logger.errors.map((entry) => entry.code)).toStrictEqual([
      "telegram.answer-unconfirmed",
    ]);
    expect(one.logger.errors[0]?.message).toContain("not tried again");
  });

  it("gives it up sooner when a full batch waits behind it, but not at its first try", async () => {
    anotherBuildHasA();
    world.telegram.enqueue(approve(1, PAUSE_A));
    for (let updateId = 2; updateId <= 100; updateId += 1)
      world.telegram.enqueue({ update_id: updateId, message: { text: "hello" } });
    world.telegram.enqueue(approve(101, PAUSE_B));
    poll();
    await turn();
    expect(messages()).toStrictEqual([]);
    await pass(1);
    expect(messages()).toStrictEqual([UNCONFIRMED]);
    expect(answered()).toStrictEqual([PAUSE_B]);
  });

  it("a store that fails beside it is still waited for with growing pauses", async () => {
    const other = anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    world.telegram.enqueue(approve(8, PAUSE_B));
    world.board.fail(new Error("store down"), 3);
    poll();
    await turn();
    await pass(6);
    expect(world.board.seen).toHaveLength(3);
    await pass(1);
    expect(answered()).toStrictEqual([PAUSE_B]);
    expect(other.tries).toBeGreaterThan(1);
  });

  it("the next leader, of the build that has the channel, is served it after a stop", async () => {
    const other = anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    const first = poll();
    await turn();
    await first.stop();
    expect(world.telegram.confirmedOffset).toBe(0);
    other.isOther = false;
    poll("pod-b");
    await turn();
    expect(answered()).toStrictEqual([PAUSE_A]);
  });
});

function listening() {
  const { app, logger } = world.instance();
  const listener = telegramWebhookListener(app, { secretToken: SECRET, channel: CHANNEL });
  const post = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return { listener, logger, post, deliver: () => post(approve(7, PAUSE_A)) };
}

describe("the webhook asks Telegram for such an answer again", () => {
  it("with a 500, telling the person once; the redelivery is recorded once", async () => {
    const other = anotherBuildHasA();
    const { deliver, listener } = listening();
    expect([await deliver(), await deliver()]).toStrictEqual([500, 500]);
    await listener.settled();
    expect(toasts()).toStrictEqual([NOT_NOW]);
    other.isOther = false;
    expect([await deliver(), await deliver()]).toStrictEqual([200, 200]);
    expect(answered()).toStrictEqual([PAUSE_A]);
  });

  it("until five minutes after the first delivery: then a 200, an error in the log, and the second text, once each", async () => {
    anotherBuildHasA();
    const { deliver, listener, logger } = listening();
    expect(await deliver()).toBe(500);
    await world.clock.advance(seconds(299));
    expect(await deliver()).toBe(500);
    await world.clock.advance(seconds(1));
    expect([await deliver(), await deliver()]).toStrictEqual([200, 200]);
    await listener.settled();
    expect(toasts()).toStrictEqual([NOT_NOW]);
    expect(messages()).toStrictEqual([UNCONFIRMED]);
    expect(logger.errors.filter((one) => one.code === "telegram.answer-unconfirmed")).toHaveLength(
      1,
    );
  });

  it("a store that fails for five minutes too: the tap is told nothing that may be false", async () => {
    world.board.fail(new Error("store down"), Infinity);
    const { deliver, listener } = listening();
    expect(await deliver()).toBe(500);
    await world.clock.advance(seconds(301));
    expect(await deliver()).toBe(200);
    await listener.settled();
    expect(toasts()).toStrictEqual([CHECKING]);
    expect(messages()).toStrictEqual([UNCONFIRMED]);
  });

  it("a store that fails and then a build without the channel: the person reads that the answer may still count", async () => {
    world.board.fail(new Error("store down"));
    const { deliver, listener } = listening();
    expect(await deliver()).toBe(500);
    anotherBuildHasA();
    expect([await deliver(), await deliver()]).toStrictEqual([500, 500]);
    await listener.settled();
    expect(toasts()).toStrictEqual([CHECKING]);
    expect(messages()).toStrictEqual([NOT_NOW]);
  });

  it("a permit that failed says nothing of the person: it may still count", async () => {
    const cause = new Error("the directory is down");
    world.board.fail(new PauseError.PermissionDenied({ message: "permitAnswer failed", cause }));
    const { deliver, listener } = listening();
    expect([await deliver(), await deliver()]).toStrictEqual([500, 200]);
    await listener.settled();
    expect(toasts()).toStrictEqual([NOT_NOW]);
    expect(answered()).toStrictEqual([PAUSE_A]);
  });

  it("NotPossibleNowError keeps its name and message", async () => {
    const { NotPossibleNowError } = await import("../src/update/not-possible-now-error.js");
    const { FailedAnswers } = await import("../src/update/failed-answers.js");
    const { TelegramLog } = await import("../src/support/telegram-log.js");
    const error = new NotPossibleNowError();
    expect(error.name).toBe("NotPossibleNowError");
    expect(error.message).toBe("the answer cannot be checked now");
    const one = world.instance();
    const failed = new FailedAnswers(world.clock, new TelegramLog(one.logger, world.clock), () =>
      Promise.resolve(true),
    );
    const boom = new Error("unexpected");
    const quiet = { ended: () => undefined, delayed: () => undefined };
    await expect(failed.settle(99, () => Promise.reject(boom), quiet)).rejects.toBe(boom);
    await expect(failed.settle(100, () => Promise.reject(otherBuilds()), quiet)).rejects.toThrow();
    await world.clock.advance(seconds(301));
    await expect(failed.settle(100, () => Promise.reject(otherBuilds()), quiet)).rejects.toThrow(
      "another build",
    );
  });

  it("FailedAnswers keeps the first failure in insertion order when the map is full", async () => {
    const { FailedAnswers } = await import("../src/update/failed-answers.js");
    const { NotPossibleNowError } = await import("../src/update/not-possible-now-error.js");
    const { TelegramLog } = await import("../src/support/telegram-log.js");
    const one = world.instance();
    const failed = new FailedAnswers(world.clock, new TelegramLog(one.logger, world.clock), () =>
      Promise.resolve(false),
    );
    const quiet = { ended: () => undefined, delayed: () => undefined };
    const fail = () => Promise.reject(otherBuilds());
    for (let id = 0; id < 10_000; id += 1)
      await failed.settle(id, fail, quiet).catch(() => undefined);
    await world.clock.advance(seconds(100));
    await expect(failed.settle(0, fail, quiet)).rejects.toThrow(NotPossibleNowError);
    await world.clock.advance(seconds(100));
    await expect(failed.settle(10_000, fail, quiet)).rejects.toThrow(NotPossibleNowError);
    await world.clock.advance(seconds(101));
    await expect(failed.settle(0, fail, quiet)).rejects.toThrow(NotPossibleNowError);
  });

  it("PauseFinder filters careless lookups and separates pauses opened between queries", async () => {
    const { PauseFinder } = await import("../src/update/pause-finder.js");
    const { PauseStatus } = await import("@agboss/core");
    const one = world.instance();
    let call = 0;
    const base = {
      pauseId: PAUSE_A,
      tenantId: "tenant-1",
      channel: CHANNEL,
      externalRef: "100:101",
    };
    const sloppy = {
      ...one.app,
      findPauses: () => {
        call += 1;
        if (call === 1) return Promise.resolve({ items: [] });
        return Promise.resolve({
          items: [
            { ...base, status: PauseStatus.Pending },
            { ...base, pauseId: PAUSE_B, status: PauseStatus.Resolved },
            { ...base, pauseId: PAUSE_C, externalRef: "999:999", status: PauseStatus.Pending },
            { ...base, pauseId: "d".repeat(32), channel: "other", status: PauseStatus.Pending },
          ],
        });
      },
    };
    const found = await new PauseFinder(sloppy, { channel: CHANNEL }).cardsAt("100:101");
    expect(found.open.map((p) => p.pauseId)).toStrictEqual([PAUSE_A]);
    expect(found.closed.map((p) => p.pauseId)).toStrictEqual([PAUSE_B]);
  });

  it("PersonTeller deduplicates delayed notices per tap/reply and skips sending when click coordinates are missing", async () => {
    const { PersonTeller } = await import("../src/update/person-teller.js");
    const { TelegramLog } = await import("../src/support/telegram-log.js");
    const one = world.instance();
    const teller = new PersonTeller(one.client, new TelegramLog(one.logger, world.clock));
    const c1 = { id: "c1", fromId: 1, data: "d" };
    const c2 = { id: "c2", fromId: 1, data: "d" };
    teller.ofClick(c1).delayed(NOT_NOW);
    teller.ofClick(c1).delayed(NOT_NOW);
    teller.ofClick(c2).delayed(NOT_NOW);
    const r1 = {
      fromId: 1,
      chatId: 100,
      messageId: 1,
      said: { text: "a" },
      isOnBehalfOfChat: false,
    };
    const r2 = {
      fromId: 1,
      chatId: 100,
      messageId: 2,
      said: { text: "b" },
      isOnBehalfOfChat: false,
    };
    teller.ofReply(r1).delayed(undefined);
    teller.ofReply(r1).delayed(NOT_NOW);
    teller.ofReply(r1).delayed(NOT_NOW);
    teller.ofReply(r2).delayed(NOT_NOW);
    await teller.settled();
    expect(toasts()).toStrictEqual([NOT_NOW, NOT_NOW]);
    expect(messages()).toStrictEqual([NOT_NOW, NOT_NOW]);
    world.telegram.failOnce("answerCallbackQuery", 400, "old");
    world.telegram.failOnce("answerCallbackQuery", 400, "old");
    teller.click({ id: "m1", fromId: 1, data: "d", chatId: 100 }, "x");
    teller.click({ id: "m2", fromId: 1, data: "d", messageId: 5 }, "x");
    await teller.settled();
    expect(messages()).toStrictEqual([NOT_NOW, NOT_NOW]);
  });

  it("a reply whose card cannot be looked up is told so in the end; one to a person's message is nobody's answer", async () => {
    world.board.failListings(Infinity);
    const { post, listener } = listening();
    const answer = reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 300 });
    const chatter = reply({ updateId: 2, fromId: 1001, text: "yes", replyTo: 301 });
    const replied = { message_id: 301, from: { id: 7, is_bot: false } };
    const toPerson = { ...chatter, message: { ...chatter.message, reply_to_message: replied } };
    expect([await post(answer), await post(toPerson)]).toStrictEqual([500, 200]);
    await world.clock.advance(seconds(301));
    expect(await post(answer)).toBe(200);
    await listener.settled();
    expect(messages()).toStrictEqual([UNCONFIRMED]);
  });
});

describe("the texts of an answer nobody could confirm", () => {
  it("fit a toast, and say neither that it was not taken nor to press again", () => {
    for (const text of [NOT_NOW, UNCONFIRMED, CHECKING]) {
      expect(text.length).toBeLessThanOrEqual(200);
      expect(text).not.toMatch(/not (?:taken|recorded|accepted)|press|refused|try again/iu);
    }
  });
});
