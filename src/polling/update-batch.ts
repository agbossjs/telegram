import type { ChannelInboundOutcome } from "@agboss/core";
import type { TelegramLog } from "../support/telegram-log.js";
import { inboundOutcomeOf, measureInbound, type InboundSource } from "../update/inbound-report.js";
import { parseUpdate, type TelegramUpdate } from "../update/telegram-update.js";
import type { TelegramUpdateHandler } from "../update/update-handler.js";

/** Where the poller goes on after a batch. */
export interface BatchEnd {
  /** The offset to ask next: it confirms every update before the first one that failed, and nothing after. */
  readonly offset: number | undefined;
  /** An update failed and stays unconfirmed: Telegram serves it, and all after it, again. */
  readonly isHeld: boolean;
}

/**
 * Handles what one `getUpdates` served. An update that fails (the store is down) is never confirmed: the offset stays
 * before it, so its answer is not lost. Those after it are handled all the same and remembered, so one that keeps
 * failing holds nobody else's answer. The inbound metric is told of an update once, when it has ended (#1612).
 */
export class UpdateBatch {
  /** The updates handled after one that failed: served again, they are passed over. */
  readonly #done = new Set<number>();
  /** The updates that failed and are waited for, with their measurement. */
  readonly #failing = new Map<number, (outcome: ChannelInboundOutcome) => void>();

  constructor(
    private readonly updates: TelegramUpdateHandler,
    private readonly source: InboundSource,
    private readonly log: TelegramLog,
  ) {}

  async handle(
    batch: readonly unknown[],
    from: number | undefined,
    signal: AbortSignal,
  ): Promise<BatchEnd> {
    let offset = from;
    let isHeld = false;
    for (const raw of batch) {
      if (signal.aborted) break;
      const update = parseUpdate(raw);
      if (update === undefined) {
        measureInbound(this.source)("ignored");
        continue;
      }
      const { updateId } = update;
      const isDone = this.#done.has(updateId) || (await this.#isHandled(update));
      if (!isDone) isHeld = true;
      else if (isHeld) this.#done.add(updateId);
      else offset = updateId + 1;
    }
    if (!isHeld) this.#done.clear();
    return { offset, isHeld };
  }

  /** On the end of a leading: what still fails is served to the next leader, and counted again there. */
  close(): void {
    for (const report of this.#failing.values()) report("failed");
    this.#failing.clear();
  }

  async #isHandled(update: TelegramUpdate): Promise<boolean> {
    const report = this.#failing.get(update.updateId) ?? measureInbound(this.source);
    try {
      report(inboundOutcomeOf(await this.updates.handle(update)));
      this.#failing.delete(update.updateId);
      return true;
    } catch {
      this.#failing.set(update.updateId, report);
      this.log.warn(
        "telegram.update-held",
        "an update could not be handled; it stays unconfirmed and is tried again",
      );
      return false;
    }
  }
}
