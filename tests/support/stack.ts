import { Clock, Logger, LogLevel, RateLimitRepository } from "@agboss/core";
import type { LogEntry } from "@agboss/core";
import { VirtualClock } from "@agboss/core/testing";
import { TelegramApiClient } from "../../src/client/telegram-api-client.js";
import { TelegramSettings } from "../../src/client/telegram-settings.js";
import type { TelegramApp } from "../../src/support/telegram-app.js";
import type { FakePauses } from "./channel-pauses.setup.js";
import { FakeTelegram } from "./fake-telegram.js";
import { FakeRateLimits } from "./fake-leases.js";

/** A logger that keeps what it is given. */
export class RecordingLogger extends Logger {
  readonly entries: LogEntry[] = [];
  write(entry: LogEntry): void {
    this.entries.push(entry);
  }
  get text(): string {
    return this.entries.map((entry) => `${entry.code} ${entry.message}`).join("\n");
  }
  get errors(): readonly LogEntry[] {
    return this.entries.filter((entry) => entry.level === LogLevel.Error);
  }
}

/** One application instance as the transport sees it: the board, and `resolve` over this instance's own parts. */
export interface Instance {
  readonly app: TelegramApp & FakePauses;
  readonly client: TelegramApiClient;
  readonly logger: RecordingLogger;
  readonly settings: TelegramSettings;
}

export function instanceOf(parts: {
  readonly board: Pick<TelegramApp, "enqueueResume"> & FakePauses;
  readonly telegram: FakeTelegram;
  readonly clock: VirtualClock;
  readonly limits: FakeRateLimits;
}): Instance {
  const settings = new TelegramSettings({
    botToken: parts.telegram.token,
    apiBaseUrl: "https://telegram.test",
    fetch: parts.telegram.fetch,
  });
  const client = new TelegramApiClient(settings, parts.clock);
  const logger = new RecordingLogger();
  const known = new Map<unknown, unknown>([
    [Clock, parts.clock],
    [Logger, logger],
    [RateLimitRepository, parts.limits],
    [TelegramApiClient, client],
    [TelegramSettings, settings],
  ]);
  const app: TelegramApp & FakePauses = {
    enqueueResume: (request, options) => parts.board.enqueueResume(request, options),
    findPauses: (query) => parts.board.findPauses(query),
    resolve: (token) => {
      const found = known.get(token);
      if (found instanceof token) return found;
      throw new Error(`nothing resolves ${token.name}`);
    },
  };
  return { app, client, logger, settings };
}
