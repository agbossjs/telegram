import type { RateLimitLease, RateLimitRepository } from "@agboss/core";
import { seconds } from "@agboss/core/units";

/** How long a lease holds without a renewal, and how often the leader renews it. */
export const LEASE_TTL = seconds(15);
export const RENEW_EVERY = seconds(5);

/**
 * The poller's single slot: one `RateLimitRepository` lease under `telegram:poller:<bot key>`, shared by every
 * application instance on the store. A leader that dies frees the slot by itself after `LEASE_TTL`; a stopping one
 * releases it at once. The key holds a digest of the token, never the token.
 */
export class LeaderLease {
  #held: RateLimitLease | undefined;

  constructor(
    private readonly limits: RateLimitRepository,
    botKey: string,
  ) {
    this.key = `telegram:poller:${botKey}`;
  }

  readonly key: string;

  /** Takes the slot when it is free. */
  async acquire(): Promise<boolean> {
    this.#held = await this.limits.acquire(this.key, 1, LEASE_TTL);
    return this.#held !== undefined;
  }

  /** Extends the slot; `false` once it expired (another instance may hold it now). */
  async renew(): Promise<boolean> {
    if (this.#held === undefined) return false;
    const renewed = await this.limits.renew(this.#held, LEASE_TTL);
    if (!renewed) this.#held = undefined;
    return renewed;
  }

  /** Frees the slot at once (a no-op when it is not held). */
  async release(): Promise<void> {
    const held = this.#held;
    this.#held = undefined;
    if (held !== undefined) await this.limits.release(held);
  }
}
