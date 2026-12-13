import { AllowInProcessState, Injectable } from "@agboss/core";
import type { SentMessage } from "../client/bot-methods.js";
import { BoundedMap } from "../update/bounded-map.js";

/** How many cards and notices a pod remembers. */
export const MEMORY_LIMIT = 10_000;

/**
 * What one pod remembers: the notices it has told Telegram of (a bounded `deliveryId` set, only an optimisation of the
 * vendor's own idempotency: an edit that changes nothing is `message is not modified`, treated as done, so a pod that
 * forgot edits again, once) and the message each pause it sent was, which only a replacing `send` reads — its ask names
 * the old pause by id alone. Notices do not read it: they find the card by the event's `externalRef`.
 */
@Injectable({ effect: "pure" })
@AllowInProcessState({
  reason: "Bounded per-pod deliveryId notice-dedupe LRU and pauseId to message map",
})
export class TelegramNoticeMemory {
  readonly #delivered: BoundedMap<null>;
  readonly #messages: BoundedMap<SentMessage>;

  constructor(limit = MEMORY_LIMIT) {
    this.#delivered = new BoundedMap(limit);
    this.#messages = new BoundedMap(limit);
  }

  hasDelivered(deliveryId: string): boolean {
    return this.#delivered.has(deliveryId);
  }

  markDelivered(deliveryId: string): void {
    this.#delivered.set(deliveryId, null);
  }

  remember(pauseId: string, message: SentMessage): void {
    this.#messages.set(pauseId, message);
  }

  messageOf(pauseId: string): SentMessage | undefined {
    return this.#messages.get(pauseId);
  }
}
