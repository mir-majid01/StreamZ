/**
 * Short-lived, in-memory cache for candidate *listings* across Player mounts.
 *
 * Re-entering the player for the same target (back out, tap Play again, or a
 * failover that returns to a server tried moments ago) used to re-run the
 * whole listing call even though the candidate list from seconds earlier was
 * still good. This cache keeps that list — candidates only, never a committed
 * or resolved stream URL — for a brief window so the second mount can go
 * straight to ranking/probing.
 *
 * Deliberately conservative, because a stale listing is worse than a slow
 * one:
 * - 90s TTL: long enough for a back-and-replay, short enough that signed
 *   candidate URLs and provider availability cannot rot far.
 * - Bounded at ~20 entries with least-recently-used eviction.
 * - Callers must `invalidate` a target whose playback/resolution failed, so
 *   a dead listing is never replayed on the next mount.
 * - Nothing is persisted; an app restart starts empty.
 */

export const RESOLVED_SOURCE_CACHE_TTL_MS = 90_000;
export const RESOLVED_SOURCE_CACHE_MAX_ENTRIES = 20;

export interface ResolvedSourceCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  /** Injectable clock for tests; defaults to `Date.now`. */
  now?: () => number;
}

export interface ResolvedSourceCacheKeyParts {
  serverId: string;
  itemId: number | string;
  /** Media type segment of the existing Player target key (`movie`/`tv`). */
  type: string;
  season?: number | null;
  episode?: number | null;
  /**
   * Anime identity changes what a listing contains (the multi-hop anime
   * extractor is only listed for anime targets), so it is part of the key:
   * a listing fetched before identity resolved must not serve the other mode.
   */
  isAnime?: boolean;
}

/**
 * Cache key in the existing Player target-key format
 * (`server:item:type:season:episode`), plus the anime flag above.
 */
export function resolvedSourceCacheKey(
  parts: ResolvedSourceCacheKeyParts,
): string {
  return `${parts.serverId}:${parts.itemId}:${parts.type}:${parts.season ?? ''}:${parts.episode ?? ''}:${parts.isAnime ? 'anime' : 'std'}`;
}

interface CacheEntry<T> {
  value: T;
  storedAt: number;
}

export class ResolvedSourceCache<T> {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  // Map iteration order is insertion order; re-inserting on access keeps it
  // ordered least- to most-recently-used, so eviction drops the first key.
  private readonly entries = new Map<string, CacheEntry<T>>();

  constructor(options: ResolvedSourceCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? RESOLVED_SOURCE_CACHE_TTL_MS;
    this.maxEntries = Math.max(
      1,
      options.maxEntries ?? RESOLVED_SOURCE_CACHE_MAX_ENTRIES,
    );
    this.now = options.now ?? Date.now;
  }

  /** Fresh value for `key`, or `undefined` if absent/expired. */
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() - entry.storedAt >= this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency without refreshing the TTL: a listing that keeps
    // being read still expires 90s after it was fetched.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    this.pruneExpired();
    this.entries.delete(key);
    this.entries.set(key, { value, storedAt: this.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drop one target (e.g. its playback failed); unknown keys are a no-op. */
  invalidate(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now - entry.storedAt >= this.ttlMs) this.entries.delete(key);
    }
  }
}
