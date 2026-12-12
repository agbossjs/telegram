/** A set that forgets its oldest member past `limit`: the per-pod memory of what was seen (a notice, an update). */
export class BoundedSet {
  readonly #members = new Set<string>();

  constructor(private readonly limit: number) {}

  /** Whether `member` was added before (and not forgotten since). */
  has(member: string): boolean {
    return this.#members.has(member);
  }

  /** Adds `member`; the oldest one goes when the set is over its limit. */
  add(member: string): void {
    this.#members.delete(member);
    this.#members.add(member);
    for (const oldest of this.#members) {
      if (this.#members.size <= this.limit) break;
      this.#members.delete(oldest);
    }
  }

  delete(member: string): void {
    this.#members.delete(member);
  }
}
