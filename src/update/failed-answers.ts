import type { Clock } from "@agboss/core";
import { channelRefusalOf, ChannelRefusalReason } from "@agboss/core/channel-transport";
import { codeOf } from "../support/error-code.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { answerRefusalOf, MAY_STILL_COUNT, type AnswerRefusal } from "./answer-refusal.js";
import { BoundedMap } from "./bounded-map.js";
import { NotPossibleNowError } from "./not-possible-now-error.js";
import type { UpdateStatus } from "./update-status.js";

const FAILED_LIMIT = 10_000;

/** How the person who answered is told: of the end, and of a failure that is tried again (with no text when there is nothing to say yet). */
export interface ToldPerson {
  readonly ended: (text: string) => void;
  readonly delayed: (text: string | undefined) => void;
}

/**
 * How long an answer that fails is tried again. Telegram stamps no tap, so an update's age is counted from its first failure here,
 * by its `update_id`: the same at every delivery.
 */
export class FailedAnswers {
  readonly #since = new BoundedMap<Date>(FAILED_LIMIT);

  constructor(
    private readonly clock: Clock,
    private readonly log: TelegramLog,
    /** Whether an answer whose time is up is kept all the same: a poller keeps every one while the store is down. */
    private readonly isKept: () => Promise<boolean>,
  ) {}

  /**
   * Runs one answer, its lookup included. A failure ends it, or is thrown for a later try, as it is or as `NotPossibleNowError`;
   * the person is told either way.
   */
  async settle(
    updateId: number,
    answer: () => Promise<UpdateStatus>,
    person: ToldPerson,
  ): Promise<UpdateStatus> {
    try {
      return await answer();
    } catch (error) {
      const end = await this.#refusalOf(error, updateId).catch((failure: unknown) => {
        person.delayed(failure instanceof NotPossibleNowError ? MAY_STILL_COUNT : undefined);
        throw failure;
      });
      person.ended(end.text);
      return end.status;
    }
  }

  /** How the update ends; throws what a later try may mend. */
  async #refusalOf(error: unknown, updateId: number): Promise<AnswerRefusal> {
    const now = this.clock.now();
    const refusal = channelRefusalOf(error, { answeredAt: this.#sinceOf(updateId, now), now });
    if (refusal === undefined) throw error;
    if (refusal.mayPass) throw new NotPossibleNowError();
    if (refusal.reason === ChannelRefusalReason.NotPossibleNow) {
      if (await this.isKept()) throw error;
      this.log.error(
        "telegram.answer-unconfirmed",
        `an answer kept failing and is not tried again: ${codeOf(error)}; it may be recorded or not, and the person is told to look at the card`,
      );
    }
    return answerRefusalOf(refusal);
  }

  #sinceOf(updateId: number, now: Date): Date {
    const key = String(updateId);
    const since = this.#since.get(key) ?? now;
    if (!this.#since.has(key)) this.#since.set(key, since);
    return since;
  }
}
