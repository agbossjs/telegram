import type { TelegramApiClient } from "./telegram-api-client.js";
import { TelegramApiError } from "./telegram-api-error.js";
import { integerOf, isRecord } from "../update/records.js";

/** A message the bot sent: where it is, as `chatId:messageId` — what a pause keeps as its `externalRef`. */
export interface SentMessage {
  readonly chatId: string;
  readonly messageId: number;
}

export type InlineKeyboard = readonly (readonly {
  readonly text: string;
  readonly callback_data: string;
}[])[];

export const refOf = (message: SentMessage): string =>
  `${message.chatId}:${String(message.messageId)}`;

/** `chatId:messageId` as `refOf` wrote it; `undefined` for any other text. */
export function parseRef(ref: string): SentMessage | undefined {
  const match = /^(-?\d+|@\w+):(\d+)$/.exec(ref);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { chatId: match[1], messageId: Number(match[2]) };
}

/** Sends `text` (HTML) to `chat`, with the keyboard when there is one. */
export async function sendMessage(
  client: TelegramApiClient,
  chat: string,
  text: string,
  options: { readonly keyboard?: InlineKeyboard; readonly replyTo?: number } = {},
): Promise<SentMessage> {
  const sent = await client.call("sendMessage", {
    chat_id: chat,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(options.keyboard === undefined
      ? {}
      : { reply_markup: { inline_keyboard: options.keyboard } }),
    ...(options.replyTo === undefined ? {} : { reply_parameters: { message_id: options.replyTo } }),
  });
  const messageId = isRecord(sent) ? integerOf(sent.message_id) : undefined;
  const chatId = isRecord(sent) && isRecord(sent.chat) ? integerOf(sent.chat.id) : undefined;
  if (messageId === undefined)
    throw new TelegramApiError("sendMessage", 0, "no message in the answer");
  return { chatId: chatId === undefined ? chat : String(chatId), messageId };
}

/** An edit that finds the message as it is already is succeeded before: Telegram's `400 message is not modified`. */
async function edited(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (error) {
    if (!(error instanceof TelegramApiError && error.isNotModified)) throw error;
  }
}

/** Replaces the message's text and its keyboard (none: the buttons come off). Idempotent. */
export function editMessage(
  client: TelegramApiClient,
  at: SentMessage,
  text: string,
  keyboard: InlineKeyboard = [],
): Promise<void> {
  return edited(
    client.call("editMessageText", {
      chat_id: at.chatId,
      message_id: at.messageId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard },
    }),
  );
}

/** Takes the message's buttons off, its text unchanged. Idempotent. */
export function stripButtons(client: TelegramApiClient, at: SentMessage): Promise<void> {
  return edited(
    client.call("editMessageReplyMarkup", {
      chat_id: at.chatId,
      message_id: at.messageId,
      reply_markup: { inline_keyboard: [] },
    }),
  );
}

/** Stops the spinner on the tapped button, with a short toast (or an alert). */
export async function answerCallback(
  client: TelegramApiClient,
  id: string,
  text: string,
  isAlert = false,
): Promise<void> {
  await client.call("answerCallbackQuery", { callback_query_id: id, text, show_alert: isAlert });
}
