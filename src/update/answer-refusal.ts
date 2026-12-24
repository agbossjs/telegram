import { PauseClosedReason } from "@agboss/core";
import {
  channelRefusalOf,
  ChannelRefusalReason,
  type ChannelRefusal,
} from "@agboss/core/channel-transport";
import { NotPossibleNowError } from "./not-possible-now-error.js";
import type { UnusableReply } from "./typed-text.js";
import { UpdateStatus } from "./update-status.js";

/** An answer that was not recorded and never will be, however often it is delivered: how it ends, and what the person is told. */
export interface AnswerRefusal {
  readonly status: Exclude<UpdateStatus, UpdateStatus.Applied>;
  readonly text: string;
}

/** A tap on a card whose pause this channel does not have, or has no more. */
export const GONE: AnswerRefusal = {
  status: UpdateStatus.Settled,
  text: "This button is not valid any more.",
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
  [ChannelRefusalReason.Closed]: "This request is closed.",
  [ChannelRefusalReason.UnknownPause]: "This request is closed.",
  [ChannelRefusalReason.WrongPerson]: "You may not answer this request.",
  [ChannelRefusalReason.InvalidValue]: "This request does not take that answer.",
  [ChannelRefusalReason.NotUnderstood]: "I could not read that as an answer.",
  [ChannelRefusalReason.OnHold]: "This request is on hold. Please answer again later.",
  [ChannelRefusalReason.LimitReached]:
    "Your answer was not recorded: this run has reached one of its limits.",
};

/** Told at the first try: a toast on the button takes 200 characters. */
const NOT_NOW =
  "Not possible right now, so your answer is not recorded yet. It is tried again for some minutes. If nothing changes here, please answer again.";

/** A repeat, the vendor's or a person's, of an answer that was recorded, or another person's answer that came later: neither is taken. */
const ANSWERED: AnswerRefusal = {
  status: UpdateStatus.Duplicate,
  text: "This request was already answered. This click or reply changed nothing.",
};

function textOf(reason: RefusedForGood, expected: ChannelRefusal["expected"]): string {
  return expected === undefined ? TEXT[reason] : `${TEXT[reason]} Please write ${expected}.`;
}

/**
 * The core's refusal of an answer that no repeat can mend; `undefined` for a failure that one may (a store that is down). Throws
 * `NotPossibleNowError` for an answer another instance may take: such a refusal is never acknowledged.
 */
export function refusalOf(error: unknown): AnswerRefusal | undefined {
  const refusal = channelRefusalOf(error);
  if (refusal === undefined) return undefined;
  const { reason, closedAs, expected } = refusal;
  if (reason === ChannelRefusalReason.NotPossibleNow) throw new NotPossibleNowError(NOT_NOW);
  if (closedAs === PauseClosedReason.Answered) return ANSWERED;
  return { status: STATUS[reason], text: textOf(reason, expected) };
}
