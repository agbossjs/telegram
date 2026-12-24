import type { PauseActor, ResumeRequest, W3CTraceContext } from "@agboss/core";
import { verifiedActor, type ChannelPause } from "@agboss/core/channel-transport";
import type { TelegramApp } from "../support/telegram-app.js";

/** What a person answers a pause with. */
export type Answer = { readonly decision: unknown } | { readonly reply: string };

/** Who answered, and in which chat, as Telegram says of this very tap or reply. */
export interface Origin {
  readonly fromId: number;
  readonly chatId?: number;
}

/**
 * The person as the core takes them. For a pause of a group the proof is the chat Telegram delivered the tap or the reply from:
 * never what the pause or the message claims.
 */
function actorOf({ assigneeGroups }: ChannelPause, { fromId, chatId }: Origin): PauseActor {
  const person = { id: String(fromId) };
  if (assigneeGroups === undefined) return person;
  return verifiedActor(person, { groups: chatId === undefined ? [] : [String(chatId)] });
}

/** Records the answer to `pause` in the tenant the pause itself names. */
export async function recordAnswer(
  app: TelegramApp,
  pause: ChannelPause,
  answer: Answer,
  origin: Origin,
  traceContext: W3CTraceContext | undefined,
): Promise<void> {
  const request: ResumeRequest = { pauseId: pause.pauseId, ...answer };
  await app.enqueueResume(request, {
    tenantId: pause.tenantId,
    actor: actorOf(pause, origin),
    ...(traceContext === undefined ? {} : { traceContext }),
  });
}
