import type { ResumeRequest, W3CTraceContext } from "@agboss/core";
import type { ChannelPause } from "@agboss/core/channel-transport";
import type { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramChoice } from "../channel/telegram-channel-options.js";
import { CallbackAction, decodeCallback } from "../codec/callback-data.js";
import type { CallbackData } from "../codec/callback-data.js";
import type { TelegramApp } from "../support/telegram-app.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { GONE, refusalOf, type AnswerRefusal } from "./answer-refusal.js";
import { BoundedMap } from "./bounded-map.js";
import { PauseFinder, type PauseScope } from "./pause-finder.js";
import { PersonTeller } from "./person-teller.js";
import type { CallbackQuery, TelegramUpdate, TextMessage } from "./telegram-update.js";
import { UpdateStatus } from "./update-status.js";

export interface UpdateHandlerOptions extends PauseScope {
  /** The decisions of the extra buttons, as the channel was given them. */
  readonly choices?: readonly TelegramChoice[];
  /** When given, only clicks and replies in these chats count (a group the bot was added to by mistake does not). */
  readonly allowedChatIds?: readonly number[];
}

const SEEN_LIMIT = 10_000;
/** An id no pause has. */
const NO_PAUSE = "0".repeat(32);
const LOST_REPLY = "Your answer was not recorded. Please send it again.";
const NOT_VALID = "This button is not valid.";
/** An anonymous administrator, or a channel's own post: Telegram names a stand-in, and nobody can be held to that. */
const NOBODY =
  "Your reply was sent on behalf of a chat, so I cannot tell who you are, and it was not recorded. Please use the buttons, or reply as yourself.";
const AMBIGUOUS =
  "More than one open request has this card, so your reply was not recorded. Please use its buttons.";

/** What a person answers a pause with. */
type Answer = { readonly decision: unknown } | { readonly reply: string };

/**
 * What an update does to a pause, the same for the webhook and the poller. A button names its pause by id and nothing
 * else: the tenant is read from the pause itself, the decision from the button's action, the actor from Telegram's own
 * `from.id`. The answer is recorded by `app.enqueueResume`, so an update ends when its answer is durable, never when
 * the run does. An `update_id` handled before is `Duplicate`; one still being handled ends as the first delivery does.
 */
export class TelegramUpdateHandler {
  readonly #seen = new BoundedMap<Promise<UpdateStatus>>(SEEN_LIMIT);
  readonly #pauses: PauseFinder;
  readonly #person: PersonTeller;

  constructor(
    private readonly app: TelegramApp,
    client: TelegramApiClient,
    log: TelegramLog,
    private readonly options: UpdateHandlerOptions = {},
  ) {
    this.#pauses = new PauseFinder(app, options);
    this.#person = new PersonTeller(client, log);
  }

  /** `traceContext`: the caller's trace, which the resume continues (#1611); a polled update has none. */
  async handle(update: TelegramUpdate, traceContext?: W3CTraceContext): Promise<UpdateStatus> {
    const key = String(update.updateId);
    const earlier = this.#seen.get(key);
    if (earlier !== undefined) {
      await earlier; // a failure of it is this delivery's too: it must not be confirmed
      return UpdateStatus.Duplicate;
    }
    const work = this.#dispatch(update, traceContext);
    this.#seen.set(key, work);
    try {
      return await work;
    } catch (error) {
      this.#seen.delete(key); // a failure is retried, by Telegram or by the poller
      throw error;
    }
  }

  /** Whether the application answers a lookup at all: when it does not, a failure says nothing of the update that met it. */
  async isStoreUp(): Promise<boolean> {
    return this.#pauses.named(NO_PAUSE).then(
      () => true,
      () => false,
    );
  }

  /** An update nobody will try again: whoever wrote it is asked to answer again. */
  giveUp({ callback, message }: TelegramUpdate): void {
    if (callback !== undefined) this.#person.clickLost(callback);
    if (message !== undefined) this.#person.reply(message, LOST_REPLY);
  }

  /** Resolves when every person has been told what became of their answer: await it before the application closes. */
  settled(): Promise<void> {
    return this.#person.settled();
  }

  async #dispatch(update: TelegramUpdate, trace?: W3CTraceContext): Promise<UpdateStatus> {
    if (update.callback !== undefined) return this.#click(update.callback, trace);
    if (update.message !== undefined) return this.#reply(update.message, trace);
    return UpdateStatus.Ignored;
  }

  async #click(click: CallbackQuery, trace?: W3CTraceContext): Promise<UpdateStatus> {
    const button = this.#buttonOf(click);
    if (button === undefined) {
      this.#person.click(click, NOT_VALID);
      return UpdateStatus.Ignored;
    }
    try {
      return await this.#press(click, button, trace);
    } catch (error) {
      this.#person.clickDelayed(click);
      throw error;
    }
  }

  async #press(
    click: CallbackQuery,
    { pauseId, decision }: Button,
    trace: W3CTraceContext | undefined,
  ): Promise<UpdateStatus> {
    const pause = await this.#pauses.named(pauseId);
    if (pause !== undefined && !this.#pauses.isCardOf(pause, click)) {
      this.#person.click(click, NOT_VALID);
      return UpdateStatus.Ignored;
    }
    const refusal =
      pause === undefined ? GONE : await this.#record(pause, { decision }, click.fromId, trace);
    this.#person.click(click, refusal?.text ?? "Recorded.");
    return refusal?.status ?? UpdateStatus.Applied;
  }

  /** What a click's button stands for; `undefined` for a text that is none of ours, a choice we lack, a chat not allowed. */
  #buttonOf(click: CallbackQuery): Button | undefined {
    const data = decodeCallback(click.data);
    if (data === undefined || !this.#isAllowed(click.chatId)) return undefined;
    const decision = this.#decisionOf(data);
    return decision === undefined ? undefined : { pauseId: data.pauseId, decision: decision.value };
  }

  /** The decision a button stands for; `undefined` for a choice this channel does not have. */
  #decisionOf(data: CallbackData): { readonly value: unknown } | undefined {
    if (data.action === CallbackAction.Approve) return { value: { approved: true } };
    if (data.action === CallbackAction.Reject) return { value: { approved: false } };
    const choice = this.options.choices?.find((one) => one.key === data.key);
    return choice === undefined ? undefined : { value: choice.decision };
  }

  #isAllowed(chatId: number | undefined): boolean {
    const allowed = this.options.allowedChatIds;
    return allowed === undefined || allowed.some((id) => id === chatId);
  }

  async #reply(message: TextMessage, trace?: W3CTraceContext): Promise<UpdateStatus> {
    if (message.replyToMessageId === undefined || !this.#isAllowed(message.chatId))
      return UpdateStatus.Ignored;
    const ref = `${String(message.chatId)}:${String(message.replyToMessageId)}`;
    const [pause, ...others] = await this.#pauses.cardsAt(ref);
    if (pause === undefined) return UpdateStatus.Ignored;
    if (message.isOnBehalfOfChat) {
      this.#person.reply(message, NOBODY);
      return UpdateStatus.Refused;
    }
    if (others.length > 0) {
      this.#person.reply(message, AMBIGUOUS);
      return UpdateStatus.Ignored;
    }
    const refusal = await this.#record(pause, { reply: message.text }, message.fromId, trace);
    if (refusal === undefined) return UpdateStatus.Applied;
    this.#person.reply(message, refusal.text);
    return refusal.status;
  }

  /** Records the answer to `pause` of Telegram user `fromId`, in the tenant the pause itself names; the refusal, if any. */
  async #record(
    { pauseId, tenantId }: ChannelPause,
    answer: Answer,
    fromId: number,
    traceContext: W3CTraceContext | undefined,
  ): Promise<AnswerRefusal | undefined> {
    const request: ResumeRequest = { pauseId, ...answer };
    try {
      await this.app.enqueueResume(request, {
        tenantId,
        actor: { id: String(fromId) },
        ...(traceContext === undefined ? {} : { traceContext }),
      });
      return undefined;
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === undefined) throw error;
      return refusal;
    }
  }
}

interface Button {
  readonly pauseId: string;
  readonly decision: unknown;
}
