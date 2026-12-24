import { PauseStatus } from "@agboss/core";
import { findChannelPauses, type ChannelPause } from "@agboss/core/channel-transport";
import type { TelegramApp } from "../support/telegram-app.js";
import type { CallbackQuery } from "./telegram-update.js";

/** Whose pauses a listener answers. */
export interface PauseScope {
  /** When given, only pauses of this tenant are answered (the tenant this bot serves). */
  readonly tenantId?: string;
  /**
   * The name of the `@Channel` whose cards this bot posts: only its pauses are answered, and the inbound metric (#1612)
   * is told it. Message ids of private chats repeat across bots, so the cards of two bots can have one reference.
   */
  readonly channel: string;
}

/**
 * Finds the pause an update answers, and tells whether it is one this bot may answer. It reads a pause's card reference as
 * `send` returned it: `app.listPauses` shows a masked one, which may equal no message.
 */
export class PauseFinder {
  constructor(
    private readonly app: TelegramApp,
    private readonly scope: PauseScope,
  ) {}

  /** The pause a button names, open or closed: `isCardOf` tells whether the click may answer it. */
  async named(pauseId: string): Promise<ChannelPause | undefined> {
    const { items } = await findChannelPauses(this.app, {
      pauseId,
      channel: this.scope.channel,
    });
    return items.find((one) => one.pauseId === pauseId);
  }

  /** Every open pause of this bot's whose card is `externalRef`: a reply answers it only when it is one. */
  async cardsAt(externalRef: string): Promise<readonly ChannelPause[]> {
    const { items } = await findChannelPauses(this.app, {
      externalRef,
      channel: this.scope.channel,
    });
    return items.filter(
      (one) =>
        one.status === PauseStatus.Pending &&
        one.externalRef === externalRef &&
        this.#isInScope(one),
    );
  }

  /** The click came from the card this pause was posted as, by this bot, for the tenant it serves. */
  isCardOf(pause: ChannelPause, click: CallbackQuery): boolean {
    // a click with no chat or message spells "undefined:…", which no card's reference does
    const ref = `${String(click.chatId)}:${String(click.messageId)}`;
    return this.#isInScope(pause) && pause.externalRef === ref;
  }

  /** A lookup is not trusted to have filtered. */
  #isInScope(pause: ChannelPause): boolean {
    const { tenantId, channel } = this.scope;
    return pause.channel === channel && (tenantId === undefined || pause.tenantId === tenantId);
  }
}
