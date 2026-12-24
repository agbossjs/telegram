import type { Clock } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { codeOf } from "../support/error-code.js";
import type { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { LeaderLease, RENEW_EVERY } from "./leader-lease.js";
import { Hold, type UpdateBatch } from "./update-batch.js";

const STANDBY = seconds(5);
/** The longest wait before a failed update is asked for again, in seconds. */
const MAX_BACK_OFF = 30;
/** How soon new updates are asked for while only an answer another instance may take is waited for. */
const ASIDE = seconds(1);
const ALLOWED_UPDATES = ["callback_query", "message"];

/**
 * One instance's polling loop. It polls only while it holds the lease; every update is handled before the next
 * `getUpdates` carries `offset = update_id + 1`, which is what confirms it at Telegram. The offset lives at Telegram
 * (updates unconfirmed for 24 h are served again), so a restart or a new leader neither loses nor needs to remember
 * anything — and an update served twice is harmless: the pause it answered is closed, and the handler says so. An update
 * that fails is not confirmed: it is asked for again after a growing wait, until `UpdateBatch` gives it up.
 */
export class TelegramPoller {
  readonly #stop = new AbortController();
  #running: Promise<void> | undefined;
  /** How many polls in a row were held up by an update that failed. */
  #heldPolls = 0;

  constructor(
    private readonly client: TelegramApiClient,
    private readonly lease: LeaderLease,
    private readonly batch: UpdateBatch,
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
    const ending = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, ending.signal]);
    const slot = { isHeld: true };
    const renewing = this.#renew(signal, () => {
      slot.isHeld = false;
      ending.abort();
    });
    let offset: number | undefined;
    try {
      while (!signal.aborted) offset = await this.#poll(offset, signal);
    } finally {
      // Stryker disable next-line CallExpression: defensive — every error of a poll is caught, so the loop ends only by the signal; this ends the renewals should that ever change
      ending.abort();
      await renewing;
      this.batch.close();
      if (slot.isHeld) await this.#confirm(offset);
      await this.lease.release();
    }
  }

  /** Renews the slot every few seconds; a renewal that finds it gone (or expired) ends the leading. */
  async #renew(signal: AbortSignal, onLost: () => void): Promise<void> {
    while (!signal.aborted) {
      await this.clock.sleep(RENEW_EVERY, signal);
      if (isAborted(signal)) return;
      // a store that fails to answer is not a lost slot: the slot's own expiry decides
      if (await this.lease.renew().catch(() => true)) continue;
      onLost();
    }
  }

  /** One `getUpdates` and its updates; the offset to ask next. */
  async #poll(offset: number | undefined, signal: AbortSignal): Promise<number | undefined> {
    let batch: readonly unknown[];
    try {
      batch = await this.#fetch(offset, signal, this.longPollSeconds);
    } catch (error) {
      if (signal.aborted) return offset;
      this.log.warn("telegram.poll-failed", `getUpdates failed: ${codeOf(error)}`);
      await this.clock.sleep(STANDBY, signal);
      return offset;
    }
    const end = await this.batch.handle(batch, offset, signal);
    this.#heldPolls = end.hold === Hold.Failing ? this.#heldPolls + 1 : 0;
    if (end.hold === Hold.Failing)
      await this.clock.sleep(seconds(Math.min(2 ** (this.#heldPolls - 1), MAX_BACK_OFF)), signal);
    if (end.hold === Hold.NotNow) await this.clock.sleep(ASIDE, signal);
    return end.offset;
  }

  async #fetch(
    offset: number | undefined,
    signal: AbortSignal,
    timeout: number,
  ): Promise<readonly unknown[]> {
    const result = await this.client.call(
      "getUpdates",
      // an undefined offset is left out of the JSON: the first call asks for everything unconfirmed
      { offset, timeout, allowed_updates: ALLOWED_UPDATES },
      { signal, timeoutSeconds: timeout + 15 },
    );
    // Stryker disable next-line ArrayDeclaration: the stand-in item is an unreadable update, skipped exactly as an empty batch is
    return Array.isArray(result) ? (result as readonly unknown[]) : [];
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
