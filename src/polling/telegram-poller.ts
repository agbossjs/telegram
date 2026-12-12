import type { Clock } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { TelegramApiError } from "../client/telegram-api-error.js";
import type { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { parseUpdate } from "../update/telegram-update.js";
import type { TelegramUpdateHandler } from "../update/update-handler.js";
import { LeaderLease, RENEW_EVERY } from "./leader-lease.js";

const STANDBY = seconds(5);
const ATTEMPTS = 3;
const ALLOWED_UPDATES = ["callback_query", "message"];

/**
 * One instance's polling loop. It polls only while it holds the lease; every update is handled before the next
 * `getUpdates` carries `offset = update_id + 1`, which is what confirms it at Telegram. The offset lives at Telegram
 * (updates unconfirmed for 24 h are served again), so a restart or a new leader neither loses nor needs to remember
 * anything — and an update served twice is harmless: the pause it answered is closed, and the handler says so.
 */
export class TelegramPoller {
  readonly #stop = new AbortController();
  #running: Promise<void> | undefined;

  constructor(
    private readonly client: TelegramApiClient,
    private readonly lease: LeaderLease,
    private readonly updates: TelegramUpdateHandler,
    private readonly clock: Clock,
    private readonly log: TelegramLog,
    private readonly longPollSeconds: number,
  ) {}

  start(): void {
    this.#running = this.#loop();
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#running;
  }

  async #loop(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      try {
        if (await this.lease.acquire()) await this.#lead();
        else await this.clock.sleep(STANDBY, this.#stop.signal);
      } catch {
        this.log.warn(
          "telegram.poller-store-failed",
          "the leader slot could not be read; retrying",
        );
        await this.clock.sleep(STANDBY, this.#stop.signal);
      }
    }
  }

  /** Polls until stopped or the lease is lost; then confirms what was handled and frees the slot. */
  async #lead(): Promise<void> {
    const leading = new AbortController();
    const stopLeading = (): void => {
      leading.abort();
    };
    this.#stop.signal.addEventListener("abort", stopLeading, { once: true });
    const slot = { isHeld: true };
    const renewing = this.#renew(leading, slot);
    let offset: number | undefined;
    try {
      while (!leading.signal.aborted) offset = await this.#poll(offset, leading.signal);
    } finally {
      leading.abort();
      this.#stop.signal.removeEventListener("abort", stopLeading);
      await renewing;
      if (slot.isHeld) await this.#confirm(offset);
      await this.lease.release();
    }
  }

  async #renew(leading: AbortController, slot: { isHeld: boolean }): Promise<void> {
    while (!leading.signal.aborted) {
      await this.clock.sleep(RENEW_EVERY, leading.signal);
      if (isAborted(leading.signal)) return;
      if (await this.lease.renew().catch(() => true)) continue;
      slot.isHeld = false;
      leading.abort();
    }
  }

  /** One `getUpdates` and its updates; the offset to ask next. */
  async #poll(offset: number | undefined, signal: AbortSignal): Promise<number | undefined> {
    let batch: readonly unknown[];
    try {
      batch = await this.#fetch(offset, signal, this.longPollSeconds);
    } catch (error) {
      if (signal.aborted) return offset;
      this.log.warn(
        "telegram.poll-failed",
        `getUpdates failed: ${error instanceof TelegramApiError ? String(error.code) : "unknown"}`,
      );
      await this.clock.sleep(STANDBY, signal);
      return offset;
    }
    let next = offset;
    for (const raw of batch) {
      if (signal.aborted) break;
      const update = parseUpdate(raw);
      if (update === undefined) continue;
      if (!(await this.#handled(update, signal))) break;
      next = update.updateId + 1;
    }
    return next;
  }

  async #fetch(
    offset: number | undefined,
    signal: AbortSignal,
    timeout: number,
  ): Promise<readonly unknown[]> {
    const result = await this.client.call(
      "getUpdates",
      { ...(offset === undefined ? {} : { offset }), timeout, allowed_updates: ALLOWED_UPDATES },
      { signal, timeoutSeconds: timeout + 15 },
    );
    return Array.isArray(result) ? (result as readonly unknown[]) : [];
  }

  /** Whether the update is done with: handled, or given up on after its attempts (its button stays pressable). */
  async #handled(
    update: NonNullable<ReturnType<typeof parseUpdate>>,
    signal: AbortSignal,
  ): Promise<boolean> {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      try {
        await this.updates.handle(update);
        return true;
      } catch {
        if (signal.aborted) return false;
        await this.clock.sleep(seconds(attempt), signal);
      }
    }
    this.log.error("telegram.update-dropped", "an update failed every attempt and was set aside");
    return true;
  }

  /** On a clean stop: one call that carries the offset and takes nothing, so Telegram forgets what was handled. */
  async #confirm(offset: number | undefined): Promise<void> {
    if (offset === undefined) return;
    try {
      await this.client.call("getUpdates", {
        offset,
        timeout: 0,
        limit: 1,
        allowed_updates: ALLOWED_UPDATES,
      });
    } catch {
      // not confirmed: the next leader is served these updates again, and settles each as already answered
    }
  }
}

const isAborted = (signal: AbortSignal): boolean => signal.aborted;
