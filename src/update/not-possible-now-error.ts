/** This instance cannot take the answer now and another one may: it is kept and tried again, and the person is told `text`. */
export class NotPossibleNowError extends Error {
  constructor(readonly text: string) {
    super("the answer cannot be taken by this instance now");
    this.name = "NotPossibleNowError";
  }
}
