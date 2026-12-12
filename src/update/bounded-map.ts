/** A map that forgets its oldest entry past `limit`: the per-pod memory of what was seen (a notice, an update, a card). */
export class BoundedMap<TValue> {
  readonly #entries = new Map<string, TValue>();

  constructor(private readonly limit: number) {}

  has(key: string): boolean {
    return this.#entries.has(key);
  }

  get(key: string): TValue | undefined {
    return this.#entries.get(key);
  }

  /** Sets `key` as the newest entry; the oldest goes when the map is over its limit. */
  set(key: string, value: TValue): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= this.limit) break;
      this.#entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }
}
