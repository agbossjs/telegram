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
const UNREAD: AnswerRefusal = {
  status: UpdateStatus.Ignored,
  text: "I could not read that as an answer.",
};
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
  [PauseError.UninterpretableReply, UNREAD],
  [PauseError.ChannelInterpreterMissing, UNFIT],
  [ValidationError.DtoInvalid, UNFIT],
] as const;

/** The core's refusal of an answer that no repeat can mend; `undefined` for a failure that one may (a store that is down). */
export const refusalOf = (error: unknown): AnswerRefusal | undefined =>
  REFUSALS.find(([kind]) => error instanceof kind)?.[1];
