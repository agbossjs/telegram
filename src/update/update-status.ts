/** What became of one update. */
export enum UpdateStatus {
  /** Its answer was recorded; a worker continues the run. */
  Applied = "applied",
  /** The pause is gone, or was closed by something else than an answer: nothing to do. */
  Settled = "settled",
  /** The update was handled before, or together with this delivery, or its pause is already answered: nothing is done again. */
  Duplicate = "duplicate",
  /** Not for us, not readable, or no answer the pause takes: dropped. */
  Ignored = "ignored",
  /** The person may not answer this pause: nothing was recorded. */
  Refused = "refused",
  /** It failed for as long as it may be tried: nobody knows whether its answer was recorded, and the person was told so. */
  Unconfirmed = "unconfirmed",
}
