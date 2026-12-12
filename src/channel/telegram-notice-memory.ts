import { AllowInProcessState, Injectable } from "@agboss/core";
import { BoundedSet } from "../update/bounded-set.js";
import type { SentMessage } from "../client/bot-methods.js";

const LIMIT = 10_000;

/**
 * What one pod remembers of its cards: the message each pause was sent as, and the notices it has told Telegram of.
 * Both are bounded and only an optimisation of the vendor's own idempotency (an edit that changes nothing is
 * `message is not modified`, treated as done): a pod that forgot edits again, once.
 */
@Injectable({ effect: "pure" })
@AllowInProcessState({
  reason: "Bounded per-pod deliveryId notice-dedupe LRU and pauseId to message map",
})
export class TelegramNoticeMemory {
  readonly #delivered = new BoundedSet(LIMIT);
  readonly #messages = new Map<string, SentMessage>();

  hasDelivered(deliveryId: string): boolean {
    return this.#delivered.has(deliveryId);
  }

  markDelivered(deliveryId: string): void {
    this.#delivered.add(deliveryId);
  }

  remember(pauseId: string, message: SentMessage): void {
    this.#messages.delete(pauseId);
    this.#messages.set(pauseId, message);
    for (const oldest of this.#messages.keys()) {
      if (this.#messages.size <= LIMIT) break;
      this.#messages.delete(oldest);
    }
  }

  messageOf(pauseId: string): SentMessage | undefined {
    return this.#messages.get(pauseId);
  }
}
