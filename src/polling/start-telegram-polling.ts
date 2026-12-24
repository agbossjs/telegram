import { Clock, Logger, RateLimitRepository } from "@agboss/core";
import { assertTakesChannelAnswers } from "@agboss/core/channel-transport";
import { TelegramApiClient } from "../client/telegram-api-client.js";
import { TelegramSettings } from "../client/telegram-settings.js";
import type { TelegramApp } from "../support/telegram-app.js";
import { PublicChats } from "../support/public-chats.js";
import { TelegramLog } from "../support/telegram-log.js";
import { isTenantNamed } from "../update/pause-finder.js";
import { TelegramUpdateHandler } from "../update/update-handler.js";
import type { UpdateHandlerOptions } from "../update/update-handler.js";
import { LeaderLease } from "./leader-lease.js";
import { TelegramPoller } from "./telegram-poller.js";
import { UpdateBatch } from "./update-batch.js";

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
 * Throws when nobody would continue an answer recorded on this instance, or the application has a `tenantContext` and the
 * options name no tenant.
 */
export function startTelegramPolling(
  app: TelegramApp,
  options: TelegramPollingOptions,
): TelegramPollingHandle {
  assertTakesChannelAnswers(app, { isTenantNamed: isTenantNamed(options) });
  const clock = app.resolve(Clock);
  const log = new TelegramLog(app.resolve(Logger), clock);
  const client = app.resolve(TelegramApiClient);
  const updates = new TelegramUpdateHandler(app, client, log, options, true);
  const lease = new LeaderLease(
    app.resolve(RateLimitRepository),
    app.resolve(TelegramSettings).botKey,
  );
  const source = { app, clock, channel: options.channel, transport: "bot-poll" } as const;
  const batch = new UpdateBatch(updates, source, log);
  const poller = new TelegramPoller(
    client,
    lease,
    batch,
    clock,
    log,
    options.longPollSeconds ?? 10,
  );
  const chats = new PublicChats(app, log, options.allowedChatIds);
  poller.start();
  const stop = async (): Promise<void> => {
    await poller.stop();
    await updates.settled();
    await chats.stop();
  };
  return { stop };
}
