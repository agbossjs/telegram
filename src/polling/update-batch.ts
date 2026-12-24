import type { TelegramLog } from "../support/telegram-log.js";
import { inboundOutcomeOf, measureInbound, type InboundSource } from "../update/inbound-report.js";
import { parseUpdate, type TelegramUpdate } from "../update/telegram-update.js";
import type { TelegramUpdateHandler } from "../update/update-handler.js";
import { NotPossibleNowError } from "../update/not-possible-now-error.js";
import { UpdateStatus } from "../update/update-status.js";
import { HeldUpdates } from "./held-updates.js";

/** The most updates `getUpdates` serves at once: behind a batch of so many, more may wait. */
const FULL_BATCH = 100;

/** Why Telegram is not asked again at once: an update stays unconfirmed, so it would be served again without a wait. */
export enum Hold {
  /** An answer failed, perhaps with the whole store: the waits grow. */
  Failing = "failing",
  /** Only answers another instance may take are left: they have waits of their own, and new updates are asked for soon. */
  NotNow = "not-now",
}

/** Where the poller goes on after a batch. */
export interface BatchEnd {
  /** The offset to ask next: it confirms every update before the first one that failed, and nothing after. */
  readonly offset: number | undefined;
  /** Why to wait before Telegram is asked again; absent: ask at once. */
  readonly hold: Hold | undefined;
}

/**
 * Handles what one `getUpdates` served. An update that fails (the store is down) is not confirmed: the offset stays
 * before it, so its answer is not lost. Those after it are handled all the same and remembered, so one that keeps
 * failing holds nobody else's answer. Telegram serves no more than a hundred from the offset on, so once that many wait
 * behind it, nobody's new answer would ever arrive: then an update that fails by itself, not with the whole store, is
 * given up, and its person is asked to answer again. An answer another instance may take (a rolling deployment) is tried
 * again at a pace of its own, for fifteen minutes at most, and nobody waits for it. The inbound metric is told of an update once, when it has ended
 * (#1612).
 */
export class UpdateBatch {
  /** The updates handled after one that failed: served again, they are passed over. */
  readonly #done = new Set<number>();
  readonly #held: HeldUpdates;

  constructor(
    private readonly updates: TelegramUpdateHandler,
    private readonly source: InboundSource,
    private readonly log: TelegramLog,
  ) {
    this.#held = new HeldUpdates(source);
  }

  async handle(
    batch: readonly unknown[],
    from: number | undefined,
    signal: AbortSignal,
  ): Promise<BatchEnd> {
    const failing: TelegramUpdate[] = [];
    const served: number[] = [];
    const ended: number[] = [];
    for (const raw of batch) {
      if (signal.aborted) break;
      const update = parseUpdate(raw);
      if (update === undefined) {
        measureInbound(this.source)("ignored");
        continue;
      }
      served.push(update.updateId);
      if (this.#done.has(update.updateId) || (await this.#isHandled(update)))
        ended.push(update.updateId);
      else failing.push(update);
    }
    for (const updateId of ended) this.#done.add(updateId);
    const isFreed = await this.#isFreed(failing, served.length >= FULL_BATCH);
    return {
      offset: this.#confirmed(served) ?? from,
      hold: isFreed ? undefined : this.#holdOf(failing),
    };
  }

  #holdOf(failing: readonly TelegramUpdate[]): Hold | undefined {
    if (failing.length === 0) return undefined;
    return failing.every((update) => this.#held.isNotNow(update)) ? Hold.NotNow : Hold.Failing;
  }

  /** Whether an update was given up, so that what waited behind it is asked for at once. */
  async #isFreed(failing: readonly TelegramUpdate[], isFull: boolean): Promise<boolean> {
    const hopeless = failing.filter((update) => this.#held.isExhausted(update));
    const [first] = failing;
    if (
      first !== undefined &&
      isFull &&
      !hopeless.includes(first) &&
      (await this.#isHopeless(first))
    )
      hopeless.push(first);
    for (const update of hopeless) this.#giveUp(update);
    return hopeless.length > 0;
  }

  /** On the end of a leading: what still fails is served to the next leader, and counted again there. */
  close(): void {
    this.#held.close();
  }

  /** The offset past the updates that ended before the first one that did not; those are not served again, so they are forgotten. */
  #confirmed(served: readonly number[]): number | undefined {
    const until = served.findIndex((updateId) => !this.#done.has(updateId));
    const confirmed = until === -1 ? served : served.slice(0, until);
    for (const updateId of confirmed) this.#done.delete(updateId);
    const last = confirmed.at(-1);
    return last === undefined ? undefined : last + 1;
  }

  /** Whether waiting for the update that holds up a full batch makes no sense. */
  #isHopeless(first: TelegramUpdate): Promise<boolean> {
    return this.#held.isHopeless(first, () => this.updates.isStoreUp());
  }

  #giveUp(update: TelegramUpdate): void {
    this.log.error(
      "telegram.update-given-up",
      "an update kept failing and is not tried again; its answer was not recorded, and the person is asked to answer again",
    );
    this.#held.reportOf(update)("failed");
    this.#held.ended(update);
    this.#done.add(update.updateId);
    this.updates.giveUp(update);
  }

  async #isHandled(update: TelegramUpdate): Promise<boolean> {
    if (this.#held.isResting(update)) return false;
    const report = this.#held.reportOf(update);
    try {
      const status = await this.updates.handle(update);
      if (status === UpdateStatus.Applied) this.#held.recorded();
      report(inboundOutcomeOf(status));
      this.#held.ended(update);
      return true;
    } catch (error) {
      this.#held.failed(update, report, error instanceof NotPossibleNowError);
      this.log.warn(
        "telegram.update-held",
        "an update could not be handled; it stays unconfirmed and is tried again",
      );
      return false;
    }
  }
}
