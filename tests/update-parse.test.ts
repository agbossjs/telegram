import { describe, expect, it } from "vitest";
import { parseUpdate } from "../src/update/telegram-update.js";

const callback = {
  id: "c1",
  from: { id: 7 },
  data: "d",
  message: { message_id: 3, chat: { id: 9 } },
};
const message = {
  message_id: 4,
  from: { id: 7 },
  chat: { id: 9 },
  text: "hi",
  reply_to_message: { message_id: 3 },
};

describe("parseUpdate reads only what is there", () => {
  it("reads a click and a threaded reply in full", () => {
    expect(parseUpdate({ update_id: 1, callback_query: callback })).toStrictEqual({
      updateId: 1,
      callback: { id: "c1", fromId: 7, data: "d", chatId: 9, messageId: 3 },
    });
    expect(parseUpdate({ update_id: 2, message })).toStrictEqual({
      updateId: 2,
      message: {
        fromId: 7,
        chatId: 9,
        messageId: 4,
        said: { text: "hi" },
        isOnBehalfOfChat: false,
        replyToMessageId: 3,
      },
    });
  });

  it("a click without its message keeps no chat or message; a message that replies to none has none", () => {
    expect(
      parseUpdate({ update_id: 1, callback_query: { ...callback, message: undefined } }),
    ).toStrictEqual({
      updateId: 1,
      callback: { id: "c1", fromId: 7, data: "d" },
    });
    expect(
      parseUpdate({ update_id: 1, callback_query: { ...callback, message: { message_id: 3 } } }),
    ).toStrictEqual({
      updateId: 1,
      callback: { id: "c1", fromId: 7, data: "d", messageId: 3 },
    });
    expect(
      parseUpdate({ update_id: 1, callback_query: { ...callback, message: { chat: { id: 9 } } } }),
    ).toStrictEqual({
      updateId: 1,
      callback: { id: "c1", fromId: 7, data: "d", chatId: 9 },
    });
    expect(
      parseUpdate({ update_id: 2, message: { ...message, reply_to_message: undefined } }),
    ).toStrictEqual({
      updateId: 2,
      message: {
        fromId: 7,
        chatId: 9,
        messageId: 4,
        said: { text: "hi" },
        isOnBehalfOfChat: false,
      },
    });
    expect(
      parseUpdate({
        update_id: 2,
        message: {
          ...message,
          reply_to_message: { message_id: 3, from: { id: 5, is_bot: false } },
        },
      }),
    ).toStrictEqual({
      updateId: 2,
      message: {
        fromId: 7,
        chatId: 9,
        messageId: 4,
        said: { text: "hi" },
        isOnBehalfOfChat: false,
      },
    });
    expect(
      parseUpdate({
        update_id: 2,
        message: {
          ...message,
          reply_to_message: { message_id: 3, from: { id: 777, is_bot: true } },
        },
      }),
    ).toStrictEqual({
      updateId: 2,
      message: {
        fromId: 7,
        chatId: 9,
        messageId: 4,
        said: { text: "hi" },
        isOnBehalfOfChat: false,
        replyToMessageId: 3,
      },
    });
  });

  it.each([
    ["a click without id", { ...callback, id: undefined }],
    ["a click without data", { ...callback, data: undefined }],
    ["a click without from", { ...callback, from: undefined }],
    ["a click with a non-integer from", { ...callback, from: { id: "7" } }],
    ["a click with a non-text id", { ...callback, id: 5 }],
    ["a non-object click", "x"],
    ["an array click", []],
  ])("%s is no click", (_name, bad) => {
    expect(parseUpdate({ update_id: 1, callback_query: bad })).toStrictEqual({ updateId: 1 });
  });

  it.each([
    ["no from", { ...message, from: undefined }],
    ["no chat", { ...message, chat: undefined }],
    ["no from id", { ...message, from: {} }],
    ["no chat id", { ...message, chat: {} }],
    ["no message id", { ...message, message_id: undefined }],
    ["no text", { ...message, text: undefined }],
    ["a non-object", 5],
  ])("a message with %s is no message", (_name, bad) => {
    expect(parseUpdate({ update_id: 1, message: bad })).toStrictEqual({ updateId: 1 });
  });

  it.each([
    [undefined],
    [null],
    ["x"],
    [[]],
    [{}],
    [{ update_id: "1" }],
    [{ update_id: 1.5 }],
    [{ update_id: NaN }],
  ])("%j is no update", (bad) => {
    expect(parseUpdate(bad)).toBeUndefined();
  });
});
