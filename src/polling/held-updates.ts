import type { ChannelInboundOutcome, Clock } from "@agboss/core";
import { minutes } from "@agboss/core/units";
import { measureInbound, type InboundSource } from "../update/inbound-report.js";
import type { TelegramUpdate } from "../update/telegram-update.js";

/** How long an update fails before it is given up with no proof that the store takes answers. */
const PATIENCE = minutes(5);

interface Held {
  readonly report: (outcome: ChannelInboundOutcome) => void;
  /** When it failed first, on the monotonic clock, and how many answers were recorded until then. */
  readonly since: number;
  readonly recordedBefore: number;
  /** It failed again after somebody else's answer was recorded: the fault is its own, not the store's. */
  isOwnFault: boolean;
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

  failed({ updateId }: TelegramUpdate, report: Held["report"]): void {
    const held = this.#held.get(updateId) ?? {
      report,
      since: this.#clock.monotonicNow(),
      recordedBefore: this.#recorded,
      isOwnFault: false,
    };
    held.isOwnFault ||= this.#recorded > held.recordedBefore;
    this.#held.set(updateId, held);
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
