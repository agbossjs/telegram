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
const answerOf = (raw: object) => parseUpdate({ update_id: 1, message: raw })?.message?.text;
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
    expect(answerOf(marked("why?\namount: 12", [type, "amount: 12"]))).toBe("why?");
    expect(answerOf(marked("amount: 12", [type, "amount: 12"]))).toBeUndefined();
  });

  it("several, and one inside another, after an emoji (Telegram counts in UTF-16)", () => {
    const text = "\u{1F600} a\nquote code more\nb\nlast";
    const cited = marked(
      text,
      ["blockquote", "last"],
      ["blockquote", "quote code more"],
      ["pre", "code"],
    );
    expect(answerOf(cited)?.split(/\s+/u)).toStrictEqual(["\u{1F600}", "a", "b"]);
  });

  it("any other mark-up stays, and a malformed entity cuts nothing", () => {
    expect(answerOf(marked("ten", ["bold", "ten"]))).toBe("ten");
    expect(answerOf(marked("ten", ["code", "ten"]))).toBe("ten");
    for (const entities of ["x", [5], [{ type: "pre", offset: 0 }], [{ type: "pre", length: 3 }]])
      expect(answerOf(message("ten", { entities }))).toBe("ten");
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
  });
});
