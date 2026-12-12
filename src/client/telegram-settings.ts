import { createHash } from "node:crypto";
import { inspect } from "node:util";

/** What the client needs of the Bot API: the token and where it is. */
export interface TelegramSettingsInit {
  /** The bot's token from @BotFather: never logged, never part of an error or a printed object. */
  readonly botToken: string;
  /** Default `https://api.telegram.org`; a test's fake server or a local Bot API server. */
  readonly apiBaseUrl?: string;
  /** Default the global `fetch`; a test's fake. */
  readonly fetch?: typeof fetch;
}

const TOKEN = /^[0-9]+:[A-Za-z0-9_-]+$/;
const OFFICIAL = "https://api.telegram.org";

/**
 * The connection settings of one bot. The token lives in a private field: `JSON.stringify`, `util.inspect` and `String`
 * show none of it, so a log line or an error that prints the settings leaks nothing.
 */
export class TelegramSettings {
  readonly apiBaseUrl: string;
  readonly fetcher: typeof fetch;
  readonly #token: string;

  constructor(init: TelegramSettingsInit) {
    if (!TOKEN.test(init.botToken))
      throw new Error("TelegramSettings: botToken is not a bot token");
    this.#token = init.botToken;
    this.apiBaseUrl = (init.apiBaseUrl ?? OFFICIAL).replace(/\/+$/, "");
    this.fetcher = init.fetch ?? ((input, options) => fetch(input, options));
  }

  /** The URL of one Bot API method. */
  methodUrl(method: string): string {
    return `${this.apiBaseUrl}/bot${this.#token}/${method}`;
  }

  /** What names this bot without being its token: the poller's lease key (`SHA-256(token)`, 16 hex characters). */
  get botKey(): string {
    return createHash("sha256").update(this.#token).digest("hex").slice(0, 16);
  }

  toJSON(): object {
    return { apiBaseUrl: this.apiBaseUrl };
  }

  [inspect.custom](): string {
    return `TelegramSettings { apiBaseUrl: '${this.apiBaseUrl}' }`;
  }
}
