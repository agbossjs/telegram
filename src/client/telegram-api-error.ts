/** A Bot API call that did not succeed. Its text names the method and the code; never the token, the URL or a body. */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    /** Telegram's `error_code` (an HTTP status), `0` when no answer came. */
    readonly code: number,
    /** Telegram's `description` ("Bad Request: message is not modified"); empty without an answer. */
    readonly description: string,
    /** Seconds Telegram asked to wait (`parameters.retry_after`, a 429). */
    readonly retryAfter?: number,
  ) {
    super(`Telegram ${method} failed: ${String(code)} ${description}`.trim());
    this.name = "TelegramApiError";
  }

  /** `editMessageText` of what the message already says: the edit was done before. */
  get isNotModified(): boolean {
    return this.code === 400 && this.description.includes("message is not modified");
  }
}
