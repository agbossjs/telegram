import { describe, expect, it } from "vitest";
import { parseUpdate } from "../src/update/telegram-update.js";

/** The card as Telegram repeats it in a reply to it. */
const card = {
  message_id: 101,
  from: { id: 777, is_bot: true, first_name: "AGBoss", username: "AgbossBot" },
  chat: { id: 100, type: "private" },
  date: 1,
  text: "AGBoss needs an answer\namount: 12",
};
const message = (text: string, extra: object = {}) => ({
  message_id: 501,
  from: { id: 1001, is_bot: false, first_name: "Ann" },
  chat: { id: 100, type: "private" },
  date: 2,
  text,
  reply_to_message: card,
  ...extra,
});
/** The answer the message carries; `undefined`: it is none. */
const answerOf = (raw: object) => {
  const said = parseUpdate({ update_id: 1, message: raw })?.message?.said;
  return said !== undefined && "text" in said ? said.text : undefined;
};
/** Why the message's words are no answer. */
const unusable = (raw: object) => {
  const said = parseUpdate({ update_id: 1, message: raw })?.message?.said;
  return said !== undefined && "unusable" in said ? said.unusable : undefined;
};
/** `text` with an entity of `type` over each of `parts`. */
const marked = (text: string, ...parts: [type: string, part: string][]) =>
  message(text, {
    entities: parts.map(([type, part]) => ({
      type,
      offset: text.indexOf(part),
      length: part.length,
    })),
  });

describe("only what the person typed is an answer", () => {
  it("a reply quote is a field of its own and is never read", () => {
    const quote = { text: "amount: 12", position: 23, is_manual: true };
    expect(answerOf(message("why so much?", { quote }))).toBe("why so much?");
  });

  it.each(["blockquote", "expandable_blockquote", "pre"])("a %s is left out", (type) => {
    const cited = marked("amount: 12\nwhy so much?", [type, "amount: 12"]);
    expect(answerOf(cited)).toBe("why so much?");
    expect(answerOf(marked("amount: 12", [type, "amount: 12"]))).toBeUndefined();
  });

  it("several, and one inside another, after an emoji (Telegram counts in UTF-16)", () => {
    const text = "\u{1F600} quote code more\nlast\nten";
    const cited = marked(
      text,
      ["blockquote", "last"],
      ["blockquote", "\u{1F600} quote code more"],
      ["pre", "code"],
    );
    expect(answerOf(cited)).toBe("ten");
  });

  it("keeps a newline between non-cited parts and ignores leading/nested cited or empty pre blocks", () => {
    expect(answerOf(marked("@AgbossBotq5", ["blockquote", "q"]))).toBe("5");
    expect(answerOf(marked("qhi", ["blockquote", "q"]))).toBe("hi");
    expect(
      parseUpdate({ update_id: 1, message: marked("q   ", ["blockquote", "q"], ["pre", "   "]) })
        ?.message,
    ).toBeUndefined();
    expect(answerOf(marked("q ok", ["blockquote", "q"], ["strikethrough", "q"]))).toBe("ok");
    expect(answerOf(marked("ok", ["blockquote", ""], ["strikethrough", "ok"]))).toBe("~ok~");
    expect(answerOf(marked("a\n \n5", ["blockquote", "a"], ["blockquote", " "]))).toBe("5");
  });

  it.each([
    ["a quote", marked("5000\nor 50?", ["blockquote", "or 50?"])],
    ["a folded quote", marked("5000\nor 50?", ["expandable_blockquote", "or 50?"])],
    ["a code block", marked("amount: 5000\nwrong, 50", ["pre", "wrong, 50"])],
    [
      "a quote between two answers",
      marked("a?\n5\nb?\n6", ["blockquote", "a?"], ["blockquote", "b?"]),
    ],
    ["a quote after the mention", marked("@AgbossBot 5\nor 6?", ["blockquote", "or 6?"])],
  ])("with %s below an answer there is none", (_name, raw) => {
    expect(unusable(raw)).toBe("more-below");
  });

  it("a value in a code block is known for one; a quote or an empty block is nothing", () => {
    expect(unusable(marked("amount: 5", ["pre", "amount: 5"]))).toBe("only-code");
    expect(unusable(marked("@AgbossBot\n5", ["pre", "5"]))).toBe("only-code");
    expect(unusable(marked("a?\n5", ["blockquote", "a?"], ["pre", "5"]))).toBe("only-code");
    for (const raw of [marked("a?", ["blockquote", "a?"]), marked(" \n", ["pre", " "])])
      expect(parseUpdate({ update_id: 1, message: raw })?.message).toBeUndefined();
    expect(answerOf(marked("a?\n@AgbossBot\n5", ["blockquote", "a?"]))).toBe("5");
  });

  it("any other mark-up stays, and a malformed entity cuts nothing", () => {
    expect(answerOf(marked("ten", ["bold", "ten"]))).toBe("ten");
    expect(answerOf(marked("ten", ["code", "ten"]))).toBe("ten");
    for (const entities of ["x", [5], [{ type: "pre", offset: 0 }], [{ type: "pre", length: 3 }]])
      expect(answerOf(message("ten", { entities }))).toBe("ten");
    for (const entities of [
      [
        { type: "blockquote", offset: 0, length: 1 },
        { type: "blockquote", offset: 2 },
      ],
      [
        { type: "blockquote", offset: 0, length: 1 },
        { type: "blockquote", length: 1 },
      ],
    ])
      expect(answerOf(message("a b", { entities }))).toBe("b");
  });

  it("struck out words are marked, so that a value nobody means is not the answer", () => {
    expect(answerOf(marked("ORD-17", ["strikethrough", "ORD-17"]))).toBe("~ORD-17~");
    expect(answerOf(marked("pay ORD-16 ORD-17", ["strikethrough", "ORD-16"]))).toBe(
      "pay ~ORD-16~ ORD-17",
    );
    expect(
      answerOf(
        marked(
          "quote no, yes",
          ["strikethrough", "yes"],
          ["blockquote", "quote "],
          ["strikethrough", "quote no"],
        ),
      ),
    ).toBe("~no~, ~yes~");
  });

  it("blank text is no answer", () => {
    expect(answerOf(message(" \n "))).toBeUndefined();
  });
});

describe("a forwarded message is never an answer", () => {
  const sender = { id: 5, is_bot: false, first_name: "Bob" };
  it.each([
    ["of a person", { forward_origin: { type: "user", sender_user: sender, date: 1 } }],
    [
      "of a person who hides their account",
      { forward_origin: { type: "hidden_user", sender_user_name: "Bob", date: 1 } },
    ],
    ["of an older Bot API server", { forward_from: sender, forward_date: 1 }],
    ["with forward_date alone", { forward_date: 1 }],
    ["with forward_from alone", { forward_from: sender }],
    ["with forward_from_chat alone", { forward_from_chat: { id: -100, type: "channel" } }],
    ["posted by itself from a linked channel", { is_automatic_forward: true }],
    ["made by an inline bot", { via_bot: { id: 9, is_bot: true, first_name: "Gif" } }],
  ])("one %s, though it replies to the card", (_name, extra) => {
    expect(answerOf(message("amount: 12", extra))).toBeUndefined();
  });
});

describe("the leading mention of the bot", () => {
  it.each(["@AgbossBot ten", "@agbossbot: ten", "  @AgbossBot\nten"])(
    "is left out of %j",
    (text) => {
      expect(answerOf(message(text))).toBe("ten");
    },
  );

  it("is left out below a quote too, and alone is no answer", () => {
    expect(answerOf(marked("amount: 12\n@AgbossBot ten", ["blockquote", "amount: 12"]))).toBe(
      "ten",
    );
    expect(answerOf(message("@AgbossBot"))).toBeUndefined();
  });

  it("another's, a longer name, or one inside the text stays", () => {
    for (const text of ["@Ann ten", "@AgbossBot2 ten", "ask @AgbossBot ten"])
      expect(answerOf(message(text))).toBe(text);
    const person = { ...card, from: { id: 5, is_bot: false, username: "Ann" } };
    expect(answerOf(message("@Ann ten", { reply_to_message: person }))).toBe("@Ann ten");
    expect(answerOf(message("ten", { reply_to_message: person }))).toBe("ten");
  });
});
