/** One call the transport made to the fake Bot API. */
export interface FakeCall {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** An update as Telegram serves it. */
export type FakeUpdate = { readonly update_id: number } & Readonly<Record<string, unknown>>;

interface Shown {
  text: string;
  markup: string;
}

const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

const paramsOf = (body: unknown): Readonly<Record<string, unknown>> => {
  const raw: unknown = JSON.parse(typeof body === "string" ? body : "{}");
  return typeof raw === "object" && raw !== null ? { ...raw } : {};
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const failure = (status: number, description: string, extra: object = {}): Response =>
  json(status, { ok: false, error_code: status, description, ...extra });

/** The tags a text of `parse_mode: "HTML"` may have, as far as the transport writes any. */
const TAG = /<\/?(?:b|i|u|s|code|pre|blockquote)>/gu;
const ENTITY = /&(?:lt|gt|amp|quot|#\d+);/gu;
/** Whether Telegram takes the text: every other `<`, `>` and `&` has to be an entity. */
const isTelegramHtml = (text: string): boolean =>
  !/[<>&]/u.test(text.replace(TAG, "").replace(ENTITY, ""));

/**
 * A fake Telegram Bot API as a `fetch`: no network. It keeps what the real one keeps that the transport depends on — the
 * update queue and its confirmed offset (`getUpdates(offset)` forgets everything below it), a `409` for a second
 * concurrent `getUpdates`, `400 message is not modified` for an edit that changes nothing — and records every call.
 */
export class FakeTelegram {
  readonly calls: FakeCall[] = [];
  conflicts = 0;
  maxActivePolls = 0;
  #queue: FakeUpdate[] = [];
  #confirmed = 0;
  #active = 0;
  #nextMessage = 100;
  readonly #shown = new Map<string, Shown>();
  readonly #wake = new Set<() => void>();
  readonly #failures = new Map<string, Response[]>();
  readonly #answers = new Map<string, unknown[]>();

  constructor(readonly token = "123456:fake-token_ABC") {}

  /** Puts an update where `getUpdates` will find it. */
  enqueue(update: FakeUpdate): void {
    this.#queue.push(update);
    for (const wake of this.#wake) wake();
  }

  /** The next call of `method` answers `status` once (a 429 with `retry_after`, a 500). */
  failOnce(method: string, status: number, description = "fake failure", extra: object = {}): void {
    this.#failures.set(method, [
      ...(this.#failures.get(method) ?? []),
      failure(status, description, extra),
    ]);
  }

  /** The next call of `method` answers `result` as its result. */
  answerOnce(method: string, result: unknown): void {
    this.#answers.set(method, [...(this.#answers.get(method) ?? []), result]);
  }

  get confirmedOffset(): number {
    return this.#confirmed;
  }

  get queued(): number {
    return this.#queue.length;
  }

  callsOf(method: string): readonly FakeCall[] {
    return this.calls.filter((call) => call.method === method);
  }

  /** The messages sent, in order; one whose HTML Telegram refuses never arrives. */
  get sent(): readonly FakeCall[] {
    return this.callsOf("sendMessage").filter((call) => isTelegramHtml(String(call.params.text)));
  }

  /** The edits that changed a message (a text or buttons), per message id. */
  editsOf(messageId: number): number {
    return this.calls.filter(
      (call) =>
        call.params.message_id === messageId &&
        (call.method === "editMessageText" || call.method === "editMessageReplyMarkup"),
    ).length;
  }

  /** Whether the message ended with no buttons. */
  hasNoButtons(messageId: number): boolean {
    return (
      (this.#shown.get(String(messageId))?.markup ?? "") === JSON.stringify({ inline_keyboard: [] })
    );
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const [, token, method] = /\/bot([^/]+)\/(\w+)$/.exec(urlOf(input)) ?? [];
    if (token !== this.token || method === undefined) return failure(401, "Unauthorized");
    const params = paramsOf(init?.body);
    this.calls.push({ method, params });
    const scripted = this.#scripted(method);
    if (scripted !== undefined) return scripted;
    return this.#serve(method, params, init?.signal ?? undefined);
  };

  /** What `failOnce` or `answerOnce` scripted for this call, if anything. */
  #scripted(method: string): Response | undefined {
    const failed = this.#failures.get(method)?.shift();
    if (failed !== undefined) return failed;
    const answers = this.#answers.get(method) ?? [];
    return answers.length === 0 ? undefined : json(200, { ok: true, result: answers.shift() });
  }

  async #serve(
    method: string,
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (method === "getUpdates") return this.#getUpdates(params, signal);
    if (params.parse_mode === "HTML" && !isTelegramHtml(String(params.text)))
      return failure(400, "Bad Request: can't parse entities: Unsupported start tag");
    if (method === "sendMessage") {
      const id = (this.#nextMessage += 1);
      this.#shown.set(String(id), {
        text: String(params.text),
        markup: JSON.stringify(params.reply_markup),
      });
      return json(200, {
        ok: true,
        result: { message_id: id, chat: { id: Number(params.chat_id) } },
      });
    }
    if (method === "editMessageText" || method === "editMessageReplyMarkup")
      return this.#edit(method, params);
    return json(200, { ok: true, result: true });
  }

  #edit(method: string, params: Readonly<Record<string, unknown>>): Response {
    const shown = this.#shown.get(String(params.message_id));
    if (shown === undefined) return failure(400, "Bad Request: message to edit not found");
    const text = method === "editMessageText" ? String(params.text) : shown.text;
    const markup = JSON.stringify(params.reply_markup);
    if (text === shown.text && markup === shown.markup)
      return failure(400, "Bad Request: message is not modified");
    this.#shown.set(String(params.message_id), { text, markup });
    return json(200, { ok: true, result: true });
  }

  async #getUpdates(
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const offset = params.offset;
    if (typeof offset === "number") {
      this.#confirmed = Math.max(this.#confirmed, offset);
      this.#queue = this.#queue.filter((update) => update.update_id >= offset);
    }
    if (this.#active > 0) {
      this.conflicts += 1;
      return failure(409, "Conflict: terminated by other getUpdates request");
    }
    this.#active += 1;
    this.maxActivePolls = Math.max(this.maxActivePolls, this.#active);
    try {
      const wait = typeof params.timeout === "number" && params.timeout > 0;
      while (this.#queue.length === 0 && wait) await this.#untilWoken(signal);
      const limit = typeof params.limit === "number" ? params.limit : 100;
      return json(200, { ok: true, result: this.#queue.slice(0, limit) });
    } finally {
      this.#active -= 1;
    }
  }

  #untilWoken(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (): void => {
        this.#wake.delete(done);
        signal?.removeEventListener("abort", aborted);
        resolve();
      };
      const aborted = (): void => {
        this.#wake.delete(done);
        reject(new DOMException("aborted", "AbortError"));
      };
      if (signal?.aborted === true) {
        aborted();
        return;
      }
      this.#wake.add(done);
      signal?.addEventListener("abort", aborted, { once: true });
    });
  }
}
