import type { ChannelInboundOutcome, Clock } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { measureInbound, type InboundSource } from "../update/inbound-report.js";
import type { TelegramUpdate } from "../update/telegram-update.js";

/** The longest wait between two tries of such an answer. */
const MAX_RETRY = seconds(30);

interface Held {
  readonly report: (outcome: ChannelInboundOutcome) => void;
  /** How many answers were recorded until it failed first. */
  readonly recordedBefore: number;
  /** It failed again after somebody else's answer was recorded: the fault is its own, not the store's. */
  isOwnFault: boolean;
  /** Nobody can check it now (`NotPossibleNowError`): the store and everybody else's answers are well. */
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

  /** Only this update cannot be checked now: nobody else's answer has to wait for it. */
  isNotNow({ updateId }: TelegramUpdate): boolean {
    // Stryker disable next-line OptionalChaining: every update in failing was added to #held by isResting or failed
    return this.#held.get(updateId)?.isNotNow === true;
  }

  /** The time of its next try has not come. */
  isResting({ updateId }: TelegramUpdate): boolean {
    const held = this.#held.get(updateId);
    return held?.isNotNow === true && this.#clock.monotonicNow() < held.retryAt;
  }

  ended({ updateId }: TelegramUpdate): void {
    this.#held.delete(updateId);
  }

  /** The store took somebody else's answer since the update failed first: an outage would have failed that one too. */
  isOwnFault({ updateId }: TelegramUpdate): boolean {
    // Stryker disable next-line OptionalChaining: every update passed to isOwnFault is failing[0], already in #held
    return this.#held.get(updateId)?.isOwnFault === true;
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
