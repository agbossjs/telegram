import { PauseClosedReason } from "@agboss/core";
import { isRecord } from "../update/records.js";

const CLOSED: Readonly<Record<PauseClosedReason, string>> = {
  [PauseClosedReason.Answered]: "Answered",
  [PauseClosedReason.Expired]: "Expired",
  [PauseClosedReason.Cancelled]: "Cancelled",
  [PauseClosedReason.Withdrawn]: "Withdrawn",
  [PauseClosedReason.TreeEnded]: "Closed: the run ended",
  [PauseClosedReason.Reassigned]: "Reassigned",
};

/** The last line of a closed card: an approval's answer in its own word, any other reason as it is. */
export function closedStatus(reason: PauseClosedReason, answer: unknown): string {
  if (
    reason === PauseClosedReason.Answered &&
    isRecord(answer) &&
    typeof answer.approved === "boolean"
  )
    return answer.approved ? "Approved" : "Rejected";
  return CLOSED[reason];
}
