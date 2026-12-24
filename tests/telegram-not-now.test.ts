/**
 * An answer this instance cannot take now and another one may (`mayPass`): during a rolling deployment the pause's channel may be
 * another build's. It is kept at Telegram and tried again for a while, the person is told, and nobody else waits for it.
 */
import { ExecutionError } from "@agboss/core";
import { minutes, seconds } from "@agboss/core/units";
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
  "Not possible right now, so your answer is not recorded yet. It is tried again for some minutes. If nothing changes here, please answer again.";
const LOST_TAP = "Your answer was not recorded. Please press the button again.";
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

  it("gives it up after 15 minutes: confirmed, logged, counted as failed, and the person is asked to answer again", async () => {
    anotherBuildHasA();
    world.telegram.enqueue(approve(7, PAUSE_A));
    poll();
    await turn();
    await pass(minutes(15) / 1000 - 1);
    expect(messages()).toStrictEqual([]);
    expect(world.telegram.confirmedOffset).toBe(0);
    await pass(31);
    expect(messages()).toStrictEqual([LOST_TAP]);
    expect(world.telegram.confirmedOffset).toBe(8);
    expect(reports).toStrictEqual(["failed"]);
    expect(answered()).toStrictEqual([]);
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
    expect(messages()).toStrictEqual([LOST_TAP]);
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

describe("the webhook asks Telegram for such an answer again", () => {
  it("with a 500, telling the person once; the redelivery is recorded once", async () => {
    const other = anotherBuildHasA();
    const listener = telegramWebhookListener(world.instance().app, {
      secretToken: SECRET,
      channel: CHANNEL,
    });
    const deliver = () =>
      listener.statusOf({
        headers: { [SECRET_HEADER]: SECRET },
        body: JSON.stringify(approve(7, PAUSE_A)),
      });
    expect([await deliver(), await deliver()]).toStrictEqual([500, 500]);
    await listener.settled();
    expect(toasts()).toStrictEqual([NOT_NOW]);
    other.isOther = false;
    expect([await deliver(), await deliver()]).toStrictEqual([200, 200]);
    expect(answered()).toStrictEqual([PAUSE_A]);
  });
});
