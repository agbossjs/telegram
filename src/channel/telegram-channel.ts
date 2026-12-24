import type {
  AwaitReplyOutcome,
  ChannelVerifies,
  PauseAssignment,
  PauseClosedReason,
} from "@agboss/core";
import { ChannelOutcome } from "@agboss/core";
import { editMessage, parseRef, refOf, sendMessage, stripButtons } from "../client/bot-methods.js";
import type { SentMessage } from "../client/bot-methods.js";
import { TelegramApiError } from "../client/telegram-api-error.js";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { keyboardOf, renderCard, type CardSubject } from "./card.js";
import { closedStatus } from "./status.js";
import { TelegramChannelOptions } from "./telegram-channel-options.js";
import { TelegramNoticeMemory } from "./telegram-notice-memory.js";

/** What `send` is asked, as the transport reads it (a `ChannelAsk` of any target is one). */
export interface TelegramAsk extends CardSubject, PauseAssignment {
  readonly pauseId: string;
  readonly replaces?: { readonly pauseId: string };
}

/** Every notice: the pause, what it asked, the id a redelivery repeats, and the card's ref (`chat:message`) when `send` returned one. */
export interface TelegramNotice extends CardSubject {
  readonly pauseId: string;
  readonly deliveryId: string;
  readonly externalRef?: string;
}

const closedCard = (event: TelegramNotice, status: string): string =>
  renderCard(event, { status, isOpen: false });

/**
 * The transport half of a `@Channel`: cards with inline buttons out, status edits back. It is not decorated — a project
 * binds it to its target with a subclass, which keeps the dependencies:
 *
 * `@Channel({ name, target: RefundApproval, ttl, deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions] }) class RefundTelegram extends TelegramChannel {}`
 *
 * Each notice edits the card its `externalRef` names (`chat:message`, as `send` returned it) once per `deliveryId`, on
 * any pod; an edit that changes nothing is a success (Telegram's `message is not modified`), so a redelivery to another
 * pod is harmless too. A notice with no (or an unreadable) ref edits nothing: no card is guessed.
 */
export class TelegramChannel {
  /** What the listeners verify of a person: the chat Telegram says their answer came from. It names no organisation. */
  readonly verifies: ChannelVerifies = { groups: true };

  constructor(
    protected readonly client: TelegramApiClient,
    protected readonly memory: TelegramNoticeMemory,
    protected readonly options: TelegramChannelOptions,
    protected readonly log?: TelegramLog,
  ) {}

  async send(ask: TelegramAsk): Promise<AwaitReplyOutcome> {
    if (ask.replaces !== undefined) await this.#takeButtonsOff(ask.replaces.pauseId);
    const sent = await sendMessage(
      this.client,
      this.options.chatOf(ask),
      renderCard(ask, { isOpen: true }),
      {
        keyboard: keyboardOf(ask, this.options.choices),
      },
    );
    this.memory.remember(ask.pauseId, sent);
    return ChannelOutcome.awaitReply({ externalRef: refOf(sent) });
  }

  onPauseClosed(
    event: TelegramNotice & { readonly reason: PauseClosedReason; readonly answer?: unknown },
  ): Promise<void> {
    return this.#once(event, (at) =>
      editMessage(this.client, at, closedCard(event, closedStatus(event.reason, event.answer))),
    );
  }

  onPauseTimeoutChanged(event: TelegramNotice & { readonly expiresAt?: Date }): Promise<void> {
    const due = event.expiresAt === undefined ? "No deadline now" : "Deadline changed";
    return this.#once(event, (at) => this.#keepOpen(event, at, due));
  }

  onPauseExpiring(event: TelegramNotice & { readonly expiresAt: Date }): Promise<void> {
    return this.#once(event, (at) => this.#keepOpen(event, at, "Expiring soon"));
  }

  onPauseReassigned(
    event: TelegramNotice & { readonly previousChannel: string; readonly channel: string },
  ): Promise<void> {
    return this.#once(event, (at) =>
      event.channel === event.previousChannel
        ? this.#keepOpen(event, at, "Reassigned")
        : editMessage(this.client, at, closedCard(event, "Reassigned to another channel")),
    );
  }

  onPauseAnswerNotTaken(event: TelegramNotice): Promise<void> {
    return this.#once(event, (at) =>
      editMessage(this.client, at, closedCard(event, "Answer not applied: the run ended first")),
    );
  }

  onPauseJoinFailed(event: TelegramNotice & { readonly errorCode: string }): Promise<void> {
    return this.#once(event, (at) =>
      editMessage(this.client, at, closedCard(event, `Step failed: ${event.errorCode}`)),
    );
  }

  /** The card again, its buttons kept, with a status line. */
  #keepOpen(event: TelegramNotice, at: SentMessage, status: string): Promise<void> {
    return editMessage(
      this.client,
      at,
      renderCard(event, { status, isOpen: true }),
      keyboardOf(event, this.options.choices),
    );
  }

  /** One edit per delivery: told again, the card is not edited again. */
  async #once(event: TelegramNotice, edit: (at: SentMessage) => Promise<void>): Promise<void> {
    if (this.memory.hasDelivered(event.deliveryId)) return;
    const at = this.#cardOf(event);
    if (at === undefined) return;
    await edit(at);
    this.memory.markDelivered(event.deliveryId);
  }

  /** The card a notice names by its `externalRef`; none (logged, never guessed) when it names none readable. */
  #cardOf(event: TelegramNotice): SentMessage | undefined {
    if (event.externalRef === undefined) {
      this.log?.debug("telegram.notice-no-card", "a notice carries no externalRef: no card edited");
      return undefined;
    }
    const at = parseRef(event.externalRef);
    if (at === undefined)
      this.log?.debug(
        "telegram.notice-no-card",
        "a notice carries an unreadable externalRef: no card edited",
      );
    return at;
  }

  /** The replaced pause's card loses its buttons; it answers nothing any more, so a miss is only untidy. */
  async #takeButtonsOff(pauseId: string): Promise<void> {
    const at = this.memory.messageOf(pauseId);
    if (at === undefined) return;
    try {
      await stripButtons(this.client, at);
    } catch (error) {
      // best effort: Telegram may refuse the edit (a card too old to edit), and the replaced pause is closed anyway
      if (!(error instanceof TelegramApiError)) throw error;
    }
  }
}
