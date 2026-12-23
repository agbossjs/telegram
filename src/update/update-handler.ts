import { PauseError } from "@agboss/core";
import type { ListedPause, ResumeRequest, W3CTraceContext } from "@agboss/core";
import { answerCallback, sendMessage } from "../client/bot-methods.js";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramChoice } from "../channel/telegram-channel-options.js";
import { CallbackAction, decodeCallback } from "../codec/callback-data.js";
import type { CallbackData } from "../codec/callback-data.js";
import { codeOf } from "../support/error-code.js";
import type { TelegramApp } from "../support/telegram-app.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { BoundedMap } from "./bounded-map.js";
import type { CallbackQuery, TelegramUpdate, TextMessage } from "./telegram-update.js";

/** What became of one update. */
export enum UpdateStatus {
  /** The pause was answered by it. */
  Applied = "applied",
  /** The pause is closed or gone: nothing to do. */
  Settled = "settled",
  /** The update was seen before (handled, or being handled): nothing is done again. */
  Duplicate = "duplicate",
  /** Not for us, or not readable: dropped. */
  Ignored = "ignored",
  /** The person may not answer this pause: nothing was recorded. */
  Refused = "refused",
}

export interface UpdateHandlerOptions {
  /** The decisions of the extra buttons, as the channel was given them. */
  readonly choices?: readonly TelegramChoice[];
  /** When given, only clicks and replies in these chats count (a group the bot was added to by mistake does not). */
  readonly allowedChatIds?: readonly number[];
  /** When given, only pauses of this tenant are answered (the tenant this bot serves). */
  readonly tenantId?: string;
  /** The name of the `@Channel` the inbound metric (#1612) is told of; default `"telegram"`. */
  readonly channel?: string;
}

const SEEN_LIMIT = 10_000;

/**
 * What an update does to a pause, the same for the webhook and the poller. A button names its pause by id and nothing
 * else: the tenant is read from the pause itself, the decision from the button's action, the actor from Telegram's own
 * `from.id`. An update whose `update_id` was handled (or is being handled) is answered `Duplicate` without a call.
 */
export class TelegramUpdateHandler {
  readonly #seen = new BoundedMap<null>(SEEN_LIMIT);

  constructor(
    private readonly app: TelegramApp,
    private readonly client: TelegramApiClient,
    private readonly log: TelegramLog,
    private readonly options: UpdateHandlerOptions = {},
  ) {}

  /** `traceContext`: the caller's trace, which the resume continues (#1611); a polled update has none. */
  async handle(update: TelegramUpdate, traceContext?: W3CTraceContext): Promise<UpdateStatus> {
    const key = String(update.updateId);
    if (this.#seen.has(key)) return UpdateStatus.Duplicate;
    this.#seen.set(key, null);
    try {
      return await this.#dispatch(update, traceContext);
    } catch (error) {
      this.#seen.delete(key); // a failure is retried, by Telegram or by the poller
      throw error;
    }
  }

  async #dispatch(update: TelegramUpdate, trace?: W3CTraceContext): Promise<UpdateStatus> {
    if (update.callback !== undefined) return this.#click(update.callback, trace);
    if (update.message !== undefined) return this.#reply(update.message, trace);
    return UpdateStatus.Ignored;
  }

  #isAllowed(chatId: number | undefined): boolean {
    const allowed = this.options.allowedChatIds;
    return allowed === undefined || allowed.some((id) => id === chatId);
  }

  async #click(click: CallbackQuery, trace?: W3CTraceContext): Promise<UpdateStatus> {
    const button = this.#buttonOf(click);
    if (button === undefined) {
      await this.#toast(click.id, "This button is not valid.");
      return UpdateStatus.Ignored;
    }
    const { data, decision } = button;
    const pause = await this.#find({ pauseId: data.pauseId });
    if (pause?.pauseId !== data.pauseId) {
      await this.#toast(click.id, "This request is already answered or closed.");
      return UpdateStatus.Settled;
    }
    if (!this.#isBound(pause, click)) {
      await this.#toast(click.id, "This button is not valid.");
      return UpdateStatus.Ignored;
    }
    const status = await this.#resume(pause, { decision: decision.value }, click.fromId, trace);
    await this.#toast(click.id, toastOf(status));
    return status;
  }

  /** What a click's button stands for; `undefined` for a text that is none of ours, a choice we lack, a chat not allowed. */
  #buttonOf(
    click: CallbackQuery,
  ): { data: CallbackData; decision: { value: unknown } } | undefined {
    const data = decodeCallback(click.data);
    if (data === undefined) return undefined;
    const decision = this.#decisionOf(data);
    return decision === undefined || !this.#isAllowed(click.chatId)
      ? undefined
      : { data, decision };
  }

  /** The click came from the card this pause was posted as, and the pause is of the tenant this bot serves. */
  #isBound(pause: ListedPause, click: CallbackQuery): boolean {
    if (!this.#isTenant(pause)) return false;
    // a click with no chat or message spells "undefined:…", which no card's reference does
    return pause.externalRef === `${String(click.chatId)}:${String(click.messageId)}`;
  }

  #isTenant(pause: ListedPause): boolean {
    return this.options.tenantId === undefined || pause.tenantId === this.options.tenantId;
  }

  async #reply(message: TextMessage, trace?: W3CTraceContext): Promise<UpdateStatus> {
    if (message.replyToMessageId === undefined || !this.#isAllowed(message.chatId))
      return UpdateStatus.Ignored;
    const ref = `${String(message.chatId)}:${String(message.replyToMessageId)}`;
    const pause = await this.#find({ externalRef: ref });
    if (pause === undefined || !this.#isTenant(pause)) return UpdateStatus.Ignored;
    try {
      return await this.#resume(pause, { reply: message.text }, message.fromId, trace);
    } catch (error) {
      if (!(error instanceof PauseError.UninterpretableReply)) throw error;
      await this.#tell(message, "I could not read that as an answer.");
      return UpdateStatus.Ignored;
    }
  }

  /** The decision a button stands for; `undefined` for a choice this channel does not have. */
  #decisionOf(data: CallbackData): { readonly value: unknown } | undefined {
    if (data.action === CallbackAction.Approve) return { value: { approved: true } };
    if (data.action === CallbackAction.Reject) return { value: { approved: false } };
    const choice = this.options.choices?.find((one) => one.key === data.key);
    return choice === undefined ? undefined : { value: choice.decision };
  }

  /** The pause the query names, with the id it can be answered by (a listing that shows none is no pause here). */
  async #find(
    query: { pauseId: string } | { externalRef: string },
  ): Promise<(ListedPause & { readonly pauseId: string }) | undefined> {
    const page = await this.app.listPauses({ allTenants: true, includePauseIds: true, ...query });
    const [found] = page.items;
    return found?.pauseId === undefined ? undefined : { ...found, pauseId: found.pauseId };
  }

  /** Answers `pause` as Telegram user `fromId`, in the tenant the pause itself names. */
  async #resume(
    pause: ListedPause & { readonly pauseId: string },
    answer: { readonly decision: unknown } | { readonly reply: string },
    fromId: number,
    traceContext: W3CTraceContext | undefined,
  ): Promise<Answered> {
    const { pauseId } = pause;
    const request: ResumeRequest =
      "decision" in answer
        ? { pauseId, decision: answer.decision }
        : { pauseId, reply: answer.reply };
    try {
      await this.app.resume(request, {
        tenantId: pause.tenantId,
        actor: { id: String(fromId) },
        ...(traceContext === undefined ? {} : { traceContext }),
      });
      return UpdateStatus.Applied;
    } catch (error) {
      if (
        error instanceof PauseError.PermissionDenied ||
        error instanceof PauseError.WrongRespondent
      )
        return UpdateStatus.Refused;
      if (isClosed(error)) return UpdateStatus.Settled;
      throw error;
    }
  }

  async #toast(id: string, text: string): Promise<void> {
    try {
      await answerCallback(this.client, id, text);
    } catch (error) {
      this.log.warn(
        "telegram.answer-callback-failed",
        `answerCallbackQuery failed: ${codeOf(error)}`,
      );
    }
  }

  async #tell(message: TextMessage, text: string): Promise<void> {
    try {
      await sendMessage(this.client, String(message.chatId), text, { replyTo: message.messageId });
    } catch (error) {
      this.log.warn("telegram.send-failed", `sendMessage failed: ${codeOf(error)}`);
    }
  }
}

/** What `app.resume` can come to: an answer recorded, a pause already closed, a person refused. */
type Answered = UpdateStatus.Applied | UpdateStatus.Settled | UpdateStatus.Refused;

function toastOf(status: Answered): string {
  switch (status) {
    case UpdateStatus.Applied:
      return "Recorded.";
    case UpdateStatus.Settled:
      return "This request is already answered or closed.";
    case UpdateStatus.Refused:
      return "You may not answer this request.";
  }
}

const isClosed = (error: unknown): boolean =>
  error instanceof PauseError.Closed ||
  error instanceof PauseError.NotPaused ||
  error instanceof PauseError.UnknownPause;
