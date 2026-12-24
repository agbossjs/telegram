import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { Clock, Logger, type ChannelInboundOutcome } from "@agboss/core";
import { assertTakesChannelAnswers } from "@agboss/core/channel-transport";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import { InFlight } from "../support/in-flight.js";
import type { TelegramApp } from "../support/telegram-app.js";
import { PublicChats } from "../support/public-chats.js";
import { TelegramLog } from "../support/telegram-log.js";
import { isTenantNamed } from "../update/pause-finder.js";
import { inboundOutcomeOf, measureInbound, type InboundSource } from "../update/inbound-report.js";
import { parseUpdate } from "../update/telegram-update.js";
import { TelegramUpdateHandler } from "../update/update-handler.js";
import type { UpdateHandlerOptions } from "../update/update-handler.js";
import { readBody } from "./read-body.js";
import { SECRET_TOKEN_HEADER, SecretToken } from "./secret-token.js";
import { traceContextOf } from "./trace-context.js";

export interface TelegramWebhookOptions extends UpdateHandlerOptions {
  /** The `secret_token` given to `setWebhook`: Telegram sends it back in `X-Telegram-Bot-Api-Secret-Token`. */
  readonly secretToken: string;
  /** The largest body read; over it `413`. Default 256 KiB. */
  readonly maxBodyBytes?: number;
}

/** One request as the listener judges it. */
export interface WebhookRequest {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** The shape `@agboss/core/http` mounts (agbossjs/agboss#1617): it takes the request itself, for the secret is checked before the body is read. */
export interface TelegramWebhookListener {
  readonly kind: "node-http";
  /** `http.createServer(listener.handle)`. */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => void;
  /** The status one request is answered with: `401` unless the secret matches, before anything is read or run. */
  readonly statusOf: (request: WebhookRequest) => Promise<number>;
  /** Resolves when the requests in flight have ended and every person was told (before closing the server and the application). */
  readonly settled: () => Promise<void>;
}

/**
 * `telegramWebhookListener(app, { secretToken, channel })` — Telegram's signed webhook: a request without the exact secret in
 * `X-Telegram-Bot-Api-Secret-Token` is `401` and nothing is read or run. The client, the logger and the clock come from
 * `app.resolve`. A `200` means that the answer is recorded (`app.enqueueResume`) or never can be; a redelivered update
 * (the same `update_id`) runs once and ends as its first delivery does. Throws when nobody would
 * continue an answer recorded on this instance, or the application has a `tenantContext` and the options name no tenant.
 * Every delivery is told to the inbound metric once (#1612); a request that is no POST is none.
 */
export function telegramWebhookListener(
  app: TelegramApp,
  options: TelegramWebhookOptions,
): TelegramWebhookListener {
  assertTakesChannelAnswers(app, { isTenantNamed: isTenantNamed(options) });
  const secret = new SecretToken(options.secretToken);
  const clock = app.resolve(Clock);
  const log = new TelegramLog(app.resolve(Logger), clock);
  const source: InboundSource = { app, clock, channel: options.channel, transport: "webhook" };
  const updates = new TelegramUpdateHandler(app, app.resolve(TelegramApiClient), log, options);
  const chats = new PublicChats(app, log, options.allowedChatIds);
  const running = new InFlight();

  const judge = async (request: WebhookRequest): Promise<Judged> => {
    if (!secret.accepts(request.headers[SECRET_TOKEN_HEADER])) return UNAUTHORIZED;
    let body: unknown;
    try {
      body = JSON.parse(request.body);
    } catch {
      return { status: 400, outcome: "ignored" };
    }
    const update = parseUpdate(body);
    if (update === undefined) return { status: 200, outcome: "ignored" };
    try {
      const became = await updates.handle(update, traceContextOf(request.headers));
      return { status: 200, outcome: inboundOutcomeOf(became) };
    } catch {
      log.error(
        "telegram.webhook-failed",
        "an update could not be handled; Telegram will deliver it again",
      );
      return { status: 500, outcome: "failed" };
    }
  };

  const statusOf = async (request: WebhookRequest): Promise<number> => {
    const report = measureInbound(source);
    const { status, outcome } = await judge(request);
    report(outcome);
    return status;
  };

  const serve = (req: IncomingMessage, res: ServerResponse): Promise<void> =>
    serveRequest(req, res, { secret, judge, log, source, maxBodyBytes: options.maxBodyBytes });

  return {
    kind: "node-http",
    handle: (req, res) => {
      running.track(serve(req, res));
    },
    statusOf,
    settled: () => ended(running, updates, chats),
  };
}

/** The requests in flight first, for they are what people are told of; then nothing asks Telegram any more. */
async function ended(
  running: InFlight,
  updates: TelegramUpdateHandler,
  chats: PublicChats,
): Promise<void> {
  await running.settled();
  await updates.settled();
  await chats.stop();
}

/** How a delivery ended: the status Telegram gets, and what the inbound metric is told. */
interface Judged {
  readonly status: number;
  readonly outcome: ChannelInboundOutcome;
}

const UNAUTHORIZED: Judged = { status: 401, outcome: "unauthorized" };

interface Serving {
  readonly secret: SecretToken;
  readonly judge: (request: WebhookRequest) => Promise<Judged>;
  readonly log: TelegramLog;
  readonly source: InboundSource;
  readonly maxBodyBytes: number | undefined;
}

/** One HTTP request: anything but a POST is no delivery; a delivery is judged, reported once and answered. */
async function serveRequest(
  req: IncomingMessage,
  res: ServerResponse,
  serving: Serving,
): Promise<void> {
  let status = 405;
  if (req.method === "POST") {
    const report = measureInbound(serving.source);
    const judged = await judgeRequest(req, serving);
    report(judged.outcome);
    status = judged.status;
  }
  if (!res.writableEnded && !res.destroyed) res.writeHead(status).end();
}

/** The secret first, then the (bounded) body; whatever breaks, nothing was run for it. */
async function judgeRequest(req: IncomingMessage, serving: Serving): Promise<Judged> {
  try {
    // the secret decides before the body is read
    if (!serving.secret.accepts(req.headers[SECRET_TOKEN_HEADER])) return UNAUTHORIZED;
    const body = await readBody(req, serving.maxBodyBytes);
    if (body === undefined) return { status: 413, outcome: "ignored" };
    return await serving.judge({ headers: req.headers, body });
  } catch {
    serving.log.warn("telegram.webhook-request-failed", "a request could not be read");
    return { status: 400, outcome: "failed" };
  }
}
