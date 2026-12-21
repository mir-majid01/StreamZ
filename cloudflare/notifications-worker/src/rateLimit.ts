/**
 * Per-isolate sliding-window rate limiting. This is an abuse dampener,
 * not a global cap: buckets multiply across isolates/PoPs and reset on
 * eviction. Hard global enforcement needs a Cloudflare WAF rule or a
 * Durable Object (see qa report).
 */
export const RATE_WINDOW_MS = 60_000;

const prune = (
  bucketMap: Map<string, number[]>,
  key: string,
  nowMs: number,
): number[] => {
  const cutoff = nowMs - RATE_WINDOW_MS;
  const list = (bucketMap.get(key) ?? []).filter((ts) => ts > cutoff);
  if (list.length) bucketMap.set(key, list);
  else bucketMap.delete(key);
  return list;
};

export function consumeRateLimit(
  bucketMap: Map<string, number[]>,
  key: string,
  limit: number,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const list = prune(bucketMap, key, nowMs);
  if (list.length >= limit) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((list[0] + RATE_WINDOW_MS - nowMs) / 1000),
    );
    return { allowed: false, retryAfterSec };
  }
  recordRateLimit(bucketMap, key, nowMs);
  return { allowed: true, retryAfterSec: 0 };
}

/** Check without recording (e.g. failure-only throttles). */
export function peekRateLimit(
  bucketMap: Map<string, number[]>,
  key: string,
  limit: number,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const list = prune(bucketMap, key, nowMs);
  if (list.length >= limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(
        1,
        Math.ceil((list[0] + RATE_WINDOW_MS - nowMs) / 1000),
      ),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordRateLimit(
  bucketMap: Map<string, number[]>,
  key: string,
  nowMs = Date.now(),
): void {
  const list = prune(bucketMap, key, nowMs);
  list.push(nowMs);
  bucketMap.set(key, list);
  // Prevent unbounded map growth in long-lived isolates.
  if (bucketMap.size > 5_000) {
    const firstKey = bucketMap.keys().next().value;
    if (firstKey !== undefined) bucketMap.delete(firstKey);
  }
}

export function clearRateLimit(
  bucketMap: Map<string, number[]>,
  key: string,
): void {
  bucketMap.delete(key);
}
