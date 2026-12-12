import { seconds } from "@agboss/core/units";
import { describe, expect, it, vi } from "vitest";
import { TelegramApiClient } from "../src/client/telegram-api-client.js";
import { TelegramApiError } from "../src/client/telegram-api-error.js";
import { TelegramSettings } from "../src/client/telegram-settings.js";
import { World } from "./support/world.js";

function client(world: World, fetcher = world.telegram.fetch) {
  return new TelegramApiClient(
    new TelegramSettings({
      botToken: world.telegram.token,
      apiBaseUrl: "https://telegram.test/",
      fetch: fetcher,
    }),
    world.clock,
  );
}

describe("TelegramApiClient", () => {
  it("posts JSON to the method's URL and answers its result", async () => {
    const world = new World();
    expect(await client(world).call("answerCallbackQuery", { callback_query_id: "1" })).toBe(true);
    expect(world.telegram.calls).toStrictEqual([
      { method: "answerCallbackQuery", params: { callback_query_id: "1" } },
    ]);
  });

  it("waits Retry-After on the runtime clock after a 429, then asks again", async () => {
    const world = new World();
    world.telegram.failOnce("sendMessage", 429, "Too Many Requests: retry after 7", {
      parameters: { retry_after: 7 },
    });
    let result: unknown;
    const call = client(world)
      .call("sendMessage", { chat_id: "1", text: "x" })
      .then((value) => (result = value));
    await vi.waitFor(() => {
      expect(world.telegram.callsOf("sendMessage")).toHaveLength(1);
    });
    await world.clock.advance(seconds(6));
    expect(world.telegram.callsOf("sendMessage")).toHaveLength(1);
    await world.clock.advance(seconds(1));
    await call;
    expect(world.telegram.callsOf("sendMessage")).toHaveLength(2);
    expect(result).toMatchObject({ message_id: 101 });
  });

  it("gives up after three 429s and shows the code", async () => {
    const world = new World();
    for (let i = 0; i < 3; i += 1)
      world.telegram.failOnce("sendMessage", 429, "Too Many Requests", {
        parameters: { retry_after: 1 },
      });
    const call = client(world)
      .call("sendMessage", {})
      .catch((error: unknown) => error);
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await world.clock.advance(seconds(1));
    }
    const error = await call;
    expect(error).toBeInstanceOf(TelegramApiError);
    expect(error).toMatchObject({ code: 429, retryAfter: 1 });
    expect(world.telegram.callsOf("sendMessage")).toHaveLength(3);
  });

  it("gives up a call that takes longer than its timeout, on the runtime clock", async () => {
    const world = new World();
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const call = client(world, hanging)
      .call("getMe", {}, { timeoutSeconds: 5 })
      .catch((error: unknown) => error);
    await new Promise((resolve) => setImmediate(resolve));
    await world.clock.advance(seconds(5));
    expect(await call).toMatchObject({ code: 0 });
  });

  it("another status is an error that carries Telegram's description", async () => {
    const world = new World();
    world.telegram.failOnce("sendMessage", 400, "Bad Request: chat not found");
    const error = await client(world)
      .call("sendMessage", {})
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 400,
      description: "Bad Request: chat not found",
      isNotModified: false,
    });
  });

  it("an answer that is not JSON is an error, not a result", async () => {
    const world = new World();
    const html: typeof fetch = () =>
      Promise.resolve(new Response("<html>bad gateway</html>", { status: 502 }));
    expect(
      await client(world, html)
        .call("getMe", {})
        .catch((caught: unknown) => caught),
    ).toMatchObject({ code: 502 });
  });
});
