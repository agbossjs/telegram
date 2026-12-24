import { clip, escapeHtml } from "../channel/card-text.js";
import { answerCallback, sendMessage } from "../client/bot-methods.js";
import type { TelegramApiClient } from "../client/telegram-api-client.js";
import { codeOf } from "../support/error-code.js";
import { InFlight } from "../support/in-flight.js";
import type { TelegramLog } from "../support/telegram-log.js";
import { CLOSED } from "./answer-refusal.js";
import { BoundedMap } from "./bounded-map.js";
import type { ToldPerson } from "./failed-answers.js";
import type { CallbackQuery, TextMessage } from "./telegram-update.js";

const TOASTED_LIMIT = 10_000;
/** Telegram takes 4096 characters in a message. */
const MAX_TEXT = 4096;
const CHECKING = "Your answer is being checked.";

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

  /**
   * A toast on the tapped button. Telegram takes one per tap, and none for an old one: a tap that had its toast, or whose
   * toast fails (another instance may have given it), is told by a message under the card.
   */
  click(click: CallbackQuery, text: string): void {
    if (this.#toasted.has(click.id)) this.#under(click, text);
    else this.#toast(click, text);
  }

  /** A toast and never a message: for a tap that is no answer of ours, perhaps in a chat the bot is not to write to. */
  onlyToast(click: CallbackQuery, text: string): void {
    this.#toasted.set(click.id, null);
    this.#answer(click, text, () => undefined);
  }

  /**
   * The person who tapped, told of the answer's end, and once of a failure that is tried again. With no text for it the tap still
   * stops the button's spinner, in words that claim nothing: the answer may be recorded.
   */
  ofClick(click: CallbackQuery): ToldPerson {
    return {
      ended: (text) => {
        this.click(click, text);
      },
      delayed: (text) => {
        if (text !== undefined) {
          if (this.#isFirst(`tap:${click.id}`)) this.click(click, text);
        } else if (!this.#toasted.has(click.id)) this.onlyToast(click, CHECKING);
      },
    };
  }

  /** The same for a reply, which has no spinner: with no text nothing is said. */
  ofReply(message: TextMessage): ToldPerson {
    const key = `reply:${String(message.chatId)}:${String(message.messageId)}`;
    return {
      ended: (text) => {
        this.reply(message, text);
      },
      delayed: (text) => {
        if (text !== undefined && this.#isFirst(key)) this.reply(message, text);
      },
    };
  }

  #isFirst(key: string): boolean {
    const isFirst = !this.#delayed.has(key);
    this.#delayed.set(key, null);
    return isFirst;
  }

  /** A message under the person's reply. */
  reply(message: TextMessage, text: string): void {
    this.#send(message.chatId, message.messageId, text);
  }

  /** That the request is closed, once for a person and a pause: whoever goes on replying to the card is only talking. */
  late(message: TextMessage, pauseId: string): void {
    if (this.#isFirst(`late:${pauseId}:${String(message.fromId)}`))
      this.reply(message, CLOSED.text);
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
    this.#answer(click, text, () => {
      this.#under(click, text);
    });
  }

  #answer(click: CallbackQuery, text: string, onFailed: () => void): void {
    this.#track(answerCallback(this.client, click.id, text), (code) => {
      const message = `answerCallbackQuery failed: ${code}`;
      this.log.warn("telegram.answer-callback-failed", message);
      onFailed();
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
