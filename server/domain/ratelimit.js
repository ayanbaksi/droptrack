// Fixed-window rate limiter keyed by any string. In memory, per process.
export function createRateLimiter({ windowMs, max, now = () => Date.now() }) {
  const hits = new Map();
  let lastSweep = now();
  return {
    /** Counts one hit. Returns { ok, remaining, resetAt }. */
    hit(key) {
      const t = now();
      if (t - lastSweep > windowMs * 4) {
        for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
        lastSweep = t;
      }
      let h = hits.get(key);
      if (!h || h.resetAt <= t) {
        h = { count: 0, resetAt: t + windowMs };
        hits.set(key, h);
      }
      h.count += 1;
      return { ok: h.count <= max, remaining: Math.max(0, max - h.count), resetAt: h.resetAt };
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
