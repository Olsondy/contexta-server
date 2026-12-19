/** Bounded, disposable per-process results. In-flight work is shared even on manual refresh. */
export class OverviewCache {
  private readonly results = new Map<string, { value: unknown; expires: number }>()
  private readonly pending = new Map<string, Promise<unknown>>()
  constructor(
    private readonly capacity = 128,
    private readonly now = () => Date.now(),
  ) {}

  async read<T>(key: string, ttl: number, load: () => Promise<T>, refresh = false): Promise<T> {
    const pending = this.pending.get(key)
    if (pending) return pending as Promise<T>
    const found = this.results.get(key)
    if (!refresh && found && found.expires > this.now()) {
      this.results.delete(key)
      this.results.set(key, found)
      return found.value as T
    }
    this.results.delete(key)
    const work = Promise.resolve()
      .then(load)
      .then((value) => {
        this.results.set(key, { value, expires: this.now() + ttl })
        while (this.results.size > this.capacity) {
          const oldest = this.results.keys().next().value
          if (oldest !== undefined) this.results.delete(oldest)
        }
        return value
      })
      .finally(() => {
        this.pending.delete(key)
      })
    this.pending.set(key, work)
    return work
  }
}
