import { PauseClosedReason } from "@agboss/core";
import {
  channelRefusalOf,
  ChannelRefusalReason,
  type ChannelRefusal,
} from "@agboss/core/channel-transport";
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

const STATUS: Readonly<Record<ChannelRefusalReason, AnswerRefusal["status"]>> = {
  [ChannelRefusalReason.Closed]: UpdateStatus.Settled,
  [ChannelRefusalReason.UnknownPause]: UpdateStatus.Settled,
  [ChannelRefusalReason.WrongPerson]: UpdateStatus.Refused,
  [ChannelRefusalReason.InvalidValue]: UpdateStatus.Ignored,
  [ChannelRefusalReason.NotUnderstood]: UpdateStatus.Ignored,
  [ChannelRefusalReason.OnHold]: UpdateStatus.Ignored,
  [ChannelRefusalReason.LimitReached]: UpdateStatus.Ignored,
};

/** What the person is told of each refusal the core gives for good. */
const TEXT: Readonly<Record<ChannelRefusalReason, string>> = {
  [ChannelRefusalReason.Closed]: "This request is closed.",
  [ChannelRefusalReason.UnknownPause]: "This request is closed.",
  [ChannelRefusalReason.WrongPerson]: "You may not answer this request.",
  [ChannelRefusalReason.InvalidValue]: "This request does not take that answer.",
  [ChannelRefusalReason.NotUnderstood]: "I could not read that as an answer.",
  [ChannelRefusalReason.OnHold]: "This request is on hold. Please answer again later.",
  [ChannelRefusalReason.LimitReached]:
    "Your answer was not recorded: this run has reached one of its limits.",
};

/** A repeat, the vendor's or a person's, of an answer that was recorded, or another person's answer that came later: neither is taken. */
const ANSWERED: AnswerRefusal = {
  status: UpdateStatus.Duplicate,
  text: "This request was already answered. This click or reply changed nothing.",
};

function textOf({ reason, expected }: ChannelRefusal): string {
  return expected === undefined ? TEXT[reason] : `${TEXT[reason]} Please write ${expected}.`;
}

/** The core's refusal of an answer that no repeat can mend; `undefined` for a failure that one may (a store that is down). */
export function refusalOf(error: unknown): AnswerRefusal | undefined {
  const refusal = channelRefusalOf(error);
  if (refusal?.closedAs === PauseClosedReason.Answered) return ANSWERED;
  return refusal && { status: STATUS[refusal.reason], text: textOf(refusal) };
}
