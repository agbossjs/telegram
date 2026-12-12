import { PauseClosedReason } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TelegramNoticeMemory } from "../src/channel/telegram-notice-memory.js";
import { closedStatus } from "../src/channel/status.js";
import { LeaderLease } from "../src/polling/leader-lease.js";
import { startTelegramPolling } from "../src/polling/start-telegram-polling.js";
import type { TelegramPollingHandle } from "../src/polling/start-telegram-polling.js";
import { BoundedMap } from "../src/update/bounded-map.js";
import { FakeRateLimits } from "./support/fake-leases.js";
import { approve } from "./support/updates.js";
import { PAUSE_A, PAUSE_B, World } from "./support/world.js";
import { VirtualClock } from "@agboss/core/testing";

const running: TelegramPollingHandle[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((handle) => handle.stop()));
});

function start(world: World, name = "pod-a") {
  const one = world.instance(name);
  const handle = startTelegramPolling(one.app);
  running.push(handle);
  return { one, handle };
}
const key = (world: World) => `telegram:poller:${world.instance().settings.botKey}`;
const open = (world: World, ...ids: string[]) => {
  for (const pauseId of ids)
    world.board.open({ pauseId, tenantId: "tenant-1", externalRef: "100:101" });
};
const polls = (world: World) => world.telegram.callsOf("getUpdates");

describe("the offset", () => {
  it("is confirmed on a stop that interrupts a batch, up to the last update handled, and no further", async () => {
    const world = new World();
    open(world, PAUSE_A, PAUSE_B);
    const release = world.board.hold();
    world.telegram.enqueue(approve(10, PAUSE_A));
    world.telegram.enqueue(approve(11, PAUSE_B));
    const { handle } = start(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    const stopping = handle.stop();
    release();
    await stopping;
    expect(world.board.seen).toHaveLength(1); // update 11 was left for the next leader
    expect(polls(world).at(-1)?.params).toStrictEqual({
      offset: 11,
      timeout: 0,
      limit: 1,
      allowed_updates: ["callback_query", "message"],
    });
    expect(world.telegram.confirmedOffset).toBe(11);
  });

  it("is not confirmed when nothing was handled, and a failed confirmation does not fail the stop", async () => {
    const quiet = new World();
    const first = start(quiet);
    await vi.waitFor(() => {
      expect(polls(quiet)).toHaveLength(1);
    });
    await first.handle.stop();
    expect(polls(quiet)).toHaveLength(1);

    const world = new World();
    open(world, PAUSE_A, PAUSE_B);
    const release = world.board.hold();
    world.telegram.enqueue(approve(10, PAUSE_A));
    world.telegram.enqueue(approve(11, PAUSE_B));
    const { handle } = start(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    world.telegram.failOnce("getUpdates", 500, "oops");
    const stopping = handle.stop();
    release();
    await expect(stopping).resolves.toBeUndefined();
    expect(world.telegram.confirmedOffset).toBe(0);
  });

  it("is not confirmed by a leader that lost its slot; the new leader is served the rest", async () => {
    const world = new World();
    open(world, PAUSE_A, PAUSE_B);
    const release = world.board.hold();
    world.telegram.enqueue(approve(10, PAUSE_A));
    world.telegram.enqueue(approve(11, PAUSE_B));
    start(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    world.limits.evict(key(world));
    await world.clock.advance(seconds(5));
    release();
    await vi.waitFor(() => {
      expect(world.limits.acquisitions).toBe(2);
    });
    expect(polls(world).filter((call) => call.params.timeout === 0)).toStrictEqual([]);
    await vi.waitFor(() => {
      expect(world.board.seen.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A, PAUSE_B]);
    });
  });

  it("is carried by each next call, from update_id + 1, skipping an update that cannot be read", async () => {
    const world = new World();
    open(world, PAUSE_A);
    world.telegram.enqueue({ update_id: 5, odd: true });
    world.telegram.enqueue({ nothing: "here" } as never);
    world.telegram.enqueue(approve(7, PAUSE_A));
    start(world);
    await vi.waitFor(() => {
      expect(polls(world).length).toBeGreaterThanOrEqual(2);
    });
    expect(world.board.seen).toHaveLength(1);
    expect(polls(world)[1]?.params.offset).toBe(8);
  });

  it("a result that is no list is an empty batch", async () => {
    const world = new World();
    world.telegram.answerOnce("getUpdates", null);
    start(world);
    await vi.waitFor(() => {
      expect(polls(world).length).toBeGreaterThanOrEqual(2);
    });
    expect(world.board.seen).toStrictEqual([]);
  });
});

describe("the leader", () => {
  it("renews nothing after it stops, and logs nothing for the poll it aborted", async () => {
    const world = new World();
    const { one, handle } = start(world);
    await vi.waitFor(() => {
      expect(polls(world)).toHaveLength(1);
    });
    await handle.stop();
    expect(world.limits.renewals).toBe(0);
    expect(one.logger.entries).toStrictEqual([]);
  });

  it("a store that does not answer a renewal does not cost it the slot", async () => {
    const world = new World();
    open(world, PAUSE_A);
    start(world);
    await vi.waitFor(() => {
      expect(polls(world)).toHaveLength(1);
    });
    world.limits.setDown(true);
    await world.clock.advance(seconds(5));
    await vi.waitFor(() => {
      expect(world.limits.renewals).toBe(1);
    });
    world.limits.setDown(false);
    world.telegram.enqueue(approve(1, PAUSE_A));
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    expect(world.limits.acquisitions).toBe(1);
  });

  it("a slot that is gone ends the leading once, and it takes the slot again", async () => {
    const world = new World();
    start(world);
    await vi.waitFor(() => {
      expect(polls(world)).toHaveLength(1);
    });
    world.limits.evict(key(world));
    await world.clock.advance(seconds(5));
    await vi.waitFor(() => {
      expect(world.limits.acquisitions).toBe(2);
    });
    expect(polls(world).length).toBeGreaterThanOrEqual(2);
  });

  it("says in these words that the slot could not be read, and that an update was set aside", async () => {
    const world = new World();
    world.limits.setDown(true);
    const { one } = start(world);
    await vi.waitFor(() => {
      expect(one.logger.entries).toHaveLength(1);
    });
    expect(one.logger.entries[0]).toMatchObject({
      code: "telegram.poller-store-failed",
      message: "the leader slot could not be read; retrying",
    });

    const other = new World();
    open(other, PAUSE_A);
    other.board.fail(new Error("down"), 3);
    other.telegram.enqueue(approve(1, PAUSE_A));
    const { one: second } = start(other);
    for (let i = 0; i < 20 && second.logger.errors.length === 0; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await other.clock.advance(seconds(1));
    }
    expect(second.logger.errors[0]).toMatchObject({
      code: "telegram.update-dropped",
      message: "an update failed every attempt and was set aside",
    });
  });

  it("a handling that fails while it stops is not tried again", async () => {
    const world = new World();
    open(world, PAUSE_A);
    const release = world.board.hold();
    world.board.fail(new Error("down"), 5);
    world.telegram.enqueue(approve(1, PAUSE_A));
    world.telegram.enqueue(approve(2, PAUSE_A));
    const { handle } = start(world);
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    const stopping = handle.stop();
    release();
    await stopping;
    expect(world.board.seen).toHaveLength(1);
    expect(world.telegram.confirmedOffset).toBe(0); // nothing was handled, so nothing is confirmed
  });
});

describe("the leader slot", () => {
  const lease = () => {
    const clock = new VirtualClock(new Date("2026-01-05T09:00:00.000Z"));
    const limits = new FakeRateLimits(clock);
    return { clock, limits, slot: new LeaderLease(limits, "abc") };
  };

  it("is keyed by the bot's digest; only one holder at a time", async () => {
    const { limits, slot } = lease();
    expect(slot.key).toBe("telegram:poller:abc");
    expect(await slot.acquire()).toBe(true);
    expect(await new LeaderLease(limits, "abc").acquire()).toBe(false);
    expect(await new LeaderLease(limits, "other").acquire()).toBe(true);
  });

  it("renews only what it holds, and forgets what expired", async () => {
    const { clock, limits, slot } = lease();
    expect(await slot.renew()).toBe(false);
    expect(limits.renewals).toBe(0);
    await slot.acquire();
    expect(await slot.renew()).toBe(true);
    await clock.advance(seconds(16));
    expect(await slot.renew()).toBe(false);
    expect(limits.renewals).toBe(2);
    expect(await slot.renew()).toBe(false);
    expect(limits.renewals).toBe(2); // it no longer holds anything to renew
  });

  it("releases what it holds, once", async () => {
    const { limits, slot } = lease();
    await slot.acquire();
    await slot.release();
    expect(limits.heldBy("telegram:poller:abc")).toStrictEqual([]);
    await slot.release();
    expect(await new LeaderLease(limits, "abc").acquire()).toBe(true);
  });

  it("a slot that failed to be taken is not held", async () => {
    const { limits, slot } = lease();
    await new LeaderLease(limits, "abc").acquire();
    expect(await slot.acquire()).toBe(false);
    expect(await slot.renew()).toBe(false);
  });
});

describe("what is remembered", () => {
  it("a bounded map keeps its newest entries, refreshing one that is set again", () => {
    const map = new BoundedMap<number>(2);
    map.set("a", 1);
    map.set("b", 2);
    expect([map.has("a"), map.has("b")]).toStrictEqual([true, true]); // at the limit nothing goes
    map.set("a", 3);
    map.set("c", 4);
    expect([map.has("a"), map.has("b"), map.has("c")]).toStrictEqual([true, false, true]);
    expect(map.get("a")).toBe(3);
    map.delete("a");
    expect([map.has("a"), map.get("a")]).toStrictEqual([false, undefined]);
  });

  it("the memory forgets its oldest card and notice past its limit", () => {
    const memory = new TelegramNoticeMemory(2);
    for (const id of ["a", "b", "c"]) {
      memory.remember(id, { chatId: "1", messageId: 1 });
      memory.markDelivered(id);
    }
    expect(["a", "b", "c"].map((id) => memory.messageOf(id)?.chatId)).toStrictEqual([
      undefined,
      "1",
      "1",
    ]);
    expect(["a", "b", "c"].map((id) => memory.hasDelivered(id))).toStrictEqual([false, true, true]);
    expect(new TelegramNoticeMemory().messageOf("x")).toBeUndefined();
  });
});

describe("how a closed card ends", () => {
  it("an approval says its answer, every other close its reason", () => {
    expect(closedStatus(PauseClosedReason.Answered, { approved: true })).toBe("Approved");
    expect(closedStatus(PauseClosedReason.Answered, { approved: false })).toBe("Rejected");
    expect(closedStatus(PauseClosedReason.Answered, { approved: "yes" })).toBe("Answered");
    expect(closedStatus(PauseClosedReason.Answered, undefined)).toBe("Answered");
    expect(closedStatus(PauseClosedReason.Answered, { other: 1 })).toBe("Answered");
    expect(closedStatus(PauseClosedReason.Expired, { approved: true })).toBe("Expired");
  });
});
