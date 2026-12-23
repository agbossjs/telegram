/** What became of one update. */
export enum UpdateStatus {
  /** Its answer was recorded; a worker continues the run. */
  Applied = "applied",
  /** The pause is closed or gone: nothing to do. */
  Settled = "settled",
  /** The update was handled before, or together with this delivery: nothing is done again. */
  Duplicate = "duplicate",
  /** Not for us, not readable, or no answer the pause takes: dropped. */
  Ignored = "ignored",
  /** The person may not answer this pause: nothing was recorded. */
  Refused = "refused",
}
