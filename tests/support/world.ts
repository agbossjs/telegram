import { VirtualClock } from "@agboss/core/testing";
import { TelegramChannel } from "../../src/channel/telegram-channel.js";
import { TelegramChannelOptions } from "../../src/channel/telegram-channel-options.js";
import type { TelegramChannelInit } from "../../src/channel/telegram-channel-options.js";
import { TelegramNoticeMemory } from "../../src/channel/telegram-notice-memory.js";
import { FakeBoard } from "./fake-board.js";
import { FakeRateLimits } from "./fake-leases.js";
import { FakeTelegram } from "./fake-telegram.js";
import { instanceOf } from "./stack.js";
import type { Instance } from "./stack.js";

/** The `@Channel` whose cards the bot under test posts, as `FakeBoard` names a pause's by default. */
export const CHANNEL = "refund-telegram";
export const SECRET = "test-secret-token-0123456789";
export const SECRET_HEADER = "x-telegram-bot-api-secret-token";
export const PAUSE_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
export const PAUSE_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/** One deployment: a bot, the application's pauses, a store of slots, a clock — and any number of instances on them. */
export class World {
  readonly clock = new VirtualClock(new Date("2026-01-05T09:00:00.000Z"));
  readonly telegram = new FakeTelegram();
  readonly board = new FakeBoard();
  readonly limits = new FakeRateLimits(this.clock);

  /** An application instance with its own client and logger; `name` is its slot holder's name. */
  instance(name = "instance-1"): Instance & { readonly limits: FakeRateLimits } {
    const limits = this.limits.asInstance(name);
    return {
      ...instanceOf({ board: this.board, telegram: this.telegram, clock: this.clock, limits }),
      limits,
    };
  }

  /** A channel over an instance's client, with a memory of its own (a pod). */
  channel(one: Instance, init: TelegramChannelInit = { chatId: "100" }): TelegramChannel {
    return new TelegramChannel(
      one.client,
      new TelegramNoticeMemory(),
      new TelegramChannelOptions(init),
    );
  }
}
