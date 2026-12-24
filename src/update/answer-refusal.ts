import { PauseClosedReason } from "@agboss/core";
import { ChannelRefusalReason, type ChannelRefusal } from "@agboss/core/channel-transport";
import type { UnusableReply } from "./typed-text.js";
import { UpdateStatus } from "./update-status.js";

/** An answer no further try would change: how it ends, and what the person is told. */
export interface AnswerRefusal {
  readonly status: Exclude<UpdateStatus, UpdateStatus.Applied>;
  readonly text: string;
}

/** A tap on a card whose pause this channel does not have, or has no more. */
export const GONE: AnswerRefusal = {
  status: UpdateStatus.Settled,
  text: "This button is not valid any more.",
};

/** A reply to a card whose request closed before: how it closed is on the card. */
export const CLOSED: AnswerRefusal = {
  status: UpdateStatus.Settled,
  text: "This request is closed.",
};

/** What the person is told of a reply that cannot be taken as it is written. */
export const NOT_USABLE: Readonly<Record<UnusableReply, string>> = {
  "more-below":
    "Nothing was recorded, because your message has more than the answer. Please send the answer alone, with no quote and no code block below it.",
  "only-code":
    "Nothing was recorded, because I do not read code blocks. Please send your answer as plain text, in the form the card shows, for example: amount: 12",
};

type RefusedForGood = Exclude<ChannelRefusalReason, ChannelRefusalReason.NotPossibleNow>;

const STATUS: Readonly<Record<RefusedForGood, AnswerRefusal["status"]>> = {
  [ChannelRefusalReason.Closed]: UpdateStatus.Settled,
  [ChannelRefusalReason.UnknownPause]: UpdateStatus.Settled,
  [ChannelRefusalReason.WrongPerson]: UpdateStatus.Refused,
  [ChannelRefusalReason.InvalidValue]: UpdateStatus.Ignored,
  [ChannelRefusalReason.NotUnderstood]: UpdateStatus.Ignored,
  [ChannelRefusalReason.OnHold]: UpdateStatus.Ignored,
  [ChannelRefusalReason.LimitReached]: UpdateStatus.Ignored,
};

/** What the person is told of each refusal the core gives for good. */
const TEXT: Readonly<Record<RefusedForGood, string>> = {
  [ChannelRefusalReason.Closed]: CLOSED.text,
  [ChannelRefusalReason.UnknownPause]: CLOSED.text,
  [ChannelRefusalReason.WrongPerson]: "You may not answer this request.",
  [ChannelRefusalReason.InvalidValue]: "This request does not take that answer.",
  [ChannelRefusalReason.NotUnderstood]: "I could not read that as an answer.",
  [ChannelRefusalReason.OnHold]: "This request is on hold. Please answer again later.",
  [ChannelRefusalReason.LimitReached]:
    "Your answer was not recorded: this run has reached one of its limits.",
};

/** Told at the first such failure: a toast on the button takes 200 characters. */
export const MAY_STILL_COUNT =
  "We could not check your answer yet. We keep trying for a few minutes and it may still count; you need not answer again.";

/** An answer nobody could confirm in time. It may be recorded all the same, so this never says that it was not. */
export const UNCONFIRMED: AnswerRefusal = {
  status: UpdateStatus.Unconfirmed,
  text: "We could not confirm your answer. Look at the card before you answer again.",
};

/**
 * A repeat of an answer that was recorded, or another person's answer that came later. It may be the very answer that counts, whose
 * first delivery failed after it was recorded, and a stranger may read it: it says neither that this one changed nothing nor who answered.
 */
const ANSWERED: AnswerRefusal = {
  status: UpdateStatus.Duplicate,
  text: "This request was already answered.",
};

function textOf(reason: RefusedForGood, expected: ChannelRefusal["expected"]): string {
  return expected === undefined ? TEXT[reason] : `${TEXT[reason]} Please write ${expected}.`;
}

/** What the core's refusal means for the update and the person. */
export function answerRefusalOf({ reason, closedAs, expected }: ChannelRefusal): AnswerRefusal {
  if (reason === ChannelRefusalReason.NotPossibleNow) return UNCONFIRMED;
  if (closedAs === PauseClosedReason.Answered) return ANSWERED;
  return { status: STATUS[reason], text: textOf(reason, expected) };
}
