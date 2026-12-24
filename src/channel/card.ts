import { CallbackAction, encodeCallback } from "../codec/callback-data.js";
import type { InlineKeyboard } from "../client/bot-methods.js";
import { clip, clipLines, escapeHtml } from "./card-text.js";
import { howToAnswer, missingInputLines, missingInputOf } from "./missing-input.js";
import type { TelegramChoice } from "./telegram-channel-options.js";

/** What a card shows of a pause: the question and, for an approval, the tool call. */
export interface CardSubject {
  readonly input: unknown;
  readonly toolCall?: { readonly tool: string; readonly summary?: string };
  readonly expiresAt?: Date;
}

/**
 * The parts of a card, in characters before escaping, as Telegram counts them. Together with the fixed words they stay
 * under the 4096 Telegram takes, so no input can make a send or an edit fail.
 */
const LIMIT = { tool: 200, summary: 800, input: 2_000, line: 300, hint: 600, status: 300 } as const;

const shown = (text: string, limit: number): string => escapeHtml(clip(text, limit));

function inputText(input: unknown): string {
  const missing = missingInputOf(input);
  if (missing !== undefined)
    return clipLines(
      missingInputLines(missing).map((line) => clip(line, LIMIT.line)),
      LIMIT.input,
    );
  try {
    // undefined is the value with no JSON text
    return input === undefined ? "" : clip(JSON.stringify(input, null, 2), LIMIT.input);
  } catch {
    return "(the input cannot be shown)";
  }
}

/** Whether the card says how to answer: while it is open. */
export interface CardState {
  readonly status?: string;
  readonly isOpen: boolean;
}

/** The card's text (Telegram HTML): what is asked, how to answer a missing input while open, and `status` once the pause has moved on. */
export function renderCard(subject: CardSubject, { status, isOpen }: CardState): string {
  const { toolCall, expiresAt } = subject;
  const missing = isOpen ? missingInputOf(subject.input) : undefined;
  const lines = [toolCall === undefined ? "<b>Answer needed</b>" : "<b>Approval needed</b>"];
  if (toolCall !== undefined) {
    lines.push(`Tool: <code>${shown(toolCall.tool, LIMIT.tool)}</code>`);
    if (toolCall.summary !== undefined) lines.push(shown(toolCall.summary, LIMIT.summary));
  }
  lines.push(`<pre>${escapeHtml(inputText(subject.input))}</pre>`);
  if (missing !== undefined) lines.push(shown(howToAnswer(missing), LIMIT.hint));
  if (expiresAt !== undefined) lines.push(`Due: ${expiresAt.toISOString()}`);
  if (status !== undefined) lines.push(`<b>${shown(status, LIMIT.status)}</b>`);
  return lines.join("\n");
}

const buttonOf = (pauseId: string, text: string, action: CallbackAction, key?: string) => ({
  text,
  callback_data: encodeCallback({ action, pauseId, ...(key === undefined ? {} : { key }) }),
});

/** The buttons of `pauseId`'s card: Approve and Reject, but not for a missing input, which needs a value; then each choice on a row of its own. */
export function keyboardOf(
  { pauseId, input }: CardSubject & { readonly pauseId: string },
  choices: readonly TelegramChoice[],
): InlineKeyboard {
  const approval = [
    buttonOf(pauseId, "Approve", CallbackAction.Approve),
    buttonOf(pauseId, "Reject", CallbackAction.Reject),
  ];
  return [
    ...(missingInputOf(input) === undefined ? [approval] : []),
    ...choices.map(({ label, key }) => [buttonOf(pauseId, label, CallbackAction.Choice, key)]),
  ];
}
