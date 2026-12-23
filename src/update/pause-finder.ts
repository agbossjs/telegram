import type { ListedPause } from "@agboss/core";
import type { TelegramApp } from "../support/telegram-app.js";
import type { CallbackQuery } from "./telegram-update.js";

/** Whose pauses a listener answers. */
export interface PauseScope {
  /** When given, only pauses of this tenant are answered (the tenant this bot serves). */
  readonly tenantId?: string;
  /**
   * The name of the `@Channel` whose cards this bot posts: only its pauses are answered, and the inbound metric (#1612)
   * is told it (default `"telegram"`). Give it when the application has more than one bot: message ids of private chats
   * repeat across bots, so two cards can have one reference.
   */
  readonly channel?: string;
}

/** A pause with the id it can be answered by. */
export type AnswerablePause = ListedPause & { readonly pauseId: string };

const hasId = (pause: ListedPause): pause is AnswerablePause => pause.pauseId !== undefined;

/** Finds the pause an update answers, and tells whether it is one this bot may answer. */
export class PauseFinder {
  constructor(
    private readonly app: TelegramApp,
    private readonly scope: PauseScope,
  ) {}

  /** The open pause a button names, whoever it belongs to: `isCardOf` tells whether the click may answer it. */
  async named(pauseId: string): Promise<AnswerablePause | undefined> {
    const page = await this.app.listPauses({ allTenants: true, includePauseIds: true, pauseId });
    return page.items.filter(hasId).find((one) => one.pauseId === pauseId);
  }

  /** Every open pause of this bot's whose card is `externalRef`: a reply answers it only when it is one. */
  async cardsAt(externalRef: string): Promise<readonly AnswerablePause[]> {
    const query = { allTenants: true, includePauseIds: true, externalRef } as const;
    const page = await this.app.listPauses(query);
    return page.items
      .filter(hasId)
      .filter((one) => one.externalRef === externalRef && this.#isInScope(one));
  }

  /** The click came from the card this pause was posted as, by this bot, for the tenant it serves. */
  isCardOf(pause: ListedPause, click: CallbackQuery): boolean {
    // a click with no chat or message spells "undefined:…", which no card's reference does
    const ref = `${String(click.chatId)}:${String(click.messageId)}`;
    return this.#isInScope(pause) && pause.externalRef === ref;
  }

  #isInScope(pause: ListedPause): boolean {
    const { tenantId, channel } = this.scope;
    return (
      (tenantId === undefined || pause.tenantId === tenantId) &&
      (channel === undefined || pause.channel === channel)
    );
  }
}
