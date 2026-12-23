import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import { PauseClosedReason, PauseError } from "@agboss/core";
import { seconds } from "@agboss/core/units";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startTelegramPolling,
  type TelegramPollingHandle,
  type TelegramPollingOptions,
} from "../src/polling/start-telegram-polling.js";
import {
  telegramWebhookListener,
  type TelegramWebhookOptions,
} from "../src/webhook/telegram-webhook.js";
import { approve, click, reply } from "./support/updates.js";
import { PAUSE_A, PAUSE_B, SECRET, SECRET_HEADER, World } from "./support/world.js";

// reportChannelInbound (#1612) records on the application's meter; the test takes the reports themselves
interface Inbound {
  readonly channel?: string;
  readonly transport?: string;
  readonly outcome?: string;
  readonly durationSeconds?: number;
}
const reports = vi.hoisted(() => [] as { app: object; report: Inbound }[]);
vi.mock("@agboss/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agboss/core")>()),
  reportChannelInbound: (app: object, report: Inbound) => reports.push({ app, report }),
}));

const outcomes = (): unknown[] => reports.map((one) => one.report.outcome);

let world: World;
beforeEach(() => {
  reports.length = 0;
  world = new World();
  world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
});

function listen(options: Partial<TelegramWebhookOptions> = {}) {
  const one = world.instance();
  const listener = telegramWebhookListener(one.app, { secretToken: SECRET, ...options });
  const post = (body: string, headers: IncomingHttpHeaders = {}) =>
    listener.handle({ headers: { [SECRET_HEADER]: SECRET, ...headers }, body });
  const send = (update: object, headers?: IncomingHttpHeaders) =>
    post(JSON.stringify(update), headers);
  return { one, listener, post, send };
}

describe("the inbound metric (#1612) of the webhook: one report per delivery", () => {
  it("accepted when the pause was resumed, on the application, with the four fields and no more", async () => {
    const { one, send } = listen();
    await send(approve(1, PAUSE_A));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.app).toBe(one.app);
    expect(reports[0]?.report).toStrictEqual({
      channel: "telegram",
      transport: "webhook",
      outcome: "accepted",
      durationSeconds: 0,
    });
  });

  it("names the channel the options name, and measures the seconds on the monotonic clock", async () => {
    const release = world.board.hold();
    const { send } = listen({ channel: "refund-telegram" });
    const pending = send(approve(1, PAUSE_A));
    await world.clock.advance(seconds(1.5));
    release();
    await pending;
    expect(reports[0]?.report).toMatchObject({ channel: "refund-telegram", durationSeconds: 1.5 });
  });

  it("duplicate for an update handled before, or still being handled; the pause is resumed once", async () => {
    const release = world.board.hold();
    const { send } = listen();
    const first = send(approve(1, PAUSE_A));
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    release();
    await first;
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    expect(outcomes()).toStrictEqual(["duplicate", "accepted", "duplicate"]);
    expect(world.board.seen).toHaveLength(1);
  });

  it("unauthorized for a wrong secret and for a person who may not answer", async () => {
    world.board.refuse("2002");
    const { post, send } = listen();
    expect(await post("{}", { [SECRET_HEADER]: "wrong" })).toBe(401);
    expect(await send(approve(1, PAUSE_A, 2002))).toBe(403);
    expect(outcomes()).toStrictEqual(["unauthorized", "unauthorized"]);
  });

  it("ignored for what answers nothing: a broken body, no update, another update, a button not ours, an unreadable reply", async () => {
    const { post, send } = listen();
    expect(await post("{nope")).toBe(400);
    await post("[]");
    await send({ update_id: 1 });
    await send(click({ updateId: 2, fromId: 1, data: "nonsense" }));
    world.board.fail(new PauseError.UninterpretableReply({ message: "?" }));
    await send(reply({ updateId: 3, fromId: 1, text: "hm", replyTo: 101 }));
    expect(outcomes()).toStrictEqual(Array(5).fill("ignored"));
  });

  it("ignored for a pause that is gone, and one another listener closed first", async () => {
    const { send } = listen();
    await send(approve(1, PAUSE_B));
    const reason = PauseClosedReason.Answered;
    world.board.fail(new PauseError.Closed({ pauseId: PAUSE_A, tenantId: "tenant-1", reason }));
    await send(approve(2, PAUSE_A));
    expect(outcomes()).toStrictEqual(["ignored", "ignored"]);
  });

  it("failed when the handling failed; Telegram's redelivery then counts on its own", async () => {
    world.board.fail(new Error("store down"));
    const { send } = listen();
    expect(await send(approve(1, PAUSE_A))).toBe(500);
    expect(await send(approve(1, PAUSE_A))).toBe(200);
    expect(outcomes()).toStrictEqual(["failed", "accepted"]);
  });
});

describe("the inbound metric (#1612) of the HTTP handler", () => {
  async function serve(parts: {
    method?: string;
    secret?: string;
    body?: string;
    fail?: Error;
    maxBodyBytes?: number;
  }): Promise<unknown> {
    const { listener } = listen({ maxBodyBytes: parts.maxBodyBytes });
    const req = new IncomingMessage(new Socket());
    req.method = parts.method ?? "POST";
    req.headers[SECRET_HEADER] = parts.secret ?? SECRET;
    const res = new ServerResponse(req);
    const writeHead = vi.spyOn(res, "writeHead").mockReturnValue(res);
    vi.spyOn(res, "end").mockReturnValue(res);
    const { fail } = parts;
    if (fail !== undefined) queueMicrotask(() => req.destroy(fail));
    else {
      req.push(parts.body ?? "{}");
      req.push(null);
    }
    listener.handler(req, res);
    await listener.settled();
    return writeHead.mock.calls[0]?.[0];
  }

  it("reports a served delivery once", async () => {
    expect(await serve({ body: JSON.stringify(approve(1, PAUSE_A)) })).toBe(200);
    expect(reports.map((one) => one.report)).toStrictEqual([
      { channel: "telegram", transport: "webhook", outcome: "accepted", durationSeconds: 0 },
    ]);
  });

  it("unauthorized for a wrong secret, ignored for a body over the limit, failed for one that breaks", async () => {
    expect(await serve({ secret: "wrong" })).toBe(401);
    expect(await serve({ body: "x".repeat(20), maxBodyBytes: 10 })).toBe(413);
    expect(await serve({ fail: new Error("aborted") })).toBe(400);
    expect(outcomes()).toStrictEqual(["unauthorized", "ignored", "failed"]);
  });

  it("reports nothing for a request that is no POST: it is no delivery", async () => {
    expect(await serve({ method: "GET" })).toBe(405);
    expect(reports).toStrictEqual([]);
  });
});

describe("the inbound metric (#1612) of the poller: one report per update", () => {
  const running: TelegramPollingHandle[] = [];
  afterEach(async () => {
    await Promise.all(running.splice(0).map((handle) => handle.stop()));
  });
  const poll = (options?: TelegramPollingOptions) => {
    const one = world.instance();
    const handle = startTelegramPolling(one.app, options);
    running.push(handle);
    return { one, handle };
  };
  const reported = (count: number) =>
    vi.waitFor(() => {
      expect(reports).toHaveLength(count);
    });
  /** Runs the poller's waits between attempts until `count` reports are in. */
  async function advanceUntilReported(count: number): Promise<void> {
    for (let i = 0; i < 20 && reports.length < count; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await world.clock.advance(seconds(1));
    }
  }

  it("reports each update of a batch with the bot-poll transport, an unreadable one as ignored", async () => {
    world.telegram.enqueue(approve(1, PAUSE_A));
    world.telegram.enqueue(approve(1, PAUSE_A));
    world.telegram.enqueue({ nothing: "here" } as never);
    const { one } = poll({ channel: "refund-telegram" });
    await reported(3);
    const report = { channel: "refund-telegram", transport: "bot-poll", durationSeconds: 0 };
    expect(reports).toStrictEqual([
      { app: one.app, report: { ...report, outcome: "accepted" } },
      { app: one.app, report: { ...report, outcome: "duplicate" } },
      { app: one.app, report: { ...report, outcome: "ignored" } },
    ]);
    expect(world.board.seen[0]?.options).not.toHaveProperty("traceContext");
  });

  it("an update that needs a second attempt counts once, by how it ended and with its whole time", async () => {
    world.board.fail(new Error("down"));
    world.telegram.enqueue(approve(1, PAUSE_A));
    poll();
    await advanceUntilReported(1);
    expect(world.board.seen).toHaveLength(2);
    expect(outcomes()).toStrictEqual(["accepted"]);
    expect(reports[0]?.report.durationSeconds).toBeGreaterThanOrEqual(1);
  });

  it("an update set aside after every attempt is one failed", async () => {
    world.board.fail(new Error("down"), 3);
    world.telegram.enqueue(approve(1, PAUSE_A));
    poll();
    await advanceUntilReported(1);
    expect(world.board.seen).toHaveLength(3);
    expect(outcomes()).toStrictEqual(["failed"]);
  });

  it("an update that fails while the poller stops is one failed; those left for the next leader are not reported", async () => {
    const release = world.board.hold();
    world.board.fail(new Error("down"), 5);
    world.telegram.enqueue(approve(1, PAUSE_A));
    world.telegram.enqueue(approve(2, PAUSE_A));
    const { handle } = poll();
    await vi.waitFor(() => {
      expect(world.board.seen).toHaveLength(1);
    });
    const stopping = handle.stop();
    release();
    await stopping;
    expect(outcomes()).toStrictEqual(["failed"]);
  });
});

describe("the caller's trace context (#1611)", () => {
  const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const plain = { tenantId: "tenant-1", actor: { id: "1001" } };
  const resumedWith = async (
    headers: IncomingHttpHeaders,
    update: object = approve(1, PAUSE_A),
  ) => {
    await listen().send(update, headers);
    return world.board.seen[0]?.options;
  };

  it("a click continues the trace of the request's traceparent and tracestate", async () => {
    const headers = { traceparent: TRACEPARENT, tracestate: "vendor=a" };
    expect(await resumedWith(headers)).toStrictEqual({ ...plain, traceContext: headers });
  });

  it("a threaded reply does too", async () => {
    const update = reply({ updateId: 1, fromId: 1001, text: "yes", replyTo: 101 });
    expect(await resumedWith({ traceparent: TRACEPARENT }, update)).toStrictEqual({
      ...plain,
      traceContext: { traceparent: TRACEPARENT },
    });
  });

  it("an empty tracestate is left out; a malformed traceparent goes as it came: the core ignores it", async () => {
    expect(await resumedWith({ traceparent: "garbage", tracestate: "" })).toStrictEqual({
      ...plain,
      traceContext: { traceparent: "garbage" },
    });
  });

  it.each([
    ["none", {}],
    ["an empty one", { traceparent: "", tracestate: "x=1" }],
    ["a repeated one", { traceparent: [TRACEPARENT, TRACEPARENT] }],
  ])("the resume gets no traceContext when the request has %s", async (_name, headers) => {
    expect(await resumedWith(headers)).toStrictEqual(plain);
  });
});
