import { integerOf, isRecord, textOf } from "./records.js";

type Message = Readonly<Record<string, unknown>>;

/** What marks a message whose text its sender did not type: forwarded (the older names too), or made by an inline bot. */
const NOT_TYPED = [
  "forward_origin",
  "forward_date",
  "forward_from",
  "forward_from_chat",
  "is_automatic_forward",
  "via_bot",
];
/** The marked parts that cite: a quote, and a code block, which is how a copied answer line looks. */
const CITED = new Set<unknown>(["blockquote", "expandable_blockquote", "pre"]);
const STRUCK = new Set<unknown>(["strikethrough"]);

/**
 * What the sender typed in a message. A card shows a line that would answer it, so a person who quotes it and asks "why
 * so much?" must not be read as having answered with the quoted line: block quotes, code blocks and the leading mention
 * of the bot are left out, and struck out words are marked. The quote of a reply is a field of its own (`quote`), which is never read. `undefined`:
 * nothing typed is left, or the message is forwarded.
 */
export function typedTextOf(message: Message): string | undefined {
  const text = textOf(message.text);
  if (text === undefined || NOT_TYPED.some((name) => message[name] !== undefined)) return undefined;
  const typed = withoutMention(withoutCited(text, message.entities).trim(), botNameOf(message));
  return typed === "" ? undefined : typed;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/** The parts of these types, by their start. Telegram counts in UTF-16 units, as a JavaScript string does. */
function partsOf(types: ReadonlySet<unknown>, entities: unknown): readonly Span[] {
  if (!Array.isArray(entities)) return [];
  return entities
    .flatMap((one: unknown) => {
      if (!isRecord(one) || !types.has(one.type)) return [];
      const start = integerOf(one.offset);
      const length = integerOf(one.length);
      return start === undefined || length === undefined ? [] : [{ start, end: start + length }];
    })
    .sort((a, b) => a.start - b.start);
}

function withoutCited(text: string, entities: unknown): string {
  const struck = partsOf(STRUCK, entities);
  const kept: string[] = [];
  let from = 0;
  for (const { start, end } of partsOf(CITED, entities)) {
    if (start > from) kept.push(marked(text, { start: from, end: start }, struck));
    from = Math.max(from, end);
  }
  return [...kept, marked(text, { start: from, end: text.length }, struck)].join("\n");
}

/** The part of the text with a `~` around each struck out word: Telegram takes the marks out, and a value struck out is no answer. */
function marked(text: string, part: Span, struck: readonly Span[]): string {
  let out = "";
  let from = part.start;
  for (const one of struck) {
    const start = Math.max(one.start, from);
    const end = Math.min(one.end, part.end);
    if (start >= end) continue;
    out += `${text.slice(from, start)}~${text.slice(start, end)}~`;
    from = end;
  }
  return out + text.slice(from, part.end);
}

/** The bot's own name: the message replies to its card. */
function botNameOf({ reply_to_message: card }: Message): string | undefined {
  const author = isRecord(card) ? card.from : undefined;
  return isRecord(author) && author.is_bot === true ? textOf(author.username) : undefined;
}

function withoutMention(text: string, botName: string | undefined): string {
  const [mention, name] = /^@(\w+)[,:]?\s*/u.exec(text) ?? [];
  if (mention === undefined || name?.toLowerCase() !== botName?.toLowerCase()) return text;
  return text.slice(mention.length);
}
