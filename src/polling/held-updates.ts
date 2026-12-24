import type { ChannelInboundOutcome, Clock } from "@agboss/core";
import { minutes, seconds } from "@agboss/core/units";
import { measureInbound, type InboundSource } from "../update/inbound-report.js";
import type { TelegramUpdate } from "../update/telegram-update.js";

/** How long an update fails before it is given up with no proof that the store takes answers. */
const PATIENCE = minutes(5);
/** How long an answer another instance may take is tried again: a rolling deployment ends within it, or the person answers again. */
const NOT_NOW_PATIENCE = minutes(15);
/** The longest wait between two tries of such an answer. */
const MAX_RETRY = seconds(30);

interface Held {
  readonly report: (outcome: ChannelInboundOutcome) => void;
  /** When it failed first, on the monotonic clock, and how many answers were recorded until then. */
  readonly since: number;
  readonly recordedBefore: number;
  /** It failed again after somebody else's answer was recorded: the fault is its own, not the store's. */
  isOwnFault: boolean;
  /** Only this instance cannot take it (`NotPossibleNowError`): the store and everybody else's answers are well. */
  isNotNow: boolean;
  tries: number;
  /** When it is tried again, on the monotonic clock. */
  retryAt: number;
}

/** The updates that failed and are waited for, each with its measurement, and what tells whether waiting makes sense. */
export class HeldUpdates {
  readonly #held = new Map<number, Held>();
  #recorded = 0;

  constructor(private readonly source: InboundSource) {}

  /** The measurement of an update: the one begun when it was served first. */
  reportOf({ updateId }: TelegramUpdate): (outcome: ChannelInboundOutcome) => void {
    return this.#held.get(updateId)?.report ?? measureInbound(this.source);
  }

  /** Somebody's answer was recorded. */
  recorded(): void {
    this.#recorded += 1;
  }

  failed({ updateId }: TelegramUpdate, report: Held["report"], isNotNow: boolean): void {
    const now = this.#clock.monotonicNow();
    const held = this.#held.get(updateId) ?? {
      report,
      since: now,
      recordedBefore: this.#recorded,
      isOwnFault: false,
      isNotNow,
      tries: 0,
      retryAt: now,
    };
    held.isOwnFault ||= this.#recorded > held.recordedBefore || (isNotNow && held.tries > 0);
    held.isNotNow = isNotNow;
    held.retryAt = now + Math.min(1000 * 2 ** held.tries, MAX_RETRY);
    held.tries += 1;
    this.#held.set(updateId, held);
  }

  /** It is only this instance that cannot take the update: nobody else's answer has to wait for it. */
  isNotNow({ updateId }: TelegramUpdate): boolean {
    return this.#held.get(updateId)?.isNotNow === true;
  }

  /** The time of its next try has not come. */
  isResting({ updateId }: TelegramUpdate): boolean {
    const held = this.#held.get(updateId);
    return held?.isNotNow === true && this.#clock.monotonicNow() < held.retryAt;
  }

  /** It was tried again for as long as it makes sense. */
  isExhausted({ updateId }: TelegramUpdate): boolean {
    const held = this.#held.get(updateId);
    return held?.isNotNow === true && this.#clock.monotonicNow() - held.since >= NOT_NOW_PATIENCE;
  }

  ended({ updateId }: TelegramUpdate): void {
    this.#held.delete(updateId);
  }

  /**
   * Whether an update that holds up the rest is to be given up. An outage passes, and nothing is dropped in one: either
   * the store recorded somebody else's answer meanwhile, or it answers now and the update has failed for five minutes.
   */
  async isHopeless(
    { updateId }: TelegramUpdate,
    isStoreUp: () => Promise<boolean>,
  ): Promise<boolean> {
    const held = this.#held.get(updateId);
    if (held === undefined) return false;
    if (held.isOwnFault) return true;
    return this.#clock.monotonicNow() - held.since >= PATIENCE && (await isStoreUp());
  }

  /** What still fails is counted so. */
  close(): void {
    for (const { report } of this.#held.values()) report("failed");
    this.#held.clear();
  }

  get #clock(): Clock {
    return this.source.clock;
  }
}
