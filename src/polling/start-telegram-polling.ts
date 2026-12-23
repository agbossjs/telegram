import { Clock, Logger, RateLimitRepository } from "@agboss/core";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import { TelegramSettings } from "../client/telegram-settings.js";
import type { TelegramApp } from "../support/telegram-app.js";
import { TelegramLog } from "../support/telegram-log.js";
import { TelegramUpdateHandler } from "../update/update-handler.js";
import type { UpdateHandlerOptions } from "../update/update-handler.js";
import { LeaderLease } from "./leader-lease.js";
import { TelegramPoller } from "./telegram-poller.js";

export interface TelegramPollingOptions extends UpdateHandlerOptions {
  /** Telegram's long-poll wait, in seconds. Default 10. */
  readonly longPollSeconds?: number;
}

export interface TelegramPollingHandle {
  /**
   * Aborts the `getUpdates` in flight, waits for the update being handled, confirms the offset, frees the leader
   * slot and resolves: a peer takes over at once.
   */
  stop(): Promise<void>;
}

/**
 * `startTelegramPolling(app, options)` — NAT-free answers, no inbound port. Call it on the built application of every
 * instance: one holds the leader slot (`RateLimitRepository`, 15 s lease renewed every 5 s) and polls, the rest stand
 * by, so a rolling deploy never makes Telegram answer `409 Conflict`. A webhook set on the bot must be deleted first.
 */
export function startTelegramPolling(
  app: TelegramApp,
  options: TelegramPollingOptions = {},
): TelegramPollingHandle {
  const clock = app.resolve(Clock);
  const log = new TelegramLog(app.resolve(Logger), clock);
  const client = app.resolve(TelegramApiClient);
  const updates = new TelegramUpdateHandler(app, client, log, options);
  const lease = new LeaderLease(
    app.resolve(RateLimitRepository),
    app.resolve(TelegramSettings).botKey,
  );
  const poller = new TelegramPoller(
    client,
    lease,
    updates,
    clock,
    log,
    options.longPollSeconds ?? 10,
    { app, clock, channel: options.channel, transport: "bot-poll" },
  );
  poller.start();
  return { stop: () => poller.stop() };
}
