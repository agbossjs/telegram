/** Nobody can check the answer now, and it may be taken soon: it is kept and tried again, and the person is told so. */
export class NotPossibleNowError extends Error {
  constructor() {
    super("the answer cannot be checked now");
    this.name = "NotPossibleNowError";
  }
}
