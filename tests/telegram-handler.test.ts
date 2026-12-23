import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { PauseClosedReason, PauseError } from "@agboss/core";
import { describe, expect, it, vi } from "vitest";
import { CallbackAction, encodeCallback } from "../src/codec/callback-data.js";
import { InFlight } from "../src/support/in-flight.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { approve, click, reply } from "./support/updates.js";
import { PAUSE_A, SECRET, SECRET_HEADER, World } from "./support/world.js";

interface Options {
  allowedChatIds?: number[];
  tenantId?: string;
  choices?: { key: string; label: string; decision: unknown }[];
}

function setup(options: Options = {}, open = true) {
  const world = new World();
  const one = world.instance();
  if (open) world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
  const listener = telegramWebhookListener(one.app, { secretToken: SECRET, ...options });
  const send = (update: object) =>
    listener.handle({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  return { world, one, listener, send };
}

const toasts = (world: World) =>
  world.telegram.callsOf("answerCallbackQuery").map((call) => call.params.text);
const data = (action: CallbackAction, key?: string) =>
  encodeCallback({ action, pauseId: PAUSE_A, ...(key === undefined ? {} : { key }) });

describe("what a click is checked against, in order", () => {
  it("an update that is neither a click nor a message is dropped, with no call at all", async () => {
    const { world, send } = setup();
    expect(await send({ update_id: 5 })).toBe(200);
    expect(world.telegram.calls).toStrictEqual([]);
    expect(world.board.listings).toStrictEqual([]);
  });

  it("a click that is no button of ours, or a choice it does not have, is looked up nowhere", async () => {
    const { world, send } = setup();
    expect(await send(click({ updateId: 1, fromId: 1, data: "nonsense" }))).toBe(200);
    expect(
      await send(click({ updateId: 2, fromId: 1, data: data(CallbackAction.Choice, "x") })),
    ).toBe(200);
    expect(world.board.listings).toStrictEqual([]);
    expect(toasts(world)).toStrictEqual(["This button is not valid.", "This button is not valid."]);
  });

  it("a choice with choices configured elsewhere is still dropped (never a crash)", async () => {
    const { world, send } = setup({ choices: [{ key: "hold", label: "H", decision: {} }] });
    expect(
      await send(click({ updateId: 1, fromId: 1, data: data(CallbackAction.Choice, "other") })),
    ).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("a chat outside allowedChatIds is dropped before any lookup; each listed chat is allowed", async () => {
    const { world, send } = setup({ allowedChatIds: [7, 100] });
    expect(
      await send(click({ updateId: 1, fromId: 1, chatId: 8, data: data(CallbackAction.Approve) })),
    ).toBe(200);
    expect(world.board.listings).toStrictEqual([]);
    expect(toasts(world)).toStrictEqual(["This button is not valid."]);
    expect(await send(approve(2, PAUSE_A))).toBe(200);
    expect(world.board.seen).toHaveLength(1);
  });

  it("with allowedChatIds, a click that names no chat is dropped", async () => {
    const { world, send } = setup({ allowedChatIds: [100] });
    const bare = {
      update_id: 1,
      callback_query: { id: "c", from: { id: 1 }, data: data(CallbackAction.Approve) },
    };
    expect(await send(bare)).toBe(200);
    expect(world.board.listings).toStrictEqual([]);
  });

  it("asks for the pause across tenants, with its id, and says each outcome in its own words", async () => {
    const { world, send } = setup();
    await send(approve(1, PAUSE_A));
    expect(world.board.listings[0]).toStrictEqual({
      allTenants: true,
      includePauseIds: true,
      pauseId: PAUSE_A,
    });
    await send(approve(2, PAUSE_A));
    expect(toasts(world)).toStrictEqual([
      "Recorded.",
      "This request is already answered or closed.",
    ]);
  });

  it("a listing that shows no pause id is no pause", async () => {
    const world = new World();
    const one = world.instance();
    const hiding = {
      ...one.app,
      listPauses: async (query: Parameters<typeof one.app.listPauses>[0]) => {
        world.board.open({ pauseId: PAUSE_A, tenantId: "t", externalRef: "100:101" });
        const page = await world.board.listPauses(query);
        return { items: page.items.map((item) => ({ ...item, pauseId: undefined })) };
      },
    };
    const listener = telegramWebhookListener(hiding, { secretToken: SECRET });
    const status = await listener.handle({
      headers: { [SECRET_HEADER]: SECRET },
      body: JSON.stringify(reply({ updateId: 1, fromId: 1, text: "yes", replyTo: 101 })),
    });
    expect(status).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
  });

  it.each([
    [
      "PauseError.Closed",
      () =>
        new PauseError.Closed({
          pauseId: PAUSE_A,
          tenantId: "t",
          reason: PauseClosedReason.Answered,
        }),
    ],
    ["PauseError.NotPaused", () => new PauseError.NotPaused({ message: "x" })],
    ["PauseError.UnknownPause", () => new PauseError.UnknownPause({ message: "x" })],
  ])("%s settles the click", async (_name, make) => {
    const { world, send } = setup();
    world.board.fail(make());
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    expect(toasts(world)).toStrictEqual(["This request is already answered or closed."]);
  });

  it("a wrong respondent is refused: 403 and its own words", async () => {
    const { world, send } = setup();
    world.board.fail(new PauseError.WrongRespondent({ message: "x" }));
    expect(await send(approve(1, PAUSE_A))).toBe(403);
    expect(toasts(world)).toStrictEqual(["You may not answer this request."]);
  });
});

describe("what a reply is checked against", () => {
  const say = (updateId: number, extra: { replyTo?: number; chatId?: number } = {}) =>
    reply({ updateId, fromId: 1001, text: "yes", replyTo: extra.replyTo ?? 101, ...extra });

  it("a message that replies to nothing is dropped before any lookup", async () => {
    const { world, send } = setup();
    const plain = {
      update_id: 1,
      message: { message_id: 5, from: { id: 1 }, chat: { id: 100 }, text: "hi" },
    };
    expect(await send(plain)).toBe(200);
    expect(world.board.listings).toStrictEqual([]);
  });

  it("a reply from a chat outside allowedChatIds is dropped before any lookup", async () => {
    const { world, send } = setup({ allowedChatIds: [100] });
    expect(await send(say(1, { chatId: 5 }))).toBe(200);
    expect(world.board.listings).toStrictEqual([]);
    expect(await send(say(2))).toBe(200);
    expect(world.board.seen).toHaveLength(1);
  });

  it("a reply to a card of no pause is dropped with a 200", async () => {
    const { world, send } = setup();
    expect(await send(say(1, { replyTo: 999 }))).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("a reply to a card of another tenant's pause is dropped", async () => {
    const { world, send } = setup({ tenantId: "tenant-2" });
    expect(await send(say(1))).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(world.telegram.calls).toStrictEqual([]);
  });

  it("an unreadable reply is told so in the thread, in these words; a failure to tell is logged by code", async () => {
    const { world, one, listener, send } = setup();
    world.board.fail(new PauseError.UninterpretableReply({ message: "x" }));
    world.telegram.failOnce("sendMessage", 403, "bot was blocked");
    expect(await send(say(1))).toBe(200);
    await listener.settled();
    expect(world.telegram.sent[0]?.params.text).toBe("I could not read that as an answer.");
    expect(one.logger.entries.map((e) => `${e.code}|${e.message}`)).toStrictEqual([
      "telegram.send-failed|sendMessage failed: 403",
    ]);
  });

  it("any other failure fails the update (500) so that it comes again", async () => {
    const { world, one, send } = setup();
    world.board.fail(new Error("down"));
    expect(await send(say(1))).toBe(500);
    expect(one.logger.entries.map((e) => `${e.code}|${e.message}`)).toStrictEqual([
      "telegram.webhook-failed|an update could not be handled; Telegram will deliver it again",
    ]);
    expect(world.telegram.calls).toStrictEqual([]);
  });
});

describe("the HTTP side", () => {
  function exchange(parts: {
    method?: string;
    secret?: string;
    fail?: Error;
    destroyed?: boolean;
  }) {
    const world = new World();
    const one = world.instance();
    const listener = telegramWebhookListener(one.app, { secretToken: SECRET });
    const req = new IncomingMessage(new Socket());
    req.method = parts.method ?? "POST";
    if (parts.secret !== undefined) req.headers[SECRET_HEADER] = parts.secret;
    const res = new ServerResponse(req);
    const writeHead = vi.spyOn(res, "writeHead").mockReturnValue(res);
    vi.spyOn(res, "end").mockReturnValue(res);
    if (parts.destroyed === true) res.destroy();
    if (parts.fail !== undefined) {
      const failure = parts.fail;
      queueMicrotask(() => req.destroy(failure));
    } else {
      req.push(null);
    }
    return { world, one, listener, req, res, writeHead };
  }

  it("a request that breaks while its body is read is 400, logged without the body, and resumes nothing", async () => {
    const x = exchange({ secret: SECRET, fail: new Error("aborted") });
    x.listener.handler(x.req, x.res);
    await x.listener.settled();
    expect(x.writeHead).toHaveBeenCalledExactlyOnceWith(400);
    expect(x.one.logger.entries.map((e) => `${e.code}|${e.message}`)).toStrictEqual([
      "telegram.webhook-request-failed|a request could not be read",
    ]);
    expect(x.world.board.seen).toStrictEqual([]);
  });

  it("answers 405 and 401 before it reads anything, and writes nothing to a response that is gone", async () => {
    const get = exchange({ method: "GET", secret: SECRET });
    get.listener.handler(get.req, get.res);
    await get.listener.settled();
    expect(get.writeHead).toHaveBeenCalledExactlyOnceWith(405);
    const none = exchange({});
    none.listener.handler(none.req, none.res);
    await none.listener.settled();
    expect(none.writeHead).toHaveBeenCalledExactlyOnceWith(401);
    const gone = exchange({ secret: SECRET, destroyed: true });
    gone.listener.handler(gone.req, gone.res);
    await gone.listener.settled();
    expect(gone.writeHead).not.toHaveBeenCalled();
  });

  it("an answer that cannot be written does not escape as an unhandled rejection", async () => {
    const x = exchange({ secret: SECRET });
    x.writeHead.mockImplementation(() => {
      throw new Error("socket closed");
    });
    const unhandled: unknown[] = [];
    const watch = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", watch);
    x.listener.handler(x.req, x.res);
    await x.listener.settled();
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", watch);
    expect(unhandled).toStrictEqual([]);
  });

  it("settled() waits for the requests in flight", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "t", externalRef: "100:101" });
    const one = world.instance();
    let release: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      release = () => {
        resolve({});
      };
    });
    const slow = { ...one.app, enqueueResume: () => held };
    const listener = telegramWebhookListener(slow, { secretToken: SECRET });
    const req = new IncomingMessage(new Socket());
    req.method = "POST";
    req.headers[SECRET_HEADER] = SECRET;
    const res = new ServerResponse(req);
    vi.spyOn(res, "writeHead").mockReturnValue(res);
    vi.spyOn(res, "end").mockReturnValue(res);
    req.push(JSON.stringify(approve(1, PAUSE_A)));
    req.push(null);
    listener.handler(req, res);
    let isSettled = false;
    const settled = listener.settled().then(() => {
      isSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(isSettled).toBe(false);
    release();
    await settled;
    expect(isSettled).toBe(true);
    await listener.settled();
  });
});

describe("InFlight", () => {
  it("settles only when every tracked piece of work has ended, however it ended", async () => {
    const flight = new InFlight();
    await flight.settled(); // nothing is tracked
    let first: () => void = () => undefined;
    let second: (reason: Error) => void = () => undefined;
    flight.track(new Promise<void>((resolve) => (first = resolve)));
    flight.track(new Promise<void>((_resolve, reject) => (second = reject)));
    let isSettled = false;
    const settled = flight.settled().then(() => {
      isSettled = true;
    });
    first();
    await new Promise((resolve) => setImmediate(resolve));
    expect(isSettled).toBe(false);
    second(new Error("failed"));
    await settled;
    expect(isSettled).toBe(true);
  });
});
