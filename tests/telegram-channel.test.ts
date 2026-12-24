import { LogLevel, PauseClosedReason } from "@agboss/core";
import { describe, expect, it, vi } from "vitest";
import { parseRef } from "../src/client/bot-methods.js";
import { TelegramChannel } from "../src/channel/telegram-channel.js";
import { TelegramChannelOptions } from "../src/channel/telegram-channel-options.js";
import { TelegramNoticeMemory } from "../src/channel/telegram-notice-memory.js";
import { TelegramLog } from "../src/support/telegram-log.js";
import { decodeCallback } from "../src/codec/callback-data.js";
import { PAUSE_A, PAUSE_B, World } from "./support/world.js";

/** The first card `sent()` posts: the one every PAUSE_A notice names. */
const CARD = "100:101";

const notice = (pauseId: string, deliveryId: string, externalRef = CARD) => ({
  pauseId,
  deliveryId,
  input: { amount: 10 },
  externalRef,
});

/** A notice of a pause `send` returned no ref for: the event has no `externalRef` key at all. */
const noRef = (pauseId: string, deliveryId: string) => ({
  pauseId,
  deliveryId,
  input: { amount: 10 },
});

async function sent(init?: ConstructorParameters<typeof TelegramChannelOptions>[0]) {
  const world = new World();
  const one = world.instance();
  const channel = world.channel(one, init);
  const outcome = await channel.send({ pauseId: PAUSE_A, input: { amount: 10 } });
  const card = parseRef(outcome.externalRef ?? "");
  return { world, one, channel, outcome, messageId: card?.messageId ?? -1 };
}

describe("the card", () => {
  it("is sent to the chat with Approve and Reject buttons whose data names the pause, and its message is the externalRef", async () => {
    const { world, outcome } = await sent();
    const [call] = world.telegram.sent;
    expect(call?.params.chat_id).toBe("100");
    expect(outcome).toMatchObject({ kind: "await-reply", externalRef: "100:101" });
    const rows = (
      call?.params.reply_markup as {
        inline_keyboard: { text: string; callback_data: string }[][];
      }
    ).inline_keyboard;
    expect(rows.flat().map((button) => button.text)).toStrictEqual(["Approve", "Reject"]);
    expect(
      rows.flat().map((button) => decodeCallback(button.callback_data)?.pauseId),
    ).toStrictEqual([PAUSE_A, PAUSE_A]);
  });

  it("goes to the first assignee that is a chat, else the default chat; with neither it fails", async () => {
    const { world, channel } = await sent();
    await channel.send({
      pauseId: PAUSE_B,
      input: {},
      assignees: ["alice@example.com", "@ops_team"],
    });
    expect(world.telegram.sent[1]?.params.chat_id).toBe("@ops_team");
    const bare = world.channel(world.instance(), {});
    await expect(bare.send({ pauseId: PAUSE_B, input: {} })).rejects.toThrow(/no chatId/);
  });

  it("shows the input as escaped text, truncated, and never as markup", async () => {
    const world = new World();
    const channel = world.channel(world.instance());
    await channel.send({
      pauseId: PAUSE_A,
      input: { note: "<b>&</b>", big: "z".repeat(5000) },
      toolCall: { tool: "refund<1>" },
    });
    const text = String(world.telegram.sent[0]?.params.text);
    expect(text).toContain("&lt;b&gt;&amp;&lt;/b&gt;");
    expect(text).toContain("Tool: <code>refund&lt;1&gt;</code>");
    expect(text.length).toBeLessThan(2600);
  });

  it("has a button for each choice it was given, within the 64 bytes", async () => {
    const { world } = await sent({
      chatId: "100",
      choices: [{ key: "hold", label: "Hold", decision: { approved: false } }],
    });
    const rows = (
      world.telegram.sent[0]?.params.reply_markup as {
        inline_keyboard: { callback_data: string }[][];
      }
    ).inline_keyboard;
    expect(rows).toHaveLength(2);
    expect(decodeCallback(rows[1]?.[0]?.callback_data ?? "")).toMatchObject({
      key: "hold",
      pauseId: PAUSE_A,
    });
  });

  it("refuses a bad chat id, a repeated key or a key that does not fit", () => {
    const defaults = new TelegramChannelOptions();
    expect(defaults.choices).toStrictEqual([]);
    expect(defaults.chatId).toBeUndefined();
    for (const bad of ["not a chat", "x123", "123x", "x@ops", "@ops!"])
      expect(() => new TelegramChannelOptions({ chatId: bad })).toThrow(/chatId/);
    expect(() => defaults.chatOf({ assigneeGroups: ["@refund_desk"] })).toThrow(/numeric id/);
    expect(defaults.chatOf({ assigneeGroups: ["12345"] })).toBe("12345");
    expect(defaults.chatOf({ assigneeGroups: ["x123", "123x", "-100"] })).toBe("-100");
    const choice = { key: "a", label: "A", decision: {} };
    expect(() => new TelegramChannelOptions({ choices: [choice, choice] })).toThrow(/choice key/);
    expect(
      () => new TelegramChannelOptions({ choices: [{ ...choice, key: "k".repeat(36) }] }),
    ).toThrow(/choice key/);
  });

  it("keeps missing-input instructions while open and drops them when closed", async () => {
    const world = new World();
    const channel = world.channel(world.instance());
    const input = {
      workflow: "refund-flow",
      node: "pay",
      fields: ["amount"],
      expected: [
        { field: "amount", slot: "pay.amount", dtoName: "Money", description: "d", producers: [] },
      ],
      expectedReply: "a number",
    };
    const outcome = await channel.send({ pauseId: PAUSE_A, input });
    expect(String(world.telegram.sent[0]?.params.text)).toContain("To answer, reply");
    const ref = outcome.externalRef ?? "";
    await channel.onPauseTimeoutChanged({
      pauseId: PAUSE_A,
      deliveryId: "d1",
      input,
      externalRef: ref,
    });
    await channel.onPauseClosed({
      pauseId: PAUSE_A,
      deliveryId: "d2",
      input,
      externalRef: ref,
      reason: PauseClosedReason.Expired,
    });
    const edits = world.telegram.callsOf("editMessageText").map((c) => String(c.params.text));
    expect(edits[0]).toContain("To answer, reply");
    expect(edits[1]).not.toContain("To answer, reply");
  });
});

describe("what the card says as the pause moves on", () => {
  it("a closed card loses its buttons and says how it ended; told twice with one deliveryId, it is edited once", async () => {
    const { world, channel, messageId } = await sent();
    const closed = {
      ...notice(PAUSE_A, "d-1"),
      reason: PauseClosedReason.Answered,
      answer: { approved: true },
      closedAt: new Date(),
    };
    await channel.onPauseClosed(closed);
    await channel.onPauseClosed(closed);
    expect(world.telegram.editsOf(messageId)).toBe(1);
    expect(world.telegram.hasNoButtons(messageId)).toBe(true);
    expect(String(world.telegram.callsOf("editMessageText")[0]?.params.text)).toContain(
      "<b>Approved</b>",
    );
  });

  it.each([
    [PauseClosedReason.Expired, "Expired"],
    [PauseClosedReason.Cancelled, "Cancelled"],
    [PauseClosedReason.Reassigned, "Reassigned"],
    [PauseClosedReason.Withdrawn, "Withdrawn"],
    [PauseClosedReason.TreeEnded, "Closed: the run ended"],
  ])("closed as %s says %s", async (reason, words) => {
    const { world, channel } = await sent();
    await channel.onPauseClosed({ ...notice(PAUSE_A, "d-1"), reason });
    expect(String(world.telegram.callsOf("editMessageText")[0]?.params.text)).toContain(
      `<b>${words}</b>`,
    );
  });

  it("a redelivery to another pod, which remembers nothing, edits the same card by its externalRef and is a success, as Telegram says message is not modified", async () => {
    const { world, one, channel, messageId } = await sent();
    const other = new TelegramChannel(
      one.client,
      new TelegramNoticeMemory(),
      new TelegramChannelOptions({ chatId: "100" }),
    );
    const closed = { reason: PauseClosedReason.Expired };
    await channel.onPauseClosed({ ...notice(PAUSE_A, "d-1"), ...closed });
    await expect(
      other.onPauseClosed({ ...notice(PAUSE_A, "d-1"), ...closed }),
    ).resolves.toBeUndefined();
    expect(world.telegram.callsOf("editMessageText")).toHaveLength(2);
    expect(world.telegram.editsOf(messageId)).toBe(2);
  });

  it("a notice edits the card its externalRef names, whatever pause it says: the chat and message come from the ref alone", async () => {
    const { world, channel } = await sent();
    await channel.send({ pauseId: PAUSE_B, input: {} });
    await channel.onPauseClosed({
      ...notice(PAUSE_A, "d-9", "100:102"),
      reason: PauseClosedReason.Expired,
    });
    const [edit, ...more] = world.telegram.callsOf("editMessageText");
    expect([edit?.params.chat_id, edit?.params.message_id, more]).toStrictEqual(["100", 102, []]);
    expect(world.telegram.editsOf(101)).toBe(0);
  });

  it.each([
    ["no externalRef", undefined, "carries no externalRef"],
    ["an unreadable externalRef", "not-a-ref", "carries an unreadable externalRef"],
    ["an empty externalRef", "", "carries an unreadable externalRef"],
  ])(
    "a notice with %s is a no-op, logged at debug, and never guessed",
    async (_what, ref, words) => {
      const world = new World();
      const one = world.instance();
      const channel = new TelegramChannel(
        one.client,
        new TelegramNoticeMemory(),
        new TelegramChannelOptions({ chatId: "100" }),
        new TelegramLog(one.logger, world.clock),
      );
      await channel.send({ pauseId: PAUSE_A, input: {} });
      await channel.onPauseClosed({
        ...(ref === undefined ? noRef(PAUSE_A, "d-1") : notice(PAUSE_A, "d-1", ref)),
        reason: PauseClosedReason.Expired,
      });
      expect(world.telegram.callsOf("editMessageText")).toHaveLength(0);
      expect(one.logger.entries).toMatchObject([
        { level: LogLevel.Debug, code: "telegram.notice-no-card" },
      ]);
      expect(one.logger.text).toContain(words);
      expect(one.logger.text).not.toContain(PAUSE_A);
    },
  );

  it("a notice with no externalRef is a no-op without a log too", async () => {
    const { world, channel } = await sent();
    await channel.onPauseClosed({
      ...noRef(PAUSE_A, "d-1"),
      reason: PauseClosedReason.Expired,
    });

    expect(world.telegram.callsOf("editMessageText")).toHaveLength(0);
  });

  it("a notice with an unreadable externalRef is a no-op without a log too, and a readable one logs nothing", async () => {
    const world = new World();
    const one = world.instance();
    const options = new TelegramChannelOptions({ chatId: "100" });
    const bare = new TelegramChannel(one.client, new TelegramNoticeMemory(), options);
    const logged = new TelegramChannel(
      one.client,
      new TelegramNoticeMemory(),
      options,
      new TelegramLog(one.logger, world.clock),
    );
    await bare.send({ pauseId: PAUSE_A, input: {} });
    const closed = { reason: PauseClosedReason.Expired };
    await expect(
      bare.onPauseClosed({ ...notice(PAUSE_A, "d-1", "not-a-ref"), ...closed }),
    ).resolves.toBeUndefined();
    expect(world.telegram.callsOf("editMessageText")).toHaveLength(0);
    await logged.onPauseClosed({ ...notice(PAUSE_A, "d-2"), ...closed });
    expect(world.telegram.callsOf("editMessageText")).toHaveLength(1);
    expect(one.logger.entries).toStrictEqual([]);
  });

  it("a new deadline, a reminder and a reassignment on the same channel keep the buttons", async () => {
    const { world, channel, messageId } = await sent();
    await channel.onPauseTimeoutChanged({
      ...notice(PAUSE_A, "d-1"),
      expiresAt: new Date("2026-02-01T00:00:00Z"),
    });
    await channel.onPauseExpiring({
      ...notice(PAUSE_A, "d-2"),
      expiresAt: new Date("2026-02-01T00:00:00Z"),
    });
    await channel.onPauseReassigned({
      ...notice(PAUSE_A, "d-3"),
      previousChannel: "c",
      channel: "c",
    });
    expect(world.telegram.editsOf(messageId)).toBe(3);
    expect(world.telegram.hasNoButtons(messageId)).toBe(false);
  });

  it("a reassignment to another channel, an answer not taken and a failed join take the buttons off", async () => {
    for (const run of [
      (channel: Awaited<ReturnType<typeof sent>>["channel"]) =>
        channel.onPauseReassigned({
          ...notice(PAUSE_A, "d-1"),
          previousChannel: "a",
          channel: "b",
        }),
      (channel: Awaited<ReturnType<typeof sent>>["channel"]) =>
        channel.onPauseAnswerNotTaken(notice(PAUSE_A, "d-1")),
      (channel: Awaited<ReturnType<typeof sent>>["channel"]) =>
        channel.onPauseJoinFailed({ ...notice(PAUSE_A, "d-1"), errorCode: "step.pause-expired" }),
    ]) {
      const { world, channel, messageId } = await sent();
      await run(channel);
      expect(world.telegram.hasNoButtons(messageId)).toBe(true);
    }
  });

  it("send with replaces takes the old card's buttons off, once, and leaves the new card pressable", async () => {
    const { world, channel, messageId } = await sent();
    const outcome = await channel.send({
      pauseId: PAUSE_B,
      input: {},
      replaces: { pauseId: PAUSE_A },
    });
    expect(world.telegram.hasNoButtons(messageId)).toBe(true);
    expect(world.telegram.editsOf(messageId)).toBe(1);
    expect(outcome.externalRef).toBe("100:102");
    expect(world.telegram.hasNoButtons(102)).toBe(false);
  });

  it("send with replaces of an unknown old card, or one Telegram will not edit, still sends the new one", async () => {
    const { world, channel } = await sent();
    world.telegram.failOnce("editMessageReplyMarkup", 400, "Bad Request: message can't be edited");
    await channel.send({ pauseId: PAUSE_B, input: {}, replaces: { pauseId: PAUSE_A } });
    await channel.send({
      pauseId: "cccccccccccccccccccccccccccccccc",
      input: {},
      replaces: { pauseId: "dddddddddddddddddddddddddddddddd" },
    });
    expect(world.telegram.sent).toHaveLength(3);
  });
});

describe("the words of each notice", () => {
  const textOf = (world: World, n = 0): string =>
    String(world.telegram.callsOf("editMessageText")[n]?.params.text);

  it("a deadline that changed, or went", async () => {
    const { world, channel } = await sent();
    await channel.onPauseTimeoutChanged({
      ...notice(PAUSE_A, "d-1"),
      expiresAt: new Date("2026-02-01T00:00:00Z"),
    });
    await channel.onPauseTimeoutChanged(notice(PAUSE_A, "d-2"));
    expect(textOf(world, 0)).toContain("<b>Deadline changed</b>");
    expect(textOf(world, 1)).toContain("<b>No deadline now</b>");
  });

  it("a reminder, a reassignment in place and to another channel, a lost answer, a failed join", async () => {
    const { world, channel } = await sent();
    await channel.onPauseExpiring({
      ...notice(PAUSE_A, "d-1"),
      expiresAt: new Date("2026-02-01T00:00:00Z"),
    });
    await channel.onPauseReassigned({
      ...notice(PAUSE_A, "d-2"),
      previousChannel: "c",
      channel: "c",
    });
    await channel.onPauseReassigned({
      ...notice(PAUSE_A, "d-3"),
      previousChannel: "c",
      channel: "d",
    });
    await channel.onPauseAnswerNotTaken(notice(PAUSE_A, "d-4"));
    await channel.onPauseJoinFailed({ ...notice(PAUSE_A, "d-5"), errorCode: "step.pause-expired" });
    const texts = world.telegram.callsOf("editMessageText").map((call) => String(call.params.text));
    expect(texts.map((text) => text.split("\n").at(-1))).toStrictEqual([
      "<b>Expiring soon</b>",
      "<b>Reassigned</b>",
      "<b>Reassigned to another channel</b>",
      "<b>Answer not applied: the run ended first</b>",
      "<b>Step failed: step.pause-expired</b>",
    ]);
  });

  it("a card whose strip Telegram refuses does not stop the new card", async () => {
    const { world, channel } = await sent();
    world.telegram.failOnce("editMessageReplyMarkup", 400, "can't be edited");
    await expect(
      channel.send({ pauseId: PAUSE_B, input: {}, replaces: { pauseId: PAUSE_A } }),
    ).resolves.toMatchObject({ kind: "await-reply" });
  });
});

describe("what is not Telegram's refusal is not swallowed", () => {
  it("a bug while taking the old card's buttons off fails the send, loudly", async () => {
    const { one, channel } = await sent();
    vi.spyOn(one.client, "call").mockRejectedValueOnce(new Error("a bug"));
    await expect(
      channel.send({ pauseId: PAUSE_B, input: {}, replaces: { pauseId: PAUSE_A } }),
    ).rejects.toThrow("a bug");
  });
});
