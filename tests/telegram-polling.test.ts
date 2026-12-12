import { seconds } from "@agboss/core/units";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import type { TelegramPollingHandle } from "../src/polling/start-telegram-polling.js";
import { approve } from "./support/updates.js";
import { PAUSE_A, PAUSE_B, World } from "./support/world.js";

const KEY = (world: World) => `telegram:poller:${world.instance().settings.botKey}`;
const running: TelegramPollingHandle[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((handle) => handle.stop()));
});

function poll(world: World, name?: string) {
  const one = world.instance(name);
  const handle = startTelegramPolling(one.app);
  running.push(handle);
  return { one, handle };
}

const answered = (world: World) =>
  vi.waitFor(() => {
    expect(world.telegram.callsOf("answerCallbackQuery").length).toBeGreaterThan(0);
  });

describe("getUpdates polling, NAT-free", () => {
  it("answers a click with the verified actor and asks for the next updates from update_id + 1", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.enqueue(approve(41, PAUSE_A, 1001));
    const { handle } = poll(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    expect(world.board.seen[0]?.options).toStrictEqual({
      tenantId: "tenant-1",
      actor: { id: "1001" },
    });
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("getUpdates").length).toBeGreaterThanOrEqual(2);
    });
    expect(world.telegram.callsOf("getUpdates")[1]?.params.offset).toBe(42);
    expect(world.telegram.callsOf("getUpdates")[0]?.params).toMatchObject({
      timeout: 10,
      allowed_updates: ["callback_query", "message"],
    });
    expect(world.telegram.callsOf("getUpdates")[0]?.params).not.toHaveProperty("offset");
    await handle.stop();
  });

  it("a duplicate update (Telegram serves it again) resumes the pause once", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.enqueue(approve(41, PAUSE_A));
    world.telegram.enqueue(approve(41, PAUSE_A));
    poll(world);
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("getUpdates").length).toBeGreaterThanOrEqual(2);
    });
    expect(world.board.seen).toHaveLength(1);
    expect(world.telegram.callsOf("answerCallbackQuery")).toHaveLength(1);
  });

  it("stop() confirms the handled offset at Telegram, so a restart is not served the update again", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.enqueue(approve(41, PAUSE_A));
    const { handle } = poll(world);
    await answered(world);
    await handle.stop();
    expect(world.telegram.confirmedOffset).toBe(42);
    expect(world.telegram.queued).toBe(0);
  });

  it("resumes after a restart that never confirmed: the update is served again and settles as already answered", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.enqueue(approve(41, PAUSE_A));
    const first = poll(world);
    await answered(world);
    await first.handle.stop();
    world.telegram.enqueue(approve(41, PAUSE_A)); // what a crash before the confirmation leaves at Telegram
    const second = poll(world);
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("answerCallbackQuery")).toHaveLength(2);
    });
    expect(world.board.seen).toHaveLength(1);
    expect(world.telegram.callsOf("answerCallbackQuery")[1]?.params.text).toBe(
      "This request is already answered or closed.",
    );
    await second.handle.stop();
  });

  it("carries on from the offset after a restart: only newer updates are handled", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.enqueue(approve(41, PAUSE_A));
    const first = poll(world);
    await answered(world);
    await first.handle.stop();
    world.telegram.enqueue(approve(42, PAUSE_B));
    poll(world);
    await vi.waitFor(() => {
      expect(world.board.seen.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A, PAUSE_B]);
    });
  });
});

describe("two pollers, one bot", () => {
  it("one polls, the other stands by: zero 409s, one concurrent getUpdates", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    poll(world, "pod-a");
    await vi.waitFor(() => {
      expect(world.limits.heldBy(KEY(world))).toStrictEqual(["pod-a"]);
    });
    poll(world, "pod-b");
    await world.clock.advance(seconds(20));
    world.telegram.enqueue(approve(1, PAUSE_A));
    await answered(world);
    expect(world.telegram.conflicts).toBe(0);
    expect(world.telegram.maxActivePolls).toBe(1);
    expect(world.limits.heldBy(KEY(world))).toStrictEqual(["pod-a"]);
    expect(world.board.seen).toHaveLength(1);
  });

  it("stopping the leader frees the slot at once and the peer takes over without losing an update", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:101" });
    const a = poll(world, "pod-a");
    await vi.waitFor(() => {
      expect(world.limits.heldBy(KEY(world))).toStrictEqual(["pod-a"]);
    });
    poll(world, "pod-b");
    world.telegram.enqueue(approve(1, PAUSE_A));
    await answered(world);
    await a.handle.stop();
    expect(world.limits.heldBy(KEY(world))).toStrictEqual([]);
    world.telegram.enqueue(approve(2, PAUSE_B));
    await world.clock.advance(seconds(5)); // the standby's next look at the slot
    await vi.waitFor(() => {
      expect(world.board.seen.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A, PAUSE_B]);
    });
    expect(world.limits.heldBy(KEY(world))).toStrictEqual(["pod-b"]);
    expect(world.telegram.conflicts).toBe(0);
    expect(world.telegram.maxActivePolls).toBe(1);
  });

  it("a leader whose slot is gone from the store stops polling, and the peer that takes it polls alone", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    poll(world, "pod-a");
    await vi.waitFor(() => {
      expect(world.limits.heldBy(KEY(world))).toStrictEqual(["pod-a"]);
    });
    poll(world, "pod-b");
    world.limits.evict(KEY(world));
    await world.clock.advance(seconds(5)); // pod-a renews and finds the slot gone; pod-b looks and takes it
    world.telegram.enqueue(approve(1, PAUSE_A));
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    await world.clock.advance(seconds(20));
    expect(world.limits.heldBy(KEY(world))).toHaveLength(1);
    expect(world.telegram.maxActivePolls).toBe(1);
  });

  it("stop() aborts the long poll in flight and releases the slot, with no clock moving", async () => {
    const world = new World();
    const { handle } = poll(world, "pod-a");
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("getUpdates")).toHaveLength(1);
    });
    await handle.stop();
    expect(world.limits.heldBy(KEY(world))).toStrictEqual([]);
    expect(world.telegram.callsOf("getUpdates")).toHaveLength(1);
  });
});

describe("failures do not lose or loop", () => {
  it("a failed handling is tried again, and the update is handled once it can be", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.board.fail(new Error("the application is down"));
    world.telegram.enqueue(approve(1, PAUSE_A));
    poll(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    await world.clock.advance(seconds(1));
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(2);
    });
    await answered(world);
    expect(world.board.listings.length).toBeGreaterThan(0);
  });

  it("an update that never handles is set aside after its attempts, logged, and the next one goes on", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:101" });
    world.board.fail(new Error("down"), 3);
    world.telegram.enqueue({ update_id: 1, callback_query: "garbage" });
    world.telegram.enqueue(approve(2, PAUSE_A));
    world.telegram.enqueue(approve(3, PAUSE_B));
    const { one } = poll(world);
    for (let i = 0; i < 40 && world.board.seen.length < 4; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await world.clock.advance(seconds(1));
    }
    await vi.waitFor(() => {
      expect(world.board.seen.map((x) => x.request.pauseId)).toStrictEqual([
        PAUSE_A,
        PAUSE_A,
        PAUSE_A,
        PAUSE_B,
      ]);
    });
    expect(one.logger.errors.map((entry) => entry.code)).toStrictEqual(["telegram.update-dropped"]);
    await vi.waitFor(() => {
      expect(world.telegram.confirmedOffset).toBe(4);
    });
  });

  it("a 409 or a failing getUpdates backs off and goes on; the log names the code, never the token", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    world.telegram.failOnce("getUpdates", 409, "Conflict: terminated by other getUpdates request");
    const { one } = poll(world);
    await vi.waitFor(() => {
      expect(one.logger.entries.map((e) => e.code)).toContain("telegram.poll-failed");
    });
    world.telegram.enqueue(approve(1, PAUSE_A));
    await world.clock.advance(seconds(5));
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    expect(one.logger.text).toContain("409");
    expect(one.logger.text).not.toContain(world.telegram.token);
  });

  it("a store that is down only delays the poller: it stands by, then leads", async () => {
    const world = new World();
    world.limits.setDown(true);
    const { one } = poll(world);
    await vi.waitFor(() => {
      expect(one.logger.entries.map((e) => e.code)).toContain("telegram.poller-store-failed");
    });
    world.limits.setDown(false);
    await world.clock.advance(seconds(5));
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("getUpdates").length).toBeGreaterThan(0);
    });
  });
});
