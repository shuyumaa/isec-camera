/** Fixed-window limiter with a hard cap on tracked keys (memory-DoS safe). */
export function createLimiter(max: number, windowMs: number, maxKeys = 50_000) {
  const m = new Map<string, { n: number; reset: number }>();
  let purged = -Infinity;
  return {
    /** Returns true if allowed. */
    hit(key: string, now = Date.now()): boolean {
      let e = m.get(key);
      if (!e || e.reset <= now) {
        if (!e && m.size >= maxKeys) {
          // Going through a full map is slow, so a flood of new keys must not cause it each time.
          if (now - purged >= 1000) { purged = now; for (const [k, v] of m) if (v.reset <= now) m.delete(k); }
          if (m.size >= maxKeys) return false;
        }
        e = { n: 0, reset: now + windowMs }; m.set(key, e);
      }
      return ++e.n <= max;
    },
    /** True if the key has used up its window (does not count as a hit). */
    blocked(key: string, now = Date.now()): boolean { const e = m.get(key); return !!e && e.reset > now && e.n >= max; },
    reset(key: string) { m.delete(key); },
  };
}

/** Known callers by id, everyone else by IP. Kept apart, so a flood of strangers cannot use up the known callers' room. */
export function createSplitLimiter(max: number, windowMs: number, maxKeys?: number) {
  const known = createLimiter(max, windowMs, maxKeys), strangers = createLimiter(max, windowMs, maxKeys);
  return { hit: (id: string | undefined, ip: string) => id === undefined ? strangers.hit(ipKey(ip)) : known.hit(id) };
}

/** Rate-limit key for a client IP: IPv4 (and v4-mapped) per address, IPv6 per /64 (one customer's allocation). */
export function ipKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** The network an address belongs to, wide enough for a provider that hands out neighbouring addresses: IPv4 /24, IPv6 /48. */
export function netKey(ip: string): string {
  const k = ipKey(ip);
  return k.endsWith('::/64') ? k.split(':').slice(0, 3).join(':') : k.replace(/\.\d+$/, '');
}

/** Concurrency gate: at most `max` running, at most `queue` waiting; beyond that, fail fast with "busy". */
export function createGate(max: number, queue: number) {
  let running = 0; const waiting: (() => void)[] = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (running >= max) {
        if (waiting.length >= queue) throw new Error('busy');
        await new Promise<void>(r => waiting.push(r));
      } else running++;
      try { return await fn(); }
      finally { const next = waiting.shift(); if (next) next(); else running--; }
    },
  };
}
