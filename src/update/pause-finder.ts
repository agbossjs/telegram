import { PauseStatus } from "@agboss/core";
import {
  findChannelPauses,
  type ChannelPause,
  type ChannelPauseQuery,
} from "@agboss/core/channel-transport";
import type { TelegramApp } from "../support/telegram-app.js";
import type { CallbackQuery } from "./telegram-update.js";

/** Whose pauses a listener answers. */
export interface PauseScope {
  /** When given, only pauses of this tenant are answered (the tenant this bot serves). */
  readonly tenantId?: string;
  /**
   * This bot serves every tenant of an application with a `tenantContext`: the pause found says whose it is. Such an
   * application needs `tenantId` or this; with neither the listener does not start.
   */
  readonly allTenants?: true;
  /**
   * The name of the `@Channel` whose cards this bot posts: only its pauses are answered, and the inbound metric (#1612)
   * is told it. Message ids of private chats repeat across bots, so the cards of two bots can have one reference.
   */
  readonly channel: string;
}

/** Whether a listener says whose pauses it looks up: where the application has a `tenantContext` it does not start without. */
export const isTenantNamed = ({ tenantId, allTenants }: PauseScope): boolean =>
  tenantId !== undefined || allTenants === true;

/** The pauses of one card. */
export interface CardPauses {
  readonly open: readonly ChannelPause[];
  readonly closed: readonly ChannelPause[];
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
    const { items } = await findChannelPauses(this.app, { pauseId, ...this.#query });
    return items.find((one) => one.pauseId === pauseId);
  }

  /**
   * The pauses of this bot's whose card is `externalRef`: the open ones, and only with none open the closed ones, which a reply
   * is a late answer to. Two lookups, since one page of both, oldest first, could end before the open one.
   */
  async cardsAt(externalRef: string): Promise<CardPauses> {
    const open = await this.#cards({ externalRef });
    // Stryker disable next-line ArrayDeclaration: update-handler only reads closed when open is empty
    if (open.length > 0) return { open, closed: [] };
    const found = await this.#cards({ externalRef, anyStatus: true });
    // one that opened between the two lookups is not closed
    const isOpen = (one: ChannelPause) => one.status === PauseStatus.Pending;
    return { open: found.filter(isOpen), closed: found.filter((one) => !isOpen(one)) };
  }

  async #cards(card: { readonly externalRef: string; readonly anyStatus?: true }) {
    const { items } = await findChannelPauses(this.app, { ...card, ...this.#query });
    return items.filter((one) => one.externalRef === card.externalRef && this.#isInScope(one));
  }

  /** The click came from the card this pause was posted as, by this bot, for the tenant it serves. */
  isCardOf(pause: ChannelPause, click: CallbackQuery): boolean {
    // a click with no chat or message spells "undefined:…", which no card's reference does
    const ref = `${String(click.chatId)}:${String(click.messageId)}`;
    return this.#isInScope(pause) && pause.externalRef === ref;
  }

  /** The channel, and whose pauses: the tenant's, every tenant's, else those of an application that has one. */
  get #query(): Pick<ChannelPauseQuery, "channel" | "tenantId" | "allTenants"> {
    const { channel, tenantId, allTenants } = this.scope;
    if (tenantId !== undefined) return { channel, tenantId };
    return allTenants === true ? { channel, allTenants } : { channel };
  }

  /** A lookup is not trusted to have filtered. */
  #isInScope(pause: ChannelPause): boolean {
    const { tenantId, channel } = this.scope;
    return pause.channel === channel && (tenantId === undefined || pause.tenantId === tenantId);
  }
}
