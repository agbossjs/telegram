import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CALLBACK_DATA_LIMIT,
  CallbackAction,
  decodeCallback,
  encodeCallback,
  isChoiceKey,
} from "../src/codec/callback-data.js";

const ID = "0123456789abcdef0123456789abcdef";

describe("callback_data", () => {
  it("is agb:<action>:<22-char id>, 28 bytes", () => {
    const data = encodeCallback({ action: CallbackAction.Approve, pauseId: ID });
    expect(data).toBe("agb:a:ASNFZ4mrze8BI0VniavN7w");
    expect(Buffer.byteLength(data)).toBe(28);
  });

  it("round-trips every action over random 128-bit ids, always within 64 bytes (the longest key included)", () => {
    const longest = "k".repeat(35);
    for (let i = 0; i < 500; i += 1) {
      const pauseId = randomBytes(16).toString("hex");
      for (const data of [
        { action: CallbackAction.Approve, pauseId },
        { action: CallbackAction.Reject, pauseId },
        { action: CallbackAction.Choice, pauseId, key: longest },
        { action: CallbackAction.Choice, pauseId, key: "a" },
      ] as const) {
        const text = encodeCallback(data);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CALLBACK_DATA_LIMIT);
        expect(decodeCallback(text)).toStrictEqual(data);
      }
    }
    expect(
      Buffer.byteLength(
        encodeCallback({ action: CallbackAction.Choice, pauseId: ID, key: longest }),
      ),
    ).toBe(64);
  });

  it("refuses to encode what would not decode", () => {
    expect(() => encodeCallback({ action: CallbackAction.Approve, pauseId: "short" })).toThrow(
      /32 hex/,
    );
    expect(() =>
      encodeCallback({ action: CallbackAction.Approve, pauseId: ID.toUpperCase() }),
    ).toThrow(/32 hex/);
    expect(() => encodeCallback({ action: CallbackAction.Choice, pauseId: ID })).toThrow(/key/);
    expect(() =>
      encodeCallback({ action: CallbackAction.Choice, pauseId: ID, key: "k".repeat(36) }),
    ).toThrow(/key/);
    expect(() =>
      encodeCallback({ action: CallbackAction.Choice, pauseId: ID, key: "a:b" }),
    ).toThrow(/key/);
  });

  it("reads only the exact texts it writes (fail closed)", () => {
    const good = encodeCallback({ action: CallbackAction.Reject, pauseId: ID });
    expect(decodeCallback(good)).toStrictEqual({ action: CallbackAction.Reject, pauseId: ID });
    for (const bad of [
      `${good}:`,
      `${good}:x`,
      `x${good}`,
      good.replace("agb", "AGB"),
      good.slice(0, -1),
      `${good}A`,
      "agb:a",
      "agb::",
      "",
    ])
      expect(decodeCallback(bad), bad).toBeUndefined();
    const choice = encodeCallback({ action: CallbackAction.Choice, pauseId: ID, key: "hold" });
    expect(decodeCallback(`${choice}:more`)).toBeUndefined();
    expect(decodeCallback(choice.replace("hold", "ho ld"))).toBeUndefined();
    expect(decodeCallback(`${choice}${"x".repeat(40)}`)).toBeUndefined();
  });

  it("refuses an id that is not exactly 32 hex, on either side", () => {
    for (const bad of [`x${ID}`, `${ID}0`, ID.slice(1)])
      expect(() => encodeCallback({ action: CallbackAction.Approve, pauseId: bad })).toThrow(
        /32 hex/,
      );
  });

  it("names each way a text is not ours, with a real id", () => {
    const packed = "ASNFZ4mrze8BI0VniavN7w";
    const want = { action: CallbackAction.Approve, pauseId: ID };
    expect(decodeCallback(`agb:a:${packed}`)).toStrictEqual(want);
    for (const bad of [
      `xyz:a:${packed}`,
      `agb:z:${packed}`,
      `agb:a:${packed}:k`,
      `agb:c:${packed}`,
      `agb:c:${packed}:`,
      `agb:c:${packed}:a b`,
      `agb:c:${packed}:k:more`,
      `agb:r:${packed}:a:b`,
      "agb",
      "agb:a",
    ])
      expect(decodeCallback(bad), bad).toBeUndefined();
    expect(decodeCallback(`agb:c:${packed}:k`)).toStrictEqual({
      action: "c",
      pauseId: ID,
      key: "k",
    });
  });

  it("knows which keys a choice may have", () => {
    expect([
      isChoiceKey("hold-1_x"),
      isChoiceKey(""),
      isChoiceKey("a b"),
      isChoiceKey("k".repeat(35)),
      isChoiceKey("k".repeat(36)),
    ]).toStrictEqual([true, false, false, true, false]);
  });
});
