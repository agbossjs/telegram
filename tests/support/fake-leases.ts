import { RateLimitRepository } from "@agboss/core";
import type { RateLimitLease } from "@agboss/core";
import type { VirtualClock } from "@agboss/core/testing";
import type { Milliseconds } from "@agboss/core/units";

type Slot = { -readonly [K in keyof RateLimitLease]: RateLimitLease[K] } & { token: number };

/** `RateLimitRepository`'s slots on a virtual clock, shared by every instance of a test: the store the pollers contend on. */
export class FakeRateLimits extends RateLimitRepository {
  #state: {
    slots: Map<string, Slot[]>;
    tokens: number;
    isDown: boolean;
    acquisitions: number;
    renewals: number;
  } = {
    slots: new Map<string, Slot[]>(),
    tokens: 0,
    isDown: false,
    acquisitions: 0,
    renewals: 0,
  };

  constructor(
    private readonly clock: VirtualClock,
    private readonly instance = "instance-1",
  ) {
    super();
  }

  /** Another instance's view of the same slots. */
  asInstance(instance: string): FakeRateLimits {
    const view = new FakeRateLimits(this.clock, instance);
    view.#state = this.#state;
    return view;
  }

  setDown(isDown: boolean): void {
    this.#state.isDown = isDown;
  }

  /** Every acquisition any instance made. */
  get acquisitions(): number {
    return this.#state.acquisitions;
  }

  /** Every renewal any instance asked for. */
  get renewals(): number {
    return this.#state.renewals;
  }

  /** The store forgets the slots under `key` (an expiry the holders did not see). */
  evict(key: string): void {
    this.#state.slots.delete(key);
  }

  heldBy(key: string): readonly string[] {
    return this.#live(key).map((slot) => slot.holderInstanceId);
  }

  #live(key: string): Slot[] {
    const live = (this.#state.slots.get(key) ?? []).filter(
      (slot) => slot.expiresAt > this.clock.now(),
    );
    this.#state.slots.set(key, live);
    return live;
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }

  acquire(key: string, maxSlots: number, lease: Milliseconds): Promise<RateLimitLease | undefined> {
    if (this.#state.isDown) return Promise.reject(new Error("the store is down"));
    const live = this.#live(key);
    if (live.length >= maxSlots) return Promise.resolve(undefined);
    this.#state.tokens += 1;
    const slot = {
      key,
      slotId: String(this.#state.tokens),
      holderInstanceId: this.instance,
      expiresAt: new Date(this.clock.now().getTime() + lease),
      token: this.#state.tokens,
    };
    live.push(slot);
    this.#state.acquisitions += 1;
    return Promise.resolve(slot);
  }

  renew(held: RateLimitLease, lease: Milliseconds): Promise<boolean> {
    this.#state.renewals += 1;
    if (this.#state.isDown) return Promise.reject(new Error("the store is down"));
    const slot = this.#live(held.key).find((one) => one.slotId === held.slotId);
    if (slot === undefined) return Promise.resolve(false);
    slot.expiresAt = new Date(this.clock.now().getTime() + lease);
    return Promise.resolve(true);
  }

  release(held: RateLimitLease): Promise<void> {
    this.#state.slots.set(
      held.key,
      (this.#state.slots.get(held.key) ?? []).filter((one) => one.slotId !== held.slotId),
    );
    return Promise.resolve();
  }

  addToWindow(): Promise<number | undefined> {
    return Promise.resolve(0);
  }

  clearWindow(): Promise<void> {
    return Promise.resolve();
  }

  pauseUntil(): Promise<void> {
    return Promise.resolve();
  }

  pausedUntil(): Promise<Date | undefined> {
    return Promise.resolve(undefined);
  }
}
