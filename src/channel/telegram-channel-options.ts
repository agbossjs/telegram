import type { PauseAssignment } from "@agboss/core";
import { isChoiceKey } from "../codec/callback-data.js";

/** One extra button of a card: a custom answer of an `@ExternalTask` (or a refusal with a reason). */
export interface TelegramChoice {
  /** Names the button in its `callback_data`: 1-35 of `A-Za-z0-9_-`, unique. */
  readonly key: string;
  /** What the button says. */
  readonly label: string;
  /** What `app.resume` answers the pause with when it is tapped. */
  readonly decision: unknown;
}

export interface TelegramChannelInit {
  /** Where cards go when a pause names no chat to ask: a chat id (`-1001234`, a group) or `@channelname`. */
  readonly chatId?: string;
  /** Buttons after Approve and Reject, one row each. */
  readonly choices?: readonly TelegramChoice[];
}

const CHAT = /^(-?\d+|@\w+)$/;
/** A chat by its id: an answer says no other name of the chat it came from. */
const CHAT_ID = /^-?\d+$/;

/** Where a channel sends and which buttons its cards have; checked once, when it is built. */
export class TelegramChannelOptions {
  readonly chatId?: string;
  readonly choices: readonly TelegramChoice[];

  constructor(init: TelegramChannelInit = {}) {
    if (init.chatId !== undefined && !CHAT.test(init.chatId))
      throw new Error("TelegramChannelOptions: chatId is a number or @name");
    const keys = new Set<string>();
    for (const choice of init.choices ?? []) {
      if (!isChoiceKey(choice.key) || keys.has(choice.key))
        throw new Error("TelegramChannelOptions: a choice key is unique, 1-35 of A-Za-z0-9_-");
      keys.add(choice.key);
    }
    if (init.chatId !== undefined) this.chatId = init.chatId;
    this.choices = init.choices ?? [];
  }

  /**
   * Where a card goes: to the first group the pause is for, since only there its members can answer; else to the first assignee
   * that is a chat (a person's id is their private chat's), else to the default chat.
   */
  chatOf({ assignees, assigneeGroups }: PauseAssignment): string {
    if (assigneeGroups !== undefined) return groupChat(assigneeGroups);
    const chat = assignees?.find((assignee) => CHAT.test(assignee)) ?? this.chatId;
    if (chat === undefined)
      throw new Error("TelegramChannel: no chatId and no assignee that is a chat");
    return chat;
  }
}

function groupChat(groups: readonly string[]): string {
  const chat = groups.find((group) => CHAT_ID.test(group));
  if (chat === undefined)
    throw new Error(
      "TelegramChannel: a group is a chat's numeric id (-1001234567890), not its name",
    );
  return chat;
}
