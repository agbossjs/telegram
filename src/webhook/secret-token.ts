import { createHash, timingSafeEqual } from "node:crypto";

/** Telegram's rule for `secret_token`: 1-256 of `A-Za-z0-9_-`; 16 and up here, so a guessed one is not a live risk. */
const SECRET = /^[A-Za-z0-9_-]{16,256}$/;

export const SECRET_TOKEN_HEADER = "x-telegram-bot-api-secret-token";

/** The webhook's secret: compared in constant time, and never printed. */
export class SecretToken {
  readonly #digest: Buffer;

  constructor(secret: string) {
    if (!SECRET.test(secret))
      throw new Error("telegramWebhookListener: secretToken is 16-256 of A-Za-z0-9_-");
    this.#digest = digestOf(secret);
  }

  /** Whether `given` (a header's value) is the secret. Absent, repeated or empty: no (fail closed). */
  accepts(given: string | readonly string[] | undefined): boolean {
    if (typeof given !== "string") return false;
    // both sides are hashed first: equal lengths for `timingSafeEqual`, and no length is leaked
    return timingSafeEqual(digestOf(given), this.#digest);
  }

  toJSON(): object {
    return {};
  }
}

const digestOf = (text: string): Buffer => createHash("sha256").update(text).digest();
