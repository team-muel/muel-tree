/** At most `max` calls per key in each window, in this process only. */
export function createWindowLimiter(max: number, windowMs: number, maxKeys = 5000) {
  const seen = new Map<string, { count: number; since: number }>();
  return (key: string, now = Date.now()): boolean => {
    const entry = seen.get(key);
    if (entry && now - entry.since < windowMs) {
      entry.count += 1;
      return entry.count <= max;
    }
    if (seen.size >= maxKeys) {
      for (const [old, value] of seen) if (now - value.since >= windowMs) seen.delete(old);
      // Still full of live keys: refuse newcomers rather than grow or forget.
      if (seen.size >= maxKeys) return false;
    }
    seen.set(key, { count: 1, since: now });
    return true;
  };
}
