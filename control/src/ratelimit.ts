/** Fixed-window limiter with a hard cap on tracked keys (memory-DoS safe). */
export function createLimiter(max: number, windowMs: number, maxKeys = 50_000) {
  const m = new Map<string, { n: number; reset: number }>();
  return {
    /** Returns true if allowed. */
    hit(key: string, now = Date.now()): boolean {
      let e = m.get(key);
      if (!e || e.reset <= now) {
        if (!e && m.size >= maxKeys) { for (const [k, v] of m) if (v.reset <= now) m.delete(k); if (m.size >= maxKeys) return false; }
        e = { n: 0, reset: now + windowMs }; m.set(key, e);
      }
      return ++e.n <= max;
    },
    reset(key: string) { m.delete(key); },
  };
}
