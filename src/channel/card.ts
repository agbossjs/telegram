import { CallbackAction, encodeCallback } from "../codec/callback-data.js";
import type { InlineKeyboard } from "../client/bot-methods.js";
import type { TelegramChoice } from "./telegram-channel-options.js";

/** What a card shows of a pause: the question and, for an approval, the tool call. */
export interface CardSubject {
  readonly input: unknown;
  readonly toolCall?: { readonly tool: string; readonly summary?: string };
  readonly expiresAt?: Date;
}

const INPUT_LIMIT = 2_000;

export const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function inputText(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2);
  } catch {
    text = "(the input cannot be shown)";
  }
  return text.length > INPUT_LIMIT ? `${text.slice(0, INPUT_LIMIT)}…` : text;
}

/** The card's text (Telegram HTML), with `status` as its last line when the pause has moved on. */
export function renderCard(subject: CardSubject, status?: string): string {
  const lines = [
    subject.toolCall === undefined ? "<b>Answer needed</b>" : "<b>Approval needed</b>",
  ];
  if (subject.toolCall !== undefined) {
    lines.push(`Tool: <code>${escapeHtml(subject.toolCall.tool)}</code>`);
    if (subject.toolCall.summary !== undefined) lines.push(escapeHtml(subject.toolCall.summary));
  }
  lines.push(`<pre>${escapeHtml(inputText(subject.input))}</pre>`);
  if (subject.expiresAt !== undefined) lines.push(`Due: ${subject.expiresAt.toISOString()}`);
  if (status !== undefined) lines.push(`<b>${escapeHtml(status)}</b>`);
  return lines.join("\n");
}

/** The buttons of `pauseId`'s card: Approve and Reject, then each choice on a row of its own. */
export function keyboardOf(pauseId: string, choices: readonly TelegramChoice[]): InlineKeyboard {
  return [
    [
      {
        text: "Approve",
        callback_data: encodeCallback({ action: CallbackAction.Approve, pauseId }),
      },
      { text: "Reject", callback_data: encodeCallback({ action: CallbackAction.Reject, pauseId }) },
    ],
    ...choices.map((choice) => [
      {
        text: choice.label,
        callback_data: encodeCallback({ action: CallbackAction.Choice, pauseId, key: choice.key }),
      },
    ]),
  ];
}
