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
const CODE = "pre";
/** The marked parts that cite: a quote, and a code block, which is how a copied answer line looks. */
const CITED = new Set<unknown>(["blockquote", "expandable_blockquote", CODE]);
const STRUCK = new Set<unknown>(["strikethrough"]);

/**
 * Why a reply cannot be taken: `more-below`, a quote or a code block stands below its words and may take them back;
 * `only-code`, all there is stands in a code block.
 */
export type UnusableReply = "more-below" | "only-code";

/** What a person typed: words that answer, or why they are no answer. */
export type TypedReply = { readonly text: string } | { readonly unusable: UnusableReply };

/**
 * What the sender typed in a message. A card shows a line that would answer it, so a person who quotes it and asks "why
 * so much?" must not be read as having answered with the quoted line: the block quotes and code blocks above the words
 * and the leading mention of the bot are left out, and struck out words are marked. The quote of a reply is a field of its
 * own (`quote`), which is never read. `undefined`: nothing typed is left, or the message is forwarded.
 */
export function typedReplyOf(message: Message): TypedReply | undefined {
  const text = textOf(message.text);
  if (text === undefined || NOT_TYPED.some((name) => message[name] !== undefined)) return undefined;
  const botName = botNameOf(message);
  const wordsOf = (parts: readonly string[]): string =>
    withoutMention(parts.join("\n").trim(), botName);
  const { above, below, hasCode } = splitCited(text, message.entities);
  const typed = wordsOf([...above, below]);
  if (typed === "") return hasCode ? { unusable: "only-code" } : undefined;
  return wordsOf(above) === "" ? { text: typed } : { unusable: "more-below" };
}

interface Span {
  readonly type: unknown;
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
      return start === undefined || length === undefined
        ? []
        : [{ type: one.type, start, end: start + length }];
    })
    .sort((a, b) => a.start - b.start);
}

/** The text without what is cited: the parts `above` the last thing cited, and what is `below` it. */
interface Split {
  readonly above: readonly string[];
  readonly below: string;
  /** Something stands in a code block. */
  readonly hasCode: boolean;
}

function splitCited(text: string, entities: unknown): Split {
  const struck = partsOf(STRUCK, entities);
  const cited = partsOf(CITED, entities);
  const above: string[] = [];
  let from = 0;
  for (const { start, end } of cited) {
    above.push(marked(text, { start: from, end: start }, struck));
    from = Math.max(from, end);
  }
  return {
    above,
    below: marked(text, { start: from, end: text.length }, struck),
    hasCode: cited.some(
      ({ type, start, end }) => type === CODE && text.slice(start, end).trim() !== "",
    ),
  };
}

/** The part of the text with a `~` around each struck out word: Telegram takes the marks out, and a value struck out is no answer. */
function marked(text: string, part: Pick<Span, "start" | "end">, struck: readonly Span[]): string {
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
  if (mention === undefined) return text;
  // Stryker disable next-line OptionalChaining: /^@(\w+)/ always captures name when mention is defined
  const given = name?.toLowerCase();
  return given === botName?.toLowerCase() ? text.slice(mention.length) : text;
}
