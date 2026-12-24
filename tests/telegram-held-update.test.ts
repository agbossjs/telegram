import { seconds } from "@agboss/core/units";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startTelegramPolling,
  type TelegramPollingHandle,
} from "../src/polling/start-telegram-polling.js";
import { approve, reply } from "./support/updates.js";
import { CHANNEL, PAUSE_A, PAUSE_B, World } from "./support/world.js";

const reports = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("@agboss/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agboss/core")>()),
  reportChannelInbound: (_app: object, report: { outcome?: string }) =>
    reports.push(report.outcome),
}));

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

function poll(name = "pod-a") {
  const one = world.instance(name);
  const handle = startTelegramPolling(one.app, { channel: CHANNEL });
  running.push(handle);
  return { one, handle };
}
const turn = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
/** Lets `count` seconds pass in steps, so that the leader renews its slot meanwhile. */
const pass = async (count: number): Promise<void> => {
  for (let left = count; left > 0; left -= 1) {
    await world.clock.advance(seconds(Math.min(left, 1)));
    await turn();
  }
};
const answered = () => world.board.answered.map((one) => one.request.pauseId);
const down = () => new Error("store down");

describe("an update that failed is never confirmed", () => {
  it("survives an outage longer than any number of attempts, and is then recorded and confirmed", async () => {
    world.board.fail(down(), 12);
    world.telegram.enqueue(approve(7, PAUSE_A));
    poll();
    for (let i = 0; i < 30 && answered().length === 0; i += 1) {
      await turn();
      expect(world.telegram.confirmedOffset).toBe(0);
      await pass(30);
    }
    expect(answered()).toStrictEqual([PAUSE_A]);
    expect(world.board.seen).toHaveLength(13);
    expect(world.telegram.confirmedOffset).toBe(8);
    expect(reports).toStrictEqual(["accepted"]);
  });

  it("is asked for again after 1, 2, 4, 8, 16 and then every 30 seconds; a success begins the count again", async () => {
    world.board.fail(down(), 7);
    world.telegram.enqueue(approve(7, PAUSE_A));
    poll();
    await turn();
    let attempts = 1;
    for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
      expect(world.board.seen).toHaveLength(attempts);
      await pass(wait - 0.5);
      expect(world.board.seen).toHaveLength(attempts);
      await pass(0.5);
      attempts += 1;
    }
    expect(world.board.seen).toHaveLength(8);
    world.board.fail(down());
    world.telegram.enqueue(approve(8, PAUSE_B));
    await turn();
    await pass(1);
    expect(answered()).toStrictEqual([PAUSE_A, PAUSE_B]);
  });

  it("holds nobody else's answer: those after it are recorded, once, and confirmed with it", async () => {
    world.telegram.enqueue(approve(6, PAUSE_C));
    const record = world.board.enqueueResume.bind(world.board);
    // only the pause A fails, for as long as the test says
    let isDown = true;
    world.board.enqueueResume = async (request, options) => {
      if (isDown && request.pauseId === PAUSE_A) throw down();
      return record(request, options);
    };
    world.telegram.enqueue(approve(7, PAUSE_A));
    world.telegram.enqueue(approve(8, PAUSE_B));
    poll();
    await turn();
    await pass(1);
    await pass(2);
    expect(answered()).toStrictEqual([PAUSE_C, PAUSE_B]);
    expect(world.telegram.confirmedOffset).toBe(7);
    expect(reports).toStrictEqual(["accepted", "accepted"]);
    isDown = false;
    await pass(4);
    expect(answered()).toStrictEqual([PAUSE_C, PAUSE_B, PAUSE_A]);
    await turn();
    expect(world.telegram.confirmedOffset).toBe(9);
    expect(reports).toStrictEqual(["accepted", "accepted", "accepted"]);
  });

  it("a stop confirms only what is before it, reports it failed, and the next leader records it", async () => {
    world.telegram.enqueue(approve(7, PAUSE_A));
    const first = poll();
    await turn();
    world.board.fail(down(), 1);
    world.telegram.enqueue(approve(8, PAUSE_B));
    await turn();
    await first.handle.stop();
    expect(world.telegram.confirmedOffset).toBe(8);
    expect(reports).toStrictEqual(["accepted", "failed"]);
    poll("pod-b");
    await turn();
    expect(answered()).toStrictEqual([PAUSE_A, PAUSE_B]);
    expect(reports).toStrictEqual(["accepted", "failed", "accepted"]);
  });
});

const STRANGER = 666;
const UNCONFIRMED = "We could not confirm your answer. Look at the card before you answer again.";
/** A message nobody has to answer. */
const chatter = (updateId: number) => ({
  update_id: updateId,
  message: {
    message_id: 5000 + updateId,
    from: { id: 7, is_bot: false },
    chat: { id: 100 },
    text: "hello",
  },
});
const chat = (from: number, count: number): void => {
  for (let i = 0; i < count; i += 1) world.telegram.enqueue(chatter(from + i));
};
/** The answers of `fromId` fail for as long as this is not undone (a permit that throws for people it does not know). */
const failFor = (fromId: number): (() => void) => {
  const record = world.board.enqueueResume.bind(world.board);
  let isFailing = true;
  world.board.enqueueResume = async (request, options) => {
    const { actor } = options as { actor: { id: string } };
    if (isFailing && actor.id === String(fromId)) throw new Error("no such user");
    return record(request, options);
  };
  return () => (isFailing = false);
};
/** The people who were told that nobody could confirm their answer. */
const told = () =>
  world.telegram.sent.map((one) => one.params.text).filter((text) => text === UNCONFIRMED);

describe("one update that always fails does not stop the bot: it is given up once the batch behind it is full", () => {
  it("after five minutes, when nobody else answered meanwhile; those behind it are then served", async () => {
    failFor(STRANGER);
    world.telegram.enqueue(approve(1, PAUSE_A, STRANGER));
    chat(2, 99);
    world.telegram.enqueue(approve(101, PAUSE_B));
    const { one } = poll();
    await turn();
    await pass(290);
    expect(answered()).toStrictEqual([]);
    expect(told()).toStrictEqual([]);
    await pass(40);
    expect(answered()).toStrictEqual([PAUSE_B]);
    expect(world.telegram.confirmedOffset).toBe(102);
    expect(told()).toStrictEqual([UNCONFIRMED]);
    expect(reports.filter((outcome) => outcome === "failed")).toHaveLength(1);
    expect(
      one.logger.entries.filter((entry) => entry.code === "telegram.answer-unconfirmed"),
    ).toHaveLength(1);
  });

  it("at its next failure, when somebody else's answer was recorded since it began to fail", async () => {
    failFor(STRANGER);
    world.telegram.enqueue(approve(1, PAUSE_A, STRANGER));
    world.telegram.enqueue(approve(2, PAUSE_C));
    chat(3, 98);
    world.telegram.enqueue(approve(101, PAUSE_B));
    const { one, handle } = poll();
    await turn();
    expect(answered()).toStrictEqual([PAUSE_C]);
    expect(told()).toStrictEqual([]);
    await pass(1);
    expect(answered()).toStrictEqual([PAUSE_C, PAUSE_B]);
    expect(told()).toStrictEqual([UNCONFIRMED]);
    await handle.stop();
    expect(reports.filter((o) => o !== "ignored")).toStrictEqual([
      "accepted",
      "failed",
      "accepted",
    ]);
    const givenUp = one.logger.errors.filter((e) => e.code === "telegram.update-given-up");
    expect(givenUp).toHaveLength(1);
    expect(givenUp[0]?.message).toContain("not tried again");
  });

  it("after five minutes when there is room behind it too: the vendor's updates are not tried for ever", async () => {
    failFor(STRANGER);
    world.telegram.enqueue(approve(1, PAUSE_A, STRANGER));
    world.telegram.enqueue(approve(2, PAUSE_C));
    chat(3, 97);
    poll();
    await turn();
    await pass(299);
    expect(told()).toStrictEqual([]);
    await pass(31);
    expect(told()).toStrictEqual([UNCONFIRMED]);
    expect(answered()).toStrictEqual([PAUSE_C]);
    expect(world.telegram.confirmedOffset).toBe(100);
  });

  it("one that failed once and is then recorded is not given up, however full the batch", async () => {
    world.board.fail(down());
    world.telegram.enqueue(approve(1, PAUSE_A));
    world.telegram.enqueue(approve(2, PAUSE_C));
    chat(3, 120);
    const { handle } = poll();
    await turn();
    await pass(1);
    await handle.stop();
    expect(answered()).toStrictEqual([PAUSE_C, PAUSE_A]);
    expect(told()).toStrictEqual([]);
    expect(reports.filter((o) => o !== "ignored")).toStrictEqual(["accepted", "accepted"]);
  });

  it("keeps the incoming offset when no update in a batch is confirmed", async () => {
    const { UpdateBatch } = await import("../src/polling/update-batch.js");
    const { TelegramLog } = await import("../src/support/telegram-log.js");
    const { TelegramUpdateHandler } = await import("../src/update/update-handler.js");
    const one = world.instance();
    const log = new TelegramLog(one.logger, world.clock);
    const updates = new TelegramUpdateHandler(one.app, one.client, log, { channel: CHANNEL }, true);
    const batch = new UpdateBatch(
      updates,
      { app: one.app, clock: world.clock, channel: CHANNEL, transport: "bot-poll" },
      log,
    );
    const end = await batch.handle([], 42, new AbortController().signal);
    expect(end.offset).toBe(42);
  });

  it("several that always fail are given up one after another", async () => {
    failFor(STRANGER);
    world.telegram.enqueue(approve(1, PAUSE_A, STRANGER));
    world.telegram.enqueue(approve(2, PAUSE_C, STRANGER));
    chat(3, 200);
    world.telegram.enqueue(approve(203, PAUSE_B));
    poll();
    await turn();
    await pass(400);
    expect(answered()).toStrictEqual([PAUSE_B]);
    expect(told()).toStrictEqual([UNCONFIRMED, UNCONFIRMED]);
  });

  it("a person who replied reads it under the reply", async () => {
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:300" });
    failFor(STRANGER);
    world.telegram.enqueue(reply({ updateId: 1, fromId: STRANGER, text: "yes", replyTo: 300 }));
    chat(2, 120);
    poll();
    await turn();
    await pass(330);
    expect(told()).toStrictEqual([UNCONFIRMED]);
    expect(world.telegram.sent[0]?.params.reply_parameters).toMatchObject({ message_id: 501 });
  });

  it("a failing reply is given up at its next failure once another answer succeeded and a full batch waits behind it", async () => {
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:300" });
    failFor(STRANGER);
    world.telegram.enqueue(reply({ updateId: 1, fromId: STRANGER, text: "yes", replyTo: 300 }));
    world.telegram.enqueue(approve(2, PAUSE_C));
    chat(3, 98);
    world.telegram.enqueue(approve(101, PAUSE_B));
    const { handle } = poll();
    await turn();
    expect(answered()).toStrictEqual([PAUSE_C]);
    expect(told()).toStrictEqual([]);
    await pass(1);
    expect(answered()).toStrictEqual([PAUSE_C, PAUSE_B]);
    expect(told()).toStrictEqual([UNCONFIRMED]);
    expect(world.telegram.sent[0]?.params.reply_parameters).toMatchObject({ message_id: 501 });
    await handle.stop();
  });
});

describe("while the store as a whole is down nothing is dropped", () => {
  it("an hour of it, with more waiting than Telegram serves at once: every answer is recorded after it", async () => {
    world.board.fail(down(), Infinity);
    world.board.failListings(Infinity);
    world.telegram.enqueue(approve(1, PAUSE_A));
    chat(2, 150);
    world.telegram.enqueue(approve(152, PAUSE_B));
    poll();
    await turn();
    await pass(3600);
    expect(told()).toStrictEqual([]);
    expect(world.telegram.confirmedOffset).toBe(0);
    world.board.fail(down(), 0);
    world.board.failListings(0);
    await pass(30);
    expect(answered()).toStrictEqual([PAUSE_A, PAUSE_B]);
    expect(told()).toStrictEqual([]);
  });
});
