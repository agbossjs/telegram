import { AllowAmbientEffects, Clock, Injectable } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { TelegramApiError } from "./telegram-api-error.js";
import { TelegramSettings } from "./telegram-settings.js";
import { isRecord } from "../update/records.js";

/** What one Bot API call may be given besides its parameters. */
export interface TelegramCallOptions {
  /** Aborts the call (a poller that stops). */
  readonly signal?: AbortSignal;
  /** How long the call may take before it is given up, in seconds. Default 30. */
  readonly timeoutSeconds?: number;
}

const DEFAULT_TIMEOUT = 30;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_AFTER = 60;

/**
 * The Bot API over plain HTTPS, no SDK: one JSON POST per method. A `429` waits `Retry-After` on the runtime clock and
 * asks again (twice at most); every other refusal is a `TelegramApiError`, whose text never holds the token.
 */
@Injectable({ effect: "writes-external", deps: [TelegramSettings, Clock] })
@AllowAmbientEffects({ reason: "Talks to the Telegram Bot API with the global fetch" })
export class TelegramApiClient {
  constructor(
    private readonly settings: TelegramSettings,
    private readonly clock: Clock,
  ) {}

  /** The `result` of `method`. */
  async call(
    method: string,
    params: Readonly<Record<string, unknown>>,
    options: TelegramCallOptions = {},
  ): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#once(method, params, options);
      } catch (error) {
        const wait =
          error instanceof TelegramApiError && error.code === 429 ? error.retryAfter : undefined;
        if (wait === undefined || attempt >= MAX_ATTEMPTS || options.signal?.aborted === true)
          throw error;
        await this.clock.sleep(seconds(Math.min(wait, MAX_RETRY_AFTER)), options.signal);
      }
    }
  }

  async #once(
    method: string,
    params: Readonly<Record<string, unknown>>,
    options: TelegramCallOptions,
  ): Promise<unknown> {
    const controller = new AbortController();
    const relay = (): void => {
      controller.abort();
    };
    options.signal?.addEventListener("abort", relay, { once: true });
    let finished = false;
    void this.clock
      .sleep(seconds(options.timeoutSeconds ?? DEFAULT_TIMEOUT), controller.signal)
      .then(() => {
        if (!finished) controller.abort();
      });
    try {
      return await this.#exchange(method, params, controller.signal);
    } finally {
      finished = true;
      options.signal?.removeEventListener("abort", relay);
      controller.abort();
    }
  }

  async #exchange(
    method: string,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.settings.fetcher(this.settings.methodUrl(method), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal,
      });
    } catch {
      // the cause of a failed fetch may print the URL, which holds the token
      throw new TelegramApiError(method, 0, "no answer");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (isRecord(body) && body.ok === true) return body.result;
    const parameters = isRecord(body) ? body.parameters : undefined;
    const retry = isRecord(parameters) ? parameters.retry_after : undefined;
    const description =
      isRecord(body) && typeof body.description === "string" ? body.description : "";
    throw new TelegramApiError(
      method,
      response.status,
      description,
      typeof retry === "number" ? retry : undefined,
    );
  }
}
