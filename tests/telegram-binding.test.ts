import { createServer } from "node:http";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { PauseError } from "@agboss/core";
import type { ChannelPauseQuery } from "@agboss/core/channel-transport";
import { describe, expect, it } from "vitest";
import { codeOf } from "../src/support/error-code.js";
import { SecretToken } from "../src/webhook/secret-token.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { CHANNEL, PAUSE_A, SECRET, SECRET_HEADER, World } from "./support/world.js";
import { approve, click } from "./support/updates.js";
import { CallbackAction, encodeCallback } from "../src/codec/callback-data.js";

function setup(tenantId?: string) {
  const world = new World();
  const one = world.instance();
  world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
  const listener = telegramWebhookListener(one.app, {
    secretToken: SECRET,
    channel: CHANNEL,
    ...(tenantId === undefined ? {} : { tenantId }),
  });
  const send = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return { world, one, listener, send };
}

const toasts = (world: World) =>
  world.telegram.callsOf("answerCallbackQuery").map((call) => call.params.text);

describe("a click is bound to the card its pause was posted as", () => {
  it("the matching chat and message answer the pause", async () => {
    const { world, send } = setup();
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    expect(world.board.seen).toHaveLength(1);
    expect(toasts(world)).toStrictEqual(["Recorded."]);
  });

  it("a pause id used from another chat (the bot forwarded or added elsewhere) answers nothing", async () => {
    const { world, send } = setup();
    const data = encodeCallback({ action: CallbackAction.Approve, pauseId: PAUSE_A });
    await send(click({ updateId: 1, fromId: 1001, data, chatId: 555 }));
    expect(world.board.seen).toStrictEqual([]);
    expect(toasts(world)).toStrictEqual(["This button is not valid."]);
  });

  it("a pause id used from another message of the same chat answers nothing", async () => {
    const { world, send } = setup();
    const data = encodeCallback({ action: CallbackAction.Approve, pauseId: PAUSE_A });
    await send(click({ updateId: 1, fromId: 1001, data, messageId: 999 }));
    expect(world.board.seen).toStrictEqual([]);
  });

  it("a click with no message (an inline-mode or stale query) answers nothing", async () => {
    const { world, send } = setup();
    const data = encodeCallback({ action: CallbackAction.Approve, pauseId: PAUSE_A });
    const bare = { update_id: 1, callback_query: { id: "c", from: { id: 1001 }, data } };
    expect(await send(bare)).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(toasts(world)).toStrictEqual(["This button is not valid."]);
  });

  it("a pause that recorded no card (no externalRef) cannot be answered by a button", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1" });
    const listener = telegramWebhookListener(world.instance().app, {
      secretToken: SECRET,
      channel: CHANNEL,
    });
    await listener.statusOf({
      headers: { [SECRET_HEADER]: SECRET },
      body: JSON.stringify(approve(1, PAUSE_A)),
    });
    expect(world.board.seen).toStrictEqual([]);
  });

  it("only the tenant the listener serves is answered", async () => {
    const other = setup("tenant-2");
    await other.send(approve(1, PAUSE_A));
    expect(other.world.board.seen).toStrictEqual([]);
    const own = setup("tenant-1");
    await own.send(approve(1, PAUSE_A));
    expect(own.world.board.seen).toHaveLength(1);
  });

  it("a lookup that answers another pause than the button names is not trusted", async () => {
    const { world, one } = setup();
    const lying = {
      ...one.app,
      findPauses: async (query: ChannelPauseQuery) => {
        const page = await world.board.findPauses(query);
        return {
          items: page.items.map((item) => ({
            ...item,
            pauseId: "dddddddddddddddddddddddddddddddd",
          })),
        };
      },
    };
    const listener = telegramWebhookListener(lying, { secretToken: SECRET, channel: CHANNEL });
    await listener.statusOf({
      headers: { [SECRET_HEADER]: SECRET },
      body: JSON.stringify(approve(1, PAUSE_A)),
    });
    expect(world.board.seen).toStrictEqual([]);
  });
});

describe("the listener survives a broken request", () => {
  it("a client that aborts mid-body resumes nothing and crashes nothing", async () => {
    const { world, listener } = setup();
    const unhandled: unknown[] = [];
    const watch = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", watch);
    const server = createServer(listener.handle);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => {
      const req = request({
        host: "127.0.0.1",
        port,
        method: "POST",
        headers: { [SECRET_HEADER]: SECRET, "content-length": "5000" },
      });
      req.on("error", () => {
        resolve();
      });
      req.write('{"update_id":');
      setTimeout(() => {
        req.destroy();
      }, 30);
    });
    await listener.settled();
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off("unhandledRejection", watch);
    server.close();
    expect(unhandled).toStrictEqual([]);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("an unauthenticated oversized body is 401, not read; an authenticated one at the limit is accepted", async () => {
    const world = new World();
    const listener = telegramWebhookListener(world.instance().app, {
      secretToken: SECRET,
      channel: CHANNEL,
      maxBodyBytes: 20,
    });
    const server = createServer(listener.handle);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
    const post = async (body: string, secret?: string) =>
      (
        await fetch(url, {
          method: "POST",
          body,
          headers: secret === undefined ? {} : { [SECRET_HEADER]: secret },
        })
      ).status;
    expect(await post("x".repeat(500))).toBe(401);
    expect(await post("{}".padEnd(20, " "), SECRET)).toBe(200);
    expect(await post("{}".padEnd(21, " "), SECRET)).toBe(413);
    server.close();
  });

  it("a body that is valid JSON but no update is 200 and runs nothing", async () => {
    const { world, send } = setup();
    expect(await send({})).toBe(200);
    expect(world.telegram.calls).toStrictEqual([]);
  });
});

describe("small guards", () => {
  it("what a log may say of a failure is Telegram's code or nothing", () => {
    expect(codeOf(new Error("https://api.telegram.org/bot123:SECRET/x"))).toBe("unknown");
  });

  it("a secret never prints", () => {
    expect(JSON.stringify(new SecretToken(SECRET))).toBe("{}");
  });

  it("any failure other than a closed pause fails the update; a closed one settles", async () => {
    const gone = setup();
    gone.world.board.fail(new PauseError.UnknownPause({ message: "x" }));
    expect(await gone.send(approve(1, PAUSE_A))).toBe(200);
    expect(toasts(gone.world)).toStrictEqual(["This request is closed."]);
    for (const error of [new PauseError.NotPaused({ message: "x" }), new Error("boom")]) {
      const { world, send } = setup();
      world.board.fail(error);
      expect(await send(approve(1, PAUSE_A))).toBe(500);
    }
  });

  it("a Reject tap answers approved: false", async () => {
    const { world, send } = setup();
    await send(approve(1, PAUSE_A, 1001, false));
    expect(world.board.seen[0]?.request).toStrictEqual({
      pauseId: PAUSE_A,
      decision: { approved: false },
    });
  });

  it("failures of the toast are logged by code and do not fail the update", async () => {
    const { world, one, listener, send } = setup();
    world.telegram.failOnce("answerCallbackQuery", 400, "query is too old");
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    await listener.settled();
    expect(one.logger.entries.map((e) => `${e.code}|${e.message}`)).toStrictEqual([
      "telegram.answer-callback-failed|answerCallbackQuery failed: 400",
    ]);
  });

  it("a person whose toast fails is told under the card: another instance may have given the one Telegram takes", async () => {
    const { world, listener, send } = setup();
    world.board.refuse("1001");
    world.telegram.failOnce("answerCallbackQuery", 400, "query is too old");
    expect(await send(approve(1, PAUSE_A, 1001))).toBe(200);
    await listener.settled();
    expect(world.telegram.callsOf("sendMessage").map((one) => one.params)).toMatchObject([
      {
        chat_id: "100",
        reply_parameters: { message_id: 101 },
        text: "You may not answer this request.",
      },
    ]);
  });

  it("a tap in a chat that is not allowed is told by a toast or not at all, however often it is delivered", async () => {
    const { world } = setup();
    const { app } = world.instance("strict");
    const scope = { secretToken: SECRET, channel: CHANNEL, allowedChatIds: [777] };
    const listener = telegramWebhookListener(app, scope);
    world.telegram.failOnce("answerCallbackQuery", 400, "query is too old");
    const headers = { [SECRET_HEADER]: SECRET };
    for (const updateId of [1, 2])
      await listener.statusOf({ headers, body: JSON.stringify(approve(updateId, PAUSE_A)) });
    await listener.settled();
    expect(world.board.seen).toStrictEqual([]);
    expect(world.telegram.callsOf("sendMessage")).toStrictEqual([]);
  });

  it("a failed toast that only stops the spinner is not said again", async () => {
    const { world, listener, send } = setup();
    world.board.fail(new Error("store down"));
    world.telegram.failOnce("answerCallbackQuery", 400, "query is too old");
    expect(await send(approve(1, PAUSE_A, 1001))).toBe(500);
    await listener.settled();
    expect(world.telegram.callsOf("answerCallbackQuery")).toHaveLength(1);
    expect(world.telegram.callsOf("sendMessage")).toStrictEqual([]);
  });
});
