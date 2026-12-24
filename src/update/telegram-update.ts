import { integerOf, isRecord, textOf } from "./records.js";
import { typedReplyOf, type TypedReply } from "./typed-text.js";

/** A button click, as far as the transport needs it. */
export interface CallbackQuery {
  readonly id: string;
  /** Telegram's id of the person who tapped: the `PauseActor`'s `id`. */
  readonly fromId: number;
  readonly data: string;
  readonly chatId?: number;
  readonly messageId?: number;
}

/** A text message, as far as the transport needs it. */
export interface TextMessage {
  readonly fromId: number;
  readonly chatId: number;
  readonly messageId: number;
  /** What the person typed: words that answer, or why they do not. */
  readonly said: TypedReply;
  /** Sent on behalf of a chat (an anonymous administrator): `fromId` is a stand-in of Telegram's, no person. */
  readonly isOnBehalfOfChat: boolean;
  /** The message it answers (a threaded reply); absent for one that answers none, or a person's. */
  readonly replyToMessageId?: number;
}

export interface TelegramUpdate {
  readonly updateId: number;
  readonly callback?: CallbackQuery;
  readonly message?: TextMessage;
}

function callbackOf(raw: unknown): CallbackQuery | undefined {
  if (!isRecord(raw) || !isRecord(raw.from)) return undefined;
  const id = textOf(raw.id);
  const fromId = integerOf(raw.from.id);
  const data = textOf(raw.data);
  if (id === undefined || fromId === undefined || data === undefined) return undefined;
  const message = isRecord(raw.message) ? raw.message : {};
  const chat = isRecord(message.chat) ? integerOf(message.chat.id) : undefined;
  const messageId = integerOf(message.message_id);
  return {
    id,
    fromId,
    data,
    ...(chat === undefined ? {} : { chatId: chat }),
    ...(messageId === undefined ? {} : { messageId }),
  };
}

/** The id of a person; another bot's message is no answer. The stand-in of a chat is a bot too, and is told apart later. */
const personIdOf = (from: Record<string, unknown>, isChat: boolean): number | undefined =>
  from.is_bot === true && !isChat ? undefined : integerOf(from.id);

/** The message a reply answers; none for one a person wrote, which is no card: replies among people are nobody's answer. */
function repliedIdOf(raw: unknown): number | undefined {
  if (!isRecord(raw)) return undefined;
  const isPersons = isRecord(raw.from) && raw.from.is_bot === false;
  return isPersons ? undefined : integerOf(raw.message_id);
}

function messageOf(raw: unknown): TextMessage | undefined {
  if (!isRecord(raw) || !isRecord(raw.from) || !isRecord(raw.chat)) return undefined;
  const fromId = personIdOf(raw.from, raw.sender_chat !== undefined);
  const chatId = integerOf(raw.chat.id);
  const messageId = integerOf(raw.message_id);
  const said = typedReplyOf(raw);
  if (fromId === undefined || chatId === undefined || messageId === undefined || said === undefined)
    return undefined;
  const replied = repliedIdOf(raw.reply_to_message);
  return {
    fromId,
    chatId,
    messageId,
    said,
    isOnBehalfOfChat: raw.sender_chat !== undefined,
    ...(replied === undefined ? {} : { replyToMessageId: replied }),
  };
}

/** An update as the wire gives it; `undefined` when it has no `update_id`. An unread part is left out, never guessed. */
export function parseUpdate(raw: unknown): TelegramUpdate | undefined {
  if (!isRecord(raw)) return undefined;
  const updateId = integerOf(raw.update_id);
  if (updateId === undefined) return undefined;
  const callback = callbackOf(raw.callback_query);
  const message = messageOf(raw.message);
  return {
    updateId,
    ...(callback === undefined ? {} : { callback }),
    ...(message === undefined ? {} : { message }),
  };
}
