/**
 * Small in-memory rate limiter (one server process). Each key keeps the times of its recent
 * hits; a hit is refused when any window is full. Restarting the server clears it.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private windows: { ms: number; max: number }[]) {
    // Forget old keys now and then so memory stays small.
    setInterval(() => this.prune(), 10 * 60_000).unref();
  }

  /** Records a hit and returns true, or returns false (recording nothing) if over a limit. */
  take(key: string, now = Date.now()): boolean {
    const longest = Math.max(...this.windows.map((w) => w.ms));
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < longest);
    for (const w of this.windows) {
      if (recent.filter((t) => now - t < w.ms).length >= w.max) {
        this.hits.set(key, recent);
        return false;
      }
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  private prune(now = Date.now()) {
    const longest = Math.max(...this.windows.map((w) => w.ms));
    for (const [k, v] of this.hits) if (!v.some((t) => now - t < longest)) this.hits.delete(k);
  }
}
