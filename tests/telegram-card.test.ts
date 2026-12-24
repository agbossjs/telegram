import { describe, expect, it } from "vitest";
import { clip, clipLines } from "../src/channel/card-text.js";
import { keyboardOf, renderCard, type CardSubject } from "../src/channel/card.js";
import { missingInputOf } from "../src/channel/missing-input.js";
import { CallbackAction, decodeCallback } from "../src/codec/callback-data.js";

const OPEN = { isOpen: true };
const PAUSE = "0123456789abcdef0123456789abcdef";
const field = (name: string, producers: readonly string[] = ["quote"]) => ({
  field: name,
  slot: `pay.${name}`,
  dtoName: "Money",
  description: "value: how much",
  producers,
});
const askOf = (...expected: ReturnType<typeof field>[]) => ({
  workflow: "refund-flow",
  node: "pay",
  fields: expected.map((one) => one.field),
  expected,
  expectedReply: "a plain value: <number>",
});
/** The text as Telegram counts it: its entities parsed. */
const plain = (html: string): string =>
  html
    .replaceAll(/<\/?(?:b|pre|code)>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
const isWhole = (text: string): boolean => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text);
const buttons = (input: unknown, choices = [{ key: "hold", label: "Hold", decision: {} }]) =>
  keyboardOf({ pauseId: PAUSE, input }, choices).map((row) => row.map((one) => one.text));

describe("the ask for a missing input", () => {
  it("has one line per field, what it means first, and says what the core reads as an answer", () => {
    const text = renderCard({ input: askOf(field("amount"), field("currency", [])) }, OPEN);
    expect(text).toBe(
      [
        "<b>Answer needed</b>",
        "<pre>workflow: refund-flow",
        "node: pay",
        "amount: value: how much (Money, slot pay.amount, from quote)",
        "currency: value: how much (Money, slot pay.currency)</pre>",
        "To answer, reply to this message with a plain value: &lt;number&gt;",
      ].join("\n"),
    );
    expect(renderCard({ input: askOf(field("amount", ["quote", "fx"])) }, OPEN)).toContain(
      ", from quote, fx)",
    );
  });

  it("no longer says how to answer once it is closed, and keeps its fields", () => {
    const text = renderCard(
      { input: askOf(field("amount")) },
      { isOpen: false, status: "Answered" },
    );
    expect(text).not.toContain("To answer");
    expect(text).toMatch(/amount: value: how much .*<\/pre>\n<b>Answered<\/b>$/);
  });

  it("offers no Approve / Reject, only the application's own choices", () => {
    expect(buttons(askOf(field("amount")))).toStrictEqual([["Hold"]]);
    expect(buttons(askOf(field("amount")), [])).toStrictEqual([]);
    expect(buttons({ amount: 1 })).toStrictEqual([["Approve", "Reject"], ["Hold"]]);
  });

  it("says how many lines it leaves out, and cuts a long one alone", () => {
    const many = Array.from({ length: 200 }, (_, i) => field(`field_${String(i)}`));
    const text = plain(renderCard({ input: askOf(...many) }, OPEN));
    const [, left] = /… and (\d+) more not shown/.exec(text) ?? [];
    const shown = text.split("\n").filter((one) => /^field_\d+: value: how much \(.*\)$/.test(one));
    expect(shown.length + Number(left)).toBe(200);
    const long = plain(renderCard({ input: askOf(field("a".repeat(5_000)), field("b")) }, OPEN));
    expect(long).toContain("\nb: value: how much (Money, slot pay.b, from quote)");
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["a list", []],
    ["another key", { ...askOf(field("a")), extra: 1 }],
    ["no field expected", askOf()],
    ["a field without its slot", { ...askOf(), expected: [{ ...field("a"), slot: undefined }] }],
    ["a field that is a text", { ...askOf(), expected: ["a"] }],
    ["a field that is null", { ...askOf(), expected: [null] }],
    [
      "a valid field beside an invalid one",
      { ...askOf(), expected: [field("a"), { ...field("b"), slot: undefined }] },
    ],
    ["producers that are no texts", { ...askOf(), expected: [{ ...field("a"), producers: [1] }] }],
    ["a workflow that is no text", { ...askOf(field("a")), workflow: 1 }],
    ["a node that is no text", { ...askOf(field("a")), node: 1 }],
    [
      "a field that says not what it means",
      { ...askOf(), expected: [{ ...field("a"), description: undefined }] },
    ],
    ["no word on the reply", { ...askOf(field("a")), expectedReply: undefined }],
    ["fields that are no texts", { ...askOf(field("a")), fields: [1] }],
    ["fields that are no list", { ...askOf(field("a")), fields: "a" }],
    ["expected that is no list", { ...askOf(), expected: "a" }],
  ])("is known by its exact shape: %s is another ask", (_name, input) => {
    expect(missingInputOf(input)).toBeUndefined();
  });
});

describe("a card always fits a Telegram message", () => {
  const huge = "<&>😀".repeat(3_000);
  it.each<[string, CardSubject]>([
    ["a long tool call", { input: { huge }, toolCall: { tool: huge, summary: huge } }],
    [
      "a long missing input",
      {
        input: askOf(...Array.from({ length: 50 }, (_, i) => field(`${huge}${String(i)}`))),
        toolCall: { tool: huge, summary: huge },
      },
    ],
  ])("%s, with a long status, is at most 4096 characters, none split", (_name, subject) => {
    const expiresAt = new Date("2026-01-05T09:00:00Z");
    const text = plain(renderCard({ ...subject, expiresAt }, { isOpen: true, status: huge }));
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(isWhole(text)).toBe(true);
  });

  it("escapes everything it shows", () => {
    const text = renderCard({ input: "<i>", toolCall: { tool: "<t>", summary: "<s>" } }, OPEN);
    expect(text).toBe(
      '<b>Approval needed</b>\nTool: <code>&lt;t&gt;</code>\n&lt;s&gt;\n<pre>"&lt;i&gt;"</pre>',
    );
  });

  it("shows an input with no JSON text", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(renderCard({ input: loop }, OPEN)).toContain("(the input cannot be shown)");
    expect(renderCard({ input: undefined }, OPEN)).toContain("<pre></pre>");
  });

  it("clip keeps a text that fits, and cuts before a character that does not", () => {
    expect([clip("abc", 3), clip("abcd", 3), clip("a😀bc", 3), clip("😀abcd", 5)]).toStrictEqual([
      "abc",
      "ab…",
      "a…",
      "😀ab…",
    ]);
  });

  it("renders due date and omits choice key on approve/reject buttons", () => {
    const expiresAt = new Date("2026-01-05T09:00:00.000Z");
    expect(renderCard({ input: {}, expiresAt }, OPEN)).toContain("Due: 2026-01-05T09:00:00.000Z");
    const approveButton = keyboardOf({ pauseId: PAUSE, input: {} }, [])[0]?.[0];
    expect(decodeCallback(approveButton?.callback_data ?? "")).toStrictEqual({
      action: CallbackAction.Approve,
      pauseId: PAUSE,
    });
  });

  it("clipLines keeps the lines that fit, up to the limit itself", () => {
    expect(clipLines(["ab", "cd"], 6)).toBe("ab\ncd");
    expect(clipLines(["ab", "cd"], 5)).toBe("ab\n… and 1 more not shown");
  });
});
