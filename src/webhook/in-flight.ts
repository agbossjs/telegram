/** The requests being served: `settled()` resolves once there are none (every one has ended, well or not). */
export class InFlight {
  #count = 0;
  #waiting: (() => void)[] = [];

  /** Counts `work` until it ends; a failure of it is its own business (the caller answers it). */
  track(work: Promise<unknown>): void {
    this.#count += 1;
    const ended = (): void => {
      this.#count -= 1;
      if (this.#count > 0) return;
      for (const resume of this.#waiting.splice(0)) resume();
    };
    work.then(ended, ended);
  }

  settled(): Promise<void> {
    if (this.#count === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#waiting.push(resolve);
    });
  }
}
