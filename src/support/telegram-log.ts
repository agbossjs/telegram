import type { Clock, Logger } from "@agboss/core";
import { LogLevel } from "@agboss/core";

/**
 * The transport's entries in the application's log. A message names what happened and never the token, a secret, a
 * message body or a callback's data — the caller passes only codes and counts.
 */
export class TelegramLog {
  constructor(
    private readonly logger: Logger,
    private readonly clock: Clock,
  ) {}

  debug(code: string, message: string): void {
    this.logger.write({ level: LogLevel.Debug, code, message, time: this.clock.now() });
  }

  warn(code: string, message: string): void {
    this.logger.write({ level: LogLevel.Warn, code, message, time: this.clock.now() });
  }

  error(code: string, message: string): void {
    this.logger.write({ level: LogLevel.Error, code, message, time: this.clock.now() });
  }
}
