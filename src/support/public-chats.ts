import { TelegramApiClient } from "../client/telegram-api-client.js";
import { TelegramChannelOptions } from "../channel/telegram-channel-options.js";
import { isRecord } from "../update/records.js";
import { codeOf } from "./error-code.js";
import type { TelegramApp } from "./telegram-app.js";
import type { TelegramLog } from "./telegram-log.js";

/** One question is enough: the start never waits for it, and whoever stops the listener ends it. */
const TIMEOUT_SECONDS = 10;

/** A group or a channel: a person's private chat has a positive id. */
const isGroup = (chat: string): boolean => chat.startsWith("-");

/** A chat anybody can find has a public name: `@name`, Telegram's `username`. */
const isPublic = (chat: unknown): boolean => isRecord(chat) && typeof chat.username === "string";

/** The default chat of the application's cards; none when it lists no options, or its channel makes its own. */
function defaultChatOf(app: TelegramApp): string | undefined {
  try {
    return app.resolve(TelegramChannelOptions).chatId;
  } catch {
    // no options listed, or the channel makes its own
  }
}

/**
 * Warns, once when a listener starts, of each chat it knows of that is public: everybody who can act in one may answer a pause
 * for that group, or for nobody in particular. It knows the default chat and `allowedChatIds`; a group only an `assign()` names
 * is not known yet. A warning and no refusal: whom the targets let answer is theirs to say.
 */
export class PublicChats {
  readonly #stop = new AbortController();
  readonly #client: TelegramApiClient;
  readonly #asked: Promise<unknown>;

  constructor(
    app: TelegramApp,
    private readonly log: TelegramLog,
    // Stryker disable next-line ArrayDeclaration: String("Stryker was here") does not start with "-", so isGroup drops it
    allowedChatIds: readonly number[] = [],
  ) {
    this.#client = app.resolve(TelegramApiClient);
    const chat = defaultChatOf(app);
    if (chat?.startsWith("@") === true) this.#warn();
    const groups = new Set<string>();
    if (chat !== undefined) groups.add(chat);
    for (const id of allowedChatIds) groups.add(String(id));
    this.#asked = Promise.all([...groups].filter(isGroup).map((one) => this.#ask(one)));
  }

  /** Gives up what Telegram has not answered yet; resolves when nothing is left to log. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#asked;
  }

  async #ask(chat: string): Promise<void> {
    const { signal } = this.#stop;
    try {
      const options = { signal, timeoutSeconds: TIMEOUT_SECONDS };
      if (isPublic(await this.#client.call("getChat", { chat_id: chat }, options))) this.#warn();
    } catch (error) {
      if (signal.aborted) return;
      this.log.debug(
        "telegram.chat-unchecked",
        `Telegram did not say whether a chat is public (code ${codeOf(error)})`,
      );
    }
  }

  #warn(): void {
    this.log.warn(
      "telegram.public-chat",
      "a chat of this bot is public: everybody who can act there may answer its requests; use a private group, or assign named people",
    );
  }
}
