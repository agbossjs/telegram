import type { TelegramLog } from "../support/telegram-log.js";
import { inboundOutcomeOf, measureInbound, type InboundSource } from "../update/inbound-report.js";
import { parseUpdate, type TelegramUpdate } from "../update/telegram-update.js";
import type { TelegramUpdateHandler } from "../update/update-handler.js";
import { UpdateStatus } from "../update/update-status.js";
import { HeldUpdates } from "./held-updates.js";

/** The most updates `getUpdates` serves at once: behind a batch of so many, more may wait. */
const FULL_BATCH = 100;

/** Where the poller goes on after a batch. */
export interface BatchEnd {
  /** The offset to ask next: it confirms every update before the first one that failed, and nothing after. */
  readonly offset: number | undefined;
  /** An update failed and stays unconfirmed, and nothing new can be served before it: Telegram is asked again after a wait. */
  readonly isHeld: boolean;
}

/**
 * Handles what one `getUpdates` served. An update that fails (the store is down) is not confirmed: the offset stays
 * before it, so its answer is not lost. Those after it are handled all the same and remembered, so one that keeps
 * failing holds nobody else's answer. Telegram serves no more than a hundred from the offset on, so once that many wait
 * behind it, nobody's new answer would ever arrive: then an update that fails by itself, not with the whole store, is
 * given up, and its person is asked to answer again. The inbound metric is told of an update once, when it has ended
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
    const isFreed = served.length >= FULL_BATCH && (await this.#isGivenUp(failing[0]));
    return { offset: this.#confirmed(served) ?? from, isHeld: failing.length > 0 && !isFreed };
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

  /** Gives up the update that holds up a full batch, when waiting for it makes no sense. */
  async #isGivenUp(first: TelegramUpdate | undefined): Promise<boolean> {
    if (first === undefined) return false;
    if (!(await this.#held.isHopeless(first, () => this.updates.isStoreUp()))) return false;
    this.log.error(
      "telegram.update-given-up",
      "an update that always fails held up a full batch; its answer was not recorded, and the person is asked to answer again",
    );
    this.#held.reportOf(first)("failed");
    this.#held.ended(first);
    this.#done.add(first.updateId);
    this.updates.giveUp(first);
    return true;
  }

  async #isHandled(update: TelegramUpdate): Promise<boolean> {
    const report = this.#held.reportOf(update);
    try {
      const status = await this.updates.handle(update);
      if (status === UpdateStatus.Applied) this.#held.recorded();
      report(inboundOutcomeOf(status));
      this.#held.ended(update);
      return true;
    } catch {
      this.#held.failed(update, report);
      this.log.warn(
        "telegram.update-held",
        "an update could not be handled; it stays unconfirmed and is tried again",
      );
      return false;
    }
  }
}
