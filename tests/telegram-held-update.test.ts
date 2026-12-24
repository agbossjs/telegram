import { seconds } from "@agboss/core/units";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startTelegramPolling,
  type TelegramPollingHandle,
} from "../src/polling/start-telegram-polling.js";
import { approve } from "./support/updates.js";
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
