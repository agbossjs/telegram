import { clip, escapeHtml } from "../channel/card-text.js";
import { answerCallback, sendMessage } from "../client/bot-methods.js";
import type { TelegramApiClient } from "../client/telegram-api-client.js";
import { codeOf } from "../support/error-code.js";
import { InFlight } from "../support/in-flight.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { BoundedMap } from "./bounded-map.js";
import type { CallbackQuery, TextMessage } from "./telegram-update.js";

const TOASTED_LIMIT = 10_000;
/** Telegram takes 4096 characters in a message. */
const MAX_TEXT = 4096;

/**
 * Tells a person what became of their tap or reply, beside the delivery: Telegram is acknowledged when the answer is
 * recorded, not when the words arrive. A failure to tell is logged by its code and fails nothing.
 */
export class PersonTeller {
  readonly #toasted = new BoundedMap<null>(TOASTED_LIMIT);
  readonly #delayed = new BoundedMap<null>(TOASTED_LIMIT);
  readonly #telling = new InFlight();

  constructor(
    private readonly client: TelegramApiClient,
    private readonly log: TelegramLog,
  ) {}

  /** A toast on the tapped button. Telegram takes one per tap: a tap that had its toast is told by a message under the card. */
  click(click: CallbackQuery, text: string): void {
    if (this.#toasted.has(click.id)) this.#under(click, text);
    else this.#toast(click, text);
  }

  /** A message under the card: by then Telegram takes no toast for the tap any more. */
  clickLost(click: CallbackQuery): void {
    this.#under(click, "Your answer was not recorded. Please press the button again.");
  }

  /** Stops the button's spinner when the answer could not be recorded yet; once, however often it is tried again. */
  clickDelayed(click: CallbackQuery, text = "Not recorded yet. It will be tried again."): void {
    if (!this.#toasted.has(click.id)) this.#toast(click, text);
  }

  /** Why the answer in a reply is not recorded yet, when there is more to say than that; once, however often it is tried again. */
  replyDelayed(message: TextMessage, text: string | undefined): void {
    const key = `${String(message.chatId)}:${String(message.messageId)}`;
    if (text === undefined || this.#delayed.has(key)) return;
    this.#delayed.set(key, null);
    this.reply(message, text);
  }

  /** A message under the person's reply. */
  reply(message: TextMessage, text: string): void {
    this.#send(message.chatId, message.messageId, text);
  }

  /** Resolves when everything said so far has been sent, or has failed. */
  settled(): Promise<void> {
    return this.#telling.settled();
  }

  #under({ chatId, messageId }: CallbackQuery, text: string): void {
    if (chatId !== undefined && messageId !== undefined) this.#send(chatId, messageId, text);
  }

  #toast(click: CallbackQuery, text: string): void {
    this.#toasted.set(click.id, null);
    this.#track(answerCallback(this.client, click.id, text), (code) => {
      const message = `answerCallbackQuery failed: ${code}`;
      this.log.warn("telegram.answer-callback-failed", message);
    });
  }

  /** `text` as it is to be read: a message is HTML, and `<number>` would be a tag that Telegram refuses. */
  #send(chatId: number, replyTo: number, text: string): void {
    this.#track(
      sendMessage(this.client, String(chatId), escapeHtml(clip(text, MAX_TEXT)), { replyTo }),
      (code) => {
        this.log.warn("telegram.send-failed", `sendMessage failed: ${code}`);
      },
    );
  }

  #track(work: Promise<unknown>, onFailed: (code: string) => void): void {
    this.#telling.track(
      work.catch((error: unknown) => {
        onFailed(codeOf(error));
      }),
    );
  }
}
