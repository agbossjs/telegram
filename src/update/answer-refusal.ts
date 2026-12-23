import { PauseError, ValidationError } from "@agboss/core";
import { UpdateStatus } from "./update-status.js";

/** An answer that was not recorded and never will be, however often it is delivered: how it ends, and what the person is told. */
export interface AnswerRefusal {
  readonly status: UpdateStatus.Settled | UpdateStatus.Refused | UpdateStatus.Ignored;
  readonly text: string;
}

export const CLOSED: AnswerRefusal = {
  status: UpdateStatus.Settled,
  text: "This request is already answered or closed.",
};
const REFUSED: AnswerRefusal = {
  status: UpdateStatus.Refused,
  text: "You may not answer this request.",
};
const UNREAD = {
  status: UpdateStatus.Ignored,
  text: "I could not read that as an answer.",
} satisfies AnswerRefusal;
const UNFIT: AnswerRefusal = {
  status: UpdateStatus.Ignored,
  text: "This request does not take that answer.",
};

const REFUSALS = [
  [PauseError.Closed, CLOSED],
  [PauseError.NotPaused, CLOSED],
  [PauseError.UnknownPause, CLOSED],
  [PauseError.PermissionDenied, REFUSED],
  [PauseError.WrongRespondent, REFUSED],
  [PauseError.ChannelInterpreterMissing, UNFIT],
  [ValidationError.DtoInvalid, UNFIT],
] as const;

/** A reply nobody could read, with what the pause waits for when the core knows it (names of the code, never a value). */
function unreadOf({ expected }: PauseError.UninterpretableReply): AnswerRefusal {
  return expected === undefined
    ? UNREAD
    : { ...UNREAD, text: `${UNREAD.text} Please write ${expected}.` };
}

/** The core's refusal of an answer that no repeat can mend; `undefined` for a failure that one may (a store that is down). */
export function refusalOf(error: unknown): AnswerRefusal | undefined {
  if (error instanceof PauseError.UninterpretableReply) return unreadOf(error);
  return REFUSALS.find(([kind]) => error instanceof kind)?.[1];
}
