import { PauseError, PauseStatus } from "@agboss/core";
import { describe, expect, it } from "vitest";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { CHANNEL, PAUSE_A, PAUSE_B, SECRET, SECRET_HEADER, World } from "./support/world.js";
import { reply } from "./support/updates.js";

function setup() {
  const world = new World();
  world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
  const one = world.instance();
  const listener = telegramWebhookListener(one.app, { secretToken: SECRET, channel: CHANNEL });
  const send = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return { world, one, send, listener };
}

describe("a threaded reply answers the pause whose card it replies to", () => {
  it("resumes with the reply text, as the writer, in the pause's tenant", async () => {
    const { world, send } = setup();
    expect(
      await send(reply({ updateId: 1, fromId: 1001, text: "ok, but only half", replyTo: 101 })),
    ).toBe(200);
    expect(world.board.seen).toStrictEqual([
      {
        request: { pauseId: PAUSE_A, reply: "ok, but only half" },
        options: { tenantId: "tenant-1", actor: { id: "1001" } },
      },
    ]);
    expect(world.board.listings[0]).toStrictEqual({
      externalRef: "100:101",
      channel: CHANNEL,
    });
  });

  it("answers the open pause of a card with more closed ones than a page holds", async () => {
    const world = new World();
    world.board.pageSize = 1;
    const card = { tenantId: "tenant-1", externalRef: "100:101" };
    world.board.open({ ...card, pauseId: PAUSE_B, status: PauseStatus.Resolved });
    world.board.open({ ...card, pauseId: PAUSE_A });
    const { app } = world.instance();
    const listener = telegramWebhookListener(app, { secretToken: SECRET, channel: CHANNEL });
    const body = JSON.stringify(reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 101 }));
    expect(await listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body })).toBe(200);
    expect(world.board.answered.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A]);
  });

  it("a message that replies to nothing, or to no card of ours, is ignored", async () => {
    const { world, send } = setup();
    await send({
      update_id: 1,
      message: { message_id: 5, from: { id: 1 }, chat: { id: 100 }, text: "hello" },
    });
    await send(reply({ updateId: 2, fromId: 1001, text: "yes", replyTo: 999 }));
    await send(reply({ updateId: 3, fromId: 1001, text: "yes", replyTo: 101, chatId: 777 }));
    expect(world.board.seen).toStrictEqual([]);
  });

  it("a person the target refuses is acknowledged and nothing is recorded", async () => {
    const { world, send } = setup();
    world.board.refuse("2002");
    expect(await send(reply({ updateId: 1, fromId: 2002, text: "yes", replyTo: 101 }))).toBe(200);
    expect(world.board.answered).toStrictEqual([]);
  });

  it("a reply the interpreter cannot read is told so, in the thread, and the pause stays pending", async () => {
    const { world, one, send } = setup();
    world.board.fail(new PauseError.UninterpretableReply({ message: "unreadable" }));
    expect(await send(reply({ updateId: 1, fromId: 1001, text: "maybe?", replyTo: 101 }))).toBe(
      200,
    );
    const [told] = world.telegram.callsOf("sendMessage");
    expect(told?.params).toMatchObject({ chat_id: "100", reply_parameters: { message_id: 501 } });
    expect(String(told?.params.text)).not.toContain("maybe?");
    expect(one.logger.text).not.toContain("maybe?");
  });

  it.each([
    ["with a code block below it", "amount: 5000\nwrong, 50", "wrong, 50", "send the answer alone"],
    ["in a code block", "amount: 5", "amount: 5", "as plain text, in the form the card shows"],
  ])("a value %s is not recorded, and the person is told how to write it", async (...row) => {
    const [, text, code, how] = row;
    const { world, send } = setup();
    const update = reply({ updateId: 1, fromId: 1001, text, replyTo: 101 });
    const entities = [{ type: "pre", offset: text.indexOf(code), length: code.length }];
    Object.assign(update.message, { entities });
    expect(await send(update)).toBe(200);
    expect(await send(update)).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    const [told, ...more] = world.telegram.callsOf("sendMessage");
    expect(told?.params).toMatchObject({ chat_id: "100", reply_parameters: { message_id: 501 } });
    expect(told?.params.text).toContain("Nothing was recorded, because");
    expect(told?.params.text).toContain(how);
    expect(more).toStrictEqual([]);
  });

  it("a reply to a card whose pause closed meanwhile is no answer", async () => {
    const { world, send } = setup();
    await send(reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 101 }));
    await send(reply({ updateId: 2, fromId: 1001, text: "yes again", replyTo: 101 }));
    expect(world.board.seen).toHaveLength(1);
  });

  it("a late reply to the card itself is told that the request is closed, once for a person and a request", async () => {
    const { world, send, listener } = setup();
    const status = PauseStatus.Taken;
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101", status });
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:102", status });
    const late = (updateId: number, fromId: number, replyTo: number) =>
      send(reply({ updateId, fromId, text: "yes", replyTo }));
    const told = async () => {
      await listener.settled();
      return world.telegram.sent.map((call) => [call.params.text, call.params.reply_parameters]);
    };
    const closed = (updateId: number) => [
      "This request is closed.",
      { message_id: 500 + updateId },
    ];
    expect(await late(1, 1001, 101)).toBe(200);
    expect(await told()).toStrictEqual([closed(1)]);
    // the same person goes on: only talk; another person, and another request, are told once each
    for (const [updateId, fromId, replyTo] of [
      [2, 1001, 101],
      [3, 1002, 101],
      [4, 1001, 102],
      [5, 1002, 101],
    ] as const)
      expect(await late(updateId, fromId, replyTo)).toBe(200);
    expect(await told()).toStrictEqual([closed(1), closed(3), closed(4)]);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("talk that replies to no card, or to a person below a closed one, gets no word", async () => {
    const { world, send, listener } = setup();
    const status = PauseStatus.Taken;
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101", status });
    const said = { message_id: 7, from: { id: 1001 }, chat: { id: 100 }, text: "thanks!" };
    const person = { message_id: 101, from: { id: 1002, is_bot: false } };
    await send({ update_id: 1, message: said });
    await send({ update_id: 2, message: { ...said, reply_to_message: person } });
    await send(reply({ updateId: 3, fromId: 1001, text: "thanks!", replyTo: 555 }));
    await listener.settled();
    expect(world.telegram.sent).toStrictEqual([]);
  });

  it("an open request of the same card is answered, whatever closed ones it has", async () => {
    const { world, send } = setup();
    const status = PauseStatus.Cancelled;
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:101", status });
    await send(reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 101 }));
    expect(world.board.answered.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A]);
  });

  it("only the card replied to chooses the pause: an older open one is never answered instead, on any instance", async () => {
    const { world, send } = setup();
    world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-1", externalRef: "100:90" });
    const update = reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 101 });
    expect(await send(update)).toBe(200);
    const another = telegramWebhookListener(world.instance("pod-b").app, {
      secretToken: SECRET,
      channel: CHANNEL,
    });
    const request = { headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) };
    expect(await another.statusOf(request)).toBe(200);
    // what the person writes, and what the message replied to says, name no pause
    const text = `yes ${PAUSE_B}\nRequest id: ${PAUSE_B}`;
    const quoting = reply({ updateId: 2, fromId: 1001, text, replyTo: 101 });
    const message = { ...quoting.message, reply_to_message: { message_id: 101, text: PAUSE_B } };
    await send({ ...quoting, message });
    expect(world.board.answered.map((one) => one.request.pauseId)).toStrictEqual([PAUSE_A]);
    expect(world.board.seen).toHaveLength(1);
  });
});
