import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { TelegramApiError } from "../src/client/telegram-api-error.js";
import { TelegramSettings } from "../src/client/telegram-settings.js";
import { CallbackAction, encodeCallback } from "../src/codec/callback-data.js";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { CHANNEL, SECRET, SECRET_HEADER, PAUSE_A, PAUSE_B, World } from "./support/world.js";
import { approve, click } from "./support/updates.js";

const send = (
  listener: ReturnType<typeof telegramWebhookListener>,
  body: unknown,
  secret?: string,
) =>
  listener.statusOf({
    headers: secret === undefined ? {} : { [SECRET_HEADER]: secret },
    body: JSON.stringify(body),
  });

function setup(
  options: {
    allowedChatIds?: number[];
    choices?: { key: string; label: string; decision: unknown }[];
  } = {},
) {
  const world = new World();
  const one = world.instance();
  world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
  world.board.open({ pauseId: PAUSE_B, tenantId: "tenant-2", externalRef: "100:101" });
  const listener = telegramWebhookListener(one.app, {
    secretToken: SECRET,
    channel: CHANNEL,
    ...options,
  });
  return { world, one, listener };
}

describe("webhook authenticity: the secret token, fail closed", () => {
  it.each([
    ["no secret", undefined],
    ["an empty secret", ""],
    ["a wrong secret of the same length", SECRET.replace("t", "x")],
    ["a prefix of the secret", SECRET.slice(0, -1)],
    ["the secret with more after it", `${SECRET}x`],
    ["the secret in another case", SECRET.toUpperCase()],
  ])("%s is 401 and nothing is read, answered or resumed", async (_name, given) => {
    const { world, listener } = setup();
    expect(await send(listener, approve(1, PAUSE_A), given)).toBe(401);
    expect(world.board.seen).toStrictEqual([]);
    expect(world.board.listings).toStrictEqual([]);
    expect(world.telegram.calls).toStrictEqual([]);
  });

  it("a repeated header (an array) is refused", async () => {
    const { world, listener } = setup();
    const status = await listener.statusOf({
      headers: { [SECRET_HEADER]: [SECRET, SECRET] },
      body: JSON.stringify(approve(1, PAUSE_A)),
    });
    expect(status).toBe(401);
    expect(world.board.seen).toStrictEqual([]);
  });

  it("decides on the secret before it parses the body: a forged non-JSON request is 401, not 400", async () => {
    const { listener } = setup();
    expect(await listener.statusOf({ headers: {}, body: "{not json" })).toBe(401);
    expect(
      await listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: "{not json" }),
    ).toBe(400);
  });

  it("the right secret answers the pause once, as the Telegram user, in the pause's own tenant", async () => {
    const { world, listener } = setup();
    expect(await send(listener, approve(1, PAUSE_A, 1001), SECRET)).toBe(200);
    expect(world.board.seen).toStrictEqual([
      {
        request: { pauseId: PAUSE_A, decision: { approved: true } },
        options: { tenantId: "tenant-1", actor: { id: "1001" } },
      },
    ]);
  });

  it.each(["", "short", "has space in it 0123456789", "a".repeat(257)])(
    "a weak secret token %j is refused when the listener is made",
    (weak) => {
      const { one } = setup();
      expect(() =>
        telegramWebhookListener(one.app, { secretToken: weak, channel: CHANNEL }),
      ).toThrow(/secretToken/);
    },
  );
});

describe("the listener on a real HTTP server (loopback)", () => {
  const closers: (() => void)[] = [];
  afterEach(() => {
    closers.splice(0).forEach((close) => {
      close();
    });
  });

  async function serve() {
    const { world, listener } = setup();
    const server = createServer(listener.handle);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    return { world, listener, url: `http://127.0.0.1:${String(port)}/` };
  }

  it("401 without the secret, 405 for a GET, 200 with the secret", async () => {
    const { world, listener, url } = await serve();
    const body = JSON.stringify(approve(1, PAUSE_A));
    expect((await fetch(url, { method: "POST", body })).status).toBe(401);
    expect((await fetch(url, { method: "GET" })).status).toBe(405);
    expect(world.board.seen).toStrictEqual([]);
    expect(
      (await fetch(url, { method: "POST", body, headers: { [SECRET_HEADER]: SECRET } })).status,
    ).toBe(200);
    await listener.settled();
    expect(world.board.seen).toHaveLength(1);
  });

  it("an oversized body is 413 and is not run", async () => {
    const world = new World();
    const one = world.instance();
    const listener = telegramWebhookListener(one.app, {
      secretToken: SECRET,
      channel: CHANNEL,
      maxBodyBytes: 64,
    });
    const server = createServer(listener.handle);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
    const response = await fetch(url, {
      method: "POST",
      body: "x".repeat(1000),
      headers: { [SECRET_HEADER]: SECRET },
    });
    expect(response.status).toBe(413);
    expect(world.board.seen).toStrictEqual([]);
  });
});

describe("a button is bound to the pause it answers", () => {
  it("names its pause by id only: the tenant comes from the pause, never from the button", async () => {
    const { world, listener } = setup();
    await send(listener, approve(1, PAUSE_B), SECRET);
    expect(world.board.seen.map((one) => one.options)).toStrictEqual([
      { tenantId: "tenant-2", actor: { id: "1001" } },
    ]);
    expect(world.board.seen[0]?.request.pauseId).toBe(PAUSE_B);
  });

  it("a pause id no pause has answers nothing", async () => {
    const { world, listener } = setup();
    expect(await send(listener, approve(1, "cccccccccccccccccccccccccccccccc"), SECRET)).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(world.telegram.callsOf("answerCallbackQuery")).toHaveLength(1);
  });

  it.each([
    ["not our prefix", "x:a:AAAAAAAAAAAAAAAAAAAAAA"],
    ["an unknown action", "agb:z:qqqqqqqqqqqqqqqqqqqqqq"],
    ["an id of the wrong length", "agb:a:qqqqqqqqqqqqqqqqqqqqq"],
    ["an id with a character outside base64url", "agb:a:qqqqqqqqqqqqqqqqqqqq+/"],
    ["a non-canonical spelling of an id", "agb:a:qqqqqqqqqqqqqqqqqqqqqr"],
    ["an extra part on an approval", "agb:a:qqqqqqqqqqqqqqqqqqqqqq:extra"],
    ["a choice without its key", "agb:c:qqqqqqqqqqqqqqqqqqqqqq"],
    ["an empty text", ""],
    ["text over 64 bytes", `agb:a:qqqqqqqqqqqqqqqqqqqqqq${"x".repeat(60)}`],
  ])("%s is dropped: nothing is looked up or resumed", async (_name, data) => {
    const { world, listener } = setup();
    expect(await send(listener, click({ updateId: 1, fromId: 1001, data }), SECRET)).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    expect(world.board.listings).toStrictEqual([]);
  });

  it("a choice this channel was not given is dropped; one it was given answers with its own decision", async () => {
    const { world, listener } = setup({
      choices: [{ key: "hold", label: "Hold", decision: { approved: false, reason: "hold" } }],
    });
    const data = (key: string) =>
      encodeCallback({ action: CallbackAction.Choice, pauseId: PAUSE_A, key });
    expect(
      await send(listener, click({ updateId: 1, fromId: 1001, data: data("other") }), SECRET),
    ).toBe(200);
    expect(world.board.seen).toStrictEqual([]);
    await send(listener, click({ updateId: 2, fromId: 1001, data: data("hold") }), SECRET);
    expect(world.board.seen[0]?.request).toStrictEqual({
      pauseId: PAUSE_A,
      decision: { approved: false, reason: "hold" },
    });
  });

  it("only the chats it was told of may answer", async () => {
    const { world, listener } = setup({ allowedChatIds: [100] });
    await send(
      listener,
      click({
        updateId: 1,
        fromId: 1001,
        chatId: 999,
        data: encodeCallback({ action: CallbackAction.Approve, pauseId: PAUSE_A }),
      }),
      SECRET,
    );
    expect(world.board.seen).toStrictEqual([]);
    await send(listener, approve(2, PAUSE_A), SECRET);
    expect(world.board.seen).toHaveLength(1);
  });

  it("a person the target refuses gets a toast that says so, and nothing is recorded", async () => {
    const { world, listener } = setup();
    world.board.refuse("2002");
    expect(await send(listener, approve(1, PAUSE_A, 2002), SECRET)).toBe(200);
    expect(world.board.answered).toStrictEqual([]);
    expect(world.telegram.callsOf("answerCallbackQuery")[0]?.params.text).toBe(
      "You may not answer this request.",
    );
  });
});

describe("a duplicate answer is idempotent", () => {
  it("the same update delivered twice resumes once", async () => {
    const { world, listener } = setup();
    expect(await send(listener, approve(7, PAUSE_A), SECRET)).toBe(200);
    expect(await send(listener, approve(7, PAUSE_A), SECRET)).toBe(200);
    expect(world.board.seen).toHaveLength(1);
  });

  it("two taps (two updates) on one card: the second finds the pause closed and resumes nothing", async () => {
    const { world, listener } = setup();
    await send(listener, approve(1, PAUSE_A, 1001), SECRET);
    await send(listener, approve(2, PAUSE_A, 1002), SECRET);
    expect(world.board.answered).toHaveLength(1);
    expect(world.telegram.callsOf("answerCallbackQuery")[1]?.params.text).toBe(
      "This request was already answered. This click or reply changed nothing.",
    );
  });

  it("an update that failed is answered 500 and handled again when Telegram redelivers it", async () => {
    const { world, one, listener } = setup();
    world.board.fail(new Error("the application is down"));
    expect(await send(listener, approve(1, PAUSE_A), SECRET)).toBe(500);
    expect(one.logger.errors.map((entry) => entry.code)).toStrictEqual(["telegram.webhook-failed"]);
    expect(await send(listener, approve(1, PAUSE_A), SECRET)).toBe(200);
    expect(world.board.seen).toHaveLength(2);
    expect(world.board.answered).toHaveLength(1);
  });
});

describe("secrets never reach a log, an error or a printed object", () => {
  it("the settings print without the token", () => {
    const settings = new TelegramSettings({ botToken: "123456:SECRET-bot_token" });
    for (const shown of [JSON.stringify(settings), inspect(settings), JSON.stringify({ settings })])
      expect(shown).not.toContain("SECRET-bot_token");
    expect(settings.botKey).toMatch(/^[0-9a-f]{16}$/);
    expect(() => new TelegramSettings({ botToken: "not a token" })).toThrow(/botToken/);
  });

  it("a failed call's error holds neither the token nor the URL, whatever fetch's own error says", async () => {
    const world = new World();
    const settings = new TelegramSettings({
      botToken: world.telegram.token,
      fetch: () =>
        Promise.reject(
          new Error(
            `connect ECONNREFUSED https://api.telegram.org/bot${world.telegram.token}/getMe`,
          ),
        ),
    });
    const { TelegramApiClient } = await import("../src/client/telegram-api-client.js");
    const error = await new TelegramApiClient(settings, world.clock)
      .call("getMe", {})
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TelegramApiError);
    expect(inspect(error, { depth: 5 })).not.toContain(world.telegram.token);
  });

  it("the log of a handled update holds no token, secret or text", async () => {
    const { world, one, listener } = setup();
    world.telegram.failOnce("answerCallbackQuery", 400, "Bad Request: query is too old");
    await send(listener, approve(1, PAUSE_A), SECRET);
    await listener.settled();
    expect(one.logger.entries.length).toBeGreaterThan(0);
    for (const secret of [world.telegram.token, SECRET, "refund"])
      expect(one.logger.text).not.toContain(secret);
  });
});
