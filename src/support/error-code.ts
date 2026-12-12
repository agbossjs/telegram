import { TelegramApiError } from "../client/telegram-api-error.js";

/** What a log line may say of a failure: Telegram's code, else nothing of it (a message may quote a request). */
export const codeOf = (error: unknown): string =>
  error instanceof TelegramApiError ? String(error.code) : "unknown";
