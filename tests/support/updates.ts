import { CallbackAction, encodeCallback } from "../../src/codec/callback-data.js";

/** What Telegram sends when a person taps one of the card's buttons. */
export function click(parts: {
  readonly updateId: number;
  readonly fromId: number;
  readonly data: string;
  readonly chatId?: number;
  readonly messageId?: number;
}): { update_id: number; callback_query: object } {
  return {
    update_id: parts.updateId,
    callback_query: {
      id: `cb-${String(parts.updateId)}`,
      from: { id: parts.fromId, is_bot: false },
      data: parts.data,
      message: { message_id: parts.messageId ?? 101, chat: { id: parts.chatId ?? 100 } },
    },
  };
}

/** The tap on Approve (or Reject) of `pauseId`'s card. */
export const approve = (
  updateId: number,
  pauseId: string,
  fromId = 1001,
  isApproval = true,
  messageId = 101,
): ReturnType<typeof click> =>
  click({
    updateId,
    fromId,
    messageId,
    data: encodeCallback({
      action: isApproval ? CallbackAction.Approve : CallbackAction.Reject,
      pauseId,
    }),
  });

/** A person's text, written as a reply to a card. */
export function reply(parts: {
  readonly updateId: number;
  readonly fromId: number;
  readonly text: string;
  readonly replyTo: number;
  readonly chatId?: number;
}): { update_id: number; message: object } {
  return {
    update_id: parts.updateId,
    message: {
      message_id: 500 + parts.updateId,
      from: { id: parts.fromId, is_bot: false },
      chat: { id: parts.chatId ?? 100 },
      text: parts.text,
      reply_to_message: { message_id: parts.replyTo },
    },
  };
}
