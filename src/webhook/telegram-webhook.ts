import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { Clock, Logger } from "@agboss/core";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import type { TelegramApp } from "../support/telegram-app.js";
import { TelegramLog } from "../support/telegram-log.js";
import { parseUpdate } from "../update/telegram-update.js";
import { TelegramUpdateHandler, UpdateStatus } from "../update/update-handler.js";
import type { UpdateHandlerOptions } from "../update/update-handler.js";
import { readBody } from "./read-body.js";
import { SECRET_TOKEN_HEADER, SecretToken } from "./secret-token.js";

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

export interface TelegramWebhookListener {
  /** `http.createServer(listener.handler)`. */
  readonly handler: (req: IncomingMessage, res: ServerResponse) => void;
  /** The status one request is answered with: `401` unless the secret matches, before anything is read or run. */
  handle(request: WebhookRequest): Promise<number>;
  /** Resolves when the requests in flight have ended (before closing the server and the application). */
  settled(): Promise<void>;
}

const STATUS: Readonly<Record<UpdateStatus, number>> = {
  [UpdateStatus.Applied]: 200,
  [UpdateStatus.Settled]: 200,
  [UpdateStatus.Ignored]: 200,
  [UpdateStatus.Refused]: 403,
};

/**
 * `telegramWebhookListener(app, { secretToken })` — Telegram's signed webhook: a request without the exact secret in
 * `X-Telegram-Bot-Api-Secret-Token` is `401` and nothing is read or run. The client, the logger and the clock come from
 * `app.resolve`. A redelivered update (the same `update_id`) is answered `200` and runs once.
 */
export function telegramWebhookListener(
  app: TelegramApp,
  options: TelegramWebhookOptions,
): TelegramWebhookListener {
  const secret = new SecretToken(options.secretToken);
  const log = new TelegramLog(app.resolve(Logger), app.resolve(Clock));
  const updates = new TelegramUpdateHandler(app, app.resolve(TelegramApiClient), log, options);
  const running = new Set<Promise<unknown>>();

  const handle = async (request: WebhookRequest): Promise<number> => {
    if (!secret.accepts(request.headers[SECRET_TOKEN_HEADER])) return 401;
    let body: unknown;
    try {
      body = JSON.parse(request.body);
    } catch {
      return 400;
    }
    const update = parseUpdate(body);
    if (update === undefined) return 200;
    try {
      return STATUS[await updates.handle(update)];
    } catch {
      log.error(
        "telegram.webhook-failed",
        "an update could not be handled; Telegram will deliver it again",
      );
      return 500;
    }
  };

  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let status = 405;
    if (req.method === "POST") {
      // the secret decides before the body is read
      status = 401;
      if (secret.accepts(req.headers[SECRET_TOKEN_HEADER])) {
        const body = await readBody(req, options.maxBodyBytes);
        status = body === undefined ? 413 : await handle({ headers: req.headers, body });
      }
    }
    res.writeHead(status).end();
  };

  return {
    handler: (req, res) => {
      const work = serve(req, res).finally(() => running.delete(work));
      running.add(work);
    },
    handle,
    settled: async () => {
      await Promise.allSettled([...running]);
    },
  };
}
